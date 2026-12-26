import { describe, it, expect, vi } from "vitest";
import { makePhoneHandlers, pausedGuard, phonePaused, type PhoneIpcDeps } from "../../src/main/phoneIpc.js";
import { PHONE_PAUSED } from "../../src/main/backend/phoneLink.js";
import type { PhoneLinkStatus } from "../../src/shared/phone.js";
import { makeReadyGate } from "../../src/main/readyGate.js";
import { STILL_STARTING } from "../../src/main/readyGate.js";

function deps(over: Partial<PhoneIpcDeps> = {}): PhoneIpcDeps & { link: { [k: string]: ReturnType<typeof vi.fn> } } {
  const st: PhoneLinkStatus = { state: "idle" };
  const link = {
    status: vi.fn(() => st),
    connectUsb: vi.fn(async (_s?: string) => ({ state: "waiting", label: "Pixel 8" } as PhoneLinkStatus)),
    disconnect: vi.fn(async () => st),
  };
  const gate = makeReadyGate();
  gate.open();
  return { link, pickAdb: vi.fn(async () => "C:\\pt\\adb.exe"), setAdbPath: vi.fn(), gate, timeoutMs: 1000, ...over } as never;
}

describe("makePhoneHandlers", () => {
  it("status and disconnect delegate", async () => {
    const d = deps();
    const h = makePhoneHandlers(d);
    expect(h.status()).toEqual({ state: "idle" });
    expect(await h.disconnect()).toEqual({ state: "idle" });
    expect(d.link.disconnect).toHaveBeenCalledOnce();
  });

  it("connectUsb delegates with no serial or a valid serial", async () => {
    const d = deps();
    const h = makePhoneHandlers(d);
    expect(await h.connectUsb(undefined)).toEqual({ state: "waiting", label: "Pixel 8" });
    expect(d.link.connectUsb).toHaveBeenLastCalledWith(undefined);
    await h.connectUsb("emulator-5554");
    expect(d.link.connectUsb).toHaveBeenLastCalledWith("emulator-5554");
    await h.connectUsb("192.168.1.5:5555");
    expect(d.link.connectUsb).toHaveBeenLastCalledWith("192.168.1.5:5555");
  });

  it("connectUsb rejects a bad serial without delegating", async () => {
    const d = deps();
    const h = makePhoneHandlers(d);
    for (const bad of ["S; rm", "", "a".repeat(65), 42, { serial: "x" }]) {
      await expect(h.connectUsb(bad)).rejects.toThrow(/invalid phone:connectUsb/);
    }
    expect(d.link.connectUsb).not.toHaveBeenCalled();
  });

  it("pickAdb saves the chosen adb.exe and returns status", async () => {
    const d = deps();
    const h = makePhoneHandlers(d);
    expect(await h.pickAdb()).toEqual({ state: "idle" });
    expect(d.setAdbPath).toHaveBeenCalledWith("C:\\pt\\adb.exe");
  });

  it("pickAdb cancel saves nothing", async () => {
    const d = deps({ pickAdb: vi.fn(async () => null) });
    expect(await makePhoneHandlers(d).pickAdb()).toEqual({ state: "idle" });
    expect(d.setAdbPath).not.toHaveBeenCalled();
  });

  it("pickAdb refuses a file that isn't adb.exe", async () => {
    const d = deps({ pickAdb: vi.fn(async () => "C:\\x\\evil.exe") });
    await expect(makePhoneHandlers(d).pickAdb()).rejects.toThrow(/adb\.exe/);
    expect(d.setAdbPath).not.toHaveBeenCalled();
  });
});

describe("pausedGuard", () => {
  it("throws PHONE_PAUSED only when connected", () => {
    expect(() => pausedGuard({ isConnected: () => false, isActive: () => false })).not.toThrow();
    expect(() => pausedGuard({ isConnected: () => true, isActive: () => true })).toThrow(PHONE_PAUSED);
    expect(phonePaused({ isConnected: () => true })).toBe(PHONE_PAUSED);
    expect(phonePaused({ isConnected: () => false })).toBeNull();
  });

  it("paused guard refuses while waiting", () => {
    // Waiting (or still connecting): the phone can take over at any moment, so an install must not start.
    expect(() => pausedGuard({ isConnected: () => false, isActive: () => true })).toThrow(PHONE_PAUSED);
  });
});

describe("connectUsb waits on backend init", () => {
  it("connectUsb after failed init shows the init error", async () => {
    const gate = makeReadyGate();
    gate.fail("Couldn't find the emulator.");
    const d = deps({ gate });
    expect(await makePhoneHandlers(d).connectUsb(undefined)).toEqual({ state: "error", message: "Couldn't find the emulator." });
    expect(d.link.connectUsb).not.toHaveBeenCalled();
  });

  it("connectUsb before init finishes answers still-starting", async () => {
    vi.useFakeTimers();
    try {
      const d = deps({ gate: makeReadyGate(), timeoutMs: 50 });
      const p = makePhoneHandlers(d).connectUsb(undefined);
      await vi.advanceTimersByTimeAsync(50);
      expect(await p).toEqual({ state: "error", message: STILL_STARTING });
      expect(d.link.connectUsb).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
