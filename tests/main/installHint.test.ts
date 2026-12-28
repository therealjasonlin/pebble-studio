import { describe, it, expect } from "vitest";
import { cleanInstallError, describeInstallFailure } from "../../src/main/installHint";

// What pebble-tool prints when the watch refuses an app (seen live on SDK 4.17).
const RAW =
  "pebble install --emulator emery --vnc C:\\Users\\x\\a.pbw failed (code 1): App install failed.\n\n" +
  "\u001b[1m\u001b[33mA new SDK is available: v4.44 (current: v4.17)\u001b[0m\n" +
  "\u001b[33m  Update with: pebble sdk install latest\u001b[0m\n";

describe("cleanInstallError", () => {
  it("keeps pebble-tool's reason, without the command line, colour codes or SDK banner", () => {
    expect(cleanInstallError(RAW)).toBe("App install failed.");
  });
  it("keeps a plain message as it is", () => {
    expect(cleanInstallError("The .pbw file is missing.")).toBe("The .pbw file is missing.");
  });
  it("says the watch refused the app when nothing else is left", () => {
    expect(cleanInstallError("pebble install --emulator emery --vnc C:\\a.pbw failed (code 1):")).toBe("The watch didn't accept the app.");
    expect(cleanInstallError("")).toBe("The watch didn't accept the app.");
  });
});

describe("describeInstallFailure", () => {
  const base = { raw: RAW, appMinor: 110, activeSdk: "4.17", activeIsBundled: false, fwMinor: 101, bundledSdk: "4.44", bundledMinor: 116, canFullFeatured: false };
  it("names the bundled SDK when the app is newer than the active SDK's firmware", () => {
    expect(describeInstallFailure(base)).toBe("Built with a newer Pebble SDK than 4.17. Switch to SDK 4.44 in Settings → Pebble SDK.");
  });
  it("also offers Full-featured when that firmware is new enough", () => {
    expect(describeInstallFailure({ ...base, canFullFeatured: true }))
      .toBe("Built with a newer Pebble SDK than 4.17. Switch to SDK 4.44 in Settings → Pebble SDK, or turn on Full-featured.");
  });
  it("asks for a newer download when even the bundled firmware is too old", () => {
    expect(describeInstallFailure({ ...base, appMinor: 120 })).toBe("Built with a newer Pebble SDK than 4.17. Download a newer SDK in Settings → Pebble SDK.");
    expect(describeInstallFailure({ ...base, activeSdk: "4.44", activeIsBundled: true, fwMinor: 116, appMinor: 120 }))
      .toBe("Built with a newer Pebble SDK than 4.44. Download a newer SDK in Settings → Pebble SDK.");
  });
  it("falls back to the cleaned reason when the SDK isn't the cause, or can't be told", () => {
    expect(describeInstallFailure({ ...base, appMinor: 90 })).toBe("App install failed.");
    expect(describeInstallFailure({ ...base, appMinor: null })).toBe("App install failed.");
    expect(describeInstallFailure({ ...base, fwMinor: null })).toBe("App install failed.");
  });
});
