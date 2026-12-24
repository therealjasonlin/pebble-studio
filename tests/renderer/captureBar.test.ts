// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("gif.js", () => ({ default: class { on(): void {} addFrame(): void {} render(): void {} } }));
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
});
