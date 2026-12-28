// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createSdkList, type SdkListApi } from "../../src/renderer/components/SdkList.js";
import type { SdkRow, SdkListResult } from "../../src/main/backend/sdkCatalog.js";

const row = (version: string, state: SdkRow["state"], extra: Partial<SdkRow> = {}): SdkRow =>
  ({ version, state, bundled: false, fullLauncher: false, ...extra });

const ROWS: SdkRow[] = [
  row("4.44", "active", { bundled: true, fullLauncher: true }),
  row("4.33.1", "remote"),
  row("4.17", "downloaded"),
  row("4.50", "needs-newer"),
  row("4.2", "unavailable", { error: "Bad manifest" }),
];

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

interface Fake extends SdkListApi {
  progress?: (p: { version: string; received: number; total: number | null; phase: "downloading" | "importing" }) => void;
}
function makeApi(over: Partial<SdkListApi> = {}, result: SdkListResult = { rows: ROWS, offline: false }): Fake {
  const api: Fake = {
    sdkList: vi.fn(async () => result),
    sdkDownload: vi.fn(async () => ({ rows: ROWS.map((r) => (r.version === "4.33.1" ? row("4.33.1", "downloaded") : r)), offline: false })),
    sdkCancelDownload: vi.fn(async () => {}),
    sdkUse: vi.fn(async (v: string) => ({ version: v, source: "custom" as const, fullLauncher: false })),
    sdkRemove: vi.fn(async () => ({ rows: ROWS.filter((r) => r.version !== "4.17"), offline: false })),
    sdkInstall: vi.fn(async () => null),
    onSdkDownloadProgress: vi.fn((cb) => { api.progress = cb; return () => { api.progress = undefined; }; }),
    ...over,
  };
  return api;
}
const rowEl = (el: HTMLElement, v: string): HTMLElement =>
  el.querySelector<HTMLElement>(`[data-sdk="${v}"]`)!;
const btn = (root: Element, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);

beforeEach(() => document.body.replaceChildren());

async function mount(api: Fake, opts: Parameters<typeof createSdkList>[1] = {}) {
  const list = createSdkList(api, opts);
  document.body.append(list.el);
  await list.refresh();
  return list;
}

describe("SdkList rows", () => {
  it("renders newest first with the exact status copy", async () => {
    const { el } = await mount(makeApi());
    const order = [...el.querySelectorAll<HTMLElement>("[data-sdk]")].map((e) => e.dataset.sdk);
    expect(order).toEqual(["4.50", "4.44", "4.33.1", "4.17", "4.2"]);
    expect(rowEl(el, "4.44").textContent).toContain("Active, bundled");
    expect(btn(rowEl(el, "4.44"), "Remove")).toBeUndefined();
    expect(rowEl(el, "4.17").textContent).toContain("Downloaded");
    expect(btn(rowEl(el, "4.17"), "Use")).toBeDefined();
    expect(btn(rowEl(el, "4.17"), "Remove")).toBeDefined();
    expect(btn(rowEl(el, "4.33.1"), "Download")).toBeDefined();
    expect(rowEl(el, "4.50").textContent).toContain("Needs a newer Studio");
    expect(rowEl(el, "4.50").querySelector("button")).toBeNull();
  });
  it("shows an unavailable row's error and no button", async () => {
    const { el } = await mount(makeApi());
    const r = rowEl(el, "4.2");
    expect(r.textContent).toContain("Unavailable");
    expect(r.textContent).toContain("Bad manifest");
    expect(r.querySelector("button")).toBeNull();
  });
  it("labels a non-bundled active row just Active, with a Full-featured switch", async () => {
    const onToggleFull = vi.fn(async () => {});
    const api = makeApi({}, { rows: [row("4.17", "active", { fullLauncher: true }), row("4.44", "downloaded", { bundled: true })], offline: false });
    const { el } = await mount(api, { onToggleFull });
    const r = rowEl(el, "4.17");
    expect(r.textContent).toContain("Active");
    expect(r.textContent).not.toContain("bundled");
    const sw = r.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    sw.click();
    await flush();
    expect(onToggleFull).toHaveBeenCalledWith(false);
    expect(rowEl(el, "4.44").querySelector('[role="switch"]')).toBeNull();
  });
  it("shows Included, with no switch, for an active SDK whose Full-featured firmware is built in", async () => {
    const api = makeApi({}, { rows: [row("4.44", "downloaded", { bundled: true }), row("4.9.169", "active", { fullLauncher: true, builtIn: true })], offline: false });
    const { el } = await mount(api, { onToggleFull: async () => {} });
    const r = rowEl(el, "4.9.169");
    expect(r.textContent).toContain("Full-featured: Included");
    expect(r.querySelector('[role="switch"]')).toBeNull();
  });
  // #19: the bundled SDK, when another one is active, is a Use row (never a Download)
  // and reads Bundled, since it may never have been downloaded.
  it("offers Use, and no Remove, on the bundled SDK when another one is active", async () => {
    const api = makeApi({}, { rows: [row("4.44", "downloaded", { bundled: true, fullLauncher: true }), row("4.33.1", "active")], offline: false });
    const { el } = await mount(api);
    const r = rowEl(el, "4.44");
    expect(r.textContent).toContain("Bundled");
    expect(r.textContent).not.toContain("Downloaded");
    expect(btn(r, "Download")).toBeUndefined();
    expect(btn(r, "Remove")).toBeUndefined();
    btn(r, "Use")!.click();
    await flush();
    expect(api.sdkUse).toHaveBeenCalledWith("4.44");
  });
  it("shows Included for the bundled active SDK, with no switch", async () => {
    const { el } = await mount(makeApi(), { onToggleFull: async () => {} });
    const r = rowEl(el, "4.44");
    expect(r.textContent).toContain("Included");
    expect(r.querySelector('[role="switch"]')).toBeNull();
  });
});

describe("SdkList download", () => {
  function pending(): { api: Fake; resolve(): void } {
    let resolve!: () => void;
    const api = makeApi({
      sdkDownload: vi.fn(() => new Promise<SdkListResult>((res) => { resolve = () => res({ rows: ROWS.map((r) => (r.version === "4.33.1" ? row("4.33.1", "downloaded") : r)), offline: false }); })),
    });
    return { api, resolve: () => resolve() };
  }
  it("downloads, moves with progress, then shows Downloaded", async () => {
    const { api, resolve } = pending();
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    expect(api.sdkDownload).toHaveBeenCalledWith("4.33.1");
    api.progress!({ version: "4.33.1", received: 50, total: 100, phase: "downloading" });
    const bar = rowEl(el, "4.33.1").querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("50");
    resolve();
    await flush();
    expect(rowEl(el, "4.33.1").textContent).toContain("Downloaded");
  });
  it("allows Use of another SDK during a download (Builder-check 8), and the download keeps going", async () => {
    const { api, resolve } = pending();
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    const use = btn(rowEl(el, "4.17"), "Use")!;
    expect(use.disabled).toBe(false);
    use.click();
    await flush();
    expect(api.sdkUse).toHaveBeenCalledWith("4.17");
    expect(document.querySelector(".toast")?.textContent).toContain("Switched to SDK 4.17");
    // The list refreshed after the Use, but the download row kept its progress.
    api.progress!({ version: "4.33.1", received: 25, total: 100, phase: "downloading" });
    expect(rowEl(el, "4.33.1").querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow")).toBe("25");
    expect(btn(rowEl(el, "4.33.1"), "Cancel")).toBeDefined();
    // Other downloads and Remove stay locked while one runs.
    expect(btn(rowEl(el, "4.17"), "Remove")!.disabled).toBe(true);
    resolve();
    await flush();
    expect(rowEl(el, "4.33.1").textContent).toContain("Downloaded");
  });
  it("disables Install from file during a download and says why, then re-enables it", async () => {
    const { api, resolve } = pending();
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    expect(btn(el, "Install from file")!.disabled).toBe(true);
    const hint = el.querySelector<HTMLElement>(".sdk-list__install-hint")!;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe("Install from file is available once the download finishes.");
    resolve();
    await flush();
    expect(btn(el, "Install from file")!.disabled).toBe(false);
    expect(hint.hidden).toBe(true);
  });
  it("keeps a failed Use's error visible while a download runs", async () => {
    const { api, resolve } = pending();
    api.sdkUse = vi.fn(async () => { throw new Error("SDK 4.17 is not downloaded."); });
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    const status = el.querySelector('.sdk-list__footer [role="status"]')!;
    expect(status.textContent).toBe("Couldn't switch SDK: SDK 4.17 is not downloaded.");
    // A progress tick (and the end of the download) must not wipe it.
    api.progress!({ version: "4.33.1", received: 60, total: 100, phase: "downloading" });
    resolve();
    await flush();
    expect(status.textContent).toBe("Couldn't switch SDK: SDK 4.17 is not downloaded.");
  });
  it("Cancel calls sdkCancelDownload", async () => {
    const { api } = pending();
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    btn(rowEl(el, "4.33.1"), "Cancel")!.click();
    expect(api.sdkCancelDownload).toHaveBeenCalledTimes(1);
  });
  it("Escape calls sdkCancelDownload", async () => {
    const { api } = pending();
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(api.sdkCancelDownload).toHaveBeenCalledTimes(1);
  });
  it("disables Cancel and goes busy once the import phase starts", async () => {
    const { api } = pending();
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    api.progress!({ version: "4.33.1", received: 100, total: 100, phase: "importing" });
    const cancel = btn(rowEl(el, "4.33.1"), "Cancel")!;
    expect(cancel.disabled).toBe(true);
    expect(rowEl(el, "4.33.1").querySelector('[aria-busy="true"]')).not.toBeNull();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    cancel.click();
    expect(api.sdkCancelDownload).not.toHaveBeenCalled();
  });
});

describe("SdkList use / remove / install / offline", () => {
  it("Use switches, toasts and relaunches", async () => {
    const onRelaunch = vi.fn();
    const api = makeApi();
    const { el } = await mount(api, { onRelaunch });
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    expect(api.sdkUse).toHaveBeenCalledWith("4.17");
    expect(document.querySelector(".toast")?.textContent).toContain("Switched to SDK 4.17");
    expect(onRelaunch).toHaveBeenCalled();
  });
  it("brackets Use and Install from file with onChangeBegin / onChangeEnd, also on failure", async () => {
    const order: string[] = [];
    const api = makeApi({
      sdkUse: vi.fn(async (v: string) => { order.push("use"); return { version: v, source: "custom" as const, fullLauncher: false }; }),
      sdkInstall: vi.fn(async () => { order.push("install"); throw new Error("bad archive"); }),
    });
    const { el } = await mount(api, {
      onChangeBegin: () => order.push("begin"),
      onChangeEnd: () => order.push("end"),
      onRelaunch: () => { order.push("relaunch"); },
    });
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    expect(order).toEqual(["begin", "use", "end", "relaunch"]);
    order.length = 0;
    btn(el, "Install from file")!.click();
    [...document.querySelectorAll<HTMLElement>(".ui-menu__item")].find((b) => b.textContent?.includes("Archive"))!.click();
    await flush();
    expect(order).toEqual(["begin", "install", "end", "relaunch"]);
  });
  it("does not relaunch when the emulator was not live", async () => {
    const onRelaunch = vi.fn();
    const { el } = await mount(makeApi(), { onRelaunch, isLive: () => false });
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    expect(onRelaunch).not.toHaveBeenCalled();
  });
  it("shows the offline line and Retry refreshes", async () => {
    const api = makeApi({}, { rows: [row("4.44", "active", { bundled: true })], offline: true });
    const { el } = await mount(api);
    expect(el.textContent).toContain("Couldn't reach the SDK server. Showing downloaded SDKs.");
    expect(api.sdkList).toHaveBeenCalledTimes(1);
    btn(el, "Retry")!.click();
    await flush();
    expect(api.sdkList).toHaveBeenCalledTimes(2);
  });
  it("Install from file opens a menu with archive and folder", async () => {
    const api = makeApi();
    const { el } = await mount(api);
    btn(el, "Install from file")!.click();
    const items = [...document.querySelectorAll<HTMLButtonElement>(".ui-menu__item")];
    expect(items.map((i) => i.textContent)).toEqual(["Archive", "Folder"]);
    items[1].click();
    expect(api.sdkInstall).toHaveBeenCalledWith("folder");
    document.body.replaceChildren();
    const api2 = makeApi();
    const { el: el2 } = await mount(api2);
    btn(el2, "Install from file")!.click();
    document.querySelectorAll<HTMLButtonElement>(".ui-menu__item")[0].click();
    expect(api2.sdkInstall).toHaveBeenCalledWith("file");
  });
  it("survives an undefined list result", async () => {
    const { el } = await mount(makeApi({ sdkList: (async () => undefined) as unknown as SdkListApi["sdkList"] }));
    expect(el.querySelectorAll("[data-sdk]").length).toBe(0);
  });
});

const statusOf = (el: HTMLElement): string => el.querySelector('[role="status"]')!.textContent ?? "";

describe("SdkList errors and status", () => {
  it("names a failed Download in the status line", async () => {
    const api = makeApi({ sdkDownload: vi.fn(async () => { throw new Error("disk full"); }) });
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    expect(statusOf(el)).toContain("Download failed: disk full");
  });
  it("names a failed Use in the status line", async () => {
    const api = makeApi({ sdkUse: vi.fn(async () => { throw new Error("boot busy"); }) });
    const { el } = await mount(api);
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    expect(statusOf(el)).toContain("boot busy");
  });
  it("names a failed Remove in the status line", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    try {
      const api = makeApi({ sdkRemove: vi.fn(async () => { throw new Error("locked"); }) });
      const { el } = await mount(api);
      const rm = btn(rowEl(el, "4.17"), "Remove")!;
      rm.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      vi.advanceTimersByTime(2100);
      await flush();
      expect(statusOf(el)).toContain("Couldn't remove SDK: locked");
    } finally { vi.useRealTimers(); }
  });
  it("holding Remove to completion calls sdkRemove", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    try {
      const api = makeApi();
      const { el } = await mount(api);
      const rm = btn(rowEl(el, "4.17"), "Remove")!;
      rm.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      vi.advanceTimersByTime(2100);
      await flush();
      expect(api.sdkRemove).toHaveBeenCalledWith("4.17");
    } finally { vi.useRealTimers(); }
  });
  it("labels the download button Downloading", async () => {
    const api = makeApi({ sdkDownload: vi.fn(() => new Promise<SdkListResult>(() => {})) });
    const { el } = await mount(api);
    btn(rowEl(el, "4.33.1"), "Download")!.click();
    await flush();
    api.progress!({ version: "4.33.1", received: 40, total: 100, phase: "downloading" });
    expect(rowEl(el, "4.33.1").textContent).toContain("Downloading 40%");
  });
  it("clears an old failure when the next action starts", async () => {
    let fail = true;
    let release!: () => void;
    const api = makeApi({
      sdkUse: vi.fn(async (v: string) => {
        if (fail) throw new Error("boot busy");
        await new Promise<void>((r) => { release = r; });
        return { version: v, source: "custom" as const, fullLauncher: false };
      }),
    });
    const { el } = await mount(api);
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    expect(statusOf(el)).toContain("boot busy");
    fail = false;
    btn(rowEl(el, "4.17"), "Use")!.click();
    await flush();
    expect(statusOf(el)).not.toContain("boot busy");
    release();
    await flush();
  });
});

describe("SdkList New tag", () => {
  it("sdk row with newSdk version has New tag", async () => {
    const list = await mount(makeApi());
    expect(list.el.textContent).not.toContain("New");
    list.setNewSdk("4.33.1");
    expect(rowEl(list.el, "4.33.1").querySelector(".sdk-new-tag")?.textContent).toBe("New");
    expect(rowEl(list.el, "4.44").querySelector(".sdk-new-tag")).toBeNull();
    list.setNewSdk(null);
    expect(list.el.querySelector(".sdk-new-tag")).toBeNull();
  });
});
