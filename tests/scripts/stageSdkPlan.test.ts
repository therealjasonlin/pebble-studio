import { describe, it, expect } from "vitest";
import { releaseAssetNames, fwRevTag, verifyDigest, PINNED_SHA256, SDK_CORE_ARCHIVE } from "../../scripts/stageSdkPlan.mjs";

describe("stageSdkPlan", () => {
  it("names the normal-shell release assets", () => {
    expect(releaseAssetNames("emery", "v4.48.3")).toEqual({
      micro: "qemu_emery_v4.48.3_micro_flash.bin",
      spi: "qemu_emery_v4.48.3_spi_flash.bin",
    });
  });
  it("never picks the locked sdkshell assets", () => {
    for (const b of ["emery", "gabbro", "flint"] as const) {
      const n = releaseAssetNames(b, "v4.48.3");
      expect(n.micro.startsWith("sdkshell_")).toBe(false);
      expect(n.spi.startsWith("sdkshell_")).toBe(false);
    }
  });
  it("stamps the fw-rev tag", () => {
    expect(fwRevTag()).toBe("full-4.48.3-1");
  });
});

describe("verifyDigest", () => {
  const h = "a".repeat(64);
  it("passes on match", () => {
    expect(() => verifyDigest("x", h, h)).not.toThrow();
  });
  it("throws on mismatch", () => {
    expect(() => verifyDigest("x", h, "b".repeat(64))).toThrow(/mismatch/);
  });
  it("throws on a missing pin (fails closed)", () => {
    expect(() => verifyDigest("x", h, undefined)).toThrow(/no pinned/);
    expect(() => verifyDigest("x", h, "")).toThrow(/no pinned/);
  });
  it("pins all six firmware assets and the sdk-core archive", () => {
    for (const b of ["emery", "gabbro", "flint"] as const) {
      const n = releaseAssetNames(b, "v4.48.3");
      expect(PINNED_SHA256[n.micro]).toMatch(/^[0-9a-f]{64}$/);
      expect(PINNED_SHA256[n.spi]).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(PINNED_SHA256[SDK_CORE_ARCHIVE]).toMatch(/^[0-9a-f]{64}$/);
  });
});
