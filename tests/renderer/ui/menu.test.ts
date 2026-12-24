// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { placeMenu, openMenu } from "../../../src/renderer/ui/menu";

const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
const mk = (n = 3, extra: Partial<Parameters<typeof openMenu>[0]> = {}) => {
  const trigger = document.createElement("button");
  document.body.append(trigger); trigger.focus();
  const sel = Array.from({ length: n }, () => vi.fn());
  const closed = vi.fn();
  const m = openMenu({ anchor: trigger, label: "Model", onClose: closed, items: sel.map((s, i) => ({ id: "i" + i, label: ["Apple", "Banana", "Avocado"][i] ?? "X" + i, onSelect: s })), ...extra });
  return { trigger, sel, closed, m };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  document.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(1000);
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("placeMenu", () => {
  it("opens below-left of the anchor, growing from its top-left", () => {
    expect(placeMenu({ x: 100, y: 50, w: 80, h: 30 }, { w: 200, h: 150 }, { w: 1280, h: 800 }))
      .toEqual({ x: 100, y: 86, originX: "left", originY: "top" });
  });
  it("flips up near the bottom edge and left near the right edge", () => {
    expect(placeMenu({ x: 1200, y: 760, w: 60, h: 30 }, { w: 200, h: 150 }, { w: 1280, h: 800 }))
      .toEqual({ x: 1060, y: 604, originX: "right", originY: "bottom" });
  });
  it("clamps right-aligned x to 8 and treats a point as zero-size", () => {
    expect(placeMenu({ x: 50, y: 10, w: 0, h: 0 }, { w: 200, h: 50 }, { w: 220, h: 800 }).x).toBe(8);
  });
});

describe("openMenu", () => {
  it("keyboard: arrows, Home/End, Enter selects, closes and returns focus", () => {
    const { trigger, sel, closed, m } = mk();
    const items = m.el.querySelectorAll<HTMLElement>("[role=menuitem],[role=menuitemradio]");
    expect(m.el.getAttribute("role")).toBe("menu");
    expect(m.el.getAttribute("aria-label")).toBe("Model");
    expect(document.activeElement).toBe(items[0]);
    key(m.el, "End"); expect(document.activeElement).toBe(items[2]);
    key(m.el, "ArrowUp"); expect(document.activeElement).toBe(items[1]);
    key(m.el, "Enter");
    expect(sel[1]).toHaveBeenCalled();
    vi.advanceTimersByTime(140);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ui-menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("checked items are menuitemradio with a check icon", () => {
    const t = document.createElement("button"); document.body.append(t);
    const m = openMenu({ anchor: t, label: "L", items: [
      { id: "a", label: "A", checked: true, onSelect: vi.fn() }, { id: "b", label: "B", checked: false, onSelect: vi.fn() }] });
    const r = m.el.querySelectorAll("[role=menuitemradio]");
    expect(r[0].getAttribute("aria-checked")).toBe("true");
    expect(r[0].querySelector("svg")).not.toBeNull();
    expect(r[1].querySelector("svg")).toBeNull();
  });

  it("focuses the checked item when there is one, else the first", () => {
    const t = document.createElement("button"); document.body.append(t);
    const m = openMenu({ anchor: t, label: "L", items: [
      { id: "a", label: "A", checked: false, onSelect: vi.fn() },
      { id: "b", label: "B", checked: true, onSelect: vi.fn() },
      { id: "c", label: "C", checked: false, onSelect: vi.fn() }] });
    expect(document.activeElement).toBe(m.el.querySelector("[data-id=b]"));
  });

  it("window blur closes the menu", () => {
    const { closed } = mk();
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(140);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ui-menu")).toBeNull();
  });

  it("Escape closes; Tab closes; onClose fires once", () => {
    const a = mk(); key(a.m.el, "Escape"); a.m.close(); vi.advanceTimersByTime(140);
    expect(a.closed).toHaveBeenCalledTimes(1);
    const b = mk(); key(b.m.el, "Tab"); vi.advanceTimersByTime(140);
    expect(b.closed).toHaveBeenCalledTimes(1);
  });

  it("type-ahead moves to the next item starting with the letter", () => {
    const { m } = mk();
    const items = m.el.querySelectorAll<HTMLElement>("[role=menuitem]");
    key(m.el, "a"); expect(document.activeElement).toBe(items[2]);
    key(m.el, "a"); expect(document.activeElement).toBe(items[0]);
    key(m.el, "b"); expect(document.activeElement).toBe(items[1]);
  });

  it("outside pointerdown closes; inside does not", () => {
    const { m, closed } = mk();
    m.el.querySelector("button")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    vi.advanceTimersByTime(140); expect(closed).not.toHaveBeenCalled();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    vi.advanceTimersByTime(140); expect(closed).toHaveBeenCalledTimes(1);
  });

  it("opening a second menu closes the first", () => {
    const a = mk(); const b = mk();
    vi.advanceTimersByTime(140);
    expect(a.closed).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll(".ui-menu").length).toBe(1);
    expect(b.closed).not.toHaveBeenCalled();
  });

  it("ignores scroll for 250 ms after opening, then closes on scroll", () => {
    const { closed } = mk();
    vi.advanceTimersByTime(100);
    window.dispatchEvent(new Event("scroll")); vi.advanceTimersByTime(140);
    expect(closed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    window.dispatchEvent(new Event("scroll")); vi.advanceTimersByTime(140);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("sets aria-expanded on an element anchor and accepts a point anchor", () => {
    const { trigger, m } = mk();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    m.close(); expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const p = openMenu({ anchor: { x: 10, y: 20 }, label: "C", items: [{ id: "x", label: "X", onSelect: vi.fn() }] });
    expect(p.el.style.left).toBe("10px"); expect(p.el.style.top).toBe("26px");
  });

  it("replacement menu keeps focus; closing it returns focus to the original trigger", () => {
    const { trigger, m: a } = mk();
    const t2 = document.createElement("button"); document.body.append(t2);
    const b = openMenu({ anchor: t2, label: "B", items: [{ id: "x", label: "X", onSelect: vi.fn() }] });
    vi.advanceTimersByTime(140);
    expect(b.el.contains(document.activeElement)).toBe(true);
    expect(a.el.isConnected).toBe(false);
    b.close(); vi.advanceTimersByTime(140);
    expect(document.activeElement).toBe(trigger);
  });

  it("reduced motion: removes immediately and does not animate", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const animate = vi.fn();
    (HTMLElement.prototype as any).animate = animate;
    try {
      const { m, closed } = mk();
      expect(animate).not.toHaveBeenCalled();
      m.close();
      expect(document.querySelector(".ui-menu")).toBeNull();
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      delete (HTMLElement.prototype as any).animate;
      vi.unstubAllGlobals();
    }
  });

  it("the trigger toggles the menu: pointerdown ignored, click closes and stays closed", () => {
    const { trigger, m, closed } = mk();
    const again = () => openMenu({ anchor: trigger, label: "Model", items: [{ id: "a", label: "A", onSelect: vi.fn() }] });
    trigger.addEventListener("click", again);
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(m.el.isConnected).toBe(true);
    trigger.click();
    vi.advanceTimersByTime(140);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".ui-menu")).toBeNull();
  });
});
