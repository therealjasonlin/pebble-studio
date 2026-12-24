// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { scheduleFaceThumb } from "../../src/renderer/thumbCapture";
import type { LibraryEntry } from "../../src/shared/types";

const PNG = new Uint8Array([137, 80, 78, 71]);
const FACE: LibraryEntry = {
  path: "C:/a.pbw",
  info: { uuid: "11111111-2222-3333-4444-555555555555", name: "A", version: "1.0", kind: "face", platforms: [], configurable: false },
};
function mkDeps(over: Record<string, unknown> = {}) {
  return {
    stillRunning: vi.fn().mockReturnValue(true),
    snapshot: vi.fn().mockResolvedValue(PNG),
    save: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn(),
    ...over,
  };
}

describe("scheduleFaceThumb", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("saves a capture 2 s after a face comes to the front", async () => {
    const deps = mkDeps();
    scheduleFaceThumb(FACE, deps);
    vi.advanceTimersByTime(1999);
    expect(deps.snapshot).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(deps.save).toHaveBeenCalledWith(FACE.info!.uuid, PNG);
    expect(deps.refresh).toHaveBeenCalled();
  });

  it("skips apps", async () => {
    const deps = mkDeps();
    scheduleFaceThumb({ ...FACE, info: { ...FACE.info!, kind: "app" } }, deps);
    await vi.advanceTimersByTimeAsync(5000);
    expect(deps.snapshot).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("skips when another app took the front", async () => {
    const deps = mkDeps({ stillRunning: vi.fn().mockReturnValue(false) });
    scheduleFaceThumb(FACE, deps);
    await vi.advanceTimersByTimeAsync(2000);
    expect(deps.stillRunning).toHaveBeenCalledWith(FACE.path);
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("skips a null snapshot", async () => {
    const deps = mkDeps({ snapshot: vi.fn().mockResolvedValue(null) });
    scheduleFaceThumb(FACE, deps);
    await vi.advanceTimersByTimeAsync(2000);
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.refresh).not.toHaveBeenCalled();
  });

  it("cancel stops the capture, and a failing save does not throw or refresh", async () => {
    const a = mkDeps();
    scheduleFaceThumb(FACE, a)();
    await vi.advanceTimersByTimeAsync(3000);
    expect(a.snapshot).not.toHaveBeenCalled();
    const b = mkDeps({ save: vi.fn().mockRejectedValue(new Error("x")) });
    scheduleFaceThumb(FACE, b);
    await vi.advanceTimersByTimeAsync(2000);
    expect(b.refresh).not.toHaveBeenCalled();
  });
});

import { isBlankFrame } from "../../src/renderer/thumbCapture";

describe("isBlankFrame", () => {
  const px = (...p: number[][]) => new Uint8ClampedArray(p.flat());
  it("is blank when every pixel is the same colour", () => {
    expect(isBlankFrame(px([0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255]))).toBe(true);
    expect(isBlankFrame(px([9, 9, 9, 255], [9, 9, 9, 255]))).toBe(true);
  });
  it("is blank when fully transparent or empty", () => {
    expect(isBlankFrame(px([1, 2, 3, 0], [4, 5, 6, 0]))).toBe(true);
    expect(isBlankFrame(new Uint8ClampedArray(0))).toBe(true);
  });
  it("ignores transparent (masked) pixels when comparing", () => {
    expect(isBlankFrame(px([0, 0, 0, 0], [5, 5, 5, 255], [5, 5, 5, 255]))).toBe(true);
  });
  it("is not blank when any opaque pixel differs", () => {
    expect(isBlankFrame(px([0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 1, 255]))).toBe(false);
  });
});

describe("scheduleFaceThumb races", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("newest schedule wins when the caller cancels the previous one", async () => {
    const deps = mkDeps();
    const cancel = scheduleFaceThumb(FACE, deps);
    await vi.advanceTimersByTimeAsync(1000);
    cancel();
    scheduleFaceThumb(FACE, deps);
    await vi.advanceTimersByTimeAsync(5000);
    expect(deps.save).toHaveBeenCalledTimes(1);
  });

  it("cancel while the snapshot is in flight saves nothing", async () => {
    let resolve!: (v: Uint8Array) => void;
    const deps = mkDeps({ snapshot: vi.fn().mockReturnValue(new Promise<Uint8Array>((r) => (resolve = r))) });
    const cancel = scheduleFaceThumb(FACE, deps);
    await vi.advanceTimersByTimeAsync(2000);
    expect(deps.snapshot).toHaveBeenCalled();
    cancel();
    resolve(PNG);
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.refresh).not.toHaveBeenCalled();
  });

  it("stillRunning flipping false during the snapshot saves nothing", async () => {
    let running = true;
    let resolve!: (v: Uint8Array) => void;
    const deps = mkDeps({
      stillRunning: vi.fn(() => running),
      snapshot: vi.fn().mockReturnValue(new Promise<Uint8Array>((r) => (resolve = r))),
    });
    scheduleFaceThumb(FACE, deps);
    await vi.advanceTimersByTimeAsync(2000);
    running = false;
    resolve(PNG);
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.save).not.toHaveBeenCalled();
  });
});
