// @vitest-environment jsdom
// C4: install bridge recovery reboots the emulator in the main process. The view must
// hold off bridge-dead while that runs and reconnect the screen once it is back.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const rfbUrls: string[] = [];
vi.mock("@novnc/novnc", () => ({
  default: class {
    constructor(_el: unknown, url: string) { rfbUrls.push(url); }
    addEventListener(): void {}
    disconnect(): void {}
  },
}));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";

type RebootEvent = { phase: "begin" | "end"; platform: string; ok?: boolean };
let dead: ((reason: string) => void) | null;
let reboot: ((e: RebootEvent) => void) | null;

function stubStudio(): void {
  dead = null;
  reboot = null;
  const known: Record<string, unknown> = {
    start: vi.fn(() => Promise.resolve({ host: "localhost", port: 6080, wsPath: "/" })),
    getAppLogHistory: () => Promise.resolve([]),
    activateHealth: () => Promise.resolve({ ok: true, status: 0 }),
    onBridgeDead: (cb: (r: string) => void) => { dead = cb; return () => {}; },
    onBackendReboot: (cb: (e: RebootEvent) => void) => { reboot = cb; return () => {}; },
  };
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (name.startsWith("on")) return () => () => {};
      return () => Promise.resolve(undefined);
    },
  });
}

class NoopResizeObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }

async function liveView(): Promise<EmulatorView> {
  const view = new EmulatorView();
  document.body.appendChild(view.el);
  await view.show("emery", { boot: true });
  return view;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  rfbUrls.length = 0;
  stubStudio();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
});
afterEach(() => { document.body.innerHTML = ""; });

describe("a main-process emulator reboot (install bridge recovery)", () => {
  it("reconnects the watch screen when the reboot finishes", async () => {
    const view = await liveView();
    const before = rfbUrls.length;
    reboot!({ phase: "begin", platform: "emery" });
    reboot!({ phase: "end", platform: "emery", ok: true });
    await settle();
    expect(rfbUrls.length).toBe(before + 1);
    expect(view.isLive()).toBe(true);
  });

  it("ignores bridge-dead while the reboot runs", async () => {
    const view = await liveView();
    reboot!({ phase: "begin", platform: "emery" });
    dead!("pid");
    expect(view.isLive()).toBe(true);
    expect(view.el.querySelector<HTMLElement>(".emu-notice")!.hidden).toBe(true);
  });

  it("a failed reboot does not reconnect, and a later bridge-dead is handled again", async () => {
    const view = await liveView();
    const before = rfbUrls.length;
    reboot!({ phase: "begin", platform: "emery" });
    reboot!({ phase: "end", platform: "emery", ok: false });
    await settle();
    expect(rfbUrls.length).toBe(before);
    dead!("restart failed");
    expect(view.isLive()).toBe(false);
  });

  it("does not reconnect a different board than the one showing", async () => {
    await liveView();
    const before = rfbUrls.length;
    reboot!({ phase: "begin", platform: "basalt" });
    reboot!({ phase: "end", platform: "basalt", ok: true });
    await settle();
    expect(rfbUrls.length).toBe(before);
  });
});
