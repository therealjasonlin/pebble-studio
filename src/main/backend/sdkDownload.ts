/**
 * Download a Pebble SDK archive from the official server and import it into the
 * persist SDK store WITHOUT activating it. All I/O to the network goes through an
 * injected `get` (the real one, Electron net.fetch with redirect:"manual", is
 * wired in the IPC layer). One download at a time.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, statfs } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { isAllowedSdkUrl, parseSdkDetail, meetsToolRequirement, BUNDLED_PEBBLE_TOOL_VERSION } from "./sdkCatalog.js";

export const SDK_DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;
/** Free space to keep clear on top of the archive (extract + copy roughly triples it). */
const MIN_FREE_HEADROOM_BYTES = 512 * 1024 * 1024;
const VERSION_RE = /^\d+(\.\d+)+$/;

export interface DownloadProgress { version: string; phase: "downloading" | "importing"; received: number; total: number | null }
export interface HttpGet {
  (url: string, signal: AbortSignal): Promise<{ status: number; headers: Record<string, string>; body: AsyncIterable<Uint8Array> }>;
}
export interface SdkDownloadDeps {
  get: HttpGet;
  /** Import the downloaded archive (no activation); resolves to the imported version. */
  import: (archivePath: string, expectedVersion: string) => Promise<string>;
  /** `<persist>\pebble-sdk\.download-tmp`; SDKs live in its sibling `SDKs`. */
  tmpRoot: string;
  onProgress?: (p: DownloadProgress) => void;
  freeBytes?: () => Promise<number>;
}

let inFlight = false;
let currentCancel: (() => void) | null = null;
/** For a before-quit hook: abort any running download (its temp dir is removed by its own cleanup). */
export function cancelInFlightDownload(): void { currentCancel?.(); }

/** Remove every leftover entry under `tmpRoot` (crash/quit mid-download). No-op while a download runs. */
export async function sweepDownloadTmp(tmpRoot: string): Promise<void> {
  if (inFlight) return;
  const root = resolve(tmpRoot);
  const names = await readdir(root).catch(() => [] as string[]);
  for (const n of names) {
    const p = resolve(root, n);
    if (dirname(p) !== root) continue;
    await rm(p, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
export function isDownloadInFlight(): boolean { return inFlight; }
/** Test-only. */
export function _resetDownloadState(): void { inFlight = false; currentCancel = null; }

const CANCELLED = "Download cancelled.";

async function readAll(body: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of body) {
    n += c.byteLength;
    if (n > max) throw new Error("SDK details response too large.");
    parts.push(Buffer.from(c));
  }
  return Buffer.concat(parts);
}

function checkStatus(status: number, what: string): void {
  if (status >= 300 && status < 400) throw new Error(`The SDK server sent a redirect for the ${what}; refusing to follow it.`);
  if (status !== 200) throw new Error(`The SDK server returned ${status} for the ${what}.`);
}

export function downloadSdk(version: string, deps: SdkDownloadDeps): { promise: Promise<string>; cancel: () => void } {
  if (inFlight) return { promise: Promise.reject(new Error("Already downloading an SDK.")), cancel: () => {} };
  if (!VERSION_RE.test(version)) return { promise: Promise.reject(new Error(`Invalid SDK version "${version}".`)), cancel: () => {} };
  inFlight = true;
  const ac = new AbortController();
  const aborted = new Promise<never>((_, rej) => ac.signal.addEventListener("abort", () => rej(new Error(CANCELLED)), { once: true }));
  aborted.catch(() => {});
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, aborted]);
  const tmpDir = join(deps.tmpRoot, `${version}-${randomBytes(6).toString("hex")}`);

  currentCancel = () => ac.abort();
  const run = async (): Promise<string> => {
    // 1. Detail JSON.
    const detailRes = await race(deps.get(`https://sdk.repebble.com/v1/files/sdk-core/${version}?channel=`, ac.signal));
    checkStatus(detailRes.status, "SDK details");
    const raw = (await race(readAll(detailRes.body, 1024 * 1024))).toString("utf8");
    let json: unknown;
    try { json = JSON.parse(raw); } catch { throw new Error("The SDK server sent unreadable details."); }
    const detail = parseSdkDetail(json);
    if (!detail) throw new Error(`SDK ${version} is unavailable (no download).`);
    if (!isAllowedSdkUrl(detail.url)) throw new Error("The SDK download address is not allowed.");
    if (!meetsToolRequirement(detail.requirements, BUNDLED_PEBBLE_TOOL_VERSION)) throw new Error(`SDK ${version} needs a newer Pebble Studio.`);

    // 2. Archive.
    const res = await race(deps.get(detail.url, ac.signal));
    checkStatus(res.status, "SDK archive");
    const lenHeader = Object.entries(res.headers).find(([k]) => k.toLowerCase() === "content-length")?.[1];
    const lenNum = lenHeader !== undefined ? Number(lenHeader) : NaN;
    const total = Number.isFinite(lenNum) && lenNum >= 0 ? lenNum : null;
    if (total !== null && total > SDK_DOWNLOAD_MAX_BYTES) throw new Error("The SDK archive is too large to download.");
    const free = await (deps.freeBytes ?? (async () => { const s = await statfs(deps.tmpRoot.length ? await nearestDir(deps.tmpRoot) : "."); return s.bsize * s.bavail; }))().catch(() => Infinity);
    const need = (total ?? 0) + MIN_FREE_HEADROOM_BYTES;
    if (free < need) {
      throw new Error(`Not enough free disk space to download the SDK: ${Math.round(free / 1e6)}MB free, need ~${Math.round(need / 1e6)}MB.`);
    }

    await mkdir(tmpDir, { recursive: true });
    const archivePath = join(tmpDir, /\.zip(\?|$)/i.test(detail.url) ? "sdk-core.zip" : "sdk-core.tar.bz2");
    const out = createWriteStream(archivePath);
    const outDone = new Promise<void>((res2, rej2) => { out.on("error", rej2); out.on("close", () => res2()); });
    outDone.catch(() => {});
    let received = 0;
    let it: AsyncIterator<Uint8Array> | undefined;
    try {
      it = res.body[Symbol.asyncIterator]();
      for (;;) {
        const step = await race(it.next());
        if (step.done) break;
        const chunk = step.value;
        if (ac.signal.aborted) throw new Error(CANCELLED);
        received += chunk.byteLength;
        if (received > SDK_DOWNLOAD_MAX_BYTES) throw new Error("The SDK archive is too large to download.");
        if (!out.write(chunk)) await race(Promise.race([new Promise<void>((r) => out.once("drain", () => r())), outDone]));
        deps.onProgress?.({ version, phase: "downloading", received, total });
      }
      if (ac.signal.aborted) throw new Error(CANCELLED);
      out.end();
      await outDone;
    } catch (e) {
      out.destroy();
      void it?.return?.()?.catch?.(() => {});
      if ((e as NodeJS.ErrnoException).code === "ENOSPC") throw new Error("The disk filled up while downloading the SDK. Free some space and try again.");
      throw e;
    }

    // 3. Import (never activates). Cancel is no longer possible past this point;
    //    importSdkCore verifies the manifest version before writing anything.
    deps.onProgress?.({ version, phase: "importing", received, total });
    const got = await deps.import(archivePath, version);
    if (got !== version) throw new Error(`The archive's version (${got}) doesn't match the requested version (${version}).`);
    return got;
  };

  const promise = run().finally(async () => {
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    inFlight = false;
    currentCancel = null;
  });
  return { promise, cancel: () => ac.abort() };
}

async function nearestDir(p: string): Promise<string> {
  let d = resolve(p);
  for (;;) {
    try { await readdir(d); return d; } catch { const up = dirname(d); if (up === d) return d; d = up; }
  }
}
