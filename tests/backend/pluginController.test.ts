import { describe, it, expect, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginController, parsePluginList } from "../../src/main/backend/pluginController.js";
import { PluginLibrary } from "../../src/main/pluginLibrary.js";

const PLUG = { uuid: "u-plug", name: "Plug", pluginOnly: true, plugin: { sources: ["a/b"], actions: [], permissions: ["Read"], configurable: true } };

function mk(over: Record<string, unknown> = {}) {
  const lib = new PluginLibrary(join(mkdtempSync(join(tmpdir(), "pl-")), "plugins.json"));
  const add = vi.spyOn(lib, "add");
  const install = vi.fn(async () => {});
  const runPebble = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
  const readInfo = vi.fn(async (p: string) => (p === "bad.pbw" ? ({ uuid: "x", name: "Bad" } as any) : (PLUG as any)));
  const deps = { runPebble, install, library: lib, readInfo, isRunning: () => true, appNames: () => new Map<string, string>(), ...over };
  return { c: new PluginController(deps as any), lib, add, install, runPebble, readInfo };
}

describe("parsePluginList", () => {
  it("skips log lines and reads builtin + plugin rows", () => {
    const out = [
      "[pebble] connecting...",
      JSON.stringify([
        { uuid: "b1", name: "Weather", kind: "builtin", sources: ["weather/location"], actions: [] },
        { uuid: "p1", name: "Mine", kind: "plugin", sources: [], actions: ["go"], permissions: ["Read"], configurable: true },
      ]),
    ].join("\n");
    const rows = parsePluginList(out);
    expect(rows.map((r) => r.kind)).toEqual(["builtin", "plugin"]);
    expect(rows[1].actions).toEqual(["go"]);
    expect(rows[1].permissions).toEqual(["Read"]);
  });
  it("also reads the CLI's text format", () => {
    const out = [
      "Mine  11111111-aaaa-bbbb-cccc-000000000001  (plugin)",
      "    sources: a/b, c/d",
      "    actions: go",
      "Weather  11111111-aaaa-bbbb-cccc-000000000002  (built in)",
      "Comp  11111111-aaaa-bbbb-cccc-000000000003  (watchapp's plugin)",
    ].join("\n");
    const rows = parsePluginList(out);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ uuid: "11111111-aaaa-bbbb-cccc-000000000001", name: "Mine", kind: "plugin", sources: ["a/b", "c/d"], actions: ["go"] });
    expect(rows[1].kind).toBe("builtin");
    expect(rows[2].kind).toBe("app");
  });
});

describe("PluginController", () => {
  it("rejects a pbw without a plugin block", async () => {
    const { c, add, install } = mk();
    expect(await c.install("bad.pbw")).toEqual({ ok: false, error: "This .pbw doesn't contain a plugin. Add watchfaces and apps in Apps." });
    expect(add).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });
  it("watchapp with plugin is refused on Plugins", async () => {
    const readInfo = vi.fn(async () => ({ uuid: "w", name: "W", pluginOnly: false, plugin: PLUG.plugin }) as any);
    const { c, lib, add, install } = mk({ readInfo });
    expect(await c.install("w.pbw")).toEqual({ ok: false, error: "This .pbw is a watchapp with a plugin. Add it in Apps; its plugin shows up here." });
    expect(install).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(lib.list()).toEqual([]);
  });
  it("app rows take permissions/configurable from the Apps pbw", async () => {
    const readInfo = vi.fn(async () => ({ uuid: "app1", name: "A", plugin: { sources: [], actions: [], permissions: ["Write"], configurable: true } }) as any);
    const { c } = mk({
      readInfo, appPaths: () => ["a.pbw"],
      runPebble: vi.fn(async () => ({ code: 0, stderr: "", stdout: JSON.stringify([{ uuid: "app1", name: "A", kind: "app", sources: [], actions: [] }]) })),
    });
    expect((await c.list()).rows[0]).toMatchObject({ permissions: ["Write"], configurable: true, inLibrary: false });
  });
  it("refuses with no emulator", async () => {
    const { c, lib, install } = mk({ isRunning: () => false });
    expect(await c.install("p.pbw")).toEqual({ ok: false, error: "Start the emulator to install a plugin." });
    expect(lib.list()).toEqual([]);
    expect(install).not.toHaveBeenCalled();
  });
  it("adds to the library only after a successful install", async () => {
    const ok = mk();
    expect(await ok.c.install("p.pbw")).toEqual({ ok: true, name: "Plug" });
    expect(ok.lib.list()).toEqual(["p.pbw"]);
    const fail = mk({ install: vi.fn(async () => { throw new Error("boom"); }) });
    const r = await fail.c.install("p.pbw");
    expect(r.ok).toBe(false);
    expect(fail.lib.list()).toEqual([]);
  });
  it("remove of an app-bundled plugin throws the hint", async () => {
    const runPebble = vi.fn(async () => ({ code: 0, stderr: "", stdout: JSON.stringify([{ uuid: "app1", name: "A", kind: "app", sources: [], actions: [] }]) }));
    const { c } = mk({ runPebble });
    await expect(c.remove("app1")).rejects.toThrow("Remove the app in Apps to remove its plugin");
    expect(runPebble).toHaveBeenCalledTimes(1); // list only, no remove
  });
  it("remove never hands pebble a uuid that isn't an installed row (no option injection)", async () => {
    const runPebble = vi.fn(async () => ({ code: 0, stderr: "", stdout: JSON.stringify([{ uuid: "u-plug", name: "Plug", kind: "plugin", sources: [], actions: [] }]) }));
    const { c } = mk({ runPebble });
    await c.remove("--help");
    expect(runPebble).toHaveBeenCalledTimes(1); // list only
    await c.remove("u-plug");
    expect(runPebble).toHaveBeenCalledTimes(3);
    expect((runPebble.mock.calls[2] as unknown as [string[]])[0]).toContain("u-plug");
  });
  it("list marks bundledWith, forces inLibrary false for apps, true for library plugins", async () => {
    const { c, lib } = mk({
      appNames: () => new Map([["app1", "Cool Watchapp"]]),
      runPebble: vi.fn(async () => ({ code: 0, stderr: "", stdout: JSON.stringify([
        { uuid: "app1", name: "A", kind: "app", sources: [], actions: [] },
        { uuid: "u-plug", name: "Plug", kind: "plugin", sources: [], actions: [] },
      ]) })),
    });
    lib.add("p.pbw");
    const res = await c.list();
    expect(res.running).toBe(true);
    expect(res.rows[0]).toMatchObject({ kind: "app", bundledWith: "Cool Watchapp", inLibrary: false });
    expect(res.rows[1]).toMatchObject({ inLibrary: true });
  });
  it("reinstallAll installs every library pbw and survives one failure", async () => {
    let n = 0;
    const install = vi.fn(async () => { if (n++ === 0) throw new Error("x"); });
    const { c, lib } = mk({ install });
    lib.add("a.pbw"); lib.add("b.pbw");
    await expect(c.reinstallAll()).resolves.toBeUndefined();
    expect(install).toHaveBeenCalledTimes(2);
  });
  it("reinstallAll stops once cancelled", async () => {
    let cancelled = false;
    const install = vi.fn(async () => { cancelled = true; });
    const { c, lib } = mk({ install });
    lib.add("a.pbw"); lib.add("b.pbw");
    await c.reinstallAll(() => cancelled);
    expect(install).toHaveBeenCalledTimes(1);
  });
  it("re-asserts time after a plugin install and after reinstallAll", async () => {
    const afterInstall = vi.fn();
    const { c, lib } = mk({ afterInstall });
    await c.install("p.pbw");
    expect(afterInstall).toHaveBeenCalledTimes(1);
    await c.reinstallAll();
    expect(afterInstall).toHaveBeenCalledTimes(2);
    expect(lib.list()).toEqual(["p.pbw"]);
  });
});
