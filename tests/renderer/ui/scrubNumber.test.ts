// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { scrubNumber } from "../../../src/renderer/ui/scrubNumber";

if (typeof (globalThis as any).PointerEvent === "undefined") {
  (globalThis as any).PointerEvent = class extends MouseEvent {};
}

const make = (extra: Partial<Parameters<typeof scrubNumber>[0]> = {}) => {
  const on = vi.fn();
  const n = scrubNumber({ label: "Battery", value: 50, min: 0, max: 100, step: 5, pxPerStep: 4, format: (v) => `${v}%`, onChange: on, ...extra });
  document.body.append(n.el);
  const h = n.el.querySelector("[role=slider]") as HTMLElement;
  const key = (k: string) => h.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  return { on, n, h, key };
};

describe("scrubNumber", () => {
  it("drags horizontally in steps, clamps, fires onChange on release; arrows step", () => {
    const { on, n, h } = make();
    expect(h.getAttribute("aria-valuenow")).toBe("50");
    h.dispatchEvent(new PointerEvent("pointerdown", { clientX: 100, bubbles: true }));
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: 112, bubbles: true }));
    expect(n.value).toBe(65);
    expect(h.textContent).toBe("65%");
    expect(on).not.toHaveBeenCalled();
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: 1000, bubbles: true }));
    expect(n.value).toBe(100);
    h.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    expect(on).toHaveBeenLastCalledWith(100);
    h.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(n.value).toBe(95);
    expect(h.textContent).toBe("95%");
  });
  it("ignores moves when not dragging", () => {
    const { n, h } = make();
    h.dispatchEvent(new PointerEvent("pointermove", { clientX: 500, bubbles: true }));
    expect(n.value).toBe(50);
  });
  it("keys: Up/Right raise, Down/Left lower, Page 10x, Home/End; each fires onChange", () => {
    const { on, n, key } = make();
    key("ArrowUp"); expect(n.value).toBe(55);
    key("ArrowRight"); expect(n.value).toBe(60);
    key("ArrowDown"); expect(n.value).toBe(55);
    key("PageUp"); expect(n.value).toBe(100);
    key("PageDown"); expect(n.value).toBe(50);
    key("Home"); expect(n.value).toBe(0);
    key("End"); expect(n.value).toBe(100);
    expect(on).toHaveBeenCalledTimes(7);
  });
  it("does not fire onChange when a key leaves the value unchanged", () => {
    const { on, key } = make({ value: 100 });
    key("ArrowUp");
    expect(on).not.toHaveBeenCalled();
  });
  it("syncs aria and snaps to the step relative to min; set() clamps silently", () => {
    const { on, n, h } = make({ min: 1, max: 10, step: 2, value: 1, format: (v) => `${v}×` });
    expect(h.getAttribute("aria-valuemin")).toBe("1");
    expect(h.getAttribute("aria-valuemax")).toBe("10");
    n.set(4.2);
    expect(n.value).toBe(5);
    expect(h.getAttribute("aria-valuenow")).toBe("5");
    expect(h.getAttribute("aria-valuetext")).toBe("5×");
    n.set(999);
    expect(n.value).toBe(9);
    n.set(-5);
    expect(n.value).toBe(1);
    expect(on).not.toHaveBeenCalled();
    expect(h.getAttribute("aria-label")).toBe("Battery");
  });
});
