// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { statusDot } from "../../../src/renderer/ui/statusDot";

describe("statusDot", () => {
  it.each([["running", "Running"], ["starting", "Starting"], ["stopped", "Stopped"], ["error", "Error"]] as const)(
    "%s reads %s", (s, word) => {
      const d = statusDot(s);
      expect(d.el.textContent).toBe(word);
      expect(d.el.dataset.status).toBe(s);
    });
  it("set() updates word and status", () => {
    const d = statusDot("stopped");
    d.set("running");
    expect(d.el.textContent).toBe("Running");
    expect(d.el.dataset.status).toBe("running");
  });
});
