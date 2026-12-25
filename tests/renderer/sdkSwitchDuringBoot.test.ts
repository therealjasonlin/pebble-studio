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

  it("relaunchAfterSdkChange supersedes a boot whose rejection has not arrived yet", async () => {
    let rejectFirst!: (e: unknown) => void;
    start
      .mockImplementationOnce(() => new Promise((_, rej) => { rejectFirst = rej; }))
      .mockImplementation(() => Promise.resolve(EP));
    const view = makeView();
    void view.show("emery", { boot: true });
    await flush();
    await view.relaunchAfterSdkChange();
    rejectFirst(ABORTED); // the stale boot's failure must not clobber the new run
    await flush();
    expect(start).toHaveBeenCalledTimes(2);
    expect(view.isLive()).toBe(true);
    expect(view.el.querySelector<HTMLElement>(".emu-notice")!.hidden).toBe(true);
  });

  it("relaunchAfterSdkChange still relaunches a live emulator, and leaves a stopped one alone", async () => {
    start.mockImplementation(() => Promise.resolve(EP));
    const view = makeView();
    await view.show("emery", { boot: true });
    await view.relaunchAfterSdkChange();
    expect(start).toHaveBeenCalledTimes(2);

    const idle = makeView();
    idle.loadChrome("basalt");
    await idle.relaunchAfterSdkChange();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("a real start failure still shows the failure notice", async () => {
    start.mockImplementation(() => Promise.reject(new Error("qemu exited")));
    const view = makeView();
    await view.show("emery", { boot: true });
    expect(view.el.querySelector<HTMLElement>(".emu-notice")!.hidden).toBe(false);
  });
});
