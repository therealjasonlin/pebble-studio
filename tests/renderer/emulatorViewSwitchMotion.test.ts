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
/** Resolvers for stop() calls held open while `holdStops` is set. */
let heldStops: Array<() => void>;
let holdStops: boolean;
const proto = Element.prototype as unknown as { animate?: unknown };

beforeEach(() => {
  localStorage.clear();
  rfbs.length = 0;
  holdStart = false;
  releaseStart = null;
  reduce = false;
  heldStops = [];
  holdStops = false;
  start = vi.fn(() => holdStart
    ? new Promise((r) => { releaseStart = () => r(EP); })
    : Promise.resolve(EP));
  const known: Record<string, unknown> = {
    start,
    stop: () => (holdStops ? new Promise<void>((r) => { heldStops.push(r); }) : Promise.resolve()),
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

describe("switching away from a running watch (final fix wave)", () => {
  const bootEl = (view: EmulatorView): HTMLElement => view.el.querySelector<HTMLElement>(".emu-boot")!;
  const caption = (view: EmulatorView): string => view.el.querySelector(".emu-caption__name")?.textContent ?? "";

  async function liveEmery(): Promise<EmulatorView> {
    const view = makeView();
    await view.show("emery", { boot: true }); // first mount: instant
    await flush();
    expect(view.isLive()).toBe(true);
    return view;
  }

  it("the slide starts at the pick, before the old watch has stopped", async () => {
    const anim = stubAnimate();
    const view = await liveEmery();
    holdStops = true;
    void view.show("basalt", { boot: true });
    await flush();
    expect(heldStops).toHaveLength(1); // the stop is still running
    expect(anim.calls.length).toBeGreaterThan(0);
    // Emery -> basalt is backwards in the picker: the old frame slides out right.
    expect(anim.calls[0].frames[1]).toMatchObject({ transform: "translateX(40px) scale(0.94)" });
    anim.finishAll();
    await flush();
    expect(watchLabel(view)).toMatch(/^Pebble Time,/);
    expect(start).toHaveBeenCalledTimes(1); // only the first emery boot so far
    holdStops = false;
    heldStops.shift()!();
    await flush();
    expect(start).toHaveBeenLastCalledWith("basalt");
    expect(view.el.querySelectorAll(".emu-layer")).toHaveLength(1);
  });

  it("the new watch's boot steps never show in the outgoing frame", async () => {
    const anim = stubAnimate();
    const view = await liveEmery();
    holdStart = true;
    void view.show("basalt", { boot: true }); // stop resolves at once, the slide-out is still running
    await flush();
    expect(start).toHaveBeenLastCalledWith("basalt"); // basalt is booting...
    expect(bootEl(view).hidden).toBe(true); // ...but its steps are not in emery's frame
    expect(host(view).classList.contains("emu-screen--waking")).toBe(false);
    expect(caption(view)).toBe("");
    anim.finishAll(); // the new layer mounts
    await flush();
    expect(watchLabel(view)).toMatch(/^Pebble Time,/);
    expect(bootEl(view).hidden).toBe(false);
    expect(host(view).classList.contains("emu-screen--waking")).toBe(true);
    expect(caption(view)).not.toBe("");
    releaseStart!();
    await flush();
    expect(view.isLive()).toBe(true);
  });

  it("the old screen is gone once the new frame is in, even if the stop is still running", async () => {
    const anim = stubAnimate();
    const view = await liveEmery();
    view.el.querySelector("#emu-screen")!.appendChild(document.createElement("canvas")); // emery's pixels
    holdStops = true;
    void view.show("basalt", { boot: false });
    await flush();
    expect(view.el.querySelector("#emu-screen canvas")).toBeTruthy(); // still sliding out with emery
    anim.finishAll();
    await flush();
    expect(view.el.querySelector("#emu-screen canvas")).toBeNull();
    holdStops = false;
    heldStops.shift()!();
    await flush();
    expect(view.isLive()).toBe(false);
  });
});
