import { describe, it, expect, vi } from "vitest";
import { applyMicPermission, reapplyMicPermissions, normalizeUuid } from "../../src/main/micPermissions.js";

const U = "0123abcd-0123-4abc-8def-0123456789ab";
const ok = { code: 0, stdout: "", stderr: "" };

describe("applyMicPermission", () => {
  it("targets the board so the driver adds --vnc", async () => {
    const run = vi.fn(async (_a: string[]) => ok);
    expect(await applyMicPermission(run, "emery", U, "grant")).toBeNull();
    expect(run).toHaveBeenCalledWith(["emu-permission", "WatchMicrophone", "--grant", "--uuid", U, "--emulator", "emery"]);
  });
  it("reports non-zero exit and throws", async () => {
    expect(await applyMicPermission(async () => ({ code: 1, stdout: "", stderr: "boom" }), "emery", U, "deny")).toContain("boom");
    expect(await applyMicPermission(async () => { throw new Error("x"); }, "emery", U, "deny")).toBe("x");
  });
  it("refuses off mic boards", async () => {
    const run = vi.fn(async () => ok);
    expect(await applyMicPermission(run, "basalt", U, "deny")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });
  it("reapply attempts all and returns first error", async () => {
    const run = vi.fn(async (a: string[]) => (a.includes("--grant") ? { code: 1, stdout: "", stderr: "bad" } : ok));
    const e = await reapplyMicPermissions(run, "gabbro", [[U, "grant"], [U, "deny"]]);
    expect(run).toHaveBeenCalledTimes(2);
    expect(e).toContain("bad");
    expect(await reapplyMicPermissions(run, "basalt", [[U, "grant"]])).toBeNull();
  });
});
describe("normalizeUuid", () => {
  it("lowercases valid, rejects the rest", () => {
    expect(normalizeUuid(U.toUpperCase())).toBe(U);
    for (const b of ["__proto__", "constructor", "", "x", `${U}0`, 5, null]) expect(normalizeUuid(b)).toBeNull();
  });
});
