// v3.6.0 Task 4: the pure watch-switch motion values.
import { describe, it, expect } from "vitest";
import { switchDirection, switchKeyframes } from "../../src/renderer/components/switchMotion.js";
import type { PlatformId } from "../../src/shared/types.js";

const ORDER: readonly PlatformId[] = ["aplite", "basalt", "chalk", "diorite", "emery", "flint", "gabbro"];

describe("switchDirection", () => {
  it("later model slides left", () => {
    expect(switchDirection("basalt", "emery", ORDER)).toBe(1);
    expect(switchDirection("emery", "basalt", ORDER)).toBe(-1);
    // Same or unknown platform: the default forward direction.
    expect(switchDirection("chalk", "chalk", ORDER)).toBe(1);
    expect(switchDirection("nope" as PlatformId, "chalk", ORDER)).toBe(1);
    expect(switchDirection("chalk", "nope" as PlatformId, ORDER)).toBe(1);
  });
});

describe("switchKeyframes", () => {
  it("switch keyframes use the spec values", () => {
    const fwd = switchKeyframes(1);
    expect(fwd.out).toEqual([
      { opacity: 1, transform: "translateX(0px) scale(1)" },
      { opacity: 0, transform: "translateX(-40px) scale(0.94)" },
    ]);
    expect(fwd.in).toEqual([
      { opacity: 0, transform: "translateX(40px) scale(0.94)", offset: 0 },
      { opacity: 1, transform: "translateX(0px) scale(1.02)", offset: 0.7 },
      { opacity: 1, transform: "translateX(0px) scale(1)", offset: 1 },
    ]);
    expect(fwd.outOpts).toEqual({ duration: 200, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" });
    expect(fwd.inOpts).toEqual({ duration: 360, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" });

    const back = switchKeyframes(-1);
    expect(back.out[1]).toEqual({ opacity: 0, transform: "translateX(40px) scale(0.94)" });
    expect(back.in[0]).toEqual({ opacity: 0, transform: "translateX(-40px) scale(0.94)", offset: 0 });
  });
});
