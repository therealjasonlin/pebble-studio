import { describe, it, expect, vi, afterEach } from "vitest";
import { makeReadyGate } from "../../src/main/readyGate.js";
import { makeGatedLangGetter } from "../../src/main/langBackendWait.js";

afterEach(() => vi.useRealTimers());

describe("makeGatedLangGetter (startup race)", () => {
  it("a request issued before init resolves with the controller once init sets windows-native", async () => {
    const gate = makeReadyGate();
    let kind: string | null = null;
    const ctl = { id: "ctl" };
    const get = makeGatedLangGetter({ gate, getKind: () => kind, build: async () => ctl, timeoutMs: 15000 });
    const p = get();
    kind = "windows-native";
    gate.open();
    expect(await p).toBe(ctl);
  });
  it("still returns null for a wsl backend after init", async () => {
    const gate = makeReadyGate();
    const build = vi.fn(async () => ({}));
    const get = makeGatedLangGetter({ gate, getKind: () => "wsl", build, timeoutMs: 15000 });
    gate.open();
    expect(await get()).toBeNull();
    expect(build).not.toHaveBeenCalled();
  });
  it("returns null (no hang) when init fails and the gate is released", async () => {
    const gate = makeReadyGate();
    const get = makeGatedLangGetter({ gate, getKind: () => null, build: async () => ({}), timeoutMs: 15000 });
    const p = get();
    gate.open();
    expect(await p).toBeNull();
  });
  it("returns null after the timeout if init never finishes", async () => {
    vi.useFakeTimers();
    const gate = makeReadyGate();
    const get = makeGatedLangGetter({ gate, getKind: () => null, build: async () => ({}), timeoutMs: 15000 });
    const p = get();
    await vi.advanceTimersByTimeAsync(15000);
    expect(await p).toBeNull();
  });
});
