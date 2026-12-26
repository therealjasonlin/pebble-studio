import { describe, it, expect, vi, afterEach } from "vitest";
import { makeReadyGate } from "../../src/main/readyGate.js";
import { makeGatedLangGetter, LANG_STILL_STARTING } from "../../src/main/langBackendWait.js";
import type { DriverKind } from "../../src/main/backend/driverFactory.js";
import { makeLangHandlers, LANG_NOT_SUPPORTED } from "../../src/main/langIpc.js";

afterEach(() => vi.useRealTimers());

describe("makeGatedLangGetter (startup race)", () => {
  it("a request issued before init resolves with the controller once init sets windows-native", async () => {
    const gate = makeReadyGate();
    let kind: DriverKind | null = null;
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
  it("timeout logs and returns still-starting", async () => {
    vi.useFakeTimers();
    const gate = makeReadyGate();
    const log = vi.fn();
    const get = makeGatedLangGetter({ gate, getKind: () => null, build: async () => ({}) as never, log });
    const h = makeLangHandlers({ getController: get, getFwVersion: async () => "4.4", pickPblFile: async () => null });
    const cat = h.catalog("basalt");
    const inst = h.install("basalt", { source: "sideload", path: "C:\\x.pbl" });
    await vi.advanceTimersByTimeAsync(15000);
    expect(await cat).toEqual({ entries: [], catalogUnavailable: true, error: LANG_STILL_STARTING });
    expect(await inst).toEqual({ error: "Still starting — try again in a moment" });
    expect(log).toHaveBeenCalledWith("[lang] backend not ready after 15000 ms");
    expect(LANG_STILL_STARTING).not.toBe(LANG_NOT_SUPPORTED);
  });
  it("failed init gives waiters the real error", async () => {
    const gate = makeReadyGate();
    const build = vi.fn(async () => ({}) as never);
    const get = makeGatedLangGetter({ gate, getKind: () => null, build, timeoutMs: 15000 });
    const h = makeLangHandlers({ getController: get, getFwVersion: async () => "4.4", pickPblFile: async () => null });
    const p = h.install("basalt", { source: "sideload", path: "C:\\x.pbl" });
    gate.fail("Couldn't find the bundled emulator.");
    expect(await p).toEqual({ error: "Couldn't find the bundled emulator." });
    expect(await h.catalog("basalt")).toMatchObject({ entries: [], error: "Couldn't find the bundled emulator." });
    expect(await h.active("basalt")).toBeNull();
    expect(build).not.toHaveBeenCalled();
  });
});
