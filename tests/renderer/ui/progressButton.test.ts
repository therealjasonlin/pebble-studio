// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { progressButton } from "../../../src/renderer/ui/progressButton";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"] }));
afterEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

describe("progressButton", () => {
  it("fixed width, label tracks progress, then confirms", () => {
    const p = progressButton({ label: "Install", doneLabel: "Installed" });
    p.setProgress(40, "Uploading");
    expect(p.el.textContent).toContain("Installing 40%");
    expect(p.el.textContent).toContain("Uploading");
    expect(p.el.querySelector("[role=progressbar]")!.getAttribute("aria-valuenow")).toBe("40");
    p.done(); expect(p.el.textContent).toContain("Installed");
  });
  it("fail shows the message, reset returns to the label", () => {
    const p = progressButton({ label: "Install", doneLabel: "Installed" });
    p.setProgress(10);
    p.fail("Connection lost");
    expect(p.el.textContent).toContain("Connection lost");
    expect(p.el.querySelector(".is-error")).not.toBeNull();
    p.reset();
    expect(p.el.textContent).toContain("Install");
    expect(p.el.textContent).not.toContain("Connection lost");
    expect(p.el.querySelector("[role=progressbar]")!.getAttribute("aria-valuenow")).toBe("0");
  });
  it("clamps and rounds progress", () => {
    const p = progressButton({ label: "Install", doneLabel: "Installed" });
    p.setProgress(140); expect(p.el.textContent).toContain("Installing 100%");
    p.setProgress(33.4); expect(p.el.textContent).toContain("Installing 33%");
  });
});

describe("progressButton width lock", () => {
  it("locks to the widest state after being attached post-creation", () => {
    const widths: Record<string, number> = { Install: 60, "Installing 100%": 110, Installed: 100 };
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const w = this.classList.contains("ui-prog__face")
        ? (widths[this.textContent ?? ""] ?? 0) + (this.querySelector("svg") ? 20 : 0)
        : 0;
      return { width: w } as DOMRect;
    });
    const p = progressButton({ label: "Install", doneLabel: "Installed" });
    const face = p.el.querySelector<HTMLElement>(".ui-prog__face")!;
    expect(face.style.minWidth).toBe("");
    document.body.append(p.el);
    vi.advanceTimersByTime(50);
    expect(face.style.minWidth).toBe("120px"); // done label (100) + check icon (20) is widest
    expect(p.el.textContent).toContain("Install");
    spy.mockRestore();
  });

  it.each(["progress", "done"])("a late lock does not clobber the %s state", (kind) => {
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width: 80 }) as DOMRect);
    const p = progressButton({ label: "Install", doneLabel: "Installed" });
    if (kind === "progress") p.setProgress(40, "Uploading"); else p.done();
    document.body.append(p.el);
    vi.advanceTimersByTime(50);
    if (kind === "progress") {
      expect(p.el.textContent).toContain("Installing 40%");
      expect(p.el.textContent).toContain("Uploading");
    } else {
      expect(p.el.textContent).toContain("Installed");
      expect(p.el.querySelector("svg")).not.toBeNull();
    }
    spy.mockRestore();
  });
});
