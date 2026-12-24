import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readdir, stat, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadSdk, isDownloadInFlight, _resetDownloadState, SDK_DOWNLOAD_MAX_BYTES, type HttpGet, type DownloadProgress } from "../../src/main/backend/sdkDownload.js";

const DETAIL_URL = "https://sdk.repebble.com/v1/files/sdk-core/4.33.1?channel=";
const ARCHIVE_URL = "https://sdk.repebble.com/sdk-core-4.33.1.tar.bz2";
const detailBody = (url = ARCHIVE_URL) => [new TextEncoder().encode(JSON.stringify({ url, requirements: [] }))];

async function* chunks(parts: Uint8Array[]) { for (const p of parts) yield p; }
const bytes = (n: number) => new Uint8Array(n).fill(7);

function fakeGet(opts: { archive?: AsyncIterable<Uint8Array>; archiveStatus?: number; headers?: Record<string, string>; detailUrl?: string; detailStatus?: number }): HttpGet & { urls: string[] } {
  const urls: string[] = [];
  const g = (async (url: string) => {
    urls.push(url);
    if (url === DETAIL_URL) return { status: opts.detailStatus ?? 200, headers: {}, body: chunks(detailBody(opts.detailUrl)) };
    return { status: opts.archiveStatus ?? 200, headers: opts.headers ?? {}, body: opts.archive ?? chunks([bytes(10)]) };
  }) as HttpGet & { urls: string[] };
  g.urls = urls;
  return g;
}

describe("downloadSdk", () => {
  let root: string;
  beforeEach(async () => { _resetDownloadState(); root = await mkdtemp(join(tmpdir(), "sdkdl-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  const tmpRoot = () => join(root, "pebble-sdk", ".download-tmp");
  const noTmpLeft = async () => { const e = existsSync(tmpRoot()) ? await readdir(tmpRoot()) : []; expect(e).toEqual([]); };
  const base = (get: HttpGet, extra: object = {}) => ({ get, import: async () => "4.33.1", tmpRoot: tmpRoot(), freeBytes: async () => 10 ** 12, ...extra });

  it("downloads, reports progress, imports from under tmpRoot and cleans up", async () => {
    const prog: DownloadProgress[] = [];
    let importPath = "";
    let sizeAtImport = 0;
    const get = fakeGet({ archive: chunks([bytes(10), bytes(20), bytes(30)]), headers: { "content-length": "60" } });
    const r = await downloadSdk("4.33.1", base(get, {
      onProgress: (p: DownloadProgress) => prog.push(p),
      import: async (p: string) => { importPath = p; sizeAtImport = (await stat(p)).size; return "4.33.1"; },
    })).promise;
    expect(r).toBe("4.33.1");
    expect(prog.map((p) => p.received)).toEqual([10, 30, 60]);
    expect(prog[0].total).toBe(60);
    expect(importPath.startsWith(tmpRoot())).toBe(true);
    expect(sizeAtImport).toBe(60);
    expect(get.urls).toEqual([DETAIL_URL, ARCHIVE_URL]);
    await noTmpLeft();
    expect(isDownloadInFlight()).toBe(false);
  });

  it("rejects redirects", async () => {
    await expect(downloadSdk("4.33.1", base(fakeGet({ archiveStatus: 302 }))).promise).rejects.toThrow(/redirect/i);
    await noTmpLeft();
  });

  it("rejects an archive url on another host without fetching it", async () => {
    const get = fakeGet({ detailUrl: "https://evil.example.com/x.tar.bz2" });
    await expect(downloadSdk("4.33.1", base(get)).promise).rejects.toThrow(/not allowed/i);
    expect(get.urls).toEqual([DETAIL_URL]);
  });

  it("rejects an invalid version before any request", async () => {
    const get = fakeGet({});
    await expect(downloadSdk("..\\x", base(get)).promise).rejects.toThrow(/invalid/i);
    expect(get.urls).toEqual([]);
    expect(isDownloadInFlight()).toBe(false);
  });

  it("rejects content-length over the cap", async () => {
    const get = fakeGet({ headers: { "Content-Length": String(SDK_DOWNLOAD_MAX_BYTES + 1) } });
    await expect(downloadSdk("4.33.1", base(get)).promise).rejects.toThrow(/too large/i);
  });

  it("rejects a body over the cap with no length, and cleans up", async () => {
    async function* big() { const c = new Uint8Array(50 * 1024 * 1024); for (let i = 0; i < 5; i++) yield c; }
    await expect(downloadSdk("4.33.1", base(fakeGet({ archive: big() }))).promise).rejects.toThrow(/too large/i);
    await noTmpLeft();
  });

  it("cancel() mid-stream rejects and deletes the temp dir", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    async function* slow() { yield bytes(10); await gate; yield bytes(10); }
    let seenFirst!: () => void;
    const seen = new Promise<void>((r) => { seenFirst = r; });
    const h = downloadSdk("4.33.1", base(fakeGet({ archive: slow() }), { onProgress: () => seenFirst() }));
    await seen;
    h.cancel();
    await expect(h.promise).rejects.toThrow(/cancel/i);
    release();
    await noTmpLeft();
    expect(isDownloadInFlight()).toBe(false);
  });

  it("a body that throws mid-stream deletes the temp dir", async () => {
    async function* bad() { yield bytes(10); throw new Error("socket hang up"); }
    await expect(downloadSdk("4.33.1", base(fakeGet({ archive: bad() }))).promise).rejects.toThrow(/hang up/);
    await noTmpLeft();
  });

  it("refuses before writing when free space is short", async () => {
    const get = fakeGet({ headers: { "content-length": "1000" } });
    await expect(downloadSdk("4.33.1", base(get, { freeBytes: async () => 1000 + 512 * 1024 * 1024 - 1 })).promise).rejects.toThrow(/free/i);
    expect(existsSync(tmpRoot())).toBe(false);
  });

  it("manifest mismatch rejects and removes the imported tree if new", async () => {
    const removed: string[] = [];
    const get = fakeGet({});
    await expect(downloadSdk("4.33.1", base(get, { import: async () => "4.17", listVersions: async () => ["4.44"], removeVersion: async (v: string) => { removed.push(v); } })).promise).rejects.toThrow(/version/i);
    expect(removed).toEqual(["4.17"]);
  });

  it("manifest mismatch keeps a tree that already existed", async () => {
    const removed: string[] = [];
    await expect(downloadSdk("4.33.1", base(fakeGet({}), { import: async () => "4.17", listVersions: async () => ["4.17"], removeVersion: async (v: string) => { removed.push(v); } })).promise).rejects.toThrow(/version/i);
    expect(removed).toEqual([]);
  });

  it("default removal deletes the real SDKs\\<v> tree when new", async () => {
    const sdks = join(root, "pebble-sdk", "SDKs");
    await expect(downloadSdk("4.33.1", base(fakeGet({}), { import: async () => { await mkdir(join(sdks, "4.17"), { recursive: true }); return "4.17"; } })).promise).rejects.toThrow(/version/i);
    expect(existsSync(join(sdks, "4.17"))).toBe(false);
  });

  it("allows only one download at a time", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    async function* slow() { await gate; yield bytes(10); }
    const first = downloadSdk("4.33.1", base(fakeGet({ archive: slow() })));
    expect(isDownloadInFlight()).toBe(true);
    await expect(downloadSdk("4.33.1", base(fakeGet({}))).promise).rejects.toThrow(/already downloading/i);
    release();
    await expect(first.promise).resolves.toBe("4.33.1");
  });
});
