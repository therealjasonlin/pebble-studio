import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { strToU8, zipSync } from "fflate";
import {
  PBW_MAX_BYTES,
  PbwInfoCache,
  PbwReadError,
  readPbpackResource,
  readPbwInfo,
  readAppSdkMinor,
} from "../../src/main/pbwInfo";

const appinfo = (o: object = {}) =>
  strToU8(
    JSON.stringify({
      uuid: "11111111-2222-3333-4444-555555555555",
      shortName: "Fork",
      longName: "Forklift Certified",
      versionLabel: "1.2",
      targetPlatforms: ["emery", "basalt"],
      watchapp: { watchface: true },
      capabilities: ["configurable"],
      resources: { media: [{ name: "X", type: "bitmap" }, { name: "ICON", type: "png", menuIcon: true }] },
      ...o,
    }),
  );
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function pbpack(entries: [number, Uint8Array][]): Uint8Array {
  const total = entries.reduce((n, [, b]) => n + b.length, 0);
  const out = new Uint8Array(0x100c + total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, entries.length, true);
  let off = 0;
  entries.forEach(([id, b], i) => {
    const t = 0x0c + i * 16;
    dv.setUint32(t, id, true);
    dv.setUint32(t + 4, off, true);
    dv.setUint32(t + 8, b.length, true);
    out.set(b, 0x100c + off);
    off += b.length;
  });
  return out;
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbwinfo-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});
async function writeRaw(name: string, bytes: Uint8Array): Promise<string> {
  const f = path.join(dir, name);
  fs.writeFileSync(f, bytes);
  return f;
}
const writePbw = (files: Record<string, Uint8Array>, name = "my-app.pbw") => writeRaw(name, zipSync(files));

describe("readPbwInfo", () => {
  it("reads name, version, kind, platforms, configurable", async () => {
    const f = await writePbw({ "appinfo.json": appinfo() });
    expect(await readPbwInfo(f)).toMatchObject({
      uuid: "11111111-2222-3333-4444-555555555555",
      name: "Forklift Certified",
      version: "1.2",
      kind: "face",
      platforms: ["emery", "basalt"],
      configurable: true,
    });
  });

  it("falls back to shortName, then the file name", async () => {
    const a = await writePbw({ "appinfo.json": appinfo({ longName: "" }) });
    expect((await readPbwInfo(a)).name).toBe("Fork");
    const b = await writePbw({ "appinfo.json": appinfo({ longName: "", shortName: "" }) });
    expect((await readPbwInfo(b)).name).toBe("my-app");
  });

  it("defaults version, platforms, configurable", async () => {
    const f = await writePbw({
      "appinfo.json": strToU8(JSON.stringify({ uuid: "u", watchapp: {} })),
    });
    expect(await readPbwInfo(f)).toMatchObject({ version: "", platforms: [], configurable: false, kind: "app" });
  });

  it("kind app when watchface is false or missing", async () => {
    const a = await writePbw({ "appinfo.json": appinfo({ watchapp: { watchface: false } }) });
    expect((await readPbwInfo(a)).kind).toBe("app");
    const b = await writePbw({ "appinfo.json": appinfo({ watchapp: undefined }) });
    expect((await readPbwInfo(b)).kind).toBe("app");
  });

  it("takes the menu icon from the current platform's pbpack, as a PNG data URL", async () => {
    const f = await writePbw({
      "appinfo.json": appinfo(),
      "emery/app_resources.pbpack": pbpack([[1, new Uint8Array([7])], [2, PNG]]),
    });
    expect((await readPbwInfo(f, "emery")).icon).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
  });

  it("falls back to another platform's pbpack, and ignores non-PNG bytes", async () => {
    const f = await writePbw({
      "appinfo.json": appinfo(),
      "basalt/app_resources.pbpack": pbpack([[2, PNG]]),
    });
    expect((await readPbwInfo(f, "emery")).icon).toContain("data:image/png;base64,");
    const g = await writePbw({
      "appinfo.json": appinfo(),
      "basalt/app_resources.pbpack": pbpack([[2, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])]]),
    });
    expect((await readPbwInfo(g, "emery")).icon).toBeUndefined();
  });

  it("falls back to the root pbpack", async () => {
    const f = await writePbw({ "appinfo.json": appinfo(), "app_resources.pbpack": pbpack([[2, PNG]]) });
    expect((await readPbwInfo(f, "emery")).icon).toBeDefined();
  });

  it("no icon without a menuIcon media entry", async () => {
    const f = await writePbw({
      "appinfo.json": appinfo({ resources: { media: [{ name: "X" }] } }),
      "emery/app_resources.pbpack": pbpack([[1, PNG]]),
    });
    expect((await readPbwInfo(f, "emery")).icon).toBeUndefined();
  });

  it("ignores path-traversal entry names and never touches the filesystem with them", async () => {
    const f = await writePbw({
      "appinfo.json": appinfo(),
      "../../evil/app_resources.pbpack": pbpack([[2, PNG]]),
      "../appinfo.json": strToU8("{nope"),
    });
    const info = await readPbwInfo(f, "emery");
    expect(info.name).toBe("Forklift Certified");
    expect(info.icon).toBeUndefined();
  });

  it("rejects a non-zip file", async () => {
    await expect(readPbwInfo(await writeRaw("x.pbw", strToU8("hello")))).rejects.toBeInstanceOf(PbwReadError);
  });

  it("rejects a truncated zip", async () => {
    const z = zipSync({ "appinfo.json": appinfo() });
    await expect(readPbwInfo(await writeRaw("t.pbw", z.slice(0, z.length - 30)))).rejects.toBeInstanceOf(PbwReadError);
  });

  it("rejects a missing appinfo.json", async () => {
    const f = await writePbw({ "other.txt": strToU8("x") });
    await expect(readPbwInfo(f)).rejects.toBeInstanceOf(PbwReadError);
  });

  it("rejects malformed appinfo.json and non-object JSON", async () => {
    await expect(readPbwInfo(await writePbw({ "appinfo.json": strToU8("{nope") }))).rejects.toBeInstanceOf(PbwReadError);
    await expect(readPbwInfo(await writePbw({ "appinfo.json": strToU8("[1]") }))).rejects.toBeInstanceOf(PbwReadError);
  });

  it("rejects a file over 64 MB without reading it", async () => {
    const f = await writePbw({ "appinfo.json": appinfo() });
    const real = fs.promises.stat.bind(fs.promises);
    vi.spyOn(fs.promises, "stat").mockImplementation(async (p: any, ...r: any[]) => {
      const s = await (real as any)(p, ...r);
      return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { size: PBW_MAX_BYTES + 1 });
    });
    const rf = vi.spyOn(fs.promises, "readFile");
    await expect(readPbwInfo(f)).rejects.toThrow(/too large/);
    expect(rf).not.toHaveBeenCalled();
  });

  it("rejects an entry whose declared size exceeds the cap", async () => {
    const big = new Uint8Array(9 * 1024 * 1024).fill(0x20);
    big.set(strToU8("{}"));
    const f = await writePbw({ "appinfo.json": big });
    await expect(readPbwInfo(f)).rejects.toBeInstanceOf(PbwReadError);
  });

  it("bounds inflation while decompressing a zip bomb with a lying declared size", async () => {
    const bomb = new Uint8Array(300 * 1024 * 1024); // zeros: a few hundred KB zipped
    const z = zipSync({ "appinfo.json": bomb }, { level: 9 });
    expect(z.length).toBeLessThan(1024 * 1024);
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    for (let i = 0; i + 4 <= z.length; i++) {
      const sig = dv.getUint32(i, true);
      if (sig === 0x04034b50) dv.setUint32(i + 22, 10, true);
      else if (sig === 0x02014b50) dv.setUint32(i + 24, 10, true);
    }
    const f = await writeRaw("lie.pbw", z);
    global.gc?.();
    const before = process.memoryUsage().rss;
    const t0 = performance.now();
    await expect(readPbwInfo(f)).rejects.toBeInstanceOf(PbwReadError);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(process.memoryUsage().rss - before).toBeLessThan(64 * 1024 * 1024);
  });
});

describe("readPbpackResource", () => {
  it("returns null on a truncated table or out-of-range offset", () => {
    expect(readPbpackResource(new Uint8Array(20), 1)).toBeNull();
    const p = pbpack([[2, PNG]]);
    new DataView(p.buffer).setUint32(0x0c + 4, 0xfffffff0, true);
    expect(readPbpackResource(p, 2)).toBeNull();
    const q = pbpack([[2, PNG]]);
    new DataView(q.buffer).setUint32(0x0c + 8, 0xffffffff, true);
    expect(readPbpackResource(q, 2)).toBeNull();
  });
  it("finds a resource by id and null for an unknown id", () => {
    const p = pbpack([[1, new Uint8Array([7])], [2, PNG]]);
    expect(Array.from(readPbpackResource(p, 2)!)).toEqual(Array.from(PNG));
    expect(readPbpackResource(p, 9)).toBeNull();
  });
});

describe("PbwInfoCache", () => {
  it("maps a missing file to PbwReadError", async () => {
    await expect(new PbwInfoCache().get(path.join(dir, "nope.pbw"))).rejects.toBeInstanceOf(PbwReadError);
  });

  it("returns the same object until mtime changes", async () => {
    const f = await writePbw({ "appinfo.json": appinfo() });
    const read = vi.fn(readPbwInfo);
    const c = new PbwInfoCache(read);
    const a = await c.get(f, "emery");
    expect(await c.get(f, "emery")).toBe(a);
    expect(read).toHaveBeenCalledTimes(1);
    await c.get(f, "basalt");
    expect(read).toHaveBeenCalledTimes(2);
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(f, t, t);
    await c.get(f, "emery");
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("readPbwInfo plugin detection", () => {
  const pluginInfo = (o: object = {}) =>
    appinfo({
      manifestVersion: 2,
      watchapp: undefined,
      plugin: { sources: [{ category: "weather", item: "location" }], actions: [{ name: "refresh" }] },
      ...o,
    });

  it("detects a plugin-only pbw", async () => {
    const f = await writePbw({ "appinfo.json": pluginInfo(), "plugin.js": strToU8("//") });
    const info = await readPbwInfo(f);
    expect(info.pluginOnly).toBe(true);
    expect(info.plugin?.sources).toEqual(["weather/location"]);
    expect(info.plugin?.actions).toEqual(["refresh"]);
  });

  it("a watchapp with a plugin block is not plugin-only", async () => {
    const f = await writePbw({ "appinfo.json": pluginInfo(), "emery/pebble-app.bin": new Uint8Array([1]) });
    const info = await readPbwInfo(f);
    expect(info.pluginOnly).toBe(false);
    expect(info.plugin).toBeTruthy();
  });

  it("manifestVersion 1 never counts as a plugin", async () => {
    const f = await writePbw({ "appinfo.json": pluginInfo({ manifestVersion: 1 }) });
    const info = await readPbwInfo(f);
    expect(info.plugin).toBeUndefined();
    expect(info.pluginOnly).toBeFalsy();
  });

  it("collects caller permissions and configPage", async () => {
    const f = await writePbw({
      "appinfo.json": pluginInfo({
        configPage: "config.html",
        plugin: { sources: [{ category: "a", item: "b", callerPermissions: ["Read", { name: "Read" }] }] },
      }),
    });
    const info = await readPbwInfo(f);
    expect(info.plugin?.permissions).toEqual(["Read"]);
    expect(info.configPage).toBe("config.html");
    expect(info.plugin?.configurable).toBe(true);
  });

  it("usesMicrophone needs manifestVersion 2", async () => {
    const uses = [{ name: "WatchMicrophone" }];
    const v2 = await readPbwInfo(await writePbw({ "appinfo.json": appinfo({ manifestVersion: 2, usesPermissions: uses }) }, "a.pbw"));
    const v1 = await readPbwInfo(await writePbw({ "appinfo.json": appinfo({ manifestVersion: 1, usesPermissions: uses }) }, "b.pbw"));
    const bare = await readPbwInfo(await writePbw({ "appinfo.json": appinfo({ manifestVersion: 2, usesPermissions: ["WatchMicrophone"] }) }, "c.pbw"));
    expect(v2.usesMicrophone).toBe(true);
    expect(v1.usesMicrophone).toBeFalsy();
    expect(bare.usesMicrophone).toBe(true);
  });
});

describe("readAppSdkMinor", () => {
  // PebbleProcessInfo: "PBLAPP\0\0", struct_version {major, minor}, sdk_version {major, minor}, ...
  const bin = (sdkMinor: number) => {
    const b = new Uint8Array(32);
    b.set(strToU8("PBLAPP\0\0"), 0);
    b.set([16, 1, 5, sdkMinor, 1, 0], 8);
    return b;
  };
  it("reads the SDK minor of the platform's app binary", async () => {
    const f = await writePbw({ "appinfo.json": appinfo(), "emery/pebble-app.bin": bin(110), "basalt/pebble-app.bin": bin(86) });
    expect(await readAppSdkMinor(f, "emery")).toBe(110);
    expect(await readAppSdkMinor(f, "basalt")).toBe(86);
  });
  it("falls back to a root pebble-app.bin (single-platform pbw)", async () => {
    const f = await writePbw({ "appinfo.json": appinfo(), "pebble-app.bin": bin(78) });
    expect(await readAppSdkMinor(f, "aplite")).toBe(78);
  });
  it("is null for a missing binary, a bad header or an unreadable file", async () => {
    const bad = new Uint8Array(32); bad.set(strToU8("NOTAPP\0\0"), 0);
    expect(await readAppSdkMinor(await writePbw({ "appinfo.json": appinfo() }), "emery")).toBeNull();
    expect(await readAppSdkMinor(await writePbw({ "emery/pebble-app.bin": bad }, "b.pbw"), "emery")).toBeNull();
    expect(await readAppSdkMinor(await writeRaw("junk.pbw", strToU8("not a zip")), "emery")).toBeNull();
    expect(await readAppSdkMinor(path.join(dir, "missing.pbw"), "emery")).toBeNull();
  });
});
