// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { attachTooltip } from "../../../src/renderer/ui/tooltip";

const tip = () => document.querySelector("[role=tooltip]");

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  vi.advanceTimersByTime(1000); // clears pending show timers and the warm window
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("tooltip", () => {
  it("shows after 400 ms, then instantly while warm (500 ms)", () => {
    const a = document.createElement("button"), b = document.createElement("button");
    document.body.append(a, b);
    attachTooltip(a, "Reinstall"); attachTooltip(b, "Remove", "Del");
    a.dispatchEvent(new Event("pointerenter"));
    vi.advanceTimersByTime(399); expect(tip()).toBeNull();
    vi.advanceTimersByTime(1); expect(tip()!.textContent).toContain("Reinstall");
    a.dispatchEvent(new Event("pointerleave"));
    expect(tip()).toBeNull();
    b.dispatchEvent(new Event("pointerenter"));
    expect(tip()!.textContent).toContain("Remove");
    expect(document.querySelector("[role=tooltip] kbd")!.textContent).toBe("Del");
    b.dispatchEvent(new Event("pointerleave")); vi.advanceTimersByTime(501);
    a.dispatchEvent(new Event("pointerenter")); expect(tip()).toBeNull();
  });

  it("links the target with aria-describedby and keeps one tooltip", () => {
    const a = document.createElement("button");
    document.body.append(a);
    attachTooltip(a, "Hi");
    a.dispatchEvent(new Event("pointerenter")); vi.advanceTimersByTime(400);
    expect(document.querySelectorAll("[role=tooltip]").length).toBe(1);
    expect(a.getAttribute("aria-describedby")).toBe(tip()!.id);
  });

  it("shows on focus, hides on blur and Escape", () => {
    const a = document.createElement("button");
    document.body.append(a);
    attachTooltip(a, "Hi");
    a.dispatchEvent(new Event("focus")); vi.advanceTimersByTime(400);
    expect(tip()).not.toBeNull();
    a.dispatchEvent(new Event("blur")); expect(tip()).toBeNull();
    vi.advanceTimersByTime(600);
    a.dispatchEvent(new Event("focus")); vi.advanceTimersByTime(400);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(tip()).toBeNull();
  });

  it("detach removes listeners and the tooltip", () => {
    const a = document.createElement("button");
    document.body.append(a);
    const off = attachTooltip(a, "Hi");
    a.dispatchEvent(new Event("pointerenter")); vi.advanceTimersByTime(400);
    off();
    expect(tip()).toBeNull();
    expect(a.hasAttribute("aria-describedby")).toBe(false);
    a.dispatchEvent(new Event("pointerenter")); vi.advanceTimersByTime(400);
    expect(tip()).toBeNull();
  });
});
