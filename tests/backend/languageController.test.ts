import { describe, it, expect, vi, afterEach } from "vitest";
import { win32 as winPath } from "node:path";
import { createHash } from "node:crypto";
import {
  BOARD_TO_HW,
  reduceCatalog,
  validatePbpackHeader,
  makeLanguageController,
  NACK_HINT,
  CORE_CHECKSUM_ERROR,
  parseCoreManifest,
  coverageLabel,
  CORE_MANIFEST_URL,
  type LangFs,
  type FetchFn,
  type FetchResponse,
  type LanguageControllerDeps,
} from "../../src/main/backend/languageController.js";
import type { RunResult } from "../../src/main/backend/BackendDriver.js";

// ---------------------------------------------------------------------------
// In-memory LangFs — keys on the exact (win32) path string.
// ---------------------------------------------------------------------------
function memFs(seed: Record<string, Buffer | string> = {}): {
  fs: LangFs;
  files: Map<string, Buffer>;
} {
  const files = new Map<string, Buffer>();
  for (const [k, v] of Object.entries(seed)) {
    files.set(k, Buffer.isBuffer(v) ? v : Buffer.from(v, "utf8"));
  }
  const fs: LangFs = {
    readFile: async (p) => {
      const b = files.get(p);
      if (!b) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return b;
    },
    writeFile: async (p, data) => {
      files.set(p, Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"));
    },
    readText: async (p) => {
      const b = files.get(p);
      return b ? b.toString("utf8") : null;
    },
    writeText: async (p, s) => {
      files.set(p, Buffer.from(s, "utf8"));
    },
    copyFile: async (src, dst) => {
      const b = files.get(src);
      if (!b) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      files.set(dst, Buffer.from(b));
    },
    mkdirp: async () => {},
    stat: async (p) => {
      const b = files.get(p);
      return b ? { size: b.length } : null;
    },
    exists: async (p) => files.has(p),
    remove: async (p) => { files.delete(p); },
    rename: async (src, dst) => {
      const b = files.get(src);
      if (!b) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      files.delete(src);
      files.set(dst, b);
    },
  };
  return { fs, files };
}

const USER = "C:\\data";

/** A JSON fetch response for the catalog endpoint. */
function jsonResponse(body: unknown, ok = true, status = 200): FetchResponse {
  const text = JSON.stringify(body);
  return {
    ok,
    status,
    text: async () => text,
    arrayBuffer: async () => new Uint8Array(Buffer.from(text)).buffer,
  };
}

function bytesResponse(buf: Buffer, ok = true, status = 200): FetchResponse {
  return {
    ok,
    status,
    text: async () => buf.toString("utf8"),
    arrayBuffer: async () => new Uint8Array(buf).buffer,
  };
}

function make(over: Partial<LanguageControllerDeps> = {}) {
  const { fs, files } = over.fs
    ? { fs: over.fs, files: new Map<string, Buffer>() }
    : memFs();
  const deps: LanguageControllerDeps = {
    userDataDir: USER,
    langHelperPath: "C:\\helpers\\pb-lang-helper.py",
    pythonExe: "C:\\py\\PebbleStudioEmu.exe",
    readPort: () => 6001,
    fs,
    now: () => 1_000_000,
    sleep: async () => {},
    ...over,
  };
  return { ctl: makeLanguageController(deps), fs, files, deps };
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------
describe("reduceCatalog", () => {
  it("keeps the newest version per ISOLocal and reduces the schema", () => {
    const raw = [
      { ISOLocal: "fr_FR", name: "French", localName: "Français", version: 37, file: "a.pbl", firmware: "4.0", hardware: "snowy_dvt", id: 1 },
      { ISOLocal: "fr_FR", name: "French", localName: "Français", version: 38, file: "b.pbl", firmware: "4.0", hardware: "snowy_dvt", id: 2 },
      { ISOLocal: "de_DE", name: "German", localName: "Deutsch", version: 12, file: "c.pbl", firmware: "4.0", hardware: "snowy_dvt", id: 3 },
    ];
    const out = reduceCatalog(raw);
    expect(out).toHaveLength(2);
    const fr = out.find((e) => e.isoLocal === "fr_FR")!;
    expect(fr).toEqual({ isoLocal: "fr_FR", name: "French", localName: "Français", version: 38, file: "b.pbl" });
    expect(out.find((e) => e.isoLocal === "de_DE")!.version).toBe(12);
  });
  it("carries a row's 64-hex sha256 (lower-cased) so the download is checked; drops a malformed one", () => {
    const sha = "AB".repeat(32);
    const out = reduceCatalog([
      { ISOLocal: "fr_FR", version: 1, file: "a.pbl", sha256: sha },
      { ISOLocal: "de_DE", version: 1, file: "c.pbl", sha256: "not-a-hash" },
    ]);
    expect(out.find((e) => e.isoLocal === "fr_FR")!.sha256).toBe(sha.toLowerCase());
    expect(out.find((e) => e.isoLocal === "de_DE")).not.toHaveProperty("sha256");
  });
});

// ---------------------------------------------------------------------------
// validatePbpackHeader
// ---------------------------------------------------------------------------
describe("validatePbpackHeader", () => {
  it("accepts a real pbpack header (first uint32 LE in [1,256])", () => {
    const buf = Buffer.from([0x13, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]);
    expect(validatePbpackHeader(buf)).toBe(true);
  });
  it("rejects garbage (count out of range) and too-short files", () => {
    expect(validatePbpackHeader(Buffer.from([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]))).toBe(false);
    expect(validatePbpackHeader(Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]))).toBe(false); // 0 entries
    expect(validatePbpackHeader(Buffer.from([1, 2, 3]))).toBe(false); // < 8 bytes
  });
  it("accepts the boundary 256 and rejects 257 (ceiling is inclusive-256)", () => {
    expect(validatePbpackHeader(Buffer.from([0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0]))).toBe(true); // 256 == 0x100
    expect(validatePbpackHeader(Buffer.from([0x01, 0x01, 0x00, 0x00, 0, 0, 0, 0]))).toBe(false); // 257 == 0x101
  });
});

// ---------------------------------------------------------------------------
// fetchCatalog
// ---------------------------------------------------------------------------
describe("fetchCatalog", () => {
  it("returns empty WITHOUT hitting the network for boards with no catalog (an unknown board)", async () => {
    const fetchFn = vi.fn<FetchFn>();
    const { ctl } = make({ fetchFn });
    const res = await ctl.fetchCatalog("notaboard", "4.4.2");
    expect(res.entries).toEqual([]);
    expect(res.catalogUnavailable).toBeFalsy();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("fetches, reduces, and caches on success", async () => {
    const fetchFn = vi.fn<FetchFn>(async () =>
      jsonResponse([
        { ISOLocal: "fr_FR", name: "French", localName: "Français", version: 38, file: "b.pbl" },
      ]),
    );
    const { ctl, fs } = make({ fetchFn });
    const res = await ctl.fetchCatalog("basalt", "4.4.2");
    expect(res.entries).toEqual([{ isoLocal: "fr_FR", name: "French", localName: "Français", version: 38, file: "b.pbl" }]);
    expect(fetchFn).toHaveBeenCalledOnce();
    // URL includes hw + firmware.
    const url = (fetchFn.mock.calls[0][0]) as string;
    expect(url).toContain("hw=snowy_dvt");
    expect(url).toContain("firmware=4.4.2");
    // Cache was written.
    const cachePath = winPath.join(USER, "lang-packs", "catalog", "snowy_dvt-4.4.2.json");
    expect(await fs.exists(cachePath)).toBe(true);
  });

  it("serves a FRESH cache without hitting the network", async () => {
    const cachePath = winPath.join(USER, "lang-packs", "catalog", "snowy_dvt-4.4.2.json");
    const cached = { fetchedAt: 1_000_000 - 1000, entries: [{ isoLocal: "es_ES", name: "Spanish", localName: "Español", version: 5, file: "es.pbl" }] };
    const { fs } = memFs({ [cachePath]: JSON.stringify(cached) });
    const fetchFn = vi.fn<FetchFn>();
    const { ctl } = make({ fs, fetchFn, now: () => 1_000_000 });
    const res = await ctl.fetchCatalog("basalt", "4.4.2");
    expect(res.entries[0].isoLocal).toBe("es_ES");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("falls back to a STALE cache when the network fails", async () => {
    const cachePath = winPath.join(USER, "lang-packs", "catalog", "snowy_dvt-4.4.2.json");
    const stale = { fetchedAt: 0, entries: [{ isoLocal: "it_IT", name: "Italian", localName: "Italiano", version: 9, file: "it.pbl" }] };
    const { fs } = memFs({ [cachePath]: JSON.stringify(stale) });
    const fetchFn = vi.fn<FetchFn>(async () => { throw new Error("network down"); });
    const { ctl } = make({ fs, fetchFn, now: () => 100_000_000 }); // far past 24h
    const res = await ctl.fetchCatalog("basalt", "4.4.2");
    expect(res.entries[0].isoLocal).toBe("it_IT");
    expect(res.catalogUnavailable).toBeFalsy();
    expect(fetchFn).toHaveBeenCalled();
  });

  it("returns catalogUnavailable when the network fails and there is no cache", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => { throw new Error("network down"); });
    const { ctl } = make({ fetchFn });
    const res = await ctl.fetchCatalog("basalt", "4.4.2");
    expect(res.entries).toEqual([]);
    expect(res.catalogUnavailable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// sideload
// ---------------------------------------------------------------------------
describe("sideload", () => {
  it("validates the header and copies into lang-packs, returning a StoredPack", async () => {
    const src = "D:\\downloads\\french.pbl";
    const { fs } = memFs({ [src]: Buffer.from([0x13, 0, 0, 0, 1, 2, 3, 4]) });
    const { ctl } = make({ fs });
    const pack = await ctl.sideload(src);
    expect(pack.source).toBe("sideload");
    expect(pack.fileName).toBe("french.pbl");
    const dst = winPath.join(USER, "lang-packs", "french.pbl");
    expect(pack.path).toBe(dst);
    expect(await fs.exists(dst)).toBe(true);
  });

  it("rejects a file that is not a valid pbpack", async () => {
    const src = "D:\\downloads\\bogus.pbl";
    const { fs } = memFs({ [src]: Buffer.from([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]) });
    const { ctl } = make({ fs });
    await expect(ctl.sideload(src)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// installPack — retry policy
// ---------------------------------------------------------------------------
describe("installPack", () => {
  const sidePack = { source: "sideload" as const, path: "C:\\data\\lang-packs\\x.pbl", fileName: "x.pbl" };

  function helperSpawn(results: RunResult[]) {
    let i = 0;
    return vi.fn(async (): Promise<RunResult> => results[Math.min(i++, results.length - 1)]);
  }
  const okLine = (lang: string) => JSON.stringify({ ok: true, language: lang, languageVersion: 38 });
  const connLine = JSON.stringify({ ok: false, error: "refused", kind: "connect" });
  const nackLine = JSON.stringify({ ok: false, error: "putbytes nack", kind: "nack" });

  it("retries connection-class failures, then succeeds", async () => {
    const spawn = helperSpawn([
      { code: 1, stdout: connLine, stderr: "" },
      { code: 1, stdout: connLine, stderr: "" },
      { code: 0, stdout: okLine("fr_FR"), stderr: "" },
    ]);
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const r = await ctl.installPack("basalt", sidePack);
    expect(r.language).toBe("fr_FR");
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry a NACK — fails immediately with the flash/firmware hint", async () => {
    const spawn = helperSpawn([{ code: 1, stdout: nackLine, stderr: "" }]);
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await expect(ctl.installPack("basalt", sidePack)).rejects.toThrow(NACK_HINT);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("gives up after the retry cap on persistent connection failures", async () => {
    const spawn = helperSpawn([{ code: 1, stdout: connLine, stderr: "" }]);
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await expect(ctl.installPack("basalt", sidePack)).rejects.toThrow();
    expect(spawn).toHaveBeenCalledTimes(8); // INSTALL_MAX_ATTEMPTS
  });

  const deEntry = { source: "catalog" as const, entry: { isoLocal: "de_DE", name: "German", localName: "Deutsch", version: 12, file: "https://lp.rebble.io/packs/de.pbl" } };
  const dePath = winPath.join(USER, "lang-packs", "basalt", "de.pbl");

  it("downloads a catalog pack once — a second install reuses the VALID cached file", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(Buffer.from([0x13, 0, 0, 0, 9, 9, 9, 9])));
    const spawn = helperSpawn([{ code: 0, stdout: okLine("de_DE"), stderr: "" }]);
    const { ctl, fs } = make({
      fetchFn,
      spawn: spawn as unknown as LanguageControllerDeps["spawn"],
    });
    const r = await ctl.installPack("basalt", deEntry);
    expect(r.language).toBe("de_DE");
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(await fs.exists(dePath)).toBe(true);
    // No leftover temp file from the atomic download commit.
    expect(await fs.exists(`${dePath}.download`)).toBe(false);
    // Second install: the valid cached file is reused — NO second download.
    const r2 = await ctl.installPack("basalt", deEntry);
    expect(r2.language).toBe("de_DE");
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("rejects a corrupt download body (HTML/truncated) WITHOUT caching it, with a clear error (not the NACK hint)", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(Buffer.from("<html>captive portal</html>", "utf8")));
    const spawn = vi.fn();
    const { ctl, fs } = make({ fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await expect(ctl.installPack("basalt", deEntry)).rejects.toThrow(/corrupt or invalid/);
    await expect(ctl.installPack("basalt", deEntry)).rejects.not.toThrow(NACK_HINT);
    // Nothing was committed to disk — the bad body must not poison future installs.
    expect(await fs.exists(dePath)).toBe(false);
    expect(await fs.exists(`${dePath}.download`)).toBe(false);
    // The helper was never spawned with a garbage pack.
    expect(spawn).not.toHaveBeenCalled();
  });

  it("re-downloads when the existing cached file is invalid (self-heals a poisoned cache)", async () => {
    const { fs, files } = memFs({ [dePath]: Buffer.from("<html>old bad cache</html>", "utf8") });
    const good = Buffer.from([0x13, 0, 0, 0, 7, 7, 7, 7]);
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(good));
    const spawn = helperSpawn([{ code: 0, stdout: okLine("de_DE"), stderr: "" }]);
    const { ctl } = make({ fs, fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const r = await ctl.installPack("basalt", deEntry);
    expect(r.language).toBe("de_DE");
    expect(fetchFn).toHaveBeenCalledOnce(); // invalid cache → re-download
    expect(files.get(dePath)).toEqual(good); // replaced with the valid bytes
  });

  // Security round B7: the Rebble catalog carries a sha256 per pack; it must be checked.
  const goodPack = Buffer.from([0x13, 0, 0, 0, 5, 5, 5, 5]);
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const shaEntry = { ...deEntry, entry: { ...deEntry.entry, sha256: sha(goodPack) } };

  it("refuses a Rebble download whose sha256 doesn't match the catalog, caching nothing", async () => {
    const tampered = Buffer.from([0x13, 0, 0, 0, 6, 6, 6, 6]); // valid header, wrong bytes
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(tampered));
    const spawn = vi.fn();
    const { ctl, fs } = make({ fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await expect(ctl.installPack("basalt", shaEntry)).rejects.toThrow(CORE_CHECKSUM_ERROR);
    expect(await fs.exists(dePath)).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("re-downloads a cached Rebble pack that no longer matches the catalog sha256", async () => {
    const { fs, files } = memFs({ [dePath]: Buffer.from([0x13, 0, 0, 0, 1, 1, 1, 1]) });
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(goodPack));
    const spawn = helperSpawn([{ code: 0, stdout: okLine("de_DE"), stderr: "" }]);
    const { ctl } = make({ fs, fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await ctl.installPack("basalt", shaEntry);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(files.get(dePath)).toEqual(goodPack);
  });
});

// ---------------------------------------------------------------------------
// installPack — IPC-boundary validation. A PackRef crosses from the renderer,
// so a compromised renderer could name any URL / any local file; the controller
// must pin catalog downloads to the official HTTPS origin and confine sideload
// paths to its own store.
// ---------------------------------------------------------------------------
describe("installPack — untrusted PackRef validation", () => {
  const okLine = JSON.stringify({ ok: true, language: "de_DE", languageVersion: 38 });
  const okSpawn = () => vi.fn(async (): Promise<RunResult> => ({ code: 0, stdout: okLine, stderr: "" }));

  it("rejects a catalog entry pointing at a foreign host — no fetch, no helper spawn", async () => {
    const fetchFn = vi.fn<FetchFn>();
    const spawn = okSpawn();
    const { ctl } = make({ fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const evil = { source: "catalog" as const, entry: { isoLocal: "de_DE", name: "x", localName: "x", version: 1, file: "https://evil.example.com/de.pbl" } };
    await expect(ctl.installPack("basalt", evil)).rejects.toThrow(/official catalog/);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects a plaintext http:// catalog URL (downgrade), even on the official host", async () => {
    const fetchFn = vi.fn<FetchFn>();
    const { ctl } = make({ fetchFn });
    const http = { source: "catalog" as const, entry: { isoLocal: "de_DE", name: "x", localName: "x", version: 1, file: "http://lp.rebble.io/de.pbl" } };
    await expect(ctl.installPack("basalt", http)).rejects.toThrow(/official catalog/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("accepts a RELATIVE catalog file (resolved against the official origin)", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(Buffer.from([0x13, 0, 0, 0, 9, 9, 9, 9])));
    const spawn = okSpawn();
    const { ctl } = make({ fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const rel = { source: "catalog" as const, entry: { isoLocal: "de_DE", name: "x", localName: "x", version: 1, file: "packs/de.pbl" } };
    const r = await ctl.installPack("basalt", rel);
    expect(r.language).toBe("de_DE");
    expect(fetchFn).toHaveBeenCalledWith("https://lp.rebble.io/packs/de.pbl", expect.anything());
  });

  it("rejects a sideload ref outside the lang-packs store — no helper spawn", async () => {
    const spawn = okSpawn();
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const outside = { source: "sideload" as const, path: "C:\\Windows\\System32\\config\\SAM", fileName: "SAM" };
    await expect(ctl.installPack("basalt", outside)).rejects.toThrow(/store/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("accepts a sideload ref inside the store (the path sideload() itself returns)", async () => {
    const spawn = okSpawn();
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const inside = { source: "sideload" as const, path: winPath.join(USER, "lang-packs", "x.pbl"), fileName: "x.pbl" };
    const r = await ctl.installPack("basalt", inside);
    expect(r.language).toBe("de_DE");
  });
});

// ---------------------------------------------------------------------------
// selection persistence
// ---------------------------------------------------------------------------
describe("selection / setSelection", () => {
  it("round-trips a per-board selection and deletes on null", async () => {
    const { ctl } = make();
    expect(await ctl.selection("basalt")).toBeNull();
    await ctl.setSelection("basalt", { source: "catalog", isoLocal: "fr_FR", name: "French", url: "https://x/fr.pbl" });
    await ctl.setSelection("chalk", { source: "sideload", path: "C:\\data\\lang-packs\\z.pbl", name: "z.pbl" });
    expect(await ctl.selection("basalt")).toEqual({ source: "catalog", isoLocal: "fr_FR", name: "French", url: "https://x/fr.pbl" });
    expect(await ctl.selection("chalk")).toMatchObject({ source: "sideload" });
    await ctl.setSelection("basalt", null);
    expect(await ctl.selection("basalt")).toBeNull();
    // chalk survives basalt's deletion.
    expect(await ctl.selection("chalk")).toMatchObject({ source: "sideload" });
  });

  it("persists across controller instances (same fs)", async () => {
    const { fs } = memFs();
    const a = make({ fs });
    await a.ctl.setSelection("basalt", { source: "catalog", isoLocal: "es_ES", name: "Spanish", url: "u" });
    const b = make({ fs });
    expect(await b.ctl.selection("basalt")).toMatchObject({ isoLocal: "es_ES" });
  });
});

// ---------------------------------------------------------------------------
// reassertOnLive
// ---------------------------------------------------------------------------
describe("reassertOnLive", () => {
  it("no-ops when there is no selection for the board", async () => {
    const spawn = vi.fn();
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await expect(ctl.reassertOnLive("basalt")).resolves.toBeUndefined();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("installs the persisted sideload selection and never throws on failure", async () => {
    const path = winPath.join(USER, "lang-packs", "x.pbl");
    const { fs } = memFs({ [path]: Buffer.from([0x13, 0, 0, 0, 1, 1, 1, 1]) });
    const spawn = vi.fn(async (): Promise<RunResult> => ({ code: 1, stdout: JSON.stringify({ ok: false, kind: "connect", error: "x" }), stderr: "" }));
    const { ctl } = make({ fs, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await ctl.setSelection("basalt", { source: "sideload", path, name: "x.pbl" });
    // Even though every attempt fails (connect), reassert swallows and resolves.
    await expect(ctl.reassertOnLive("basalt")).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// resetToEnglish (Core boards have no en_US pack; the helper flips langEnglish)
// ---------------------------------------------------------------------------
describe("resetToEnglish", () => {
  const okLine = JSON.stringify({ ok: true, language: "ca_ES", languageVersion: 1 });

  it("runs the helper 'english' command and clears the saved selection", async () => {
    const spawn = vi.fn(async (): Promise<RunResult> => ({ code: 0, stdout: okLine, stderr: "" }));
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await ctl.setSelection("emery", { source: "catalog", isoLocal: "ca_ES", url: "https://github.com/x.pbl" });
    const r = await ctl.resetToEnglish("emery");
    expect(r).toEqual({ language: "ca_ES" });
    const args = (spawn.mock.calls[0] as unknown as [string, string[]])[1];
    expect(args.slice(1)).toEqual(["--port", "6001", "english"]);
    expect(await ctl.selection("emery")).toBeNull();
  });

  it("retries connection-class failures like install", async () => {
    const conn = { code: 1, stdout: JSON.stringify({ ok: false, error: "refused", kind: "connect" }), stderr: "" };
    const spawn = vi.fn()
      .mockResolvedValueOnce(conn)
      .mockResolvedValueOnce({ code: 0, stdout: okLine, stderr: "" });
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await ctl.resetToEnglish("emery");
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("surfaces a helper failure and keeps the selection", async () => {
    const spawn = vi.fn(async (): Promise<RunResult> => ({
      code: 1, stdout: JSON.stringify({ ok: false, error: "watch refused the English reset (InvalidDatabaseID)", kind: "other" }), stderr: "" }));
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    const sel = { source: "catalog" as const, isoLocal: "ca_ES", url: "https://github.com/x.pbl" };
    await ctl.setSelection("emery", sel);
    await expect(ctl.resetToEnglish("emery")).rejects.toThrow("watch refused the English reset");
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(await ctl.selection("emery")).toEqual(sel);
  });

  it("a null selection re-asserts nothing on boot (the watch's own langEnglish persists)", async () => {
    const spawn = vi.fn(async (): Promise<RunResult> => ({ code: 0, stdout: okLine, stderr: "" }));
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    await ctl.resetToEnglish("emery");
    spawn.mockClear();
    await ctl.reassertOnLive("emery");
    expect(spawn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// queryActive
// ---------------------------------------------------------------------------
describe("queryActive", () => {
  it("returns the active language on success", async () => {
    const spawn = vi.fn(async (): Promise<RunResult> => ({ code: 0, stdout: JSON.stringify({ ok: true, language: "fr_FR", languageVersion: 38 }), stderr: "" }));
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    expect(await ctl.queryActive("basalt")).toEqual({ language: "fr_FR", languageVersion: 38 });
  });

  it("returns null on any failure or when not booted", async () => {
    const spawn = vi.fn(async (): Promise<RunResult> => ({ code: 1, stdout: JSON.stringify({ ok: false, kind: "connect", error: "x" }), stderr: "" }));
    const { ctl } = make({ spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    expect(await ctl.queryActive("basalt")).toBeNull();
    const notBooted = make({ readPort: () => null, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    expect(await notBooted.ctl.queryActive("basalt")).toBeNull();
  });
});

describe("BOARD_TO_HW", () => {
  it("maps the four catalog boards and omits sideload-only boards", () => {
    expect(BOARD_TO_HW).toEqual({ aplite: "ev2_4", basalt: "snowy_dvt", chalk: "spalding", diorite: "silk" });
    expect((BOARD_TO_HW as Record<string, string>).emery).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Core Devices packs
// ---------------------------------------------------------------------------
const GOOD_PACK = Buffer.from([0x13, 0, 0, 0, 1, 2, 3, 4, 5, 6]);
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const rawCore = (over: Record<string, unknown> = {}) => ({
  locale: "fr_FR", name: "French", nativeName: "Français", version: 7,
  url: "https://github.com/coredevices/pebbleos-translations/releases/download/v1/fr_FR.pbl",
  sha256: sha(GOOD_PACK), size: GOOD_PACK.length, translatedStrings: 748, totalStrings: 849, ...over,
});
const coreEntry = (over = {}) => parseCoreManifest([rawCore(over)])[0];
const redirect = (to: string): FetchResponse => ({
  ok: false, status: 302, headers: { get: (n) => (n.toLowerCase() === "location" ? to : null) },
  text: async () => "", arrayBuffer: async () => new ArrayBuffer(0),
});

describe("parseCoreManifest / coverageLabel", () => {
  it("maps fields and drops entries missing url or sha256", () => {
    const out = parseCoreManifest([
      rawCore(),
      rawCore({ locale: "de_DE", nativeName: "Deutsch", name: "German", translatedStrings: 1, totalStrings: 2 }),
      rawCore({ locale: "xx", url: undefined }),
      rawCore({ locale: "yy", sha256: undefined }),
    ]);
    expect(out.map((e) => e.isoLocal)).toEqual(["fr_FR", "de_DE"]);
    expect(out[0]).toMatchObject({ isoLocal: "fr_FR", localName: "Français", translated: 748, total: 849, source: "core", version: 7 });
    expect(parseCoreManifest({ nope: 1 })).toEqual([]);
    expect(coverageLabel(out[0])).toBe("748 of 849 strings");
    expect(coverageLabel({ ...out[0], translated: undefined })).toBeNull();
  });
});

describe("core catalog + install", () => {
  it("fetchCatalog emery uses core manifest; basalt uses rebble", async () => {
    const urls: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      urls.push(url);
      return url === CORE_MANIFEST_URL ? jsonResponse([rawCore()]) : jsonResponse([]);
    };
    const { ctl } = make({ fetchFn });
    const em = await ctl.fetchCatalog("emery", "4.9");
    expect(em.entries[0].source).toBe("core");
    await ctl.fetchCatalog("basalt", "4.9");
    expect(urls[0]).toBe(CORE_MANIFEST_URL);
    expect(urls[1]).toMatch(/^https:\/\/lp\.rebble\.io\//);
  });

  it("core pack sha mismatch refuses and stores nothing", async () => {
    const bad = Buffer.from(GOOD_PACK); bad[8] ^= 0xff;
    const fetchFn: FetchFn = async () => bytesResponse(bad);
    const spawn = vi.fn();
    const { ctl, files } = make({ fetchFn, spawn });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry() }))
      .rejects.toThrow("The downloaded pack didn't match its checksum. Nothing was installed.");
    expect([...files.keys()].filter((k) => k.includes("lang-packs"))).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("core pack size mismatch refuses", async () => {
    const { ctl } = make({ fetchFn: async () => bytesResponse(GOOD_PACK) });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ size: 999 }) }))
      .rejects.toThrow(/checksum/);
  });

  it("core pack redirect to a non-allowed host is refused", async () => {
    const fetchFn: FetchFn = vi.fn(async (url) =>
      url.startsWith("https://github.com/") ? redirect("https://evil.example.com/p.pbl") : bytesResponse(GOOD_PACK));
    const { ctl } = make({ fetchFn });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry() })).rejects.toThrow(/official catalog/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("core pack follows an allowed redirect, verifies, installs and records the version", async () => {
    const fetchFn: FetchFn = async (url) =>
      url.startsWith("https://github.com/") ? redirect("https://objects.githubusercontent.com/x/fr.pbl") : bytesResponse(GOOD_PACK);
    const spawn = vi.fn(async () => ({ code: 0, stdout: '{"ok":true,"language":"fr_FR"}\n', stderr: "" }) as RunResult);
    const { ctl, files } = make({ fetchFn, spawn });
    expect(await ctl.installPack("emery", { source: "catalog", entry: coreEntry() })).toEqual({ language: "fr_FR" });
    expect([...files.keys()].some((k) => /lang-packs\\emery\\core-/.test(k))).toBe(true);
    expect(await ctl.installedCorePacks()).toEqual({ emery: [{ locale: "fr_FR", version: 7 }] });
  });

  it("core pack from a non-core host is refused without a fetch", async () => {
    const fetchFn: FetchFn = vi.fn();
    const { ctl } = make({ fetchFn });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ url: "https://evil.example.com/p.pbl" }) }))
      .rejects.toThrow(/official catalog/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Bounded core downloads + random temp names
// ---------------------------------------------------------------------------
function streamResponse(chunks: Buffer[], opts: { stall?: boolean; contentLength?: number } = {}) {
  const state = { reads: 0, bytes: 0 };
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (i >= chunks.length) {
        if (opts.stall) return new Promise<void>(() => {}); // never settles
        ctrl.close();
        return;
      }
      const c = chunks[i++];
      state.reads++; state.bytes += c.length;
      ctrl.enqueue(new Uint8Array(c));
    },
  }, { highWaterMark: 0 });
  const res: FetchResponse = {
    ok: true, status: 200, body,
    headers: { get: (n) => (n.toLowerCase() === "content-length" && opts.contentLength != null ? String(opts.contentLength) : null) },
    text: async () => { throw new Error("must stream"); },
    arrayBuffer: async () => { throw new Error("must stream"); },
  };
  return { res, state };
}
const packFiles = (files: Map<string, Buffer>) => [...files.keys()].filter((k) => k.includes("lang-packs"));

describe("core downloads are bounded", () => {
  it("a stalled body rejects within the timeout and writes nothing", async () => {
    const { res } = streamResponse([GOOD_PACK.subarray(0, 4)], { stall: true });
    const { ctl, files } = make({ fetchFn: async () => res, httpTimeoutMs: 50 });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry() })).rejects.toThrow(/timed out/i);
    expect(packFiles(files)).toEqual([]);
  });

  it("a streamed body over the size limit is aborted before it is fully read", async () => {
    const chunks = Array.from({ length: 50 }, () => Buffer.alloc(8, 1));
    const { res, state } = streamResponse(chunks);
    const { ctl, files } = make({ fetchFn: async () => res });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ size: 10 }) })).rejects.toThrow(/larger than expected/);
    expect(state.bytes).toBeLessThan(50 * 8);
    expect(state.reads).toBeLessThanOrEqual(3);
    expect(packFiles(files)).toEqual([]);
  });

  it("content-length above the entry size is refused without reading the body", async () => {
    const { res, state } = streamResponse([GOOD_PACK], { contentLength: GOOD_PACK.length + 1 });
    const { ctl } = make({ fetchFn: async () => res });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry() })).rejects.toThrow(/larger than expected/);
    expect(state.reads).toBe(0);
  });

  it("a pack with no declared size is capped at 4 MiB", async () => {
    const chunks = Array.from({ length: 40 }, () => Buffer.alloc(1024 * 1024, 1));
    const { res, state } = streamResponse(chunks);
    const { ctl, files } = make({ fetchFn: async () => res });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ size: undefined }) })).rejects.toThrow(/larger than expected/);
    expect(state.bytes).toBeLessThan(10 * 1024 * 1024);
    expect(packFiles(files)).toEqual([]);
  });

  it("the manifest is capped at 1 MiB", async () => {
    const chunks = Array.from({ length: 40 }, () => Buffer.alloc(256 * 1024, 32));
    const { res, state } = streamResponse(chunks);
    const { ctl, files } = make({ fetchFn: async () => res });
    await expect(ctl.coreManifest()).rejects.toThrow(/larger than expected/);
    expect(state.bytes).toBeLessThan(10 * 1024 * 1024);
    expect([...files.keys()].filter((k) => k.includes("core-manifest"))).toEqual([]);
  });
});

describe("atomic writes use random temp names", () => {
  it("core pack temp path matches .tmp-<hex>, and two installs don't share one", async () => {
    const m = memFs();
    const written: string[] = [];
    const fs: LangFs = { ...m.fs, writeFile: async (p, d) => { written.push(p); await m.fs.writeFile(p, d); } };
    const spawn = vi.fn(async () => ({ code: 0, stdout: '{"ok":true,"language":"fr_FR"}\n', stderr: "" }) as RunResult);
    const { ctl } = make({ fs, spawn, fetchFn: async () => bytesResponse(GOOD_PACK) });
    await ctl.installPack("emery", { source: "catalog", entry: coreEntry() });
    await ctl.installPack("emery", { source: "catalog", entry: coreEntry({ locale: "fr_FR", url: "https://github.com/coredevices/pebbleos-translations/releases/download/v1/fr2.pbl" }) });
    expect(written.length).toBe(2);
    for (const p of written) expect(p).toMatch(/\.tmp-[0-9a-f]+$/);
  });

  it("a failed rename leaves no temp file", async () => {
    const m = memFs();
    const fs: LangFs = { ...m.fs, rename: async () => { throw new Error("EPERM"); } };
    const { ctl } = make({ fs, fetchFn: async () => bytesResponse(GOOD_PACK) });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry() })).rejects.toThrow("EPERM");
    expect([...m.files.keys()].filter((k) => k.includes(".tmp-") || k.endsWith(".download"))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// v3.4.1 hardening: source pin, bounded Rebble downloads, atomic caches
// ---------------------------------------------------------------------------
const okSpawn = () => vi.fn(async () => ({ code: 0, stdout: '{"ok":true,"language":"fr_FR"}\n', stderr: "" }) as RunResult);
const CORE_PREFIX = "https://github.com/coredevices/pebbleos-translations/releases/download/v1/";
const deRef = { source: "catalog" as const, entry: { isoLocal: "de_DE", name: "German", localName: "Deutsch", version: 12, file: "https://lp.rebble.io/packs/de.pbl" } };

describe("core pack first hop is pinned", () => {
  it("core pack first hop must be the coredevices releases path", async () => {
    const fetchFn: FetchFn = vi.fn();
    const { ctl } = make({ fetchFn });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ url: "https://github.com/someone/else/releases/download/x/ca_ES.pbl" }) }))
      .rejects.toThrow(/Core Devices/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("rebble pack download is bounded", () => {
  it("a stalled body is rejected at the timeout and nothing is written", async () => {
    const { res } = streamResponse([Buffer.from([0x13, 0, 0, 0])], { stall: true });
    const { ctl, files } = make({ fetchFn: async () => res, httpTimeoutMs: 50 });
    await expect(ctl.installPack("basalt", deRef)).rejects.toThrow(/timed out/i);
    expect(packFiles(files)).toEqual([]);
  });

  it("a body over 4 MiB is aborted and nothing is written", async () => {
    const chunks = Array.from({ length: 40 }, () => Buffer.alloc(1024 * 1024, 1));
    const { res, state } = streamResponse(chunks);
    const { ctl, files } = make({ fetchFn: async () => res });
    await expect(ctl.installPack("basalt", deRef)).rejects.toThrow(/larger than expected/);
    expect(state.bytes).toBeLessThan(10 * 1024 * 1024);
    expect(packFiles(files)).toEqual([]);
  });

  it("!res.ok body is cancelled", async () => {
    const cancel = vi.fn(async () => {});
    const res: FetchResponse = {
      ok: false, status: 500,
      body: { getReader: () => ({ read: async () => ({ done: true }), cancel }) },
      text: async () => "", arrayBuffer: async () => new ArrayBuffer(0),
    };
    const { ctl } = make({ fetchFn: async () => res });
    await expect(ctl.installPack("basalt", deRef)).rejects.toThrow(/HTTP 500/);
    expect(cancel).toHaveBeenCalled();
  });
});

describe("empty manifest result is not cached", () => {
  it("an empty manifest is returned but not written", async () => {
    const { ctl, files } = make({ fetchFn: async () => jsonResponse([]) });
    expect(await ctl.coreManifest()).toEqual([]);
    expect([...files.keys()].filter((k) => k.includes("core-manifest"))).toEqual([]);
  });
});

describe("recordCoreInstalled", () => {
  it("serializes concurrent records for different boards and prunes the old locale", async () => {
    const { ctl } = make({ fetchFn: async () => bytesResponse(GOOD_PACK), spawn: okSpawn() });
    await Promise.all([
      ctl.installPack("emery", { source: "catalog", entry: coreEntry() }),
      ctl.installPack("gabbro", { source: "catalog", entry: coreEntry() }),
    ]);
    const both = await ctl.installedCorePacks();
    expect(Object.keys(both).sort()).toEqual(["emery", "gabbro"]);
    await ctl.installPack("emery", { source: "catalog", entry: coreEntry({ locale: "de_DE", version: 3, url: `${CORE_PREFIX}de_DE.pbl` }) });
    expect((await ctl.installedCorePacks()).emery).toEqual([{ locale: "de_DE", version: 3 }]);
  });
});

describe("rebble catalog cache written atomically", () => {
  it("renames from a .tmp- path", async () => {
    const m = memFs();
    const renames: string[] = [];
    const fs: LangFs = { ...m.fs, rename: async (a, b) => { renames.push(a); await m.fs.rename(a, b); } };
    const { ctl } = make({ fs, fetchFn: async () => jsonResponse([{ ISOLocal: "de_DE", file: "a.pbl", version: 1 }]) });
    await ctl.fetchCatalog("basalt", "4.4.2");
    expect(renames.length).toBe(1);
    expect(renames[0]).toMatch(/\.tmp-[0-9a-f]+$/);
  });
});

describe("core pack pin checks the normalized URL", () => {
  const base = "https://github.com/coredevices/pebbleos-translations/releases/";
  const bad: Record<string, string> = {
    "dot-dot traversal": `${base}../../../someone/else/releases/download/x/a.pbl`,
    "%2e%2e traversal": `${base}%2e%2e/%2E%2e/../someone/else/releases/download/x/a.pbl`,
    "backslash traversal": `${base}..\\..\\..\\someone\\else\\a.pbl`,
    "encoded slash": `${base}download%2f..%2f..%2fx/a.pbl`,
    "encoded backslash": `${base}download%5C..%5Cx/a.pbl`,
  };
  for (const [name, url] of Object.entries(bad)) {
    it(`refuses ${name} without fetching or writing`, async () => {
      const fetchFn: FetchFn = vi.fn();
      const { ctl, files } = make({ fetchFn });
      await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ url }) })).rejects.toThrow(/Core Devices/);
      expect(fetchFn).not.toHaveBeenCalled();
      expect(packFiles(files)).toEqual([]);
    });
  }

  it("follows GitHub's 302 to release-assets.githubusercontent.com from a pinned URL and installs", async () => {
    const seen: string[] = [];
    const fetchFn: FetchFn = async (url) => {
      seen.push(url);
      return url.startsWith("https://github.com/") ? redirect("https://release-assets.githubusercontent.com/a/b?x=1") : bytesResponse(GOOD_PACK);
    };
    const { ctl } = make({ fetchFn, spawn: okSpawn() });
    expect(await ctl.installPack("emery", { source: "catalog", entry: coreEntry() })).toEqual({ language: "fr_FR" });
    expect(seen[1]).toMatch(/^https:\/\/release-assets\.githubusercontent\.com\//);
  });
});

// ---------------------------------------------------------------------------
// v3.4.1 live fix: Rebble wraps its catalog and serves packs from binaries.rebble.io
// ---------------------------------------------------------------------------
describe("rebble wrapped catalog", () => {
  const wrapped = {
    languages: [
      { ISOLocal: "es_ES", file: "https://binaries.rebble.io/lp/dCt5LZg-es_ES.pbl", firmware: "4.0.0", hardware: "spalding", id: "abc", localName: "Español", mobile: {}, name: "Spanish", version: 34 },
      { ISOLocal: "es_ES", file: "https://binaries.rebble.io/lp/old-es_ES.pbl", firmware: "4.0.0", hardware: "spalding", id: "abd", localName: "Español", mobile: {}, name: "Spanish", version: 30 },
      { name: "no locale", file: "x.pbl", version: 1 },
    ],
  };

  it("reduceCatalog accepts the {languages:[…]} wrapper", () => {
    expect(reduceCatalog(wrapped)).toEqual([
      { isoLocal: "es_ES", name: "Spanish", localName: "Español", version: 34, file: "https://binaries.rebble.io/lp/dCt5LZg-es_ES.pbl" },
    ]);
    expect(reduceCatalog({ languages: [] })).toEqual([]);
    expect(reduceCatalog({})).toEqual([]);
    expect(reduceCatalog(wrapped.languages)).toHaveLength(1); // bare array still fine
  });

  it("fetchCatalog for chalk returns entries from the wrapped response", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => jsonResponse(wrapped));
    const { ctl } = make({ fetchFn });
    const res = await ctl.fetchCatalog("chalk", "4.4.0");
    expect(res.entries.map((e) => e.isoLocal)).toEqual(["es_ES"]);
  });

  const binRef = (file: string) => ({ source: "catalog" as const, entry: { isoLocal: "es_ES", name: "Spanish", localName: "Español", version: 34, file } });

  it("rebble pack downloads from binaries.rebble.io", async () => {
    const url = "https://binaries.rebble.io/lp/dCt5LZg-es_ES.pbl";
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(Buffer.from([0x13, 0, 0, 0, 9, 9, 9, 9])));
    const { ctl } = make({ fetchFn, spawn: okSpawn() as unknown as LanguageControllerDeps["spawn"] });
    await ctl.installPack("basalt", binRef(url));
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn.mock.calls[0][0]).toBe(url);
  });

  for (const bad of [
    "https://evil.example/x.pbl",
    "http://binaries.rebble.io/x.pbl",
    "https://user@binaries.rebble.io/x.pbl",
    "https://user:pw@lp.rebble.io/x.pbl",
    "https://binaries.rebble.io.evil.com/x.pbl",
    "https://binaries.rebble.io:8443/x.pbl",
  ]) {
    it(`rebble pack refuses other hosts: ${bad}`, async () => {
      const fetchFn = vi.fn<FetchFn>();
      const { ctl, files } = make({ fetchFn });
      await expect(ctl.installPack("basalt", binRef(bad))).rejects.toThrow("Language packs can only be downloaded from the official catalog.");
      expect(fetchFn).not.toHaveBeenCalled();
      expect(packFiles(files)).toEqual([]);
    });
  }
});

describe("empty rebble catalog", () => {
  const cacheFile = winPath.join(USER, "lang-packs", "catalog", "snowy_dvt-4.4.2.json");
  const live = { languages: [{ ISOLocal: "es_ES", file: "https://binaries.rebble.io/lp/a.pbl", name: "Spanish", localName: "Español", version: 3 }] };

  it("a fresh empty cache without the empty marker (pre-3.5.0) is refetched", async () => {
    const m = memFs();
    m.files.set(cacheFile, Buffer.from(JSON.stringify({ fetchedAt: 1_000_000, entries: [] })));
    const fetchFn = vi.fn<FetchFn>(async () => jsonResponse(live));
    const { ctl } = make({ fs: m.fs, fetchFn });
    const res = await ctl.fetchCatalog("basalt", "4.4.2");
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(res.entries.map((e) => e.isoLocal)).toEqual(["es_ES"]);
  });

  it("empty catalog is re-fetched after 10 min", async () => {
    const m = memFs();
    let t = 1_000_000;
    const fetchFn = vi.fn<FetchFn>(async () => jsonResponse({ languages: [] }));
    const { ctl } = make({ fs: m.fs, fetchFn, now: () => t });
    expect((await ctl.fetchCatalog("basalt", "4.4.2")).entries).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    t += 9 * 60_000; // inside the 10 min negative cache: no network
    expect(await ctl.fetchCatalog("basalt", "4.4.2")).toEqual({ entries: [] });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    t += 60_000 + 1; // past it: ask Rebble again
    fetchFn.mockImplementation(async () => jsonResponse(live));
    expect((await ctl.fetchCatalog("basalt", "4.4.2")).entries.map((e) => e.isoLocal)).toEqual(["es_ES"]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("a garbled (non-catalog) response is not cached", async () => {
    const m = memFs();
    const { ctl } = make({ fs: m.fs, fetchFn: async () => jsonResponse({ nope: 1 }) });
    expect((await ctl.fetchCatalog("basalt", "4.4.2")).entries).toEqual([]);
    expect(await m.fs.exists(cacheFile)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// v3.5.0 polish: Rebble redirect hosts, 10 s Rebble timeout, bounded catalog
// ---------------------------------------------------------------------------
describe("rebble download hardening (v3.5.0)", () => {
  afterEach(() => { vi.useRealTimers(); });

  for (const to of [
    "https://evil.example.com/x.pbl",
    "http://binaries.rebble.io/x.pbl",
    "https://user@binaries.rebble.io/x.pbl",
    "https://binaries.rebble.io:8443/x.pbl",
    "https://objects.githubusercontent.com/x.pbl",
  ]) {
    it(`rebble redirect to another host is refused: ${to}`, async () => {
      const fetchFn = vi.fn<FetchFn>(async (url) => (url.startsWith("https://lp.rebble.io/") ? redirect(to) : bytesResponse(GOOD_PACK)));
      const { ctl, files } = make({ fetchFn, spawn: okSpawn() as unknown as LanguageControllerDeps["spawn"] });
      await expect(ctl.installPack("basalt", deRef)).rejects.toThrow("Language packs can only be downloaded from the official catalog.");
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(packFiles(files)).toEqual([]);
    });
  }

  for (const to of ["https://binaries.rebble.io/lp/de.pbl", "https://release-assets.githubusercontent.com/a/de.pbl?x=1"]) {
    it(`a rebble redirect to an allowed host installs: ${to}`, async () => {
      const fetchFn = vi.fn<FetchFn>(async (url) => (url.startsWith("https://lp.rebble.io/") ? redirect(to) : bytesResponse(GOOD_PACK)));
      const { ctl } = make({ fetchFn, spawn: okSpawn() as unknown as LanguageControllerDeps["spawn"] });
      expect(await ctl.installPack("basalt", deRef)).toEqual({ language: "fr_FR" });
      expect(fetchFn.mock.calls[1][0]).toBe(to);
    });
  }

  it("rebble download uses the 10 s timeout", async () => {
    vi.useFakeTimers();
    const { ctl } = make({ fetchFn: () => new Promise<FetchResponse>(() => {}) });
    const settled = vi.fn();
    const p = ctl.installPack("basalt", deRef);
    p.catch(settled);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledTimes(1);
    await expect(p).rejects.toThrow(/timed out/i);
  });

  it("the core download timeout stays 30 s", async () => {
    vi.useFakeTimers();
    const { ctl } = make({ fetchFn: () => new Promise<FetchResponse>(() => {}) });
    const settled = vi.fn();
    const p = ctl.installPack("emery", { source: "catalog", entry: coreEntry() });
    p.catch(settled);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).rejects.toThrow(/timed out/i);
  });

  it("catalog over 1 MiB is refused", async () => {
    const pad = "x".repeat(1024 * 1024 + 16);
    const big = Buffer.from(JSON.stringify({ languages: [{ ISOLocal: "de_DE", file: "a.pbl", version: 1, pad }] }));
    const { ctl, files } = make({ fetchFn: async () => bytesResponse(big) });
    const res = await ctl.fetchCatalog("basalt", "4.4.2");
    expect(res).toEqual({ entries: [], catalogUnavailable: true });
    expect([...files.keys()].filter((k) => k.includes("catalog"))).toEqual([]);
  });

  it("a streamed catalog over 1 MiB is aborted before it is fully read", async () => {
    const { res, state } = streamResponse(Array.from({ length: 40 }, () => Buffer.alloc(256 * 1024, 32)));
    const { ctl } = make({ fetchFn: async () => res });
    expect((await ctl.fetchCatalog("basalt", "4.4.2")).catalogUnavailable).toBe(true);
    expect(state.bytes).toBeGreaterThan(0);
    expect(state.bytes).toBeLessThan(2 * 1024 * 1024);
  });

  it("redirect body is cancelled", async () => {
    const cancel = vi.fn(async () => {});
    const hop: FetchResponse = {
      ok: false, status: 302,
      headers: { get: (n) => (n.toLowerCase() === "location" ? "https://binaries.rebble.io/lp/de.pbl" : null) },
      body: { getReader: () => ({ read: async () => ({ done: true }), cancel }) },
      text: async () => "", arrayBuffer: async () => new ArrayBuffer(0),
    };
    const fetchFn = vi.fn<FetchFn>(async (url) => (url.startsWith("https://lp.rebble.io/") ? hop : bytesResponse(GOOD_PACK)));
    const { ctl } = make({ fetchFn, spawn: okSpawn() as unknown as LanguageControllerDeps["spawn"] });
    expect(await ctl.installPack("basalt", deRef)).toEqual({ language: "fr_FR" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("encoded slash in query is allowed", async () => {
    const url = `${CORE_PREFIX}fr_FR.pbl?token=a%2Fb%5Cc`;
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(GOOD_PACK));
    const { ctl } = make({ fetchFn, spawn: okSpawn() as unknown as LanguageControllerDeps["spawn"] });
    expect(await ctl.installPack("emery", { source: "catalog", entry: coreEntry({ url }) })).toEqual({ language: "fr_FR" });
    expect(fetchFn.mock.calls[0][0]).toBe(url);
  });

  it("an encoded slash in the path is still refused", async () => {
    const fetchFn = vi.fn<FetchFn>();
    const { ctl } = make({ fetchFn });
    await expect(ctl.installPack("emery", { source: "catalog", entry: coreEntry({ url: `${CORE_PREFIX}a%2fb.pbl?x=1` }) })).rejects.toThrow(/Core Devices/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("positive lp.rebble.io-hosted file installs", async () => {
    const fetchFn = vi.fn<FetchFn>(async () => bytesResponse(GOOD_PACK));
    const spawn = okSpawn();
    const { ctl, files } = make({ fetchFn, spawn: spawn as unknown as LanguageControllerDeps["spawn"] });
    expect(await ctl.installPack("basalt", deRef)).toEqual({ language: "fr_FR" });
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn.mock.calls[0][0]).toBe("https://lp.rebble.io/packs/de.pbl");
    expect(files.get(winPath.join(USER, "lang-packs", "basalt", "de.pbl"))).toEqual(GOOD_PACK);
    expect(spawn).toHaveBeenCalledOnce();
  });
});
