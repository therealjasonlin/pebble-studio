import { describe, it, expect } from "vitest";
import {
  classifyRemoteRow, compareSdkVersions, parseSdkIndex, parseSdkDetail, isAllowedSdkUrl,
  meetsToolRequirement, mergeSdkRows, BUNDLED_PEBBLE_TOOL_VERSION,
} from "../../src/main/backend/sdkCatalog";

describe("compareSdkVersions", () => {
  it("compares numerically per segment", () => {
    expect(compareSdkVersions("4.44", "4.9.169")).toBeGreaterThan(0);
    expect(compareSdkVersions("4.9.169", "4.44")).toBeLessThan(0);
    expect(compareSdkVersions("4.9.169", "4.9.169")).toBe(0);
    expect(compareSdkVersions("4.44", "4.44.0")).toBe(0);
  });
});

describe("parseSdkIndex", () => {
  it("returns versions in order", () => {
    expect(parseSdkIndex({ files: [{ version: "4.44" }, { version: "4.17" }] })).toEqual(["4.44", "4.17"]);
  });
  it("returns [] on malformed input", () => {
    expect(parseSdkIndex("x")).toEqual([]);
    expect(parseSdkIndex(null)).toEqual([]);
    expect(parseSdkIndex({ files: "no" })).toEqual([]);
  });
  it("rejects unsafe versions", () => {
    expect(parseSdkIndex({ files: [{ version: "../x" }] })).toEqual([]);
    expect(parseSdkIndex({ files: [{ version: "4.44" }, { version: "..\\4" }, { version: 5 }] })).toEqual(["4.44"]);
  });
});

describe("parseSdkDetail", () => {
  it("round-trips", () => {
    const d = { url: "https://sdk.repebble.com/releases/4.44/sdk-core.tar.gz", requirements: ["pebble-tool>=5.1.0"] };
    expect(parseSdkDetail(d)).toEqual(d);
  });
  it("returns null when malformed", () => {
    expect(parseSdkDetail({})).toBeNull();
    expect(parseSdkDetail(null)).toBeNull();
    expect(parseSdkDetail({ url: 3 })).toBeNull();
  });
  it("defaults requirements to []", () => {
    expect(parseSdkDetail({ url: "https://sdk.repebble.com/a" })).toEqual({ url: "https://sdk.repebble.com/a", requirements: [] });
  });
});

describe("isAllowedSdkUrl", () => {
  it("accepts the SDK host over https", () => {
    expect(isAllowedSdkUrl("https://sdk.repebble.com/releases/4.44/sdk-core.tar.gz")).toBe(true);
  });
  it.each([
    "http://sdk.repebble.com/releases/4.44/sdk-core.tar.gz",
    "https://evil.com/releases/4.44/sdk-core.tar.gz",
    "https://sdk.repebble.com.evil.com/releases/4.44/sdk-core.tar.gz",
    "https://user@evil.com/releases/4.44/sdk-core.tar.gz",
    "https://user@sdk.repebble.com/x",
    "not a url",
    "",
  ])("rejects %s", (u) => expect(isAllowedSdkUrl(u)).toBe(false));
});

describe("meetsToolRequirement", () => {
  it("checks pebble-tool >= requirements", () => {
    expect(BUNDLED_PEBBLE_TOOL_VERSION).toBe("5.5.1");
    expect(meetsToolRequirement(["pebble-tool>=5.1.0"], "5.5.1")).toBe(true);
    expect(meetsToolRequirement(["pebble-tool>=6.0"], "5.5.1")).toBe(false);
    expect(meetsToolRequirement([], "5.5.1")).toBe(true);
    expect(meetsToolRequirement(["other>=99"], "5.5.1")).toBe(true);
    expect(meetsToolRequirement(["pebble-tool>=5.5.1"], "5.5.1")).toBe(true);
  });
});

describe("mergeSdkRows", () => {
  const local = [{ version: "4.44", fullLauncher: true }, { version: "4.17", fullLauncher: false }];
  it("merges remote and local, newest first", () => {
    expect(mergeSdkRows({ remote: ["4.44", "4.33.1", "4.17"], local, bundled: "4.44", active: "4.44" })).toEqual([
      { version: "4.44", state: "active", bundled: true, fullLauncher: true },
      { version: "4.33.1", state: "remote", bundled: false, fullLauncher: false },
      { version: "4.17", state: "downloaded", bundled: false, fullLauncher: false },
    ]);
  });
  it("lists only local rows when remote is null", () => {
    const rows = mergeSdkRows({ remote: null, local, bundled: "4.44", active: "4.17" });
    expect(rows.map((r) => [r.version, r.state])).toEqual([["4.44", "downloaded"], ["4.17", "active"]]);
  });
  it("carries a built-in Full-featured tree through to its row", () => {
    const rows = mergeSdkRows({
      remote: null,
      local: [{ version: "4.9.169", fullLauncher: true, builtIn: true }, { version: "4.17", fullLauncher: false, builtIn: false }],
      bundled: "4.44",
      active: "4.9.169",
    });
    expect(rows.find((r) => r.version === "4.9.169")).toEqual({ version: "4.9.169", state: "active", bundled: false, fullLauncher: true, builtIn: true });
    expect(rows.find((r) => r.version === "4.17")).toEqual({ version: "4.17", state: "downloaded", bundled: false, fullLauncher: false });
  });
  it("keeps an active version missing from both lists", () => {
    const rows = mergeSdkRows({ remote: ["4.44"], local: [], bundled: "4.44", active: "4.9.169" });
    expect(rows.map((r) => [r.version, r.state])).toEqual([["4.44", "downloaded"], ["4.9.169", "active"]]);
  });
  // #19: an upgrader whose active SDK is a download has no persisted copy of the
  // new bundle. The bundle ships with the app, so it is always usable, never a Download.
  it("offers the bundled version as usable when it has no copy on disk", () => {
    const rows = mergeSdkRows({ remote: ["4.44", "4.33.1"], local: [{ version: "4.33.1", fullLauncher: true }], bundled: "4.44", active: "4.33.1" });
    expect(rows[0]).toEqual({ version: "4.44", state: "downloaded", bundled: true, fullLauncher: true });
  });
  it("lists the bundled version offline even with no copy on disk", () => {
    const rows = mergeSdkRows({ remote: null, local: [{ version: "4.33.1", fullLauncher: false }], bundled: "4.44", active: "4.33.1" });
    expect(rows.map((r) => [r.version, r.state, r.bundled])).toEqual([["4.44", "downloaded", true], ["4.33.1", "active", false]]);
  });
});

describe("classifyRemoteRow", () => {
  const ok = { url: "https://sdk.repebble.com/a.tar.bz2", requirements: ["pebble-tool>=5.0"] };
  it("remote when the detail is fine and requirements are met", () => {
    expect(classifyRemoteRow("4.40", ok, "5.5.1")).toEqual({ version: "4.40", state: "remote", bundled: false, fullLauncher: false });
  });
  it("needs-newer when pebble-tool is too old", () => {
    expect(classifyRemoteRow("4.50", { ...ok, requirements: ["pebble-tool>=9.0"] }, "5.5.1").state).toBe("needs-newer");
  });
  it("unavailable with an error for null detail, bad detail or a disallowed url", () => {
    for (const d of [null, {}, { url: "https://evil.example.com/a" }]) {
      const r = classifyRemoteRow("4.41", d, "5.5.1");
      expect(r.state).toBe("unavailable");
      expect(r.error).toBeTruthy();
    }
  });
});
