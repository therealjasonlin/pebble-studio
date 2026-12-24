import { describe, it, expect } from "vitest";
import { releaseAssetNames, fwRevTag } from "../../scripts/stageSdkPlan.mjs";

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
