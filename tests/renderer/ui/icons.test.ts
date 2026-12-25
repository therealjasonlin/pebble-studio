// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { icon, ICON_NAMES } from "../../../src/renderer/ui/icons";

describe("icons", () => {
  it("builds a 24-grid stroked svg for every name", () => {
    for (const n of ICON_NAMES) {
      const s = icon(n);
      expect(s.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(s.getAttribute("stroke")).toBe("currentColor");
      expect(s.getAttribute("stroke-width")).toBe("1.6");
      expect(s.getAttribute("stroke-linecap")).toBe("round");
      expect(s.getAttribute("stroke-linejoin")).toBe("round");
      expect(s.getAttribute("fill")).toBe("none");
      expect(s.querySelector("path,circle,rect,line,polyline")).not.toBeNull();
    }
  });
  it("is hidden from assistive tech unless labelled", () => {
    expect(icon("trash").getAttribute("aria-hidden")).toBe("true");
    const l = icon("trash", { label: "Remove" });
    expect(l.getAttribute("role")).toBe("img");
    expect(l.getAttribute("aria-label")).toBe("Remove");
    expect(l.getAttribute("aria-hidden")).toBeNull();
  });
  it("sizes from opts, default 16", () => {
    expect(icon("gear").getAttribute("width")).toBe("16");
    expect(icon("gear", { size: 20 }).getAttribute("width")).toBe("20");
    expect(icon("gear", { size: 20 }).getAttribute("height")).toBe("20");
  });
  it("has no min/max and has 23 names", () => {
    expect(ICON_NAMES).toHaveLength(23);
    expect(ICON_NAMES).not.toContain("min" as never);
    expect(ICON_NAMES).not.toContain("max" as never);
  });
});
