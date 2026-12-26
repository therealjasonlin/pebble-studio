import { describe, it, expect } from "vitest";
import { bootStepFor, BOOT_STEP_LABELS, formatStepTime, type BootStep } from "../../src/renderer/components/bootSteps";

describe("bootStepFor", () => {
  it.each<[string, BootStep]>([
    ["Killing stale emulator…", 0],
    ["Checking emulator ports…", 0],
    ["Pre-spawn probe: qemu not ready", 0],
    ["Preparing keymap…", 0],
    ["Waiting for emulator state file…", 1],
    ["Waiting for emulator state file…, 4s, qemu ready", 1],
    ["Waiting for qemu VNC (RFB :5901)…", 1],
    ["Waiting for websockify (ws :6080)…", 2],
    ["Waiting for websockify (ws :6080)…, 3s, qemu ready", 2],
    ["Ready", 3],
    ["Ready (recovered after wipe)", 3],
  ])("maps %j to step %i", (msg, step) => {
    expect(bootStepFor(msg, 0)).toBe(step);
  });
  it("never moves backwards", () => { expect(bootStepFor("Killing stale emulator…", 2)).toBe(2); });
  it("unknown messages keep the current step", () => { expect(bootStepFor("something new", 1)).toBe(1); });
  it("labels the install step with the count", () => {
    expect(BOOT_STEP_LABELS(3)[3]).toBe("Install 3 apps");
    expect(BOOT_STEP_LABELS(1)[3]).toBe("Install 1 app");
    expect(BOOT_STEP_LABELS(0)[3]).toBe("Install apps");
  });
  it("has the four step names", () => {
    expect(BOOT_STEP_LABELS(0).slice(0, 3)).toEqual(["Start emulator", "Boot PebbleOS", "Connect phone bridge"]);
  });
});

describe("formatStepTime", () => {
  it("formats seconds to one decimal", () => { expect(formatStepTime(2412)).toBe("2.4 s"); });
});
