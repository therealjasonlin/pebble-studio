// #18: which tab each settings section lives on.
import { describe, it, expect } from "vitest";
import { SETTINGS_LAYOUT } from "../../src/renderer/components/settingsLayout.js";

describe("SETTINGS_LAYOUT", () => {
  it("puts watch-testing settings on the Emulator tab and Captures on the Capture tab", () => {
    expect(SETTINGS_LAYOUT).toEqual({
      emulator: ["time", "battery", "sim", "mic", "language"],
      settings: ["appearance", "watch", "health", "sdk", "keyboard", "advanced"],
      capture: ["capture"],
    });
  });

  it("emulator order includes mic before language", () => {
    const e = SETTINGS_LAYOUT.emulator;
    expect(e.indexOf("mic")).toBeGreaterThan(-1);
    expect(e.indexOf("mic")).toBeLessThan(e.indexOf("language"));
  });

  it("places every section exactly once", () => {
    const all = [...SETTINGS_LAYOUT.emulator, ...SETTINGS_LAYOUT.settings, ...SETTINGS_LAYOUT.capture];
    expect(all).toHaveLength(12);
    expect(new Set(all).size).toBe(12);
  });
});
