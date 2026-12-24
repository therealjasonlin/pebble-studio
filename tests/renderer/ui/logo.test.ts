// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { logoSvg, logoMark } from "../../../src/renderer/ui/logo";

describe("logo", () => {
  it("draws the Steel and sky mark", () => {
    const s = logoSvg(256);
    expect(s).toContain('viewBox="0 0 256 256"');
    for (const c of ["#30353B", "#15171A", "#1EA7E4", "#0055AA", "#00AAFF"]) expect(s).toContain(c);
    expect(s).toMatch(/rx="56"/);
  });
  it("uses unique gradient ids per prefix", () => {
    expect(logoSvg(22, "a")).not.toEqual(logoSvg(22, "b"));
  });
  it("logoMark wraps the svg in an aria-hidden span", () => {
    const m = logoMark(22);
    expect(m.tagName).toBe("SPAN");
    expect(m.classList.contains("logo-mark")).toBe(true);
    expect(m.getAttribute("aria-hidden")).toBe("true");
    expect(m.querySelector("svg")?.getAttribute("width")).toBe("22");
  });
  it("gives each logoMark its own ids", () => {
    const a = logoMark(22).querySelector("linearGradient")!.id;
    const b = logoMark(22).querySelector("linearGradient")!.id;
    expect(a).not.toEqual(b);
  });
});
