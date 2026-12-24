// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { button } from "../../../src/renderer/ui/button";
import { iconButton } from "../../../src/renderer/ui/iconButton";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("button", () => {
  it("goes working then done when onClick resolves, and settles after 1.8 s", async () => {
    let resolve!: () => void;
    const b = button({ label: "Save", doneLabel: "Saved", onClick: () => new Promise<void>((r) => (resolve = r)) });
    document.body.append(b.el);
    b.el.click();
    expect(b.state).toBe("working");
    expect(b.el.getAttribute("aria-busy")).toBe("true");
    expect(b.el.disabled).toBe(true);
    expect(b.el.style.width).not.toBe("");
    resolve(); await Promise.resolve(); await Promise.resolve();
    expect(b.state).toBe("done");
    expect(b.el.textContent).toContain("Saved");
    vi.advanceTimersByTime(1800);
    expect(b.state).toBe("rest");
    expect(b.el.textContent).toContain("Save");
    expect(b.el.style.width).toBe("");
    expect(b.el.getAttribute("aria-busy")).toBeNull();
  });

  it("goes error when onClick rejects", async () => {
    const b = button({ label: "Save", onClick: () => Promise.reject(new Error("x")) });
    document.body.append(b.el);
    b.el.click();
    await Promise.resolve(); await Promise.resolve();
    expect(b.state).toBe("error");
    expect(b.el.classList.contains("is-error")).toBe(true);
    vi.advanceTimersByTime(1800);
    expect(b.state).toBe("rest");
    expect(b.el.classList.contains("is-error")).toBe(false);
  });

  it("ignores clicks while disabled", () => {
    const fn = vi.fn();
    const b = button({ label: "Save", onClick: fn });
    b.el.disabled = true;
    b.el.click();
    expect(fn).not.toHaveBeenCalled();
    expect(b.state).toBe("rest");
  });

  it("applies the variant class and icon", () => {
    const b = button({ label: "Go", variant: "primary", icon: "play" });
    expect(b.el.classList.contains("ui-btn--primary")).toBe(true);
    expect(b.el.querySelector("svg")).not.toBeNull();
  });
});

describe("iconButton", () => {
  it("requires a label and uses it as aria-label", () => {
    const el = iconButton({ icon: "trash", label: "Remove", tone: "danger" });
    expect(el.getAttribute("aria-label")).toBe("Remove");
    expect(el.querySelector("svg")).not.toBeNull();
    expect(el.textContent).toBe("");
    expect(el.classList.contains("ui-icon-btn--danger")).toBe(true);
  });
  it("fires onClick", () => {
    const fn = vi.fn();
    iconButton({ icon: "play", label: "Run", onClick: fn }).click();
    expect(fn).toHaveBeenCalledOnce();
  });
});
