// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// EmulatorView transitively imports vncClient -> @novnc/novnc. Stub the RFB class with the
// surface connectVnc touches so a boot can reach "live" under jsdom.
vi.mock("@novnc/novnc", () => ({
  default: class {
    addEventListener(): void {}
    disconnect(): void {}
  },
}));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";
import { frameModel } from "../../src/renderer/chrome/frames.js";
import { frameLayout } from "../../src/renderer/chrome/frameLayout.js";

const STAGE = { w: 800, h: 700 };
const px = (n: number): string => `${Math.round(n * 100) / 100}px`;

let button: ReturnType<typeof vi.fn>;

function stubStudio(): void {
  button = vi.fn(() => Promise.resolve());
  const known: Record<string, unknown> = {
    button,
    start: vi.fn(() => Promise.resolve({ host: "localhost", port: 6080, wsPath: "/" })),
    getAppLogHistory: () => Promise.resolve([]),
    activateHealth: () => Promise.resolve({ ok: true, status: 0 }),
  };
  // Every other StudioApi call: on* subscriptions return a disposer, the rest resolve.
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
  const stage = view.el.querySelector<HTMLElement>(".emu-stage")!;
  Object.defineProperty(stage, "clientWidth", { configurable: true, get: () => STAGE.w });
  Object.defineProperty(stage, "clientHeight", { configurable: true, get: () => STAGE.h });
  document.body.appendChild(view.el);
  return view;
}

beforeEach(() => {
  localStorage.clear();
  stubStudio();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
});
afterEach(() => { document.body.innerHTML = ""; });

describe("EmulatorView watch frame", () => {
  it("mounts the frame svg and positions the screen host from frameLayout", async () => {
    const view = makeView();
    await view.show("emery", { boot: false });
    const stage = view.el.querySelector<HTMLElement>(".emu-stage")!;
    expect(stage.querySelector("svg.watch")).not.toBeNull();
    const host = stage.querySelector<HTMLElement>(".emu-screen-host")!;
    const L = frameLayout(frameModel("emery"), 1, STAGE);
    expect(host.style.left).toBe(px(L.screen.left));
    expect(host.style.top).toBe(px(L.screen.top));
    expect(host.style.width).toBe(px(L.screen.w));
    expect(host.style.height).toBe(px(L.screen.h));
    // The noVNC container lives inside the host.
    expect(host.querySelector("#emu-screen")).not.toBeNull();
    const layer = stage.querySelector<HTMLElement>(".emu-layer")!;
    expect(layer.style.left).toBe(px(L.layer.left));
    expect(layer.style.width).toBe(px(L.layer.w));
  });

  it("places the four hit buttons over the model's button rects", async () => {
    const view = makeView();
    await view.show("emery", { boot: false });
    const m = frameModel("emery");
    for (const id of ["back", "up", "select", "down"] as const) {
      const b = view.el.querySelector<HTMLElement>(`.emu-layer .emu-hit--${id}`)!;
      expect(b).not.toBeNull();
      expect(parseFloat(b.style.left)).toBeCloseTo(m.buttons[id].x - m.vb.x, 2);
      expect(parseFloat(b.style.top)).toBeCloseTo(m.buttons[id].y - m.vb.y, 2);
      expect(parseFloat(b.style.width)).toBeCloseTo(m.buttons[id].w, 2);
      expect(parseFloat(b.style.height)).toBeCloseTo(m.buttons[id].h, 2);
    }
  });

  it("scales the layer, host and buttons with the zoom", async () => {
    localStorage.setItem("pebble-studio:emu-zoom", "2");
    const view = makeView();
    await view.show("emery", { boot: false });
    const m = frameModel("emery");
    const L = frameLayout(m, 2, STAGE);
    const host = view.el.querySelector<HTMLElement>(".emu-screen-host")!;
    expect(host.style.width).toBe(px(L.screen.w));
    expect(host.style.top).toBe(px(L.screen.top));
    const back = view.el.querySelector<HTMLElement>(".emu-hit--back")!;
    expect(parseFloat(back.style.left)).toBeCloseTo((m.buttons.back.x - m.vb.x) * 2, 2);
  });

  it("round models clip the host to a circle", async () => {
    const view = makeView();
    await view.show("chalk", { boot: false });
    const host = view.el.querySelector<HTMLElement>(".emu-screen-host")!;
    expect(host.style.borderRadius).toBe("50%");
    await view.show("emery", { boot: false });
    expect(host.style.borderRadius).toBe("");
  });

  it("setFinish re-renders, persists and fires finish-changed", async () => {
    const view = makeView();
    await view.show("emery", { boot: false });
    const host = view.el.querySelector<HTMLElement>(".emu-screen-host")!;
    const screen = host.querySelector("#emu-screen");
    const seen: unknown[] = [];
    window.addEventListener("pebble-studio:finish-changed", (e) => seen.push((e as CustomEvent).detail));
    view.setFinish("silver-blue");
    expect(view.el.querySelector("svg.watch")!.getAttribute("aria-label")).toContain("Silver/Blue");
    expect(localStorage.getItem("pebble-studio:finish:emery")).toBe("silver-blue");
    expect(seen).toEqual([{ platform: "emery", key: "silver-blue" }]);
    expect(view.finish).toBe("silver-blue");
    // The screen host and its noVNC container are untouched.
    expect(host.querySelector("#emu-screen")).toBe(screen);
  });

  it("migrates the old bezel key before loading the round finish", async () => {
    localStorage.setItem("pebble-studio:screen-bezel", "white");
    const view = makeView();
    await view.show("chalk", { boot: false });
    expect(view.finish).toBe("silver");
    expect(localStorage.getItem("pebble-studio:screen-bezel")).toBeNull();
    expect(view.el.querySelector(".emu-bezel-toggle")).toBeNull();
  });

  it("a press still sends hold then release", async () => {
    const view = makeView();
    await view.show("emery", { boot: true });
    const sel = view.el.querySelector<HTMLButtonElement>(".emu-hit--select")!;
    sel.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(button).toHaveBeenCalledWith("select", "hold");
    expect(sel.classList.contains("is-pressed")).toBe(true);
    sel.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    expect(button).toHaveBeenLastCalledWith("select", "release");
    expect(sel.classList.contains("is-pressed")).toBe(false);
    expect(sel.querySelector(".emu-hit__glow")).not.toBeNull();
  });

  it("a keyboard press gives the same press feedback and shifts into the case", async () => {
    vi.useFakeTimers();
    try {
      const view = makeView();
      await view.show("emery", { boot: true });
      const up = view.el.querySelector<HTMLButtonElement>(".emu-hit--up")!;
      const back = view.el.querySelector<HTMLButtonElement>(".emu-hit--back")!;
      expect(up.style.getPropertyValue("--press-x")).toBe("-3px");
      expect(back.style.getPropertyValue("--press-x")).toBe("3px");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
      expect(button).toHaveBeenCalledWith("up");
      expect(up.classList.contains("is-pressed")).toBe(true);
      vi.advanceTimersByTime(200);
      expect(up.classList.contains("is-pressed")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("round pushers shift along their inward radial", async () => {
    const view = makeView();
    await view.show("gabbro", { boot: false });
    const sel = view.el.querySelector<HTMLButtonElement>(".emu-hit--select")!; // 3 o'clock
    expect(sel.style.getPropertyValue("--press-x")).toBe("-3px");
    expect(parseFloat(sel.style.getPropertyValue("--press-y"))).toBeCloseTo(0, 2);
    const back = view.el.querySelector<HTMLButtonElement>(".emu-hit--back")!; // 9 o'clock
    expect(back.style.getPropertyValue("--press-x")).toBe("3px");
  });
});
