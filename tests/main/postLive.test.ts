import { describe, it, expect, vi } from "vitest";
import { kickBatteryThenTime } from "../../src/main/postLive.js";

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe("kickBatteryThenTime (runPostLive's battery + time re-assert)", () => {
  it("post-live does not wait for battery", async () => {
    let resolveBattery!: () => void;
    const battery = { reassert: vi.fn(() => new Promise<void>((r) => { resolveBattery = r; })) };
    const applyTime = vi.fn();
    const ret = kickBatteryThenTime(battery, applyTime, () => {});
    expect(ret).toBeUndefined(); // returns at once, nothing to await
    expect(battery.reassert).toHaveBeenCalledTimes(1);
    await flush();
    expect(applyTime).not.toHaveBeenCalled(); // battery-then-time order kept
    resolveBattery();
    await flush();
    expect(applyTime).toHaveBeenCalledTimes(1);
  });

  it("still pushes the time when the battery re-assert fails", async () => {
    const battery = { reassert: vi.fn(() => Promise.reject(new Error("bridge down"))) };
    const applyTime = vi.fn();
    const log = vi.fn();
    kickBatteryThenTime(battery, applyTime, log);
    await flush();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain("bridge down");
    expect(applyTime).toHaveBeenCalledTimes(1);
  });

  it("logs (never leaks) a throw from the time push", async () => {
    const battery = { reassert: vi.fn(() => Promise.resolve()) };
    const log = vi.fn();
    kickBatteryThenTime(battery, () => { throw new Error("time boom"); }, log);
    await flush();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain("time boom");
  });

  it("skips the time push when the boot was stopped meanwhile", async () => {
    let resolveBattery!: () => void;
    const battery = { reassert: vi.fn(() => new Promise<void>((r) => { resolveBattery = r; })) };
    const applyTime = vi.fn();
    const token = { cancelled: false };
    kickBatteryThenTime(battery, applyTime, () => {}, () => token.cancelled);
    token.cancelled = true; // Stop lands during the battery retry window
    resolveBattery();
    await flush();
    expect(applyTime).not.toHaveBeenCalled();
  });
});
