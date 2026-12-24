import { describe, it, expect, vi } from "vitest";
import { installLibrary } from "../../src/main/libraryInstall.js";

describe("installLibrary", () => {
  it("keeps installing the rest when one .pbw is missing", async () => {
    const install = vi.fn().mockResolvedValue(undefined);
    const check = vi.fn(async (p: string) => {
      if (p === "b.pbw") throw new Error("file not found at b.pbw");
    });
    const result = await installLibrary(["a.pbw", "b.pbw", "c.pbw"], install, check);
    expect(install.mock.calls.map((c) => c[0])).toEqual(["a.pbw", "c.pbw"]);
    expect(result.installed).toEqual(["a.pbw", "c.pbw"]);
    expect(result.failed).toEqual([{ path: "b.pbw", error: "file not found at b.pbw" }]);
  });

  it("keeps going when an install itself throws", async () => {
    const install = vi.fn(async (p: string) => {
      if (p === "a.pbw") throw new Error("bridge timeout");
    });
    const result = await installLibrary(["a.pbw", "b.pbw"], install, async () => {});
    expect(result.installed).toEqual(["b.pbw"]);
    expect(result.failed).toEqual([{ path: "a.pbw", error: "bridge timeout" }]);
  });
});
