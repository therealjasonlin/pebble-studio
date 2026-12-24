// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { ChangelogModal } from "../../src/renderer/components/ChangelogModal.js";

afterEach(() => document.body.replaceChildren());

describe("ChangelogModal", () => {
  it("closes with an icon button, not a glyph, and lists the SDK without a middle dot", async () => {
    const m = new ChangelogModal(
      async () => "3.2.0",
      async () => ({ version: "4.9.169", source: "bundled", fullLauncher: true }),
    );
    await m.open();
    const close = document.querySelector<HTMLButtonElement>(".cl-close")!;
    expect(close.classList.contains("ui-icon-btn")).toBe(true);
    expect(close.getAttribute("aria-label")).toBe("Close");
    expect(close.querySelector("svg")).not.toBeNull();
    expect(close.textContent).toBe("");
    expect(document.activeElement).toBe(close);
    expect(document.querySelector(".cl-sdk")!.textContent).toBe("SDK 4.9.169, bundled");
    close.click();
    expect(document.querySelector(".cl-overlay")).toBeNull();
  });
});
