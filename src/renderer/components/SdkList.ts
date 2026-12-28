/**
 * Settings SDK picker: one row per SDK version (newest first) with the actions
 * its state allows (Download / Use / Remove), plus "Install from file".
 * Mounted by SettingsPane; the Full-featured preview/apply flow stays there and
 * is reached through `opts.onToggleFull`.
 */
import type { SdkRow, SdkListResult } from "../../main/backend/sdkCatalog.js";
import type { DownloadProgress } from "../../main/backend/sdkDownload.js";
import { button } from "../ui/button.js";
import { progressButton } from "../ui/progressButton.js";
import { holdButton } from "../ui/holdButton.js";
import { switchControl } from "../ui/switchControl.js";
import { showToast } from "../ui/toast.js";
import { openMenu } from "../ui/menu.js";

type SdkInfo = { version: string; source: "custom" | "bundled"; fullLauncher: boolean };

export interface SdkListApi {
  sdkList(): Promise<SdkListResult>;
  sdkDownload(version: string): Promise<SdkListResult>;
  sdkCancelDownload(): Promise<void>;
  sdkUse(version: string): Promise<SdkInfo>;
  sdkRemove(version: string): Promise<SdkListResult>;
  sdkInstall(mode?: "file" | "folder"): Promise<SdkInfo | null>;
  onSdkDownloadProgress(cb: (p: DownloadProgress) => void): () => void;
}

export interface SdkListOpts {
  /** Relaunch the emulator after an SDK change that tore it down. */
  onRelaunch?: () => void | Promise<void>;
  /** Was the emulator live? When given, relaunch only if so. Defaults to always. */
  isLive?: () => boolean;
  /** Brackets each SDK swap (Use, Install from file): the backend tears the
   * emulator down meanwhile, so the view blocks Launch until onChangeEnd. */
  onChangeBegin?: () => void;
  onChangeEnd?: () => void;
  /** Drives the existing Full-featured preview, apply and revert flow. */
  onToggleFull?: (on: boolean) => void | Promise<void>;
}

const num = (v: string): number[] => v.split(".").map((n) => Number(n) || 0);
function newestFirst(a: SdkRow, b: SdkRow): number {
  const x = num(a.version), y = num(b.version);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function reason(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0].trim() || "see console";
}

export function createSdkList(api: SdkListApi, opts: SdkListOpts = {}): { el: HTMLElement; refresh(): Promise<void>; setNewSdk(version: string | null): void } {
  const el = document.createElement("div");
  el.className = "sdk-list";

  const offlineEl = document.createElement("div");
  offlineEl.className = "sdk-list__offline settings-row-desc type-caption";
  offlineEl.hidden = true;
  const offlineText = document.createElement("span");
  offlineText.textContent = "Couldn't reach the SDK server. Showing downloaded SDKs.";
  const retry = button({ label: "Retry", variant: "quiet", onClick: () => refresh() });
  offlineEl.append(offlineText, retry.el);

  const rowsEl = document.createElement("div");
  rowsEl.className = "sdk-list__rows";

  const footer = document.createElement("div");
  footer.className = "sdk-list__footer";
  const statusEl = document.createElement("span");
  statusEl.className = "settings-row-desc type-caption";
  statusEl.setAttribute("role", "status");
  const installBtn = button({ label: "Install from file", variant: "quiet" });
  installBtn.el.addEventListener("click", () => {
    openMenu({
      anchor: installBtn.el,
      label: "Install from file",
      items: [
        { id: "file", label: "Archive", onSelect: () => void install("file") },
        { id: "folder", label: "Folder", onSelect: () => void install("folder") },
      ],
    });
  });
  // Why Install from file is off during a download. Its own element, so it
  // never overwrites an action's error in the status line.
  const installHint = document.createElement("span");
  installHint.className = "sdk-list__install-hint settings-row-desc type-caption";
  installHint.textContent = "Install from file is available once the download finishes.";
  installHint.hidden = true;
  footer.append(installBtn.el, installHint, statusEl);
  el.append(offlineEl, rowsEl, footer);

  let rows: SdkRow[] = [];
  let downloading: string | null = null;
  /** The downloading row's live DOM (progress + Cancel); render keeps it as is. */
  let downloadRowEl: HTMLElement | null = null;
  let cancelDownload: (() => void) | null = null;
  let busy = false; // a use/install is running
  let newSdk: string | null = null; // the version flagged "New" by the update check

  const setStatus = (msg: string): void => { statusEl.textContent = msg; };
  /** Install from file waits for a running download (both import into the SDK
   * store), and says so rather than doing nothing. */
  const syncInstall = (): void => {
    installBtn.el.disabled = busy || downloading !== null;
    installHint.hidden = downloading === null;
  };

  const apply = (res: SdkListResult | undefined): void => {
    if (!res || !Array.isArray(res.rows)) return;
    rows = [...res.rows].sort(newestFirst);
    offlineEl.hidden = !res.offline;
    render();
  };

  async function refresh(): Promise<void> {
    try {
      apply(await api.sdkList());
    } catch (err) {
      console.warn("[sdk-list] list failed:", err);
      setStatus(`Couldn't load SDKs: ${reason(err)}`);
    }
  }

  async function afterChange(wasLive: boolean): Promise<void> {
    if (!wasLive) return;
    try { await opts.onRelaunch?.(); } catch (err) { console.warn("[sdk-list] relaunch failed:", err); }
  }

  async function use(version: string): Promise<void> {
    // Allowed during another SDK's download (spec Builder-check 8): the
    // download keeps going and Use does the standard teardown.
    if (busy) return;
    setStatus("");
    busy = true;
    render();
    const wasLive = opts.isLive ? opts.isLive() : true;
    try {
      opts.onChangeBegin?.();
      let info: SdkInfo;
      try { info = await api.sdkUse(version); } finally { opts.onChangeEnd?.(); }
      showToast({ message: `Switched to SDK ${info.version}` });
      await afterChange(wasLive);
    } catch (err) {
      setStatus(`Couldn't switch SDK: ${reason(err)}`);
      await afterChange(wasLive); // the backend may have torn the emulator down
    } finally {
      busy = false;
      await refresh();
    }
  }

  async function install(mode: "file" | "folder"): Promise<void> {
    if (busy || downloading) return;
    setStatus("");
    busy = true;
    render();
    const wasLive = opts.isLive ? opts.isLive() : true;
    try {
      opts.onChangeBegin?.();
      let info: SdkInfo | null;
      try { info = await api.sdkInstall(mode); } finally { opts.onChangeEnd?.(); }
      if (info) {
        showToast({ message: `Installed SDK ${info.version}` });
        await afterChange(wasLive);
      }
    } catch (err) {
      setStatus(`Install failed: ${reason(err)}`);
      await afterChange(wasLive);
    } finally {
      busy = false;
      await refresh();
    }
  }

  async function download(row: SdkRow, slot: HTMLElement): Promise<void> {
    if (downloading || busy) return;
    setStatus("");
    downloading = row.version;
    let importing = false;
    let userCancelled = false;

    const prog = progressButton({ label: "Download", doneLabel: "Downloaded", progressLabel: "Downloading" });
    const cancel = button({ label: "Cancel", variant: "quiet" });
    const doCancel = (): void => {
      if (importing || userCancelled) return;
      userCancelled = true;
      void api.sdkCancelDownload();
    };
    cancel.el.addEventListener("click", doCancel);
    cancelDownload = doCancel;
    slot.replaceChildren(prog.el, cancel.el);
    prog.setProgress(0);
    downloadRowEl = slot.closest<HTMLElement>(".sdk-row");
    // Re-render the other rows: Download and Remove lock while one download
    // runs; Use stays available.
    render();

    const off = api.onSdkDownloadProgress((p) => {
      if (p.version !== row.version) return;
      if (p.phase === "importing") {
        importing = true;
        cancel.el.disabled = true;
        prog.setProgress(100, "Importing");
      } else if (p.total) {
        prog.setProgress((p.received / p.total) * 100);
      } else {
        prog.setProgress(0);
      }
    });
    let ok = false;
    try {
      apply(await api.sdkDownload(row.version));
      ok = true;
    } catch (err) {
      if (!userCancelled) setStatus(`Download failed: ${reason(err)}`);
    } finally {
      off();
      downloading = null;
      downloadRowEl = null;
      cancelDownload = null;
    }
    if (ok) render(); // the download result is the fresh list
    else await refresh();
    syncInstall();
  }

  function statusText(r: SdkRow): string {
    switch (r.state) {
      case "active": return r.bundled ? "Active, bundled" : "Active";
      case "downloaded": return r.bundled ? "Bundled" : "Downloaded";
      case "needs-newer": return "Needs a newer Studio";
      case "unavailable": return "Unavailable";
      default: return "";
    }
  }

  function buildRow(r: SdkRow): HTMLElement {
    const rowEl = document.createElement("div");
    rowEl.className = "sdk-row";
    rowEl.dataset.sdk = r.version;

    const text = document.createElement("div");
    text.className = "settings-row-text";
    const name = document.createElement("span");
    name.className = "settings-row-label type-body";
    name.textContent = `SDK ${r.version}`;
    if (newSdk !== null && r.version === newSdk) {
      const tag = document.createElement("span");
      tag.className = "sdk-new-tag type-caption";
      tag.textContent = "New";
      name.append(tag);
    }
    const desc = document.createElement("span");
    desc.className = "settings-row-desc type-caption";
    desc.textContent = statusText(r);
    text.append(name, desc);
    if (r.state === "unavailable" && r.error) {
      desc.textContent = `Unavailable: ${r.error}`;
      rowEl.title = r.error;
    }

    const actions = document.createElement("div");
    actions.className = "sdk-row__actions";
    const lock = busy || downloading !== null;

    if (r.state === "remote") {
      const b = button({ label: "Download" });
      b.el.disabled = lock;
      b.el.addEventListener("click", () => void download(r, actions));
      actions.append(b.el);
    } else if (r.state === "downloaded") {
      const use_ = button({ label: "Use" });
      use_.el.disabled = busy;
      use_.el.addEventListener("click", () => void use(r.version));
      actions.append(use_.el);
      if (!r.bundled) {
        const rm = holdButton({
          label: "Remove",
          doneLabel: "Removed",
          onComplete: async () => {
            setStatus("");
            try {
              apply(await api.sdkRemove(r.version));
            } catch (err) {
              setStatus(`Couldn't remove SDK: ${reason(err)}`);
              throw err; // keep the button's error state
            }
          },
        });
        rm.el.disabled = lock;
        actions.append(rm.el);
      }
    } else if (r.state === "active") {
      // Bundled, or built in with no stock firmware: nothing to switch.
      if (r.bundled || r.builtIn) {
        const inc = document.createElement("span");
        inc.className = "settings-row-desc type-caption";
        inc.textContent = "Full-featured: Included";
        actions.append(inc);
      } else if (opts.onToggleFull) {
        const sw = switchControl({
          label: "Full-featured",
          checked: r.fullLauncher,
          onChange: (on) => {
            void (async () => {
              try {
                await opts.onToggleFull!(on);
              } catch (err) {
                setStatus(`Full-featured change failed: ${reason(err)}`);
              }
              await refresh();
            })();
          },
        });
        actions.append(sw.el);
      }
    }
    rowEl.append(text, actions);
    return rowEl;
  }

  function render(): void {
    // A running download owns its row; keep that DOM until it finishes.
    const live = downloading !== null ? downloadRowEl : null;
    const els = rows.map((r) => (live && r.version === downloading ? live : buildRow(r)));
    if (live && !els.includes(live)) els.push(live);
    rowsEl.replaceChildren(...els);
    syncInstall();
  }

  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && cancelDownload) cancelDownload();
  });

  function setNewSdk(version: string | null): void {
    if (version === newSdk) return;
    newSdk = version;
    render();
  }

  return { el, refresh, setNewSdk };
}
