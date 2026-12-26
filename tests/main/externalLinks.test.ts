import { describe, it, expect } from "vitest";
import { isAllowedExternalUrl } from "../../src/main/externalLinks.js";

describe("isAllowedExternalUrl", () => {
  it("allows only the platform-tools page", () => {
    expect(isAllowedExternalUrl("https://developer.android.com/tools/releases/platform-tools")).toBe(true);
    expect(isAllowedExternalUrl("https://developer.android.com/tools/releases/platform-tools?x=1")).toBe(false);
    expect(isAllowedExternalUrl("http://developer.android.com/tools/releases/platform-tools")).toBe(false);
    expect(isAllowedExternalUrl("https://evil.example/")).toBe(false);
    expect(isAllowedExternalUrl("file:///C:/Windows/System32/calc.exe")).toBe(false);
  });
});
