// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { holdButton } from "../../../src/renderer/ui/holdButton";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"] }));
afterEach(() => { vi.advanceTimersByTime(5000); document.body.innerHTML = ""; vi.useRealTimers(); delete (window as { matchMedia?: unknown }).matchMedia; });

const make = (onComplete: () => void | Promise<unknown>) => {
  const h = holdButton({ label: "Hold to clear watch", doneLabel: "Watch cleared", onComplete });
  document.body.append(h.el);
  return h;
};
const down = (el: Element) => el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));

describe("holdButton", () => {
  it("completes after a 2 s hold", async () => {
    const done = vi.fn();
    const { el } = make(done);
    down(el);
    vi.advanceTimersByTime(1990); expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30); await Promise.resolve();
    expect(done).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain("Watch cleared");
  });
  it("returns to rest with the original label after 1.8 s", async () => {
    const { el } = make(vi.fn());
    down(el); vi.advanceTimersByTime(2100); await Promise.resolve();
    vi.advanceTimersByTime(1800);
    expect(el.textContent).toBe("Hold to clear watch");
    expect(el.disabled).toBe(false);
  });
  it.each(["pointerup", "pointerleave", "pointercancel"])("%s before 2 s drains and never fires", (ev) => {
    const done = vi.fn();
    const { el } = make(done);
    down(el);
    vi.advanceTimersByTime(1000);
    el.dispatchEvent(new PointerEvent(ev, { bubbles: true }));
    vi.advanceTimersByTime(300); // half a fill drains at 4x in 250 ms
    expect(done).not.toHaveBeenCalled();
    expect(el.textContent).toContain("Hold for 2 seconds");
    expect(Number(el.style.getPropertyValue("--fill"))).toBe(0);
    vi.advanceTimersByTime(3000);
    expect(done).not.toHaveBeenCalled();
  });
  it("after the drain, the hint settles back to the action label (the accessible name)", () => {
    const { el } = make(vi.fn());
    down(el);
    vi.advanceTimersByTime(1000);
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    vi.advanceTimersByTime(300);
    expect(el.textContent).toBe("Hold for 2 seconds");
    vi.advanceTimersByTime(1800);
    expect(el.textContent).toBe("Hold to clear watch");
  });
  it("a new hold during the hint keeps holding and is not relabelled mid-hold", () => {
    const done = vi.fn();
    const { el } = make(done);
    down(el); vi.advanceTimersByTime(1000);
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    vi.advanceTimersByTime(300);
    down(el); vi.advanceTimersByTime(1900);
    expect(el.textContent).toBe("Hold for 2 seconds");
    vi.advanceTimersByTime(200);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("window blur cancels a hold", () => {
    const done = vi.fn();
    const { el } = make(done);
    down(el); vi.advanceTimersByTime(1000);
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(3000);
    expect(done).not.toHaveBeenCalled();
  });
  it("Space held completes, released early cancels", async () => {
    const done = vi.fn();
    const { el } = make(done);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    vi.advanceTimersByTime(1000);
    el.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    vi.advanceTimersByTime(3000);
    expect(done).not.toHaveBeenCalled();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true }));
    vi.advanceTimersByTime(2100); await Promise.resolve();
    expect(done).toHaveBeenCalledTimes(1);
  });
  it("is disabled while onComplete is pending", async () => {
    let resolve!: () => void;
    const { el } = make(() => new Promise<void>((r) => { resolve = r; }));
    down(el); vi.advanceTimersByTime(2100);
    expect(el.disabled).toBe(true);
    resolve(); await Promise.resolve(); await Promise.resolve();
    expect(el.disabled).toBe(false);
    expect(el.textContent).toContain("Watch cleared");
  });
  it("uses 400 ms under reduced motion", () => {
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as unknown as typeof window.matchMedia;
    const done = vi.fn();
    const { el } = make(done);
    down(el); vi.advanceTimersByTime(420);
    expect(done).toHaveBeenCalledTimes(1);
    const d2 = vi.fn();
    const b = make(d2);
    down(b.el); vi.advanceTimersByTime(100);
    b.el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    vi.advanceTimersByTime(500);
    expect(b.el.textContent).toContain("Hold for 0.4 seconds");
  });
});

describe("holdButton hardening", () => {
  it("blur cancels a keyboard hold", () => {
    const done = vi.fn();
    const { el } = make(done);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    vi.advanceTimersByTime(500);
    el.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(3000);
    expect(done).not.toHaveBeenCalled();
  });
  it("a hold on a removed element never completes", () => {
    const done = vi.fn();
    const { el } = make(done);
    down(el); vi.advanceTimersByTime(500);
    el.remove();
    vi.advanceTimersByTime(3000);
    expect(done).not.toHaveBeenCalled();
  });
  it.each([
    ["throws", () => { throw new Error("boom"); }],
    ["rejects", () => Promise.reject(new Error("boom"))],
  ])("onComplete that %s does not show success", async (_n, fn) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { el } = make(fn as () => void);
    down(el); vi.advanceTimersByTime(2100);
    await Promise.resolve(); await Promise.resolve();
    expect(el.textContent).not.toContain("Watch cleared");
    expect(el.textContent).toContain("Hold to clear watch");
    expect(el.classList.contains("is-error")).toBe(true);
    expect(el.disabled).toBe(false);
    expect(spy).toHaveBeenCalled();
    expect(el.querySelector("svg")).not.toBeNull();
    vi.advanceTimersByTime(1800);
    expect(el.classList.contains("is-error")).toBe(false);
    expect(el.querySelector("svg")).toBeNull();
    spy.mockRestore();
  });
});
