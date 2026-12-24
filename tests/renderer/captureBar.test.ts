// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const gifs = vi.hoisted(() => [] as Array<{ handlers: Record<string, (a?: unknown) => void>; abort: () => void; rendered: boolean }>);
vi.mock("gif.js", () => ({
  default: class {
    handlers: Record<string, (a?: unknown) => void> = {};
    rendered = false;
    abort = vi.fn(() => this.handlers.abort?.()); // gif.js fires "abort" synchronously
    constructor() { gifs.push(this); }
    on(ev: string, cb: (a?: unknown) => void): void { this.handlers[ev] = cb; }
    addFrame(): void {}
    render(): void { this.rendered = true; }
  },
}));
vi.mock("../../src/renderer/captureCanvas.js", () => ({
  grabUpscaled: () => ({ data: new Uint8Array(4), width: 1, height: 1 }),
  rgbaToBlob: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }),
  applyCircularMask: (f: unknown) => f,
}));

import { CaptureBar } from "../../src/renderer/components/CaptureBar.js";

const SAVED = "C:\\Users\\me\\Downloads\\pebble-shot-basalt-1.png";
let studio: Record<string, ReturnType<typeof vi.fn>>;

const flush = async (n = 8): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  gifs.length = 0;
  HTMLCanvasElement.prototype.getContext = (() => ({ putImageData(): void {} })) as never;
  (globalThis as unknown as { ImageData: unknown }).ImageData = class { constructor(public data: unknown, public width: number, public height: number) {} };
  localStorage.clear();
  localStorage.setItem("pebble-studio:backlight-capture", "false"); // no rise delay
  studio = {
    nextCaptureName: vi.fn(async () => "pebble-shot-basalt-1.png"),
    saveCapture: vi.fn(async () => SAVED),
    screenshotFramebuffer: vi.fn(async () => null),
    backlightCaptureHold: vi.fn(async () => {}),
    backlightPulse: vi.fn(async () => {}),
    captureReveal: vi.fn(async () => {}),
  };
  (window as unknown as { studio: unknown }).studio = studio;
  document.body.replaceChildren();
});
afterEach(() => vi.useRealTimers());

function make(): { bar: CaptureBar; host: HTMLElement } {
  const host = document.createElement("div");
  host.append(document.createElement("canvas"));
  document.body.append(host);
  const bar = new CaptureBar(() => host, () => false, () => "basalt");
  document.body.append(bar.el);
  return { bar, host };
}

const btnByText = (bar: CaptureBar, t: string): HTMLButtonElement =>
  [...bar.el.querySelectorAll<HTMLButtonElement>("button.ui-btn")].find((b) => b.textContent!.includes(t))!;
const recBtn = (bar: CaptureBar): HTMLButtonElement => bar.el.querySelector<HTMLButtonElement>('[data-act="record"]')!;

const shotBtn = (bar: CaptureBar): HTMLButtonElement =>
  [...bar.el.querySelectorAll<HTMLButtonElement>("button.ui-btn")].find((b) => b.textContent!.includes("Screenshot"))!;

describe("CaptureBar", () => {
  it("uses segmented controls for Upscale and Duration", () => {
    const { bar } = make();
    expect(bar.el.querySelector("select")).toBeNull();
    const groups = [...bar.el.querySelectorAll("[role=radiogroup]")].map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["Upscale", "Duration"]);
  });

  it("Screenshot goes working, then done with Saved, then a toast that reveals the file", async () => {
    const { bar } = make();
    const btn = shotBtn(bar);
    btn.click();
    expect(btn.classList.contains("is-working")).toBe(true);
    await flush(20);
    expect(studio.saveCapture).toHaveBeenCalled();
    expect(btn.classList.contains("is-done")).toBe(true);
    expect(btn.textContent).toContain("Saved");

    const toast = document.querySelector(".toast")!;
    expect(toast.querySelector(".toast__msg")!.textContent).toBe("Saved pebble-shot-basalt-1.png");
    const act = toast.querySelector<HTMLButtonElement>(".toast__act")!;
    expect(act.textContent).toBe("Show in folder");
    act.click();
    expect(studio.captureReveal).toHaveBeenCalledWith(SAVED);
  });

  it("a failed save marks the button as an error and shows no toast", async () => {
    studio.saveCapture.mockRejectedValueOnce(new Error("disk full"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { bar } = make();
    const btn = shotBtn(bar);
    btn.click();
    await flush(20);
    expect(btn.classList.contains("is-error")).toBe(true);
    expect(document.querySelector(".toast")).toBeNull();
    err.mockRestore();
  });

  it("without a live screen, the button stays at rest", async () => {
    const { bar, host } = make();
    host.replaceChildren();
    const btn = shotBtn(bar);
    btn.click();
    await flush();
    expect(btn.classList.contains("is-working")).toBe(false);
    expect(bar.el.querySelector(".capture-status")!.textContent).toContain("launch it first");
  });

  it("the one-shot backlight action reads Wake screen, with no icon, distinct from the toolbar toggle", async () => {
    const { bar } = make();
    const wake = btnByText(bar, "Wake screen");
    expect(wake).toBeDefined();
    expect(wake.querySelector("svg")).toBeNull();
    expect(bar.el.textContent).not.toContain("Backlight");
    wake.click();
    await flush();
    expect(studio.backlightPulse).toHaveBeenCalledTimes(1);
  });

  it("an encoder that never finishes errors after 60 s and a new recording can start", async () => {
    const { bar } = make();
    recBtn(bar).click();
    await flush();
    expect(gifs).toHaveLength(1);
    recBtn(bar).click(); // Stop
    expect(gifs[0].rendered).toBe(true);
    expect(recBtn(bar).classList.contains("is-working")).toBe(true);
    vi.advanceTimersByTime(59_000);
    expect(recBtn(bar).classList.contains("is-working")).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(recBtn(bar).classList.contains("is-error")).toBe(true);
    expect(gifs[0].abort).toHaveBeenCalled();
    expect(bar.el.querySelector(".capture-status")!.textContent).toBe("GIF encoding took too long and was stopped.");
    // A late "finished" from the abandoned encoder is ignored.
    gifs[0].handlers.finished?.({ arrayBuffer: async () => new ArrayBuffer(4) });
    await flush(20);
    expect(studio.saveCapture).not.toHaveBeenCalled();
    recBtn(bar).click();
    await flush();
    expect(gifs).toHaveLength(2);
    expect(recBtn(bar).textContent).toContain("Stop GIF");
  });

  it("an encoder abort resets the record button to error", async () => {
    const { bar } = make();
    recBtn(bar).click();
    await flush();
    recBtn(bar).click();
    gifs[0].handlers.abort?.();
    expect(recBtn(bar).classList.contains("is-error")).toBe(true);
  });

  it("the record shortcut while encoding says so instead of doing nothing", async () => {
    const { bar } = make();
    recBtn(bar).click();
    await flush();
    recBtn(bar).click();
    window.dispatchEvent(new Event("pebble-studio:capture-record"));
    await flush();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Still saving the last GIF");
    // (Bars from earlier tests also listen on window, so count this bar's state, not gifs.)
    expect(recBtn(bar).classList.contains("is-working")).toBe(true);
    expect(recBtn(bar).textContent).toContain("Encoding");
  });
});
