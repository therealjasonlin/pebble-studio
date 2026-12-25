import { describe, it, expect } from "vitest";
import { boardHasMic, FORM_KEYS, MIC_BOARDS } from "../../src/shared/phone.js";

describe("phone contract", () => {
  it("boardHasMic is true only for mic boards", () => {
    for (const b of ["emery", "gabbro", "flint"]) expect(boardHasMic(b)).toBe(true);
    expect(boardHasMic("basalt")).toBe(false);
    expect(boardHasMic(null)).toBe(false);
    expect(MIC_BOARDS).toHaveLength(3);
  });
  it("FORM_KEYS covers every form", () => {
    expect(Object.keys(FORM_KEYS).sort()).toEqual(
      ["calendar", "music", "notifications", "phone", "slots", "weather"],
    );
  });
});
