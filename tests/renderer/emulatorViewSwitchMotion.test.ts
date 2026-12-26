// @vitest-environment jsdom
// v3.6.0 Task 4: directional watch-switch slide, the waking-glass sweep while a watch
// boots, the one-shot power-on reveal on the first VNC frame, and reduced motion.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// A noVNC stand-in that keeps its listeners so a test can fire "connect" (first frame).
const rfbs = vi.hoisted(() => [] as Array<{ fire(type: string): void }>);
vi.mock("@novnc/novnc", () => ({
  default: class {
    private readonly ls = new Map<string, Array<(e: Event) => void>>();
    constructor() { rfbs.push(this); }
    addEventListener(type: string, cb: (e: Event) => void): void {
      this.ls.set(type, [...(this.ls.get(type) ?? []), cb]);
    }
    disconnect(): void {}
    fire(type: string): void { for (const cb of this.ls.get(type) ?? []) cb(new Event(type)); }
  },
}));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";

const EP = { host: "localhost", port: 6080, wsPath: "/" };
let start: ReturnType<typeof vi.fn>;
let releaseStart: (() => void) | null;
let holdStart: boolean;
let reduce: boolean;
const proto = Element.prototype as unknown as { animate?: unknown };

beforeEach(() => {
  localStorage.clear();
  rfbs.length = 0;
  holdStart = false;
  releaseStart = null;
  reduce = false;
  start = vi.fn(() => holdStart
    ? new Promise((r) => { releaseStart = () => r(EP); })
    : Promise.resolve(EP));
  const known: Record<string, unknown> = {
    start,
    libList: () => Promise.resolve([]),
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
  window.matchMedia = ((q: string) => ({
    matches: reduce && q.includes("prefers-reduced-motion"),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  document.body.innerHTML = "";
  delete proto.animate;
  delete (window as unknown as { matchMedia?: unknown }).matchMedia;
});

function makeView(): EmulatorView {
  const view = new EmulatorView();
  document.body.appendChild(view.el);
  return view;
}
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const host = (view: EmulatorView): HTMLElement => view.el.querySelector<HTMLElement>(".emu-screen-host")!;
const watchLabel = (view: EmulatorView): string =>
  view.el.querySelector(".emu-layer svg.watch")?.getAttribute("aria-label") ?? "";

/** Element.animate stub: every animation finishes when `finishAll()` is called. */
function stubAnimate(): { calls: Array<{ el: Element; frames: Keyframe[] }>; finishAll(): void } {
  let resolve!: () => void;
  const finished = new Promise<void>((r) => { resolve = r; });
  const calls: Array<{ el: Element; frames: Keyframe[] }> = [];
  proto.animate = vi.fn(function (this: Element, frames: Keyframe[]) {
    calls.push({ el: this, frames });
    return { finished, cancel() {} };
  });
  return { calls, finishAll: () => resolve() };
}

describe("watch-switch motion", () => {
  it("waking glass while booting", async () => {
    const view = makeView();
    holdStart = true;
    void view.show("emery", { boot: true });
    await flush();
    expect(view.el.querySelector(".emu-boot")).toBeTruthy();
    expect(host(view).classList.contains("emu-screen--waking")).toBe(true);
    releaseStart!();
    await flush();
    expect(view.isLive()).toBe(true);
    // Live but no frame yet: still waking.
    expect(host(view).classList.contains("emu-screen--waking")).toBe(true);
    expect(rfbs).toHaveLength(1);
    rfbs[0].fire("connect"); // first VNC frame
    expect(host(view).classList.contains("emu-screen--waking")).toBe(false);
    expect(host(view).classList.contains("emu-screen--reveal")).toBe(true);
    host(view).dispatchEvent(new Event("animationend"));
    expect(host(view).classList.contains("emu-screen--reveal")).toBe(false);
  });

  it("a failed boot stops the waking sweep", async () => {
    start = vi.fn(() => Promise.reject(new Error("boom")));
    (window.studio as unknown as Record<string, unknown>).start = start;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = makeView();
    await view.show("emery", { boot: true });
    await flush();
    expect(host(view).classList.contains("emu-screen--waking")).toBe(false);
    err.mockRestore();
  });

  it("rapid switches end on the last watch, clean", async () => {
    const anim = stubAnimate();
    const view = makeView();
    await view.show("basalt", { boot: false }); // first mount: no slide
    expect(anim.calls).toHaveLength(0);
    await view.show("emery", { boot: false }); // later model: slides left
    await view.show("chalk", { boot: false });
    await view.show("gabbro", { boot: false });
    expect(anim.calls[0].frames[1]).toMatchObject({ transform: "translateX(-40px) scale(0.94)" });
    anim.finishAll();
    await flush();
    const layers = view.el.querySelectorAll(".emu-layer");
    expect(layers).toHaveLength(1);
    expect(watchLabel(view)).toContain("Pebble Round 2");
    // The in animation comes from the right (basalt -> gabbro is forward).
    const inFrames = anim.calls[anim.calls.length - 1].frames;
    expect(inFrames[0]).toMatchObject({ transform: "translateX(40px) scale(0.94)" });
    expect(inFrames[1]).toMatchObject({ offset: 0.7, transform: "translateX(0px) scale(1.02)" });
    for (const el of [layers[0] as HTMLElement, host(view), view.el.querySelector<HTMLElement>(".emu-hits")!]) {
      expect(el.style.transform).toBe("");
      expect(el.style.opacity).toBe("");
    }
  });

  it("switching to an earlier model slides right", async () => {
    const anim = stubAnimate();
    const view = makeView();
    await view.show("gabbro", { boot: false });
    await view.show("aplite", { boot: false });
    expect(anim.calls[0].frames[1]).toMatchObject({ transform: "translateX(40px) scale(0.94)" });
    anim.finishAll();
    await flush();
    expect(anim.calls[anim.calls.length - 1].frames[0]).toMatchObject({ transform: "translateX(-40px) scale(0.94)" });
  });

  it("reduced motion swaps instantly", async () => {
    reduce = true;
    const anim = stubAnimate();
    const view = makeView();
    holdStart = true;
    void view.show("emery", { boot: true });
    await flush();
    expect(host(view).classList.contains("emu-screen--waking")).toBe(false);
    releaseStart!();
    await flush();
    rfbs[0].fire("connect");
    expect(host(view).classList.contains("emu-screen--reveal")).toBe(false);
    holdStart = false;
    await view.show("chalk", { boot: false });
    await flush();
    expect(anim.calls).toHaveLength(0);
    expect(view.el.querySelectorAll(".emu-layer")).toHaveLength(1);
    expect(watchLabel(view)).toContain("Pebble Time Round");
    expect(host(view).hidden).toBe(false);
    expect(host(view).style.opacity).toBe("");
    expect(host(view).classList.contains("emu-screen--waking")).toBe(false);
  });
});
