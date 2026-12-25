import { describe, it, expect } from "vitest";
import { allowPermission, allowPermissionCheck } from "../../src/main/permissionPolicy.js";

describe("allowPermission (ruling 13)", () => {
  it("allows audio-only media for the main window", () => {
    expect(allowPermission("media", { mediaTypes: ["audio"] }, true)).toBe(true);
  });
  it("denies video, mixed, missing mediaTypes", () => {
    expect(allowPermission("media", { mediaTypes: ["video"] }, true)).toBe(false);
    expect(allowPermission("media", { mediaTypes: ["audio", "video"] }, true)).toBe(false);
    expect(allowPermission("media", {}, true)).toBe(false);
    expect(allowPermission("media", { mediaTypes: [] }, true)).toBe(false);
  });
  it("denies other webContents", () => {
    expect(allowPermission("media", { mediaTypes: ["audio"] }, false)).toBe(false);
  });
  it("denies every other permission", () => {
    for (const p of ["geolocation", "notifications", "clipboard-read", "midi", "display-capture"])
      expect(allowPermission(p, { mediaTypes: ["audio"] }, true)).toBe(false);
  });
  it("check handler: only media for main window", () => {
    expect(allowPermissionCheck("media", true)).toBe(true);
    expect(allowPermissionCheck("media", false)).toBe(false);
    expect(allowPermissionCheck("geolocation", true)).toBe(false);
  });
});
