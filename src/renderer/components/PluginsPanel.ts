// Plugins tab. "Installed" lists the emulator's phone-side plugins in three groups
// (yours, bundled with an app, built in) with a drop zone to add one; "Phone data"
// is an empty mount point that the phone-data view fills in.
import { PHONE_PAUSED, type PluginRow, type PluginListResult, type PluginInstallResult, type PhoneLinkStatus } from "../../shared/phone.js";
import { segmented } from "../ui/segmented.js";
import { holdButton } from "../ui/holdButton.js";
import { iconButton } from "../ui/iconButton.js";
import { icon } from "../ui/icons.js";
import { showToast } from "../ui/toast.js";
import { ipcMessage } from "./libraryModel.js";
import { createPhoneDataView, type PhoneDataApi, type PhoneDataView } from "./PhoneDataView.js";

/** The slice of the preload bridge this panel uses. */
export interface PluginsApi extends PhoneDataApi {
  pluginsList(): Promise<PluginListResult>;
  pluginsInstall(path: string): Promise<PluginInstallResult>;
  pluginsRemove(uuid: string): Promise<void>;
  pluginsOpenSettings(uuid: string): Promise<void>;
  pickPbw(): Promise<string[]>;
  pathForFile(file: File): string;
}

export interface PluginsPanel {
  el: HTMLElement;
  /** Where the Phone data view mounts (created on first show). */
  phoneDataEl: HTMLElement;
  refresh(): Promise<void>;
  showPhoneData(): void;
  dispose(): void;
}

const GROUPS: { kind: PluginRow["kind"]; title: string }[] = [
  { kind: "plugin", title: "Your plugins" },
  { kind: "app", title: "Come with your apps" },
  { kind: "builtin", title: "Built in" },
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function createPluginsPanel(
  api: PluginsApi,
  opts: { openLog: (uuid: string, name: string) => void; showEmulatorTab?: () => void },
): PluginsPanel {
  const root = el("div", "plug-panel");

  const installed = el("div", "plug-installed");
  const phoneDataEl = el("div", "plug-phone");
  phoneDataEl.hidden = true;

  let view: "installed" | "phone" = "installed";
  const setView = (v: "installed" | "phone"): void => {
    view = v;
    installed.hidden = v !== "installed";
    phoneDataEl.hidden = v !== "phone";
    seg.set(v === "installed" ? "installed" : "phone");
    if (v === "phone") {
      if (phoneView) void phoneView.refresh();
      else {
        phoneView = createPhoneDataView(api, { showEmulatorTab: opts.showEmulatorTab });
        phoneDataEl.append(phoneView.el);
      }
    }
  };
  let phoneView: PhoneDataView | null = null;
  // refresh() re-reads the phone view only when the fixtures changed since the last refresh.
  let seenRev: number | undefined;
  let refreshedRev: number | undefined;
  const unsubFixtures = api.onFixturesChanged((s) => { seenRev = s.rev; });
  const seg = segmented<"installed" | "phone">({
    label: "Plugins view",
    options: [{ value: "installed", label: "Installed" }, { value: "phone", label: "Phone data" }],
    value: "installed",
    onChange: (v) => setView(v),
  });

  // Drop zone.
  const zone = el("div", "plug-drop");
  const dropIcon = el("span", "plug-drop__icon");
  dropIcon.setAttribute("aria-hidden", "true");
  dropIcon.append(icon("down", { size: 16 }));
  const pick = el("button", "ui-btn plug-pick", "Choose .pbw");
  pick.type = "button";
  const dropLabel = el("span", "plug-drop__label", "Drop a .pbw with a plugin");
  zone.append(dropIcon, dropLabel, pick);
  const groupsEl = el("div", "plug-groups");
  installed.append(zone, groupsEl);
  root.append(seg.el, installed, phoneDataEl);

  // One batch at a time (a drop during an install waits its turn), with the zone
  // saying which file is going in.
  let installQueue: Promise<void> = Promise.resolve();
  const install = (paths: string[]): Promise<void> => {
    installQueue = installQueue.then(() => installBatch(paths));
    return installQueue;
  };
  const installBatch = async (paths: string[]): Promise<void> => {
    const idle = dropLabel.textContent;
    pick.disabled = true;
    zone.classList.add("busy");
    try {
      await installEach(paths);
    } finally {
      dropLabel.textContent = idle;
      pick.disabled = false;
      zone.classList.remove("busy");
    }
  };
  const installEach = async (paths: string[]): Promise<void> => {
    let any = false;
    for (const [i, p] of paths.entries()) {
      dropLabel.textContent = `Installing ${i + 1} of ${paths.length}…`;
      let r: PluginInstallResult;
      try { r = await api.pluginsInstall(p); } catch (err) { r = { ok: false, error: err instanceof Error ? err.message : String(err) }; }
      if (r.ok) { any = true; showToast({ message: r.name ? `Installed ${r.name}` : "Installed" }); }
      else showToast({ message: r.error || "Couldn't install that file" });
    }
    if (any) await refresh();
  };

  pick.addEventListener("click", () => {
    api.pickPbw()
      .then((paths) => (paths.length > 0 ? install(paths) : undefined))
      .catch((err: unknown) => { showToast({ message: ipcMessage(err) || "Couldn't open the file picker." }); });
  });

  // Files dragged anywhere over the inspector light the zone; dropping installs.
  const region = (e: Event): HTMLElement | null => {
    if (!root.isConnected || view !== "installed") return null;
    const r = root.closest<HTMLElement>(".inspector") ?? root;
    return e.target instanceof Node && r.contains(e.target) ? r : null;
  };
  const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onDrag = (e: DragEvent): void => {
    if (!region(e) || !hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    zone.classList.add("over");
  };
  document.addEventListener("dragenter", onDrag);
  document.addEventListener("dragover", onDrag);
  document.addEventListener("dragleave", (e) => {
    const r = region(e);
    if (!r) return;
    const to = e.relatedTarget;
    if (!(to instanceof Node) || !r.contains(to)) zone.classList.remove("over");
  });
  document.addEventListener("drop", (e) => {
    if (!region(e) || !hasFiles(e)) return;
    e.preventDefault();
    zone.classList.remove("over");
    const files = Array.from(e.dataTransfer?.files ?? []);
    void install(files.map((f) => api.pathForFile(f)));
  });

  // Real phone connected (v3.5.0): plugin settings pages are paused.
  let phonePaused = false;
  const paintGear = (b: HTMLButtonElement): void => {
    b.disabled = phonePaused;
    if (phonePaused) b.title = PHONE_PAUSED; else b.removeAttribute("title");
  };
  const onPhone = (st: PhoneLinkStatus | null | undefined): void => {
    if (!st) return;
    phonePaused = st.state === "connected";
    for (const b of root.querySelectorAll<HTMLButtonElement>(".plug-settings")) paintGear(b);
  };
  const unsubPhone = api.onPhoneStatus?.(onPhone);
  void api.phoneStatus?.().then(onPhone).catch(() => {});

  const buildRow = (r: PluginRow): HTMLElement => {
    const li = el("li", "plug-item");
    li.dataset.uuid = r.uuid;

    const tile = el("div", "plug-tile", r.name.trim().charAt(0).toUpperCase());
    tile.setAttribute("aria-hidden", "true");

    const body = el("div", "plug-body");
    body.append(el("div", "plug-name", r.name));
    if (r.kind === "app" && r.bundledWith) body.append(el("div", "plug-sub", `Comes with ${r.bundledWith}`));
    if (r.sources.length > 0) {
      const chips = el("div", "plug-chips");
      for (const s of r.sources) chips.append(el("span", "plug-chip", s));
      body.append(chips);
    }
    const meta = [plural(r.actions.length, "action", "actions"), ...(r.permissions.length ? [r.permissions.join(", ")] : [])];
    body.append(el("div", "plug-sub", meta.join(", ")));
    if (r.kind === "app") body.append(el("div", "plug-hint", "Remove the app in Apps to remove its plugin"));

    const actions = el("div", "plug-actions");
    if (r.configurable) {
      const gear = iconButton({
        icon: "gear", label: `Settings for ${r.name}`,
        onClick: () => {
          api.pluginsOpenSettings(r.uuid).catch((err: unknown) => {
            showToast({ message: ipcMessage(err) || "Couldn't open the settings page." });
          });
        },
      });
      gear.classList.add("plug-settings");
      paintGear(gear);
      actions.append(gear);
    }
    const log = el("button", "ui-btn ui-btn--quiet plug-log", "Open log");
    log.type = "button";
    log.addEventListener("click", () => opts.openLog(r.uuid, r.name));
    actions.append(log);
    if (r.inLibrary) {
      const hold = holdButton({
        label: "Hold to remove", doneLabel: "Removed",
        onComplete: async () => { await api.pluginsRemove(r.uuid); await refresh(); },
      });
      hold.el.classList.add("plug-remove");
      hold.el.setAttribute("aria-label", `Hold to remove ${r.name}`);
      actions.append(hold.el);
    }

    li.append(tile, body, actions);
    return li;
  };

  const paint = (res: PluginListResult): void => {
    if (!res.running) {
      groupsEl.replaceChildren(el("p", "plug-empty", "Start the emulator to see its plugins."));
      return;
    }
    const sections: HTMLElement[] = [];
    if (res.rows.length === 0) sections.push(el("p", "plug-empty", "No plugins yet. Drop a .pbw with a plugin to add one."));
    for (const g of GROUPS) {
      const rows = res.rows.filter((r) => r.kind === g.kind);
      if (rows.length === 0) continue;
      const section = el("section", "plug-group");
      section.dataset.kind = g.kind;
      const head = el("h3", "plug-group__head");
      head.append(`${g.title} `, el("span", "plug-group__count", String(rows.length)));
      const list = el("ul", "plug-list");
      for (const r of rows) list.append(buildRow(r));
      section.append(head, list);
      sections.push(section);
    }
    if (res.error) sections.unshift(el("p", "plug-error", res.error));
    groupsEl.replaceChildren(...sections);
  };

  async function refresh(): Promise<void> {
    try {
      paint(await api.pluginsList());
      if (phoneView && seenRev !== refreshedRev) void phoneView.refresh();
      refreshedRev = seenRev;
    } catch (err) {
      groupsEl.replaceChildren(el("p", "plug-error", err instanceof Error ? err.message : "Couldn't load plugins"));
    }
  }

  // Dispose the phone view (and its listeners) when the panel is torn down.
  const tearDown = (): void => { phoneView?.dispose(); phoneView = null; unsubPhone?.(); unsubFixtures(); };
  return { el: root, phoneDataEl, refresh, showPhoneData: () => setView("phone"), dispose: tearDown };
}
