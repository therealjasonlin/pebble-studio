// @vitest-environment jsdom
// Live check (Task 7): clicking Use on an SDK while a board is booting cancels the
// boot in the main process (BootAborted). The view must not report that as a
// failed launch, and the SDK change must boot the board again on the new SDK.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@novnc/novnc", () => ({
  default: class {
    addEventListener(): void {}
    disconnect(): void {}
  },
}));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";

const ABORTED = new Error("Error invoking remote method 'emu:start': BootAborted: boot cancelled");
const EP = { host: "localhost", port: 6080, wsPath: "/" };
let start: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  start = vi.fn();
  const known: Record<string, unknown> = {
    start,
    stop: vi.fn(() => Promise.resolve()),
    getAppLogHistory: () => Promise.resolve([]),
    activateHealth: () => Promise.resolve({ ok: true, status: 0 }),
  };
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (name.startsWith("on")) return () => () => {};
      return () => Promise.resolve(undefined);
    },
  });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});
afterEach(() => { document.body.innerHTML = ""; });

function makeView(): EmulatorView {
  const view = new EmulatorView();
  document.body.appendChild(view.el);
  return view;
}
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe("SDK switch during a boot", () => {
  it("counts a booting emulator as active, so the SDK change knows to boot it again", async () => {
    start.mockImplementation(() => new Promise(() => {}));
    const view = makeView();
    void view.show("emery", { boot: true });
    await flush();
    expect(view.isLive()).toBe(false);
    expect(view.isActive()).toBe(true);
  });

  it("a boot cancelled by the backend (BootAborted) is not shown as a failed launch", async () => {
    start.mockImplementation(() => Promise.reject(ABORTED));
    const view = makeView();
    await view.show("emery", { boot: true });
    expect(view.el.querySelector<HTMLElement>(".emu-notice")!.hidden).toBe(true);
    expect(view.el.querySelector("#emu-relaunch")!.classList.contains("emu-action--attn")).toBe(false);
  });

  it("relaunchAfterSdkChange boots the board again after the cancelled boot", async () => {
    start.mockImplementationOnce(() => Promise.reject(ABORTED)).mockImplementation(() => Promise.resolve(EP));
    const view = makeView();
    await view.show("emery", { boot: true });
    await view.relaunchAfterSdkChange();
    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenLastCalledWith("emery");
    expect(view.isLive()).toBe(true);
  });

  it("a boot still in flight when the change ends is force-closed (abort, stop) before booting again", async () => {
    // Defensive: in the real order the cancelled boot rejects before sdk:use
    // resolves (teardown awaits it). If it hasn't, it must be stopped first, as
    // forceClose does, so two boots never race for the ports.
    const order: string[] = [];
    let n = 0;
    start.mockImplementation(() => { order.push(`start#${++n}`); return n === 1 ? new Promise(() => {}) : Promise.resolve(EP); });
    const known = (window as unknown as { studio: Record<string, unknown> }).studio;
    Object.assign(window, { studio: new Proxy({}, { get: (_t, k: string) => {
      if (k === "abort") return async () => { order.push("abort"); };
      if (k === "stop") return async () => { order.push("stop"); };
      return known[k];
    } }) });
    const view = makeView();
    void view.show("emery", { boot: true });
    await flush();
    view.beginSdkChange();
    view.endSdkChange();
    await view.relaunchAfterSdkChange();
    expect(order).toEqual(["start#1", "abort", "stop", "start#2"]);
    expect(view.isLive()).toBe(true);
  });

  it("blocks Launch while an SDK change is in flight", async () => {
    start.mockImplementation(() => Promise.reject(ABORTED));
    const view = makeView();
    await view.show("emery", { boot: true }); // cancelled by the change -> stopped
    view.beginSdkChange();
    const launchBtn = view.el.querySelector<HTMLButtonElement>("#emu-relaunch")!;
    expect(launchBtn.disabled).toBe(true);
    await view.launch();
    expect(start).toHaveBeenCalledTimes(1);
    view.endSdkChange();
    expect(launchBtn.disabled).toBe(false);
  });

  it("leaves alone a boot that started during the change (it already boots the new SDK)", async () => {
    start.mockImplementationOnce(() => Promise.reject(ABORTED)).mockImplementation(() => new Promise(() => {}));
    const view = makeView();
    await view.show("emery", { boot: true });
    view.beginSdkChange();
    void view.show("basalt", { boot: true }); // e.g. auto-boot on a model switch; main waits out the swap
    await flush();
    view.endSdkChange();
    await view.relaunchAfterSdkChange();
    expect(start).toHaveBeenCalledTimes(2);
  });

  // One EmulatorView per document, as in the app: its markup uses fixed ids
  // (#emu-logs-summary, …), and two mounted views would make jsdom's scoped
  // `#id` lookups resolve to the other view's element.
  it("relaunchAfterSdkChange still relaunches a live emulator", async () => {
    start.mockImplementation(() => Promise.resolve(EP));
    const view = makeView();
    await view.show("emery", { boot: true });
    await view.relaunchAfterSdkChange();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("relaunchAfterSdkChange leaves a plainly stopped emulator alone", async () => {
    const idle = makeView();
    idle.loadChrome("basalt");
    await idle.relaunchAfterSdkChange();
    expect(start).not.toHaveBeenCalled();
  });

  it("a real start failure still shows the failure notice", async () => {
    start.mockImplementation(() => Promise.reject(new Error("qemu exited")));
    const view = makeView();
    await view.show("emery", { boot: true });
    expect(view.el.querySelector<HTMLElement>(".emu-notice")!.hidden).toBe(false);
  });
});
