// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { switchControl } from "../../../src/renderer/ui/switchControl";

describe("switchControl", () => {
  it("is role=switch, writes On/Off beside it, and toggles on click", () => {
    const on = vi.fn();
    const w = switchControl({ label: "Backlight", checked: false, onChange: on });
    const sw = w.el.querySelector("[role=switch]") as HTMLElement;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(w.el.textContent).toContain("Off");
    expect(w.el.textContent).toContain("Backlight");
    sw.click();
    expect(on).toHaveBeenCalledWith(true);
    expect(w.checked).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(w.el.textContent).toContain("On");
    sw.click();
    expect(on).toHaveBeenLastCalledWith(false);
  });
  it("is a real button so Space and Enter toggle it, and the word is aria-hidden", () => {
    const w = switchControl({ label: "x", checked: true, onChange: () => {} });
    const sw = w.el.querySelector("[role=switch]") as HTMLElement;
    expect(sw.tagName).toBe("BUTTON");
    expect(w.el.querySelector(".ui-switch__word")!.getAttribute("aria-hidden")).toBe("true");
  });
  it("set() updates without firing onChange", () => {
    const on = vi.fn();
    const w = switchControl({ label: "x", checked: false, onChange: on });
    w.set(true);
    expect(w.checked).toBe(true);
    expect(w.el.textContent).toContain("On");
    expect(on).not.toHaveBeenCalled();
  });
});
