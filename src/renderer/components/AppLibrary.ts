import {
  fetchConfigUrlResilient,
  sendConfigResult,
  NoConfigPageError,
  BridgeUnreachableError,
} from "../clayClient.js";
import type { LibraryEntry, PlatformId } from "../../shared/types.js";
import { PHONE_PAUSED, type PhoneLinkStatus } from "../../shared/phone.js";
import { icon } from "../ui/icons.js";
import { segmented, type Segmented } from "../ui/segmented.js";
import { showToast } from "../ui/toast.js";
import { reducedMotion } from "../ui/motion.js";
import { holdButton } from "../ui/holdButton.js";
import { storedThemeChoice } from "../theme.js";
import {
  FILTER_KEY,
  basename,
  displayName,
  firstLine,
  ipcMessage,
  groupEntries,
  groupOf,
  libraryIndexForGroupMove,
  loadFilter,
  type LibFilter,
} from "./libraryModel.js";
import { EASE, buildRow, collapse, spinner } from "./libraryRow.js";
import { beginRowDrag } from "./libraryDrag.js";

const FLASH_MS = 700;
const FLIP_MS = 220;
const REINSTALLED_MS = 1800;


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
 * Reorder: a row's grip handle drags it within its group (libraryDrag.ts), or moves it
 * one place with Alt+Up / Alt+Down. Either way the group position maps to a library
 * index (libraryIndexForGroupMove), so rows of the other group never move.
 *
 * Every row is `li.lib-item[data-path]`, inside one `section.lib-group[data-kind]` per
 * group, each with its own `ul.lib-list`. "Clear emulator" is a hold button in the footer.
 */
export class AppLibrary {
  readonly el: HTMLElement;
  private readonly dropZone: HTMLElement;
  private readonly pickBtn: HTMLButtonElement;
  private readonly groupsEl: HTMLElement;
  private readonly errorMsg: HTMLElement;
  private readonly header: HTMLElement;
  private readonly loadedCount: HTMLElement;
  private readonly footer: HTMLElement;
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
  /** True while a real phone is connected (v3.5.0): Studio's built-in phone is
   * paused, so every gear (Clay / plugin config page) is disabled. */
  private phonePaused = false;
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
  /** True while a row is being dragged: paints wait so the dragged row stays put. */
  private dragging = false;
  private paintPending = false;
  /** True while a lib:move is in flight (one reorder at a time). */
  private moveInFlight = false;
  /** True while a Clear is running (hold button or File menu). */
  private clearing = false;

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

    const onPhone = (st: PhoneLinkStatus | null | undefined): void => {
      if (!st) return;
      this.phonePaused = st.state === "connected";
      this.updateGearButtons();
    };
    window.studio.onPhoneStatus?.(onPhone);
    void window.studio.phoneStatus?.().then(onPhone).catch(() => {});

    this.el = document.createElement("div");
    this.el.className = "lib-panel";

    // Header row: filter and the on-watch count (Clear lives in the footer)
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

    this.header.appendChild(this.filterSeg.el);
    this.header.appendChild(this.loadedCount);

    // Footer: Clear emulator, set apart at the right. Wiping the watch is not
    // undoable, so it takes a 2 s hold; the library itself is kept.
    this.footer = document.createElement("div");
    this.footer.className = "lib-footer";
    const hold = holdButton({
      label: "Hold to clear watch",
      doneLabel: "Watch cleared",
      onComplete: async () => {
        if (!(await this.handleClear())) throw new Error("clear failed");
      },
    });
    const kept = document.createElement("span");
    kept.className = "lib-footer__note";
    kept.textContent = "Your library is kept";
    this.footer.append(hold.el, kept);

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
    this.el.appendChild(this.footer);

    // Files dragged anywhere over the inspector (or this panel, when it isn't in one)
    // light the zone, and dropping there installs. Listened for on the document so the
    // whole inspector is a target; a panel that isn't mounted ignores them.
    document.addEventListener("dragenter", (e) => this.onFileDrag(e));
    document.addEventListener("dragover", (e) => this.onFileDrag(e));
    document.addEventListener("dragleave", (e) => {
      const region = this.dropRegion(e);
      if (!region) return;
      const to = e.relatedTarget;
      if (!(to instanceof Node) || !region.contains(to)) this.dropZone.classList.remove("over");
    });
    document.addEventListener("drop", (e) => {
      if (!this.dropRegion(e) || !hasFiles(e)) return;
      e.preventDefault();
      this.dropZone.classList.remove("over");
      void this.handleDrop(e);
    });

    // Refresh when the emulator's loaded-app set changes outside this panel —
    // e.g. after a boot/relaunch reinstalls the library (libInstallAll) or a
    // Clear wipes it. EmulatorView dispatches this once those complete, keeping
    // the count and the Running / On watch marks in sync.
    window.addEventListener("pebble-studio:apps-changed", () => void this.refresh({ appsChanged: true }));
    // Library apps that failed to install at boot (EmulatorView, after libInstallAll).
    window.addEventListener("pebble-studio:lib-install-failed", (ev) => {
      const failed = (ev as CustomEvent<{ path: string; error: string }[]>).detail ?? [];
      if (failed.length === 0) return;
      const entry = this.entries.find((x) => x.path === failed[0].path);
      const name = entry ? displayName(entry) : basename(failed[0].path);
      const more = failed.length - 1;
      this.errorMsg.classList.remove("lib-error--info");
      this.errorMsg.textContent = `Couldn't install ${name}: ${failed[0].error}` +
        (more > 0 ? ` ${more} more app${more === 1 ? "" : "s"} didn't install either.` : "");
    });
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

  /** A successful install on the live watch: it is Running, and the next paint reports
   * it to onForeground even when it already was Running (a reinstall), so a face's
   * thumbnail is recaptured after every install. */
  private markInstalled(p: string): void {
    this.running = p;
    this.foregroundPending = true;
  }

  /** The element file drags count over, when the event is inside it and the panel is mounted. */
  private dropRegion(e: Event): HTMLElement | null {
    if (!this.el.isConnected) return null;
    const region = this.el.closest<HTMLElement>(".inspector") ?? this.el;
    return e.target instanceof Node && region.contains(e.target) ? region : null;
  }

  private onFileDrag(e: DragEvent): void {
    if (!this.dropRegion(e) || !hasFiles(e)) return;
    e.preventDefault(); // allow the drop
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    this.dropZone.classList.add("over");
  }

  private async handleDrop(e: DragEvent): Promise<void> {
    const files = Array.from(e.dataTransfer?.files ?? []);
    await this.addPaths(files.map((f) => window.studio.pathForFile(f)));
  }

  /**
   * Drop and the file picker: run each path through the add / install flow, refresh,
   * flash the rows that are new to the library, and toast the outcome once: "<name>
   * installed" (or queued for the next start when the watch isn't running) for one
   * file, a count for several.
   */
  private async addPaths(paths: string[]): Promise<void> {
    this.errorMsg.textContent = "";
    const known = new Set(this.entries.map((x) => x.path));
    const done: { path: string; installed: boolean }[] = [];
    for (const p of paths) {
      const r = await this.installPath(p, { quiet: true });
      if (r !== "failed") done.push({ path: p, installed: r === "installed" });
    }
    await this.refresh();
    for (const d of done) if (!known.has(d.path)) this.flash(d.path, "on");
    if (done.length === 0) return;
    const installed = done.every((d) => d.installed);
    let message: string;
    if (done.length === 1) {
      const entry = this.entries.find((x) => x.path === done[0].path);
      const name = entry ? displayName(entry) : basename(done[0].path);
      message = installed ? `${name} installed` : `${name} added; it will install when the watch starts`;
    } else {
      message = installed
        ? `${done.length} apps installed`
        : `${done.length} apps added; they will install when the watch starts`;
    }
    showToast({ message });
  }

  /** Public entry point for the File → Install PBW… menu item. */
  async pickAndInstall(): Promise<void> { await this.handlePick(); }

  /** Public entry point for the File → Clear Emulator menu item. */
  async clearEmulator(): Promise<void> { await this.handleClear(); }

  /** Open the native file picker and install whatever the user selects. */
  private async handlePick(): Promise<void> {
    this.errorMsg.textContent = "";
    let paths: string[];
    try {
      paths = await window.studio.pickPbw();
    } catch (err) {
      // Menu callers fire-and-forget this; never let a picker failure go unhandled.
      this.errorMsg.classList.remove("lib-error--info");
      this.errorMsg.textContent = `Couldn't open the file picker: ${ipcMessage(err)}`;
      return;
    }
    if (paths.length === 0) return; // cancelled — no-op, no error shown
    await this.addPaths(paths);
  }

  /**
   * Shared install routine for drag-drop, the file picker and reinstall (DRY).
   * Validates the extension, then runs the libAdd + install pair. On failure
   * surfaces the real reason (first line of the driver's error message), which
   * already includes the underlying stderr. Returns "installed" when the app went onto
   * the live watch (it then becomes Running), "queued" when it was only added. `quiet`
   * skips the inline "Added…" note (the caller toasts instead).
   */
  private async installPath(filePath: string, opts: { quiet?: boolean } = {}): Promise<"installed" | "queued" | "failed"> {
    const name = basename(filePath);
    // Reset the benign "info" styling up front so a rejection (or install error)
    // never renders in the leftover info color from a prior "Added X…" message.
    this.errorMsg.classList.remove("lib-error--info");
    if (!filePath.toLowerCase().endsWith(".pbw")) {
      this.errorMsg.textContent = `Not a .pbw file: ${name}`;
      return "failed";
    }
    try {
      await window.studio.libAdd(filePath);
      // No running emulator → just add to the library; it installs on the next
      // Launch (libInstallAll). Installing against a dead emulator errors or
      // spawns a stray non-VNC qemu. Same code path for drag-drop AND file-pick.
      if (!this.live()) {
        if (!opts.quiet) {
          this.errorMsg.classList.add("lib-error--info");
          this.errorMsg.textContent = `Added ${name} — it will install when the watch starts`;
        }
        return "queued";
      }
      this.errorMsg.classList.remove("lib-error--info");
      await window.studio.install(filePath);
      this.markInstalled(filePath);
      return "installed";
    } catch (err) {
      console.error("[lib] install failed", filePath, err);
      this.errorMsg.classList.remove("lib-error--info");
      const reason = ipcMessage(err);
      this.errorMsg.textContent = reason
        ? `Install failed: ${name} — ${reason}`
        : `Install failed: ${name}`;
      return "failed";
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
      ok = (await this.installPath(pbwPath)) === "installed";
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

  /** Wipe the apps on the watch (not the library). Resolves false when it failed or a
   * clear was already running. */
  private async handleClear(): Promise<boolean> {
    if (this.clearing) return false; // double-trigger guard (hold + File menu)
    this.clearing = true;
    this.errorMsg.textContent = "";
    this.setRunning(null);
    const platformId = this.getPlatformId();
    let ok = false;
    try {
      await window.studio.loadedClear(platformId);
      // Notify EmulatorView to reconnect VNC (main process already rebooted the emu).
      if (this.onClear) await this.onClear(platformId);
      ok = true;
    } catch (err) {
      console.error("[lib] clear failed", err);
      this.errorMsg.textContent = "Clear failed — see console";
    } finally {
      this.clearing = false;
    }
    await this.refresh();
    return ok;
  }

  /** Remove: fold the row away, drop it from the library, then offer Undo. */
  private async handleRemove(e: LibraryEntry, row: HTMLElement): Promise<void> {
    if (this.removing.has(e.path)) return;
    this.removing.add(e.path);
    const name = displayName(e);
    const oldIndex = this.entries.findIndex((x) => x.path === e.path);
    try {
      await collapse(row);
      row.classList.add("lib-item--gone");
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
      const reason = firstLine(err);
      this.errorMsg.textContent = reason
        ? `Couldn't restore ${basename(path)} — ${reason}`
        : `Couldn't restore ${basename(path)}`;
      await this.refresh();
      return;
    }
    await this.refresh();
    this.flash(path, "accent");
    if (!this.live()) return;
    try {
      await window.studio.install(path);
      this.markInstalled(path);
    } catch (err) {
      console.error("[lib] reinstall after undo failed", path, err);
      const reason = ipcMessage(err);
      this.errorMsg.textContent = reason
        ? `Install failed: ${basename(path)} — ${reason}`
        : `Install failed: ${basename(path)}`;
    }
    await this.refresh();
  }

  /** 700 ms fade on a row from a theme token: cerulean (`--accent-soft`) after a move or
   * Undo, aquamarine (`--on`, softened) for a newly added file. Skipped under reduced
   * motion, and when the token isn't set. */
  private flash(path: string, tone: "accent" | "on"): void {
    const row = this.rowFor(path);
    if (!row || reducedMotion() || typeof row.animate !== "function") return;
    const css = getComputedStyle(this.el);
    const token = css.getPropertyValue(tone === "accent" ? "--accent-soft" : "--on").trim();
    if (!token) return;
    const from = tone === "accent" ? token : `color-mix(in srgb, ${token} 18%, transparent)`;
    const to = getComputedStyle(row).backgroundColor;
    row.animate([{ backgroundColor: from }, { backgroundColor: to }], { duration: FLASH_MS, easing: EASE });
  }

  /** Row tops by path, for FLIP. */
  private rowTops(): Map<string, number> {
    const m = new Map<string, number>();
    for (const r of this.groupsEl.querySelectorAll<HTMLElement>(".lib-item")) {
      if (r.dataset.path) m.set(r.dataset.path, r.getBoundingClientRect().top);
    }
    return m;
  }

  /** Slide rows from where they were (`before`) to where they are now: 220 ms FLIP. */
  private flip(before: Map<string, number>): void {
    if (reducedMotion()) return;
    for (const r of this.groupsEl.querySelectorAll<HTMLElement>(".lib-item")) {
      const was = r.dataset.path ? before.get(r.dataset.path) : undefined;
      if (was === undefined || typeof r.animate !== "function") continue;
      const dy = was - r.getBoundingClientRect().top;
      if (dy === 0) continue;
      r.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: FLIP_MS, easing: EASE });
    }
  }

  /** Start a pointer drag from a row's grip; the drop maps to a library index. */
  private startDrag(path: string, row: HTMLLIElement, ev: PointerEvent): void {
    const list = row.parentElement;
    if (this.dragging || this.moveInFlight || this.removing.has(path) || !list) return;
    const domOrder = Array.from(list.querySelectorAll<HTMLElement>(":scope > .lib-item")).map((r) => r.dataset.path ?? "");
    this.dragging = true;
    beginRowDrag({
      row,
      list,
      start: ev,
      onEnd: () => {
        this.dragging = false;
        if (this.paintPending) { this.paintPending = false; this.paint(); }
      },
      onDrop: (gap) => {
        // Resolve the gap against the current entries by its anchor row (the row the
        // dragged one lands before), so a refresh during the drag can't skew it.
        const anchor = gap < domOrder.length ? domOrder[gap] : null;
        const peers = this.groupPaths(path).filter((p) => p !== path);
        const k = anchor === null ? peers.length : peers.indexOf(anchor);
        if (k >= 0) void this.moveWithinGroup(path, k, false);
      },
    });
  }

  /** Alt+Up / Alt+Down from a grip: one place within the group; focus stays on the grip. */
  private keyMove(path: string, delta: -1 | 1): void {
    const cur = this.groupPaths(path).indexOf(path);
    if (cur < 0) return;
    void this.moveWithinGroup(path, cur + delta, true);
  }

  /** The paths of `path`'s group (Watchfaces or Apps), in library order. */
  private groupPaths(path: string): string[] {
    const e = this.entries.find((x) => x.path === path);
    if (!e) return [];
    const kind = groupOf(e);
    return this.entries.filter((x) => groupOf(x) === kind).map((x) => x.path);
  }

  /** Move `path` to `toGroupIndex` within its group and persist it (lib:move). */
  private async moveWithinGroup(path: string, toGroupIndex: number, refocus: boolean): Promise<void> {
    if (this.moveInFlight) return;
    const group = this.groupPaths(path);
    const cur = group.indexOf(path);
    if (cur < 0 || toGroupIndex < 0 || toGroupIndex >= group.length || toGroupIndex === cur) return;
    const index = libraryIndexForGroupMove(this.entries.map((x) => x.path), group, path, toGroupIndex);
    const before = this.rowTops();
    this.moveInFlight = true;
    let next: LibraryEntry[];
    try {
      next = await window.studio.libMove(path, index);
    } catch (err) {
      console.error("[lib] move failed", path, err);
      this.errorMsg.classList.remove("lib-error--info");
      const entry = this.entries.find((x) => x.path === path);
      this.errorMsg.textContent = `Couldn't move ${entry ? displayName(entry) : basename(path)}`;
      return;
    } finally {
      this.moveInFlight = false;
    }
    // lib:move answers with the whole library in its new order. Any refresh still in
    // flight read the old order, so it must not paint over this one.
    this.refreshSeq++;
    this.entries = next;
    this.paint();
    this.flip(before);
    this.flash(path, "accent");
    if (refocus) this.rowFor(path)?.querySelector<HTMLButtonElement>(".lib-grip")?.focus();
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
    const disabled = this.clayInFlight || this.phonePaused || !this.live();
    for (const btn of this.groupsEl.querySelectorAll<HTMLButtonElement>(".lib-gear")) {
      btn.disabled = disabled;
      this.applyPausedTitle(btn);
    }
    // The hold-to-clear button stays available at all times; never gate it on liveness.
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
      const rawFragment = await window.studio.clayOpenWindow(url, storedThemeChoice());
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
        const reason = firstLine(err);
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

    this.paint();

    if (this.foregroundPending) {
      this.foregroundPending = false;
      const fg = this.running ? libEntries.find((e) => e.path === this.running) : undefined;
      if (fg?.info && this.onForeground) this.onForeground(fg);
    }
  }

  /** Rebuild the groups from the last snapshot (no IPC). */
  private paint(): void {
    if (this.dragging) { this.paintPending = true; return; }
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

  private applyPausedTitle(btn: HTMLButtonElement): void {
    if (this.phonePaused) btn.title = PHONE_PAUSED;
    else btn.removeAttribute("title");
  }

  private buildRow(e: LibraryEntry): HTMLLIElement {
    const li = this.buildRowEl(e);
    const gear = li.querySelector<HTMLButtonElement>(".lib-gear");
    if (gear) { gear.disabled ||= this.phonePaused; this.applyPausedTitle(gear); }
    return li;
  }

  private buildRowEl(e: LibraryEntry): HTMLLIElement {
    return buildRow(
      e,
      {
        live: this.live(),
        runningPath: this.running,
        loaded: this.loaded,
        platform: this.getPlatformId() as PlatformId,
        reinstalledPath: this.reinstalledPath,
        reinstallingPath: this.reinstallingPath,
        clayInFlight: this.clayInFlight,
        reinstallInFlight: this.reinstallInFlight,
        removing: this.removing,
      },
      {
        dragStart: (path, row, ev) => this.startDrag(path, row, ev),
        keyMove: (path, delta) => this.keyMove(path, delta),
        settings: (path) => {
          // A plugin-backed app owns a config page of its own; open that instead of the Clay flow.
          const page = this.entries.find((x) => x.path === path)?.info;
          if (page?.configPage) {
            this.errorMsg.classList.remove("lib-error--info");
            this.errorMsg.textContent = "";
            window.studio.clayOpenConfigPage(page.uuid).catch((err: unknown) => {
              console.error("[lib] plugin settings failed", path, err);
              this.errorMsg.classList.remove("lib-error--info");
              this.errorMsg.textContent = ipcMessage(err) || "Couldn't open the settings page.";
            });
          }
          else void this.handleClayConfig(path);
        },
        reinstall: (path, btn) => void this.handleReinstall(path, btn),
        remove: (entry, row) => void this.handleRemove(entry, row),
      },
    );
  }
}

/** True when a drag carries files (not text or an element). */
function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}
