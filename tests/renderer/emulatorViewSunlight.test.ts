// @vitest-environment jsdom
// v3.6.0 Task 5: the live sunlight overlay redraws only when the emulator frame changes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
import { LIVE_SUNLIGHT_KEY, LIVE_SUNLIGHT_EVENT } from "../../src/renderer/liveSunlight.js";

const EP = { host: "localhost", port: 6080, wsPath: "/" };
let pixel = 0;
let dot = 0; // value of ONE native-res pixel; invisible to the 32x32 downscale
let puts = 0;
let failPuts = 0; // how many upcoming putImageData calls throw
let rafQueue: FrameRequestCallback[] = [];
const realGetContext = HTMLCanvasElement.prototype.getContext;
const realRaf = globalThis.requestAnimationFrame;
const realCaf = globalThis.cancelAnimationFrame;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LIVE_SUNLIGHT_KEY, "true");
  rfbs.length = 0;
  pixel = 0;
  dot = 0;
  puts = 0;
  failPuts = 0;
  rafQueue = [];
  const known: Record<string, unknown> = {
    start: () => Promise.resolve(EP),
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
    matches: false, media: q, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    drawImage() {},
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4).fill(pixel);
      if (w > 32) data[1000 * 4] = dot; // the "seconds digit" pixel
      return { data };
    },
    putImageData() {
      puts++;
      if (failPuts > 0) { failPuts--; throw new Error("transient"); }
    },
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
});
afterEach(() => {
  document.body.innerHTML = "";
  HTMLCanvasElement.prototype.getContext = realGetContext;
  globalThis.requestAnimationFrame = realRaf;
  globalThis.cancelAnimationFrame = realCaf;
  delete (window as unknown as { matchMedia?: unknown }).matchMedia;
});

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function frames(n: number): void {
  for (let i = 0; i < n; i++) {
    const q = rafQueue; rafQueue = [];
    for (const cb of q) cb(i * 16);
  }
}

async function liveView(): Promise<{ view: EmulatorView; src: HTMLCanvasElement }> {
  const view = new EmulatorView();
  document.body.appendChild(view.el);
  await view.show("emery", { boot: true });
  await flush();
  expect(view.isLive()).toBe(true);
  const src = document.createElement("canvas");
  src.width = 200; src.height = 228;
  view.el.querySelector("#emu-screen")!.appendChild(src);
  return { view, src };
}

describe("sunlight overlay skips unchanged frames", () => {
  it("draws once over 10 static frames, again after a pixel change", async () => {
    await liveView();
    frames(10);
    expect(puts).toBe(1);
    pixel = 200;
    frames(3);
    expect(puts).toBe(2);
  });

  it("redraws when a single pixel changes (too small for the 32x32 signature)", async () => {
    await liveView();
    frames(3);
    expect(puts).toBe(1);
    dot = 255;
    frames(3);
    expect(puts).toBe(2);
    frames(3);
    expect(puts).toBe(2);
  });

  it("redraws a static frame when the sunlight setting changes", async () => {
    await liveView();
    frames(5);
    expect(puts).toBe(1);
    window.dispatchEvent(new Event(LIVE_SUNLIGHT_EVENT));
    frames(5);
    expect(puts).toBe(2);
  });

  it("a draw that throws is retried on the next static frame", async () => {
    await liveView();
    failPuts = 1;
    frames(1);
    expect(puts).toBe(1); // the first draw threw
    frames(1);
    expect(puts).toBe(2); // same pixels, but nothing was drawn: draw again
    frames(5);
    expect(puts).toBe(2);
  });

  it("redraws a static frame after the canvas is resized", async () => {
    const { src } = await liveView();
    frames(5);
    expect(puts).toBe(1);
    src.width = 144; src.height = 168;
    frames(5);
    expect(puts).toBe(2);
  });
});
