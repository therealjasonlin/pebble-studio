import { describe, it, expect } from "vitest";
import { frameModel } from "../../src/renderer/chrome/frames.js";
import { frameLayout, fitCaseScale } from "../../src/renderer/chrome/frameLayout.js";

describe("frameLayout", () => {
  it("screen host sits at -vb*scale from the layer origin", () => {
    const m = frameModel("emery"); const L = frameLayout(m, 2, { w: 2000, h: 2000 });
    expect(L.screen.left - L.layer.left).toBeCloseTo(60 * 2, 5);
    expect(L.screen.top - L.layer.top).toBeCloseTo(150 * 2, 5);
    expect(L.screen.w).toBe(400); expect(L.screen.h).toBe(456);
    expect(L.layer.w).toBe(640); expect(L.layer.h).toBe(1048);
  });
  it("centres the case, not the straps, in the stage", () => {
    const m = frameModel("emery"); const L = frameLayout(m, 1, { w: 800, h: 700 });
    const cx = L.layer.left + (m.caseBox.x - m.vb.x) + m.caseBox.w / 2;
    const cy = L.layer.top + (m.caseBox.y - m.vb.y) + m.caseBox.h / 2;
    expect(cx).toBeCloseTo(400, 5); expect(cy).toBeCloseTo(350, 5);
  });
  it("puts the case edge at 24 px on an axis that overflows the stage", () => {
    const m = frameModel("emery"); const L = frameLayout(m, 3, { w: 800, h: 700 });
    expect(L.layer.left + (m.caseBox.x - m.vb.x) * 3).toBeCloseTo(24, 5);
    expect(L.layer.top + (m.caseBox.y - m.vb.y) * 3).toBeCloseTo(24, 5);
  });
  it("fit sizes the case plus a 25% strap stub above and below with a 24 px margin", () => {
    const m = frameModel("emery");
    const h = Math.min(m.caseBox.h * 1.5, m.vb.h);
    expect(fitCaseScale(m, { w: 600, h: 600 })).toBeCloseTo(Math.min(552 / m.caseBox.w, 552 / h), 10);
  });
  it.each(["gabbro", "emery"] as const)("fit leaves room for strap stubs on a 600x500 stage (%s)", (p) => {
    const m = frameModel(p);
    const s = fitCaseScale(m, { w: 600, h: 500 });
    expect(m.caseBox.h * s).toBeLessThanOrEqual((500 - 48) / 1.5 + 1e-9);
    expect(m.caseBox.w * s).toBeLessThanOrEqual(600 - 48 + 1e-9);
  });
  it("fit is height-bound on a wide stage, clamped to the full frame", () => {
    for (const p of ["aplite", "basalt", "chalk", "diorite", "emery", "flint", "gabbro"] as const) {
      const m = frameModel(p);
      const s = fitCaseScale(m, { w: 4000, h: 900 });
      expect(Math.min(m.caseBox.h * 1.5, m.vb.h) * s).toBeCloseTo(900 - 48, 6);
    }
  });
});
