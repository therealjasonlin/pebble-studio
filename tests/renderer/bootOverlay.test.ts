// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@novnc/novnc", () => ({
  default: class {
    addEventListener(): void {}
    disconnect(): void {}
  },
}));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";

let progress: ((msg: string) => void) | null;
let dead: ((reason: string) => void) | null;
let startImpl: () => Promise<unknown>;

function stubStudio(): void {
  progress = null;
  dead = null;
  const known: Record<string, unknown> = {
    start: vi.fn(() => startImpl()),
    getAppLogHistory: () => Promise.resolve([]),
    activateHealth: () => Promise.resolve({ ok: true, status: 0 }),
    onBootProgress: (cb: (m: string) => void) => { progress = cb; return () => {}; },
    onBridgeDead: (cb: (r: string) => void) => { dead = cb; return () => {}; },
  };
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (name.startsWith("on")) return () => () => {};
      return () => Promise.resolve(undefined);
    },
  });
}

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function makeView(): EmulatorView {
  const view = new EmulatorView();
  document.body.appendChild(view.el);
  return view;
}

const q = <T extends HTMLElement>(v: EmulatorView, sel: string): T => v.el.querySelector<T>(sel)!;

beforeEach(() => {
  localStorage.clear();
  stubStudio();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
});
afterEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

describe("boot stepper overlay", () => {
  it("sits inside the screen host (not over the hit buttons) and shows four steps while booting", async () => {
    startImpl = () => new Promise(() => {});
    const view = makeView();
    void view.show("emery", { boot: true });
    const boot = q(view, ".emu-screen-host .emu-boot");
    expect(boot.hidden).toBe(false);
    expect(view.el.querySelector(".emu-hits .emu-boot")).toBeNull();
    const steps = [...boot.querySelectorAll(".emu-boot__step")];
    expect(steps.map((s) => s.querySelector(".emu-boot__label")!.textContent)).toEqual([
      "Start emulator", "Boot PebbleOS", "Connect phone bridge", "Install apps",
    ]);
    expect(steps[0].getAttribute("aria-current")).toBe("step");
    expect(steps[0].querySelector(".emu-boot__spin")).not.toBeNull();
    expect(q(view, ".emu-boot__fill").style.width).toBe("25%");
  });

  it("advances: done steps get a check and a tabular time, the bar follows", async () => {
    vi.useFakeTimers();
    startImpl = () => new Promise(() => {});
    const view = makeView();
    void view.show("emery", { boot: true });
    vi.advanceTimersByTime(2400);
    progress!("Waiting for qemu VNC (RFB :5901)…");
    const steps = [...view.el.querySelectorAll(".emu-boot__step")];
    expect(steps[0].classList.contains("is-done")).toBe(true);
    expect(steps[0].querySelector("svg")).not.toBeNull();
    expect(steps[0].querySelector(".emu-boot__time")!.textContent).toBe("2.4 s");
    expect(steps[1].getAttribute("aria-current")).toBe("step");
    expect(q(view, ".emu-boot__fill").style.width).toBe("50%");
  });

  it("is hidden once live", async () => {
    startImpl = () => Promise.resolve({ host: "localhost", port: 6080, wsPath: "/" });
    const view = makeView();
    await view.show("emery", { boot: true });
    expect(q(view, ".emu-boot").hidden).toBe(true);
  });

  it("uses no glyph characters", async () => {
    startImpl = () => new Promise(() => {});
    const view = makeView();
    void view.show("emery", { boot: true });
    expect(q(view, ".emu-boot").textContent).not.toMatch(/[⚠↻✖▶●✓·]/);
  });
});

describe("failure states", () => {
  it("a failed launch shows a plain-word notice with Relaunch and rings the toolbar button", async () => {
    startImpl = () => Promise.reject(new Error("qemu exited"));
    const view = makeView();
    await view.show("emery", { boot: true });
    const notice = q(view, ".emu-screen-host .emu-notice");
    expect(notice.hidden).toBe(false);
    expect(notice.querySelector(".emu-notice__msg")!.textContent).toBe("The watch didn't start");
    expect(notice.querySelector("svg")).not.toBeNull();
    expect(notice.querySelector("button")!.textContent).toContain("Relaunch");
    expect(q(view, ".emu-boot").hidden).toBe(true);
    expect(q(view, "#emu-relaunch").classList.contains("emu-action--attn")).toBe(true);
  });

  it("an unresponsive watch shows the plain-word notice and rings Relaunch", async () => {
    startImpl = () => Promise.resolve({ host: "localhost", port: 6080, wsPath: "/" });
    const view = makeView();
    await view.show("emery", { boot: true });
    dead!("pid");
    const notice = q(view, ".emu-notice");
    expect(notice.hidden).toBe(false);
    expect(notice.querySelector(".emu-notice__msg")!.textContent).toBe("The watch stopped responding");
    expect(q(view, "#emu-relaunch").classList.contains("emu-action--attn")).toBe(true);
    expect(notice.textContent).not.toMatch(/[⚠↻✖▶●·]/);
  });
});
