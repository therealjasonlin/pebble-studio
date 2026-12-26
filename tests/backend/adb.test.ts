import { describe, it, expect, vi } from "vitest";
import {
  adbCandidates, parseDevices, reverseArgs, reverseRemoveArgs, broadcastArgs, makeAdb, PHONE_APP_PACKAGE,
} from "../../src/main/backend/adb.js";

describe("parseDevices", () => {
  it("parses header, device, unauthorized, offline, blanks and CRLF", () => {
    const out = "List of devices attached\r\nR58M\tdevice\r\n\r\nemulator-5554\tunauthorized\r\nABC\toffline\r\n\r\n";
    expect(parseDevices(out)).toEqual([
      { serial: "R58M", state: "device" },
      { serial: "emulator-5554", state: "unauthorized" },
      { serial: "ABC", state: "offline" },
    ]);
  });
  it("reads model: when present", () => {
    expect(parseDevices("List of devices attached\nR58M\tdevice usb:1 product:x model:Pixel_7 device:y\n"))
      .toEqual([{ serial: "R58M", state: "device", model: "Pixel_7" }]);
  });
  it("gives [] for no devices", () => {
    expect(parseDevices("List of devices attached\n\n")).toEqual([]);
    expect(parseDevices("")).toEqual([]);
  });
  it("skips daemon noise lines", () => {
    expect(parseDevices("* daemon started successfully\nList of devices attached\nS\tdevice\n"))
      .toEqual([{ serial: "S", state: "device" }]);
  });
});

describe("arg builders", () => {
  it("broadcastArgs", () => {
    expect(PHONE_APP_PACKAGE).toBe("coredevices.coreapp");
    expect(broadcastArgs("S", 12345)).toEqual([
      "-s", "S", "shell", "am", "broadcast", "-a", "coredevices.coreapp.ADD_QEMU_WATCH",
      "-n", "coredevices.coreapp/coredevices.coreapp.debug.QemuSetupReceiver",
      "--es", "host", "127.0.0.1", "--ei", "port", "12345", "--ez", "connect", "true",
    ]);
  });
  it("reverse args", () => {
    expect(reverseArgs("S", 9)).toEqual(["-s", "S", "reverse", "tcp:9", "tcp:9"]);
    expect(reverseRemoveArgs("S", 9)).toEqual(["-s", "S", "reverse", "--remove", "tcp:9"]);
  });
});

describe("adbCandidates", () => {
  it("orders chosen, PATH entries, then LOCALAPPDATA", () => {
    expect(adbCandidates({ PATH: "C:\\a;;C:\\b", LOCALAPPDATA: "C:\\L" }, "C:\\mine\\adb.exe")).toEqual([
      "C:\\mine\\adb.exe",
      "C:\\a\\adb.exe",
      "C:\\b\\adb.exe",
      "C:\\L\\Android\\Sdk\\platform-tools\\adb.exe",
    ]);
  });
  it("omits chosen when null and tolerates missing env", () => {
    expect(adbCandidates({}, null)).toEqual([]);
    expect(adbCandidates({ PATH: "C:\\a" }, null)).toEqual(["C:\\a\\adb.exe"]);
  });
});

describe("makeAdb", () => {
  it("passes a 10000 ms timeout and no shell", async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: "o", stderr: "e" });
    const adb = makeAdb("adb.exe", run);
    const r = await adb(["devices", "-l"]);
    expect(run).toHaveBeenCalledWith("adb.exe", ["devices", "-l"], undefined, 10000);
    expect(r).toEqual({ code: 0, stdout: "o", stderr: "e" });
  });
});
