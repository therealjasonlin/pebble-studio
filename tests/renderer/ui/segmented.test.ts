// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { segmented } from "../../../src/renderer/ui/segmented";

const make = () => {
  const on = vi.fn();
  const s = segmented({ label: "Filter", value: "all", onChange: on,
    options: [{ value: "all", label: "All" }, { value: "face", label: "Watchfaces" }, { value: "app", label: "Apps" }] });
  document.body.append(s.el);
  const radios = () => Array.from(s.el.querySelectorAll<HTMLElement>("[role=radio]"));
  const key = (i: number, k: string) => radios()[i].dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  return { on, s, radios, key };
};

describe("segmented", () => {
  it("is a radiogroup; arrows move and fire onChange", () => {
    const { on, s, radios, key } = make();
    expect(s.el.getAttribute("role")).toBe("radiogroup");
    expect(s.el.getAttribute("aria-label")).toBe("Filter");
    expect(radios()[0].getAttribute("aria-checked")).toBe("true");
    key(0, "ArrowRight");
    expect(on).toHaveBeenCalledWith("face");
    expect(s.value).toBe("face");
  });
  it("uses a roving tabindex", () => {
    const { radios, key } = make();
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    key(0, "ArrowRight");
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });
  it("wraps with arrows and jumps with Home/End", () => {
    const { s, key } = make();
    key(0, "ArrowLeft"); expect(s.value).toBe("app");
    key(2, "ArrowDown"); expect(s.value).toBe("all");
    key(0, "ArrowUp"); expect(s.value).toBe("app");
    key(2, "Home"); expect(s.value).toBe("all");
    key(0, "End"); expect(s.value).toBe("app");
  });
  it("selects on click and moves focus with keys", () => {
    const { on, s, radios, key } = make();
    radios()[2].click();
    expect(s.value).toBe("app");
    expect(on).toHaveBeenLastCalledWith("app");
    key(2, "Home");
    expect(document.activeElement).toBe(radios()[0]);
  });
  it("set() updates without firing onChange", () => {
    const { on, s, radios } = make();
    s.set("face");
    expect(s.value).toBe("face");
    expect(radios()[1].getAttribute("aria-checked")).toBe("true");
    expect(on).not.toHaveBeenCalled();
  });
  it("measures the indicator from the checked radio, and re-measures when resized", () => {
    let cb: () => void = () => {};
    const observed: Element[] = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(f: () => void) { cb = f; }
      observe(e: Element) { observed.push(e); }
      disconnect() {}
    });
    try {
      const { s, radios } = make();
      const ind = s.el.querySelector<HTMLElement>(".ui-seg__ind")!;
      expect(observed).toContain(s.el);
      const dims = [[0, 40], [40, 90], [130, 50]];
      radios().forEach((r, i) => {
        Object.defineProperty(r, "offsetLeft", { value: dims[i][0], configurable: true });
        Object.defineProperty(r, "offsetWidth", { value: dims[i][1], configurable: true });
      });
      cb(); // observer fires once attached/laid out
      expect(ind.style.width).toBe("40px");
      expect(ind.style.transform).toBe("translateX(0px)");
      s.set("face");
      expect(ind.style.width).toBe("90px");
      expect(ind.style.transform).toBe("translateX(40px)");
      radios()[2].click();
      expect(ind.style.width).toBe("50px");
      expect(ind.style.transform).toBe("translateX(130px)");
    } finally { vi.unstubAllGlobals(); }
  });
});
