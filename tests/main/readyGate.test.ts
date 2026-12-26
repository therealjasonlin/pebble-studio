import { describe, it, expect, vi, afterEach } from "vitest";
import { makeReadyGate } from "../../src/main/readyGate.js";

afterEach(() => vi.useRealTimers());

describe("makeReadyGate", () => {
  it("waiters resolve true when opened", async () => {
    const g = makeReadyGate();
    const p = g.wait(1000);
    g.open();
    expect(await p).toBe(true);
  });
  it("resolves immediately once open", async () => {
    const g = makeReadyGate();
    g.open();
    expect(await g.wait(1000)).toBe(true);
  });
  it("resolves false on timeout, without hanging", async () => {
    vi.useFakeTimers();
    const g = makeReadyGate();
    const p = g.wait(15000);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await p).toBe(false);
  });
  it("a late open after timeout is harmless", async () => {
    vi.useFakeTimers();
    const g = makeReadyGate();
    const p = g.wait(10);
    await vi.advanceTimersByTimeAsync(10);
    expect(await p).toBe(false);
    g.open();
    expect(await g.wait(10)).toBe(true);
  });
  it("fail() releases waiters and records the error", async () => {
    const g = makeReadyGate();
    const p = g.wait(1000);
    expect(g.error()).toBeNull();
    g.fail("boom");
    expect(await p).toBe(true);
    expect(g.isOpen()).toBe(true);
    expect(g.error()).toBe("boom");
  });
  it("a later successful open clears a recorded failure", () => {
    const g = makeReadyGate();
    g.fail("boom");
    g.open();
    expect(g.error()).toBeNull();
  });
});
