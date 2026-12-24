// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { showToast } from "../../../src/renderer/ui/toast";

const slot = () => document.querySelector(".toast-slot") as HTMLElement;

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"] }));
afterEach(() => { vi.advanceTimersByTime(10000); document.body.innerHTML = ""; vi.useRealTimers(); });

describe("toast", () => {
  it("lasts 2.6 s without an action and 5 s with one", () => {
    showToast({ message: "Saved" });
    vi.advanceTimersByTime(2599); expect(slot().textContent).toContain("Saved");
    vi.advanceTimersByTime(1 + 140); expect(slot().textContent).not.toContain("Saved");
    showToast({ message: "Removed Foo", action: { label: "Undo", run: vi.fn() } });
    vi.advanceTimersByTime(4999); expect(slot().textContent).toContain("Removed Foo");
    vi.advanceTimersByTime(1 + 140); expect(slot().textContent).not.toContain("Removed Foo");
  });
  it("has a polite status slot reused across toasts", () => {
    showToast({ message: "A" }); showToast({ message: "B" });
    expect(document.querySelectorAll(".toast-slot")).toHaveLength(1);
    expect(slot().getAttribute("role")).toBe("status");
    expect(slot().getAttribute("aria-live")).toBe("polite");
  });
  it("a new toast replaces the old one, and the old action can no longer run", () => {
    const undoA = vi.fn();
    showToast({ message: "Removed A", action: { label: "Undo", run: undoA } });
    const oldBtn = slot().querySelector("button")!;
    showToast({ message: "Removed B", action: { label: "Undo", run: vi.fn() } });
    expect(slot().querySelectorAll(".toast")).toHaveLength(1);
    expect(slot().textContent).toContain("Removed B");
    oldBtn.click();
    expect(undoA).not.toHaveBeenCalled();
  });
  it("the action runs once and dismisses", () => {
    const run = vi.fn();
    showToast({ message: "Removed Foo", action: { label: "Undo", run } });
    const btn = slot().querySelector("button")!;
    btn.click(); btn.click();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(140);
    expect(slot().querySelector(".toast")).toBeNull();
  });
  it("dismiss is idempotent and an old handle cannot remove a newer toast", () => {
    const a = showToast({ message: "A" });
    a.dismiss(); a.dismiss();
    vi.advanceTimersByTime(140);
    expect(slot().querySelector(".toast")).toBeNull();
    const b = showToast({ message: "B" });
    a.dismiss(); vi.advanceTimersByTime(300);
    expect(slot().textContent).toContain("B");
    b.dismiss();
  });
  it("removes immediately under reduced motion", () => {
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as unknown as typeof window.matchMedia;
    showToast({ message: "Saved" });
    vi.advanceTimersByTime(2600);
    expect(slot().querySelector(".toast")).toBeNull();
    delete (window as { matchMedia?: unknown }).matchMedia;
  });
});
