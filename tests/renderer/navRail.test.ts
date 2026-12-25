// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { NavRail } from "../../src/renderer/components/NavRail.js";

describe("NavRail dot", () => {
  it("nav rail dot shows and clears", () => {
    const rail = new NavRail(
      [{ id: "apps", label: "Apps", icon: "apps" as never }, { id: "settings", label: "Settings", icon: "settings" as never }],
      () => {},
    );
    const dot = rail.el.querySelector<HTMLElement>('[data-nav="settings"] .nav-dot')!;
    expect(dot.hidden).toBe(true);
    rail.setDot("settings", true);
    expect(dot.hidden).toBe(false);
    rail.setDot("settings", false);
    expect(dot.hidden).toBe(true);
  });
});
