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
