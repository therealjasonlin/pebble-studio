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

describe("installLibrary plugin-only", () => {
  const info = async (p: string) => ({ pluginOnly: p === "plug.pbw" }) as any;
  it("plugin-only pbw is rejected by addToApps and never added", async () => {
    const { addToApps } = await import("../../src/main/libraryInstall.js");
    const add = vi.fn();
    await expect(addToApps("plug.pbw", add, info)).rejects.toThrow("This .pbw is a plugin. Add it in Plugins.");
    expect(add).not.toHaveBeenCalled();
    await addToApps("face.pbw", add, info);
    expect(add).toHaveBeenCalledWith("face.pbw");
  });
  it("assertNotPluginOnly (used by emu:install) refuses a plugin-only pbw", async () => {
    const { assertNotPluginOnly } = await import("../../src/main/libraryInstall.js");
    await expect(assertNotPluginOnly("plug.pbw", info)).rejects.toThrow("This .pbw is a plugin. Add it in Plugins.");
    await expect(assertNotPluginOnly("face.pbw", info)).resolves.toBeUndefined();
    await expect(assertNotPluginOnly("x.pbw", async () => { throw new Error("bad"); })).resolves.toBeUndefined();
  });
});
