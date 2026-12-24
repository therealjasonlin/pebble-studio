// @vitest-environment jsdom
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
  it("fit sizes the case with a 24 px margin", () => {
    const m = frameModel("emery");
    expect(fitCaseScale(m, { w: 600, h: 600 })).toBeCloseTo(Math.min(552 / m.caseBox.w, 552 / m.caseBox.h), 10);
  });
});
