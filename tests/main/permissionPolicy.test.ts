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

// Security round A2: an untrusted Clay/config page calling navigator.bluetooth.requestDevice
// must never get a device. Electron auto-picks the first device when the event is unhandled.
describe("denyDeviceChoosers", () => {
  it("cancels every Web Bluetooth chooser without picking a device", async () => {
    const { EventEmitter } = await import("node:events");
    const { denyDeviceChoosers } = await import("../../src/main/permissionPolicy.js");
    const wc = new EventEmitter();
    denyDeviceChoosers(wc as never);
    let prevented = false;
    let picked: string | undefined;
    wc.emit("select-bluetooth-device", { preventDefault: () => { prevented = true; } }, [{ deviceId: "watch-1", deviceName: "Pebble" }], (id: string) => { picked = id; });
    expect(prevented).toBe(true);
    expect(picked).toBe("");
  });
  it("denies every device permission", async () => {
    const { allowDevicePermission } = await import("../../src/main/permissionPolicy.js");
    expect(allowDevicePermission()).toBe(false);
  });
});
