import {
  fetchConfigUrlResilient,
  sendConfigResult,
  NoConfigPageError,
  BridgeUnreachableError,
} from "../clayClient.js";
import type { LibraryEntry, PlatformId } from "../../shared/types.js";
import { iconButton } from "../ui/iconButton.js";
import { icon } from "../ui/icons.js";
import { segmented, type Segmented } from "../ui/segmented.js";
import { showToast } from "../ui/toast.js";
import { reducedMotion } from "../ui/motion.js";
import {
  FILTER_KEY,
  basename,
  displayName,
  groupEntries,
  isRoundOnly,
  loadFilter,
  rowMeta,
  showsGear,
  type LibFilter,
} from "./libraryModel.js";

const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const COLLAPSE_MS = 280;
const FLASH_MS = 700;
const REINSTALLED_MS = 1800;
const SVG_NS = "http://www.w3.org/2000/svg";

// 12 x 12 pixel glyphs for a row with neither a thumbnail nor an icon: a watch for
// faces, a generic app shape for apps. No letters, no colours (currentColor only).
const GLYPHS: Record<"face" | "app", readonly string[]> = {
  face: [
    "....XXXX....",
    "....XXXX....",
    "...XXXXXX...",
    "..XXXXXXXX..",
    "..X......X..",
    "..X......XX.",
    "..X......X..",
    "..X......X..",
    "..XXXXXXXX..",
    "...XXXXXX...",
    "....XXXX....",
    "....XXXX....",
  ],
  app: [
    "............",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    "............",
    "............",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    "............",
  ],
};

function glyph(kind: "face" | "app"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("shape-rendering", "crispEdges");
  GLYPHS[kind].forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== "X") continue;
      const r = document.createElementNS(SVG_NS, "rect");
      r.setAttribute("x", String(x));
      r.setAttribute("y", String(y));
      r.setAttribute("width", "1");
      r.setAttribute("height", "1");
      r.setAttribute("fill", "currentColor");
      svg.appendChild(r);
    }
  });
  return svg;
}

/**
 * AppLibrary panel: drop zone for .pbw files plus the persistent library, grouped into
 * Watchfaces and Apps (filterable). Each row shows a thumbnail, the app's real name and a
 * meta line (Running / On watch, version, platform warning), with Settings and Reinstall
 * revealed on hover or focus and Remove always visible. Remove folds the row away and
 * offers Undo in a toast; there is no confirm dialog.
 *
 * "Running" is the app Studio most recently installed (add, reinstall, drop, Undo) or,
 * after a launch, the last library app in the loaded set. Clear or the watch stopping
 * clears it.
 *
 * Seams for drag reorder (Task 16): every row is `li.lib-item[data-path]`, inside one
 * `section.lib-group[data-kind]` per group, each with its own `ul.lib-list`.
 */
export class AppLibrary {
  readonly el: HTMLElement;
  private readonly dropZone: HTMLElement;
  private readonly pickBtn: HTMLButtonElement;
  private readonly groupsEl: HTMLElement;
  private readonly errorMsg: HTMLElement;
  private readonly header: HTMLElement;
  private readonly loadedCount: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly filterSeg: Segmented<LibFilter>;

  /** Returns the currently active platform id (injected from main.ts). */
  private readonly getPlatformId: () => string;
  /** Called after a successful clear so the EmulatorView can reconnect VNC. */
  private readonly onClear: ((platformId: string) => Promise<void>) | undefined;
  /** Is the emulator currently live? Injected from main.ts (EmulatorView state).
   * When not live we queue installs (libAdd only) instead of running `pebble
   * install` against a dead emulator — that would error or boot a stray non-VNC
   * qemu. Queued apps install on the next Launch via libInstallAll. */
  private readonly isLive: (() => boolean) | undefined;
  /** Called whenever `runningPath` changes to a path whose .pbw could be read. */
  private readonly onForeground: ((e: LibraryEntry) => void) | undefined;
  /** True while a Clay config round-trip is running — all gears disabled
   * (prevents a second Setup overwriting pypkjs' pending config_callback). */
  private clayInFlight = false;
  /** True while a reinstall is running — all Reinstall buttons disabled. */
  private reinstallInFlight = false;
  /** Monotonic token for refresh(): concurrent refreshes (the apps-changed event
   * fires on boot/relaunch/force-close/clear, plus direct drop/pick calls) race,
   * and whichever IPC pair resolves last would paint — letting pre-clear "On watch"
   * marks reappear after a clear. Only the newest refresh paints. */
  private refreshSeq = 0;

  private entries: LibraryEntry[] = [];
  private loaded: ReadonlySet<string> = new Set();
  private filter: LibFilter;
  private running: string | null = null;
  /** Set when `running` changed; the next paint (with fresh entries) reports it. */
  private foregroundPending = false;
  private reinstallingPath: string | null = null;
  private reinstalledPath: string | null = null;
  private reinstalledTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly removing = new Set<string>();

  constructor(
    getPlatformId: () => string,
    onClear?: (platformId: string) => Promise<void>,
    isLive?: () => boolean,
    onForeground?: (e: LibraryEntry) => void,
  ) {
    this.getPlatformId = getPlatformId;
    this.onClear = onClear;
    this.isLive = isLive;
    this.onForeground = onForeground;
    this.filter = loadFilter(window.localStorage);

    this.el = document.createElement("div");
    this.el.className = "lib-panel";

    // Header row: filter, loaded count, Clear button
    this.header = document.createElement("div");
    this.header.className = "lib-header";

    this.filterSeg = segmented<LibFilter>({
      label: "Show",
      options: [
        { value: "all", label: "All" },
        { value: "face", label: "Watchfaces" },
        { value: "app", label: "Apps" },
      ],
      value: this.filter,
      onChange: (v) => {
        this.filter = v;
        try { window.localStorage.setItem(FILTER_KEY, v); } catch { /* storage unavailable */ }
        this.paint();
      },
    });
    this.filterSeg.el.classList.add("lib-filter");

    this.loadedCount = document.createElement("span");
    this.loadedCount.className = "lib-loaded-count";
    this.loadedCount.textContent = "";

    this.clearBtn = document.createElement("button");
    this.clearBtn.className = "lib-clear-btn";
    this.clearBtn.type = "button";
    this.clearBtn.textContent = "Clear emulator";
    this.clearBtn.title = "Wipe all user apps from the running emulator (library is preserved)";
    this.clearBtn.disabled = false; // available at all times; handleClear guards double-clicks

    this.clearBtn.addEventListener("click", () => void this.handleClear());

    this.header.appendChild(this.filterSeg.el);
    this.header.appendChild(this.loadedCount);
    this.header.appendChild(this.clearBtn);

    this.dropZone = document.createElement("div");
    this.dropZone.className = "lib-drop-zone";

    const dropIcon = document.createElement("span");
    dropIcon.className = "lib-drop-icon";
    dropIcon.setAttribute("aria-hidden", "true");
    dropIcon.appendChild(icon("down", { size: 16 }));

    const dropLabel = document.createElement("span");
    dropLabel.className = "lib-drop-label";
    dropLabel.textContent = "Drop .pbw files here to install";

    this.errorMsg = document.createElement("span");
    this.errorMsg.className = "lib-error";

    // "Select file" button — opens a native picker as an alternative to drag-drop.
    this.pickBtn = document.createElement("button");
    this.pickBtn.className = "lib-pick-btn";
    this.pickBtn.type = "button";
    this.pickBtn.textContent = "Select file…";
    this.pickBtn.title = "Choose one or more .pbw files to install";
    this.pickBtn.addEventListener("click", () => void this.handlePick());

    this.dropZone.appendChild(dropIcon);
    this.dropZone.appendChild(dropLabel);
    this.dropZone.appendChild(this.pickBtn);
    this.dropZone.appendChild(this.errorMsg);

    this.groupsEl = document.createElement("div");
    this.groupsEl.className = "lib-groups";

    this.el.appendChild(this.header);
    this.el.appendChild(this.dropZone);
    this.el.appendChild(this.groupsEl);

    this.dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      this.dropZone.classList.add("over");
    });

    this.dropZone.addEventListener("dragleave", () => {
      this.dropZone.classList.remove("over");
    });

    this.dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      this.dropZone.classList.remove("over");
      void this.handleDrop(e);
    });

    // Refresh when the emulator's loaded-app set changes outside this panel —
    // e.g. after a boot/relaunch reinstalls the library (libInstallAll) or a
    // Clear wipes it. EmulatorView dispatches this once those complete, keeping
    // the count and the Running / On watch marks in sync.
    window.addEventListener("pebble-studio:apps-changed", () => void this.refresh({ appsChanged: true }));
  }

  /** The library path Studio considers in the foreground, or null. */
  get runningPath(): string | null {
    return this.running;
  }

  private setRunning(p: string | null): void {
    if (p === this.running) return;
    this.running = p;
    this.foregroundPending = true;
  }

  private async handleDrop(e: DragEvent): Promise<void> {
    this.errorMsg.textContent = "";
    const files = Array.from(e.dataTransfer?.files ?? []);
    for (const file of files) {
      await this.installPath(window.studio.pathForFile(file));
    }
    await this.refresh();
  }

  /** Public entry point for the File → Install PBW… menu item. */
  async pickAndInstall(): Promise<void> { await this.handlePick(); }

  /** Public entry point for the File → Clear Emulator menu item. */
  async clearEmulator(): Promise<void> { await this.handleClear(); }

  /** Open the native file picker and install whatever the user selects. */
  private async handlePick(): Promise<void> {
    this.errorMsg.textContent = "";
    const paths = await window.studio.pickPbw();
    if (paths.length === 0) return; // cancelled — no-op, no error shown
    for (const filePath of paths) {
      await this.installPath(filePath);
    }
    await this.refresh();
  }

  /**
   * Shared install routine for drag-drop, the file picker and reinstall (DRY).
   * Validates the extension, then runs the libAdd + install pair. On failure
   * surfaces the real reason (first line of the driver's error message), which
   * already includes the underlying stderr. Returns true only when the app was
   * installed on the live watch (it then becomes Running).
   */
  private async installPath(filePath: string): Promise<boolean> {
    const name = basename(filePath);
    // Reset the benign "info" styling up front so a rejection (or install error)
    // never renders in the leftover info color from a prior "Added X…" message.
    this.errorMsg.classList.remove("lib-error--info");
    if (!filePath.endsWith(".pbw")) {
      this.errorMsg.textContent = `Not a .pbw file: ${name}`;
      return false;
    }
    try {
      await window.studio.libAdd(filePath);
      // No running emulator → just add to the library; it installs on the next
      // Launch (libInstallAll). Installing against a dead emulator errors or
      // spawns a stray non-VNC qemu. Same code path for drag-drop AND file-pick.
      if (!this.live()) {
        this.errorMsg.classList.add("lib-error--info");
        this.errorMsg.textContent = `Added ${name} — it will install when the watch launches`;
        return false;
      }
      this.errorMsg.classList.remove("lib-error--info");
      await window.studio.install(filePath);
      this.setRunning(filePath);
      return true;
    } catch (err) {
      console.error("[lib] install failed", filePath, err);
      this.errorMsg.classList.remove("lib-error--info");
      const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0].trim();
      this.errorMsg.textContent = reason
        ? `Install failed: ${name} — ${reason}`
        : `Install failed: ${name}`;
      return false;
    }
  }

  /** Reinstall handler: one reinstall at a time (all Reinstall buttons disabled meanwhile). */
  private async handleReinstall(pbwPath: string, btn: HTMLButtonElement): Promise<void> {
    if (this.reinstallInFlight) return; // double-click guard
    this.reinstallInFlight = true;
    this.reinstallingPath = pbwPath;
    this.setReinstallDisabled(true);
    btn.replaceChildren(spinner());
    btn.setAttribute("aria-busy", "true");
    this.errorMsg.textContent = "";
    let ok = false;
    try {
      ok = await this.installPath(pbwPath);
    } finally {
      this.reinstallInFlight = false;
      this.reinstallingPath = null;
      btn.replaceChildren(icon("reinstall", { size: 16 }));
      btn.removeAttribute("aria-busy");
      this.setReinstallDisabled(false);
    }
    if (ok) {
      if (this.reinstalledTimer !== undefined) clearTimeout(this.reinstalledTimer);
      this.reinstalledPath = pbwPath;
      this.reinstalledTimer = setTimeout(() => {
        this.reinstalledTimer = undefined;
        this.reinstalledPath = null;
        this.paint();
      }, REINSTALLED_MS);
    }
    await this.refresh();
  }

  private setReinstallDisabled(disabled: boolean): void {
    for (const btn of this.groupsEl.querySelectorAll<HTMLButtonElement>(".lib-reinstall")) {
      btn.disabled = disabled;
    }
  }

  private async handleClear(): Promise<void> {
    this.clearBtn.disabled = true;
    this.errorMsg.textContent = "";
    this.setRunning(null);
    const platformId = this.getPlatformId();
    try {
      await window.studio.loadedClear(platformId);
      // Notify EmulatorView to reconnect VNC (main process already rebooted the emu).
      if (this.onClear) await this.onClear(platformId);
    } catch (err) {
      console.error("[lib] clear failed", err);
      this.errorMsg.textContent = "Clear failed — see console";
    }
    await this.refresh();
  }

  /** Remove: fold the row away, drop it from the library, then offer Undo. */
  private async handleRemove(e: LibraryEntry, row: HTMLElement): Promise<void> {
    if (this.removing.has(e.path)) return;
    this.removing.add(e.path);
    const name = displayName(e);
    const oldIndex = this.entries.findIndex((x) => x.path === e.path);
    try {
      await collapse(row);
      await window.studio.libRemove(e.path);
    } catch (err) {
      console.error("[lib] remove failed", e.path, err);
      this.errorMsg.classList.remove("lib-error--info");
      this.errorMsg.textContent = `Couldn't remove ${name}`;
      this.removing.delete(e.path);
      await this.refresh();
      return;
    }
    this.removing.delete(e.path);
    // A removed file can't be the foreground app; Undo restores Running via its install.
    if (this.running === e.path) this.setRunning(null);
    // The remove has happened: offer Undo whatever the repaint below does.
    showToast({
      message: `Removed ${name}`,
      action: { label: "Undo", run: () => void this.undoRemove(e.path, oldIndex) },
    });
    try {
      await this.refresh();
    } catch (err) {
      console.error("[lib] refresh after remove failed", err);
    }
  }

  /** Undo a Remove: re-add at the old library index, flash the row, and install
   * it again when the watch is live (the same as adding the file). */
  private async undoRemove(path: string, oldIndex: number): Promise<void> {
    this.errorMsg.classList.remove("lib-error--info");
    this.errorMsg.textContent = "";
    try {
      await window.studio.libAdd(path);
      await window.studio.libMove(path, oldIndex);
    } catch (err) {
      console.error("[lib] undo remove failed", path, err);
      const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0].trim();
      this.errorMsg.textContent = reason
        ? `Couldn't restore ${basename(path)} — ${reason}`
        : `Couldn't restore ${basename(path)}`;
      await this.refresh();
      return;
    }
    await this.refresh();
    this.flash(path);
    if (!this.live()) return;
    try {
      await window.studio.install(path);
      this.setRunning(path);
    } catch (err) {
      console.error("[lib] reinstall after undo failed", path, err);
      const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0].trim();
      this.errorMsg.textContent = reason
        ? `Install failed: ${basename(path)} — ${reason}`
        : `Install failed: ${basename(path)}`;
    }
    await this.refresh();
  }

  /** 700 ms accent fade on a row (skipped under reduced motion). */
  private flash(path: string): void {
    const row = this.rowFor(path);
    if (!row || reducedMotion() || typeof row.animate !== "function") return;
    const from = getComputedStyle(this.el).getPropertyValue("--accent-soft").trim() || "rgba(0,170,255,0.14)";
    const to = getComputedStyle(row).backgroundColor;
    row.animate([{ backgroundColor: from }, { backgroundColor: to }], { duration: FLASH_MS, easing: EASE });
  }

  private rowFor(path: string): HTMLElement | null {
    for (const r of this.groupsEl.querySelectorAll<HTMLElement>(".lib-item")) {
      if (r.dataset.path === path) return r;
    }
    return null;
  }

  /** Same liveness signal the install path uses (absent injection = live). */
  private live(): boolean {
    return this.isLive ? this.isLive() : true;
  }

  /** Re-apply the disabled state to every gear without a full refresh —
   * used to lock the gears while a config round-trip is in flight. */
  private updateGearButtons(): void {
    const disabled = this.clayInFlight || !this.live();
    for (const btn of this.groupsEl.querySelectorAll<HTMLButtonElement>(".lib-gear")) {
      btn.disabled = disabled;
    }
    // Clear stays available at all times (see refresh()); never gate it on liveness.
  }

  /**
   * Clay config round-trip: ask pypkjs for the foreground app's config URL,
   * open it in a window (main process), send the result back. A cancelled
   * window resolves with "" and still sends the cancel frame — not an error.
   */
  private async handleClayConfig(pbwPath: string): Promise<void> {
    if (this.clayInFlight) return; // double-click guard
    this.clayInFlight = true;
    this.updateGearButtons();
    this.errorMsg.classList.remove("lib-error--info");
    this.errorMsg.textContent = "";
    try {
      const port = await window.studio.clayPhonesimPort();
      if (port == null) throw new Error("emulator not running");
      // Resilient against the first-boot bridge-readiness race: a fresh boot can
      // report "Live" before pypkjs/the app's JS is ready to answer Setup, which
      // otherwise surfaced a misleading "No config page". Retries a few times.
      const url = await fetchConfigUrlResilient(port);
      // RAW still-percent-encoded fragment ("" = cancelled) — passed back
      // undecoded; the app's JS decodes it itself.
      const rawFragment = await window.studio.clayOpenWindow(url);
      await sendConfigResult(port, rawFragment);
    } catch (err) {
      console.error("[lib] clay config failed", pbwPath, err);
      this.errorMsg.classList.remove("lib-error--info");
      if (err instanceof BridgeUnreachableError) {
        this.errorMsg.textContent = "Couldn't reach the watch — try Relaunch.";
      } else if (err instanceof NoConfigPageError) {
        this.errorMsg.textContent =
          "No config page (app may not support Clay — make sure it's running)";
      } else {
        const reason = (err instanceof Error ? err.message : String(err)).split("\n")[0].trim();
        this.errorMsg.textContent = reason || "App config failed";
      }
    } finally {
      this.clayInFlight = false;
      this.updateGearButtons();
    }
  }

  async refresh(opts: { appsChanged?: boolean } = {}): Promise<void> {
    const seq = ++this.refreshSeq;
    const [libEntries, loadedPaths] = await Promise.all([
      window.studio.libList(),
      window.studio.loadedList(),
    ]);
    // A newer refresh started while our IPC was in flight — let it own the paint
    // so a stale (pre-clear) snapshot can't clobber the current one.
    if (seq !== this.refreshSeq) return;
    this.entries = libEntries;
    this.loaded = new Set(loadedPaths);

    if (opts.appsChanged) {
      if (!this.live()) {
        this.setRunning(null);
      } else if (this.running === null) {
        const onWatch = libEntries.filter((e) => this.loaded.has(e.path));
        this.setRunning(onWatch.length > 0 ? onWatch[onWatch.length - 1].path : null);
      }
    }

    // Count ONLY apps that are both in the library AND loaded, so the count can
    // never claim more than the visible list shows.
    const count = libEntries.filter((e) => this.loaded.has(e.path)).length;
    this.loadedCount.textContent = count > 0 ? `${count} on watch` : "";
    // Clear wipes the whole running emulator (not just tracked apps). Keep it
    // available at ALL times; handleClear disables it only for the duration of
    // the wipe to guard against a double-click.
    this.clearBtn.disabled = false;

    this.paint();

    if (this.foregroundPending) {
      this.foregroundPending = false;
      const fg = this.running ? libEntries.find((e) => e.path === this.running) : undefined;
      if (fg?.info && this.onForeground) this.onForeground(fg);
    }
  }

  /** Rebuild the groups from the last snapshot (no IPC). */
  private paint(): void {
    const { faces, apps } = groupEntries(this.entries, this.filter);
    const groups: HTMLElement[] = [];
    if (faces.length > 0) groups.push(this.buildGroup("face", "Watchfaces", faces));
    if (apps.length > 0) groups.push(this.buildGroup("app", "Apps", apps));
    this.groupsEl.replaceChildren(...groups);
  }

  private buildGroup(kind: "face" | "app", title: string, entries: LibraryEntry[]): HTMLElement {
    const section = document.createElement("section");
    section.className = "lib-group";
    section.dataset.kind = kind;

    const head = document.createElement("h3");
    head.className = "lib-group__head";
    const count = document.createElement("span");
    count.className = "lib-group__count";
    count.textContent = String(entries.length);
    head.append(`${title} `, count);

    const list = document.createElement("ul");
    list.className = "lib-list";
    for (const e of entries) list.appendChild(this.buildRow(e));

    section.append(head, list);
    return section;
  }

  private buildRow(e: LibraryEntry): HTMLLIElement {
    const name = displayName(e);
    const live = this.live();

    const li = document.createElement("li");
    li.className = "lib-item";
    li.dataset.path = e.path;

    li.appendChild(buildThumb(e));

    const body = document.createElement("div");
    body.className = "lib-body";
    const nameEl = document.createElement("span");
    nameEl.className = "lib-name";
    nameEl.textContent = name;
    const metaEl = document.createElement("div");
    metaEl.className = "lib-meta";
    if (this.reinstalledPath === e.path) {
      metaEl.classList.add("lib-meta--done");
      const done = document.createElement("span");
      done.className = "lib-meta__item";
      done.textContent = "Reinstalled";
      metaEl.append(icon("check", { size: 14 }), done);
    } else {
      const items = rowMeta(e, {
        live,
        runningPath: this.running,
        loaded: this.loaded,
        platform: this.getPlatformId() as PlatformId,
      });
      for (const m of items) {
        const s = document.createElement("span");
        s.className = m.tone === "warn" ? "lib-meta__item lib-meta__item--warn" : "lib-meta__item";
        s.textContent = m.text;
        metaEl.appendChild(s);
      }
    }
    body.append(nameEl, metaEl);
    li.appendChild(body);

    const actions = document.createElement("div");
    actions.className = "lib-actions";
    const reveal = document.createElement("div");
    reveal.className = "lib-actions__reveal";

    // Per-app config (Clay). The bridge configures whichever app is in the
    // foreground on the watch, so the gear only shows while live.
    if (showsGear(e, live)) {
      const gearBtn = iconButton({
        icon: "gear",
        label: `Settings for ${name}`,
        onClick: () => void this.handleClayConfig(e.path),
      });
      gearBtn.classList.add("lib-gear");
      gearBtn.disabled = this.clayInFlight;
      reveal.appendChild(gearBtn);
    }

    // Reinstall (#17): re-install from the stored path so a fresh build is
    // picked up. It stays enabled while not live — installPath then queues it
    // for the next Launch, same as a drop.
    const reinstallBtn = iconButton({ icon: "reinstall", label: `Reinstall ${name} from disk` });
    reinstallBtn.classList.add("lib-reinstall");
    reinstallBtn.disabled = this.reinstallInFlight;
    if (this.reinstallingPath === e.path) {
      reinstallBtn.replaceChildren(spinner());
      reinstallBtn.setAttribute("aria-busy", "true");
    }
    reinstallBtn.addEventListener("click", () => void this.handleReinstall(e.path, reinstallBtn));
    reveal.appendChild(reinstallBtn);

    const removeBtn = iconButton({
      icon: "trash",
      label: `Remove ${name}`,
      tone: "danger",
      onClick: () => void this.handleRemove(e, li),
    });
    removeBtn.classList.add("lib-remove");

    actions.append(reveal, removeBtn);
    li.appendChild(actions);
    return li;
  }
}

function spinner(): HTMLElement {
  const s = document.createElement("span");
  s.className = "ui-btn__spinner";
  s.setAttribute("aria-hidden", "true");
  return s;
}

/** 40 px tile: the saved thumbnail, else the app icon on the dark tile, else a glyph. */
function buildThumb(e: LibraryEntry): HTMLElement {
  const tile = document.createElement("div");
  tile.className = "lib-thumb";
  if (isRoundOnly(e)) tile.classList.add("lib-thumb--round");
  const src = e.thumb ?? e.info?.icon;
  if (src) {
    if (!e.thumb) tile.classList.add("lib-thumb--icon");
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    img.draggable = false;
    tile.appendChild(img);
  } else {
    tile.classList.add("lib-thumb--glyph");
    tile.appendChild(glyph(e.info?.kind === "face" ? "face" : "app"));
  }
  return tile;
}

/** Fold a row's height to 0 over 280 ms (instant under reduced motion). */
async function collapse(row: HTMLElement): Promise<void> {
  if (reducedMotion() || typeof row.animate !== "function") return;
  const h = row.offsetHeight;
  row.style.overflow = "hidden";
  const anim = row.animate(
    [
      { height: `${h}px`, opacity: 1 },
      { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px" },
    ],
    { duration: COLLAPSE_MS, easing: EASE, fill: "forwards" },
  );
  await anim.finished.catch(() => undefined);
}
