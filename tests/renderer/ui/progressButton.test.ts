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
