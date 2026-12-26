/**
 * languageController.ts — language-pack management for the native-Windows track:
 * fetch/cache the Rebble language catalog, download or sideload a `.pbl` pack,
 * install it onto the running emulator (by spawning the Task 8 helper
 * `pb-lang-helper.py`), persist the user's per-board selection, and re-assert that
 * selection after every boot (packs live in RAM and are wiped on reboot, same as
 * battery/time/health state).
 *
 * A Pebble language pack is a `pbpack` (a resource bundle): its first uint32-LE is
 * the resource COUNT, which for a real pack is a small number (1..256). We push it
 * to the watch RAW via the helper's `PutBytes(File, filename="lang")` path.
 *
 * DESIGN: the Rebble catalog covers only the four boards in BOARD_TO_HW; emery/
 * gabbro/flint use the Core Devices manifest instead (CORE_BOARDS), and any other
 * board is sideload-only, so fetchCatalog returns empty for it WITHOUT any network call. The install retry mirrors
 * WindowsNativeDriver.activateHealth / batteryController: the pypkjs bridge lags
 * "Live" for a few seconds after boot, so a connection-class helper failure is
 * retried up to 8 × 400ms; a NACK (the watch rejected the pack) is terminal.
 *
 * Everything the module touches is injected (fs, fetch, helper spawn, clock,
 * sleep, pypkjs port) so it is unit-testable with NO electron / network / disk.
 * Production wiring (Task 10) builds the deps from winRuntime + deployWinHelpers +
 * spawnRunner + readPypkjsPort.
 */

import { win32 as winPath } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile, copyFile, mkdir, stat, rename, rm } from "node:fs/promises";
import type { RunResult } from "./BackendDriver.js";
import { spawnRunner } from "./spawnRunner.js";
import { isPathInside } from "./sdkController.js";

/** Boards Rebble publishes language packs for → their catalog `hw` code. Boards
 * absent here: emery/gabbro/flint get their packs from the Core Devices manifest
 * (CORE_BOARDS); any other board is sideload-only (no network). */
export const BOARD_TO_HW = {
  aplite: "ev2_4",
  basalt: "snowy_dvt",
  chalk: "spalding",
  diorite: "silk",
} as const;

/** Rebble language catalog endpoint. */
const CATALOG_BASE = "https://lp.rebble.io/v1/languages";
/** Base used to resolve a catalog entry's `file` when it is not an absolute URL. */
const REBBLE_ORIGIN = "https://lp.rebble.io/";
/** Hosts a Rebble catalog `file` may be served from (live entries use binaries.rebble.io). */
const REBBLE_PACK_HOSTS = ["lp.rebble.io", "binaries.rebble.io"];
/** Hosts a LATER hop (a redirect) of a Rebble download may go to. */
const REBBLE_REDIRECT_HOSTS = [...REBBLE_PACK_HOSTS, "release-assets.githubusercontent.com"];
/** Whole-download bound (redirects + body) for a Rebble pack. */
export const REBBLE_DOWNLOAD_TIMEOUT_MS = 10_000;
/** Hard cap on a Rebble catalog response body. */
const CATALOG_MAX_BYTES = 1024 * 1024;
const CATALOG_TOO_LARGE = "The language catalog was larger than expected.";

/** Core Devices (pebbleos-translations) manifest — the language catalog for the
 * boards Rebble doesn't cover. Packs and the manifest may only come from CORE_ALLOWED_HOSTS. */
export const CORE_MANIFEST_URL = "https://github.com/coredevices/pebbleos-translations/releases/latest/download/manifest.json";
export const CORE_BOARDS = ["emery", "gabbro", "flint"];
export const CORE_ALLOWED_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
export const CORE_CHECKSUM_ERROR = "The downloaded pack didn't match its checksum. Nothing was installed.";
/** A Core pack's FIRST hop (the manifest `url`) must live under this prefix; GitHub's
 * own redirect to release-assets.githubusercontent.com is then followed as usual. */
export const CORE_PACK_PREFIX = "https://github.com/coredevices/pebbleos-translations/releases/";
const CORE_PIN_ERROR = "Language packs can only be downloaded from the official catalog. This one isn't from the Core Devices releases page, so it wasn't installed.";
const CORE_NOT_ALLOWED = "Language packs can only be downloaded from the official catalog.";
const CORE_MAX_REDIRECTS = 5;
/** Hard caps on what a core download may buffer. */
const CORE_PACK_MAX_BYTES = 4 * 1024 * 1024;
const CORE_MANIFEST_MAX_BYTES = 1024 * 1024;
/** Whole-download bound (redirects + body) for a core fetch. */
const CORE_DOWNLOAD_TIMEOUT_MS = 30_000;
const CORE_TOO_LARGE = "The downloaded language pack was larger than expected. Nothing was installed.";

/** Cache time-to-live: serve a cache younger than this without hitting the network. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** A board whose live catalog is genuinely empty is asked again after this long. */
export const EMPTY_CATALOG_TTL_MS = 600_000;
/** Bound on the catalog/download HTTP request. */
const HTTP_TIMEOUT_MS = 10_000;
/** Hard bound on the install/query helper process (the helper self-bounds ~12s). */
const HELPER_TIMEOUT_MS = 15_000;

/** Install retry — mirrors HEALTH_ACTIVATE_* (activateHealth): the pypkjs bridge
 * lags "Live" for a few seconds after boot, so retry connection-class failures.
 * Worst case with a WEDGED (accepting-but-dead) bridge: each attempt burns the
 * helper's ~12s self-watchdog before failing, so 8 attempts ≈ 100s total — unlike
 * activateHealth's fast/slow-miss decision. Acceptable because installs run off
 * the boot critical path (reassertOnLive is fire-and-forget) and the common
 * failure (connection refused before the bridge binds) fails in milliseconds. */
const INSTALL_MAX_ATTEMPTS = 8;
const INSTALL_RETRY_MS = 400;

/** User-facing message for a watch-rejected (NACK) pack — terminal, not retried. */
export const NACK_HINT =
  "The watch rejected this pack — it may not match this firmware, or flash space is low.";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A catalog board key (the ones we have an `hw` mapping for). */
export type CatalogBoard = keyof typeof BOARD_TO_HW;

/** A reduced catalog entry (newest version per locale). */
export interface CatalogEntry {
  isoLocal: string;
  name: string;
  localName: string;
  version: number;
  file: string;
  sha256?: string;
  size?: number;
  translated?: number;
  total?: number;
  url?: string;
  source?: "rebble" | "core";
}

/** fetchCatalog result. `catalogUnavailable` is set only when the network failed
 * AND there was no cache to fall back to (so the UI can show a note). */
export interface CatalogResult {
  entries: CatalogEntry[];
  catalogUnavailable?: boolean;
}

/** A `.pbl` copied into the app's writable store. */
export interface StoredPack {
  path: string;
  fileName: string;
  source: "sideload" | "catalog";
}

/** What installPack accepts: an already-local sideload pack, or a catalog entry
 * that must be downloaded first. */
export type PackRef =
  | { source: "sideload"; path: string; fileName?: string }
  | { source: "catalog"; entry: CatalogEntry };

/** Persisted per-board selection. `path` for sideload; `url`/`isoLocal` for catalog. */
export interface Selection {
  source: "catalog" | "sideload";
  isoLocal?: string;
  name?: string;
  url?: string;
  path?: string;
}

/** One JSON line the helper emits (mirrors LANG_HELPER_PY's contract). */
interface HelperResult {
  ok: boolean;
  language?: string;
  languageVersion?: number | null;
  error?: string;
  kind?: "nack" | "connect" | "timeout" | "other";
}

/** Minimal, injectable filesystem surface. */
export interface LangFs {
  readFile(p: string): Promise<Buffer>;
  writeFile(p: string, data: Buffer | string): Promise<void>;
  readText(p: string): Promise<string | null>;
  writeText(p: string, s: string): Promise<void>;
  copyFile(src: string, dst: string): Promise<void>;
  mkdirp(dir: string): Promise<void>;
  /** File size, or null when the path is missing. */
  stat(p: string): Promise<{ size: number } | null>;
  exists(p: string): Promise<boolean>;
  /** Atomic move (replace an existing destination) — temp-file commit step. */
  rename(src: string, dst: string): Promise<void>;
  /** Best-effort delete (temp-file cleanup). */
  remove?(p: string): Promise<void>;
}

/** Minimal fetch surface (Node's global fetch Response satisfies it structurally). */
export interface FetchResponse {
  ok: boolean;
  status: number;
  /** Present on real responses; read for the `location` of a manual redirect. */
  headers?: { get(name: string): string | null };
  /** Streaming body (real fetch). When absent, arrayBuffer() is used. */
  body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export type FetchFn = (url: string, opts?: { signal?: AbortSignal; redirect?: "manual" | "follow" }) => Promise<FetchResponse>;

export interface LanguageControllerDeps {
  /** app.getPath("userData") — writable root for lang-packs + cache + selections. */
  userDataDir: string;
  /** Deployed pb-lang-helper.py (from deployWinHelpers().langHelperPath). */
  langHelperPath: string;
  /** Bundled interpreter that runs the helper (pebblePyExe). */
  pythonExe: string;
  /** Current pypkjs websocket port, or null when the emulator isn't booted. */
  readPort: () => number | null;
  /** HTTP fetch (default: Node global fetch). */
  fetchFn?: FetchFn;
  /** Whole-download bound for pack/manifest fetches (default: 30 s Core, 10 s Rebble). Tests shorten it. */
  httpTimeoutMs?: number;
  /** Spawn a bounded child (default: spawnRunner). */
  spawn?: (cmd: string, args: string[], env?: Record<string, string>, timeoutMs?: number) => Promise<RunResult>;
  /** File ops (default: realLangFs()). */
  fs?: LangFs;
  /** Clock (default Date.now) — for cache freshness. */
  now?: () => number;
  /** Injectable sleep (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  /** Log sink for swallowed reassert errors. */
  log?: (msg: string) => void;
}

export interface LanguageController {
  fetchCatalog(board: string, fwVersion: string): Promise<CatalogResult>;
  sideload(srcPath: string): Promise<StoredPack>;
  installPack(board: string, pack: PackRef): Promise<{ language: string }>;
  selection(board: string): Promise<Selection | null>;
  setSelection(board: string, sel: Selection | null): Promise<void>;
  reassertOnLive(board: string): Promise<void>;
  queryActive(board: string): Promise<{ language: string; languageVersion: number } | null>;
  /** Switch the watch to built-in English (no pack), then clear the saved selection. */
  resetToEnglish(board: string): Promise<{ language: string }>;
  /** The Core Devices manifest (24 h cache; stale cache when offline; throws when neither). */
  coreManifest(): Promise<CatalogEntry[]>;
  /** Core packs Studio installed, with the manifest version each came from. */
  installedCorePacks(): Promise<Record<string, { locale: string; version: number }[]>>;
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested directly)
// ---------------------------------------------------------------------------

/** Raw catalog entry shape from the Rebble endpoint (superset of what we keep). */
interface RawCatalogEntry {
  ISOLocal?: string;
  name?: string;
  localName?: string;
  version?: number | string;
  file?: string;
  sha256?: string;
}

/** Reduce the raw catalog to the newest `version` per `ISOLocal`, projecting to
 * CatalogEntry. Malformed rows (no ISOLocal/file) are dropped. */
export function reduceCatalog(raw: unknown): CatalogEntry[] {
  // Rebble's live endpoint wraps the list as `{"languages":[…]}`; older/test shapes are bare arrays.
  const list = Array.isArray(raw) ? raw : (raw as { languages?: unknown } | null)?.languages;
  if (!Array.isArray(list)) return [];
  const byLocale = new Map<string, CatalogEntry>();
  for (const r of list as RawCatalogEntry[]) {
    if (!r || typeof r !== "object") continue;
    const isoLocal = String(r.ISOLocal ?? "");
    const file = String(r.file ?? "");
    if (!isoLocal || !file) continue;
    const version = Number(r.version ?? 0) || 0;
    const prev = byLocale.get(isoLocal);
    if (prev && prev.version >= version) continue;
    byLocale.set(isoLocal, {
      isoLocal,
      name: String(r.name ?? isoLocal),
      localName: String(r.localName ?? r.name ?? isoLocal),
      version,
      file,
      // Rebble publishes no checksum today; when a row carries one, the download is checked.
      ...(typeof r.sha256 === "string" && /^[0-9a-fA-F]{64}$/.test(r.sha256) ? { sha256: r.sha256.toLowerCase() } : {}),
    });
  }
  return [...byLocale.values()];
}

/** Parse the Core Devices manifest into catalog entries. Accepts a bare array or an
 * object wrapping one (`languages`/`packs`/`entries`). Entries without a usable
 * `url` or a 64-hex `sha256` are dropped; the newest version per locale wins. */
export function parseCoreManifest(json: unknown): CatalogEntry[] {
  const o = json as Record<string, unknown> | null;
  const list = Array.isArray(json)
    ? json
    : [o?.languages, o?.packs, o?.entries].find((v) => Array.isArray(v)) as unknown[] | undefined;
  if (!list) return [];
  const byLocale = new Map<string, CatalogEntry>();
  for (const r of list as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") continue;
    const locale = typeof r.locale === "string" ? r.locale : "";
    const url = typeof r.url === "string" ? r.url : "";
    const sha256 = typeof r.sha256 === "string" ? r.sha256.toLowerCase() : "";
    if (!locale || !url || !/^[0-9a-f]{64}$/.test(sha256)) continue;
    const version = Number(r.version ?? 0) || 0;
    const prev = byLocale.get(locale);
    if (prev && prev.version >= version) continue;
    const name = typeof r.name === "string" && r.name ? r.name : typeof r.englishName === "string" && r.englishName ? r.englishName : locale;
    const entry: CatalogEntry = {
      isoLocal: locale,
      name,
      localName: typeof r.nativeName === "string" && r.nativeName ? r.nativeName : name,
      version,
      file: url, // the renderer persists `file` as the selection url
      url,
      sha256,
      source: "core",
    };
    const size = Number(r.size);
    if (Number.isFinite(size) && size > 0) entry.size = size;
    const translated = Number(r.translatedStrings), total = Number(r.totalStrings);
    if (Number.isFinite(translated) && Number.isFinite(total) && total > 0) { entry.translated = translated; entry.total = total; }
    byLocale.set(locale, entry);
  }
  return [...byLocale.values()];
}

/** "748 of 849 strings", or null when the entry carries no coverage figures. */
export function coverageLabel(e: CatalogEntry): string | null {
  if (typeof e.translated !== "number" || typeof e.total !== "number" || e.total <= 0) return null;
  return `${e.translated} of ${e.total} strings`;
}

/** https on an allowed host, with no userinfo and no explicit port. */
function isHttpsOn(u: string, hosts: readonly string[]): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && !url.username && !url.password && url.port === "" && hosts.includes(url.hostname);
  } catch {
    return false;
  }
}

/** A Rebble download hop: the first must be a Rebble pack host; later (redirect)
 * hops may also go to GitHub's release-assets host, nowhere else. */
export function rebbleHopOk(u: string, hop: number): boolean {
  return isHttpsOn(u, hop === 0 ? REBBLE_PACK_HOSTS : REBBLE_REDIRECT_HOSTS);
}

/** True when a parsed catalog response is a real list that is empty (not garbage). */
function isEmptyCatalogList(raw: unknown): boolean {
  const list = Array.isArray(raw) ? raw : (raw as { languages?: unknown } | null)?.languages;
  return Array.isArray(list) && list.length === 0;
}

function isCoreUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && !url.username && !url.password && CORE_ALLOWED_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

/** True when `buf` looks like a real pbpack: ≥ 8 bytes and its first uint32-LE
 * (the resource entry count) is in [1, 256]. */
export function validatePbpackHeader(buf: Buffer): boolean {
  if (!buf || buf.length < 8) return false;
  const count = buf.readUInt32LE(0);
  return count >= 1 && count <= 256;
}

/** Last basename component of a path or URL (handles `/` and `\`). */
function baseName(p: string): string {
  const clean = p.split(/[?#]/, 1)[0]; // strip query/hash for URLs
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || "lang.pbl";
}

/** Parse the helper's stdout down to its one JSON line (scan from the end so any
 * leading debug noise is ignored). */
function parseHelperResult(stdout: string): HelperResult | null {
  const lines = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]) as HelperResult;
      if (o && typeof o === "object" && typeof o.ok === "boolean") return o;
    } catch {
      /* not JSON — keep scanning up */
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Real fs implementation
// ---------------------------------------------------------------------------

export function realLangFs(): LangFs {
  return {
    readFile: (p) => readFile(p),
    writeFile: async (p, data) => { await writeFile(p, data); },
    readText: async (p) => readFile(p, "utf8").then((s) => s as string).catch(() => null),
    writeText: async (p, s) => { await writeFile(p, s, "utf8"); },
    copyFile: async (src, dst) => { await copyFile(src, dst); },
    mkdirp: async (dir) => { await mkdir(dir, { recursive: true }); },
    stat: async (p) => stat(p).then((s) => ({ size: s.size })).catch(() => null),
    exists: async (p) => stat(p).then(() => true).catch(() => false),
    rename: async (src, dst) => { await rename(src, dst); },
    remove: async (p) => { await rm(p, { force: true }); },
  };
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export function makeLanguageController(deps: LanguageControllerDeps): LanguageController {
  const fs = deps.fs ?? realLangFs();
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const doFetch: FetchFn =
    deps.fetchFn ?? ((url, opts) => (globalThis.fetch as unknown as FetchFn)(url, opts));
  const spawn = deps.spawn ?? spawnRunner;

  const langPacksDir = winPath.join(deps.userDataDir, "lang-packs");
  const catalogDir = winPath.join(langPacksDir, "catalog");
  const selectionsPath = winPath.join(langPacksDir, "selections.json");

  // -- catalog cache ---------------------------------------------------------

  function cachePath(hw: string, fw: string): string {
    const safeFw = String(fw).replace(/[^\w.-]/g, "_") || "unknown";
    return winPath.join(catalogDir, `${hw}-${safeFw}.json`);
  }

  async function readCache(p: string): Promise<{ fetchedAt: number; entries: CatalogEntry[]; empty: boolean } | null> {
    const text = await fs.readText(p).catch(() => null);
    if (!text) return null;
    try {
      const o = JSON.parse(text) as { fetchedAt?: number; entries?: CatalogEntry[]; empty?: boolean };
      if (!Array.isArray(o.entries)) return null;
      return { fetchedAt: Number(o.fetchedAt) || 0, entries: o.entries, empty: o.empty === true && o.entries.length === 0 };
    } catch {
      return null;
    }
  }

  /** Write `data` to `dst` via `<dst>.tmp-<random>` + rename; the temp file is
   * removed if either step fails. Random so concurrent writers never share one. */
  async function atomicWrite(dst: string, data: Buffer | string): Promise<void> {
    const tmp = `${dst}.tmp-${randomBytes(6).toString("hex")}`;
    try {
      if (typeof data === "string") await fs.writeText(tmp, data);
      else await fs.writeFile(tmp, data);
      await fs.rename(tmp, dst);
    } catch (e) {
      await fs.remove?.(tmp).catch(() => {});
      throw e;
    }
  }

  /** Cancel an unread response body so the connection is released. Best-effort. */
  async function discardBody(res: FetchResponse): Promise<void> {
    try { await res.body?.getReader().cancel(); } catch { /* best-effort */ }
  }

  /** Read a response body with a running byte count that throws `tooLarge` past
   * `maxBytes` (a declared content-length over it is refused before reading). */
  async function readBoundedBody(res: FetchResponse, maxBytes: number, tooLarge: string): Promise<Buffer> {
    const declared = Number(res.headers?.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) { await discardBody(res); throw new Error(tooLarge); }
    if (!res.body) {
      const all = Buffer.from(await res.arrayBuffer());
      if (all.length > maxBytes) throw new Error(tooLarge);
      return all;
    }
    const reader = res.body.getReader();
    const parts: Buffer[] = [];
    let n = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        n += value.byteLength;
        if (n > maxBytes) throw new Error(tooLarge);
        parts.push(Buffer.from(value));
      }
    } catch (e) {
      await reader.cancel().catch(() => {});
      throw e;
    }
    return Buffer.concat(parts);
  }

  /** GET `url` (following redirects by hand so every hop is checked by `hopOk`)
   * and read the body with a running byte count that aborts past `maxBytes`. The
   * whole thing — redirects AND body — is bounded by one timeout. Used for Core
   * (hosts pinned to CORE_ALLOWED_HOSTS) and Rebble downloads. */
  async function getBoundedBytes(
    url: string,
    maxBytes: number,
    hopOk: (u: string, hop: number) => boolean = (u) => isCoreUrl(u),
    timeoutMs: number = deps.httpTimeoutMs ?? CORE_DOWNLOAD_TIMEOUT_MS,
  ): Promise<{ ok: boolean; status: number; bytes: Buffer }> {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(new Error("The language pack download timed out.")); }, timeoutMs);
    });
    const work = (async () => {
      let cur = url;
      for (let hop = 0; hop <= CORE_MAX_REDIRECTS; hop++) {
        if (!hopOk(cur, hop)) throw new Error(CORE_NOT_ALLOWED);
        const res = await doFetch(cur, { signal: ctrl.signal, redirect: "manual" });
        if (res.status >= 300 && res.status < 400) {
          await discardBody(res);
          const loc = res.headers?.get("location");
          if (!loc) throw new Error(`Couldn't download the language pack (HTTP ${res.status}).`);
          cur = new URL(loc, cur).toString();
          continue;
        }
        if (!res.ok) {
          await discardBody(res);
          return { ok: false, status: res.status, bytes: Buffer.alloc(0) };
        }
        return { ok: true, status: res.status, bytes: await readBoundedBody(res, maxBytes, CORE_TOO_LARGE) };
      }
      throw new Error("Too many redirects.");
    })();
    try {
      return await Promise.race([work, timedOut]);
    } finally {
      clearTimeout(timer);
      work.catch(() => {}); // a losing work promise must not become an unhandled rejection
    }
  }

  const coreManifestCache = winPath.join(catalogDir, "core-manifest.json");

  async function coreManifest(): Promise<CatalogEntry[]> {
    const cached = await readCache(coreManifestCache);
    if (cached && now() - cached.fetchedAt < CACHE_TTL_MS) return cached.entries;
    try {
      const res = await getBoundedBytes(CORE_MANIFEST_URL, CORE_MANIFEST_MAX_BYTES);
      if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
      const entries = parseCoreManifest(JSON.parse(res.bytes.toString("utf8")));
      if (entries.length > 0) { // never cache an empty/garbled result for 24 h
        await fs.mkdirp(catalogDir).catch(() => {});
        await atomicWrite(coreManifestCache, JSON.stringify({ fetchedAt: now(), entries })).catch(() => {});
      }
      return entries;
    } catch (e) {
      if (cached) return cached.entries;
      throw e;
    }
  }

  // -- installed core packs (name → manifest version) ------------------------

  const coreInstalledPath = winPath.join(langPacksDir, "core-installed.json");

  async function installedCorePacks(): Promise<Record<string, { locale: string; version: number }[]>> {
    const text = await fs.readText(coreInstalledPath).catch(() => null);
    if (!text) return {};
    try {
      const o = JSON.parse(text) as Record<string, Record<string, number>>;
      const out: Record<string, { locale: string; version: number }[]> = {};
      for (const [board, m] of Object.entries(o ?? {})) {
        if (!m || typeof m !== "object") continue;
        out[board] = Object.entries(m).map(([locale, version]) => ({ locale, version: Number(version) || 0 }));
      }
      return out;
    } catch {
      return {};
    }
  }

  /** Promise-chain mutex: read-modify-write of core-installed.json must not interleave. */
  let recordChain: Promise<unknown> = Promise.resolve();

  function recordCoreInstalled(board: string, locale: string, version: number): Promise<void> {
    const run = async (): Promise<void> => {
      const cur = await installedCorePacks();
      // A board holds one language at a time: the new pack replaces the old record.
      cur[board] = [{ locale, version }];
      const flat: Record<string, Record<string, number>> = {};
      for (const [b, rs] of Object.entries(cur)) flat[b] = Object.fromEntries(rs.map((r) => [r.locale, r.version]));
      await fs.mkdirp(langPacksDir).catch(() => {});
      await atomicWrite(coreInstalledPath, JSON.stringify(flat, null, 2));
    };
    const next = recordChain.then(run, run);
    recordChain = next.catch(() => {});
    return next;
  }

  async function fetchCatalog(board: string, fwVersion: string): Promise<CatalogResult> {
    if (CORE_BOARDS.includes(board)) {
      try {
        return { entries: await coreManifest() };
      } catch (e) {
        log(`[lang] core manifest fetch failed (no cache): ${String(e)}`);
        return { entries: [], catalogUnavailable: true };
      }
    }
    const hw = (BOARD_TO_HW as Record<string, string>)[board];
    if (!hw) return { entries: [] }; // sideload-only board → no network

    const p = cachePath(hw, fwVersion);
    const cached = await readCache(p);
    if (cached && cached.entries.length > 0 && now() - cached.fetchedAt < CACHE_TTL_MS) {
      return { entries: cached.entries }; // fresh cache — no network
    }
    if (cached?.empty && now() - cached.fetchedAt < EMPTY_CATALOG_TTL_MS) {
      return { entries: [] }; // Rebble said this board has no packs, a moment ago
    }

    const url = `${CATALOG_BASE}?hw=${encodeURIComponent(hw)}&firmware=${encodeURIComponent(fwVersion)}`;
    try {
      const res = await withTimeout((signal) => doFetch(url, { signal }), HTTP_TIMEOUT_MS);
      if (!res.ok) { await discardBody(res); throw new Error(`catalog HTTP ${res.status}`); }
      const raw: unknown = JSON.parse((await readBoundedBody(res, CATALOG_MAX_BYTES, CATALOG_TOO_LARGE)).toString("utf8"));
      const entries = reduceCatalog(raw);
      // A non-empty result is cached for 24 h. A genuinely empty list is cached as
      // empty for EMPTY_CATALOG_TTL_MS; garbage that reduces to nothing is never cached.
      const empty = entries.length === 0 && isEmptyCatalogList(raw);
      if (entries.length > 0 || empty) {
        await fs.mkdirp(catalogDir).catch(() => {});
        await atomicWrite(p, JSON.stringify(empty ? { fetchedAt: now(), entries, empty } : { fetchedAt: now(), entries })).catch(() => {});
      }
      return { entries };
    } catch (e) {
      // Network/parse failure: serve any non-empty cache regardless of age; else unavailable.
      if (cached && cached.entries.length > 0) return { entries: cached.entries };
      log(`[lang] catalog fetch failed (no cache): ${String(e)}`);
      return { entries: [], catalogUnavailable: true };
    }
  }

  // -- sideload --------------------------------------------------------------

  async function sideload(srcPath: string): Promise<StoredPack> {
    const buf = await fs.readFile(srcPath);
    if (!validatePbpackHeader(buf)) {
      throw new Error("That file isn't a valid Pebble language pack (.pbl).");
    }
    const fileName = baseName(srcPath);
    const dst = winPath.join(langPacksDir, fileName);
    await fs.mkdirp(langPacksDir).catch(() => {});
    await fs.copyFile(srcPath, dst);
    return { path: dst, fileName, source: "sideload" };
  }

  // -- install ---------------------------------------------------------------

  /** Resolve a PackRef to a local `.pbl` path, downloading a catalog pack (once)
   * into `<userData>\lang-packs\<board>\` when needed.
   *
   * A downloaded body is HEADER-VALIDATED before it is committed (temp file →
   * validate → rename into place), and an already-present file is only trusted if
   * it ALSO passes the header check. Without both, a 200 response with a
   * truncated/HTML body (captive portal, CDN error page) would be cached forever
   * by the size>0 skip — every later install would push garbage to the watch and
   * surface the misleading NACK firmware/flash hint, with no way to re-fetch. */
  async function resolveLocalPack(board: string, pack: PackRef): Promise<string> {
    if (pack.source === "sideload") {
      // A sideload ref must point inside the app's own lang-packs store (where
      // `sideload()` copied it). The ref crosses the IPC boundary, so a
      // compromised renderer could otherwise name any file on disk and have it
      // pushed to the emulator. Same boundary-validation posture as sim:set.
      if (!isPathInside(langPacksDir, pack.path)) {
        throw new Error("That language pack isn't in Pebble Studio's store — sideload it again.");
      }
      return pack.path;
    }
    const { entry } = pack;
    const boardDir = winPath.join(langPacksDir, board);
    if (entry.source === "core" || isCoreUrl(entry.url ?? entry.file)) {
      return resolveCorePack(board, boardDir, entry);
    }
    const dst = winPath.join(boardDir, baseName(entry.file));
    const existing = await fs.stat(dst);
    if (existing && existing.size > 0) {
      // Trust the cached download only if it still looks like a pbpack; a bad
      // earlier write (or manual tampering) falls through to a re-download.
      const cached = await fs.readFile(dst).catch(() => null);
      if (cached && validatePbpackHeader(cached) && shaMatches(cached, entry.sha256)) return dst;
    }
    // Catalog entries download ONLY from the Rebble catalog host over HTTPS.
    // `entry.file` also crosses the IPC boundary, so pin the resolved URL rather
    // than trusting the renderer (blocks SSRF to arbitrary hosts and plaintext
    // downgrade; relative files resolve against REBBLE_ORIGIN and pass).
    const url = new URL(entry.file, REBBLE_ORIGIN);
    if (
      url.protocol !== "https:" ||
      !REBBLE_PACK_HOSTS.includes(url.hostname) ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== ""
    ) {
      throw new Error("Language packs can only be downloaded from the official catalog.");
    }
    const res = await getBoundedBytes(url.href, CORE_PACK_MAX_BYTES, rebbleHopOk, deps.httpTimeoutMs ?? REBBLE_DOWNLOAD_TIMEOUT_MS);
    if (!res.ok) throw new Error(`Couldn't download the language pack (HTTP ${res.status}).`);
    const bytes = res.bytes;
    // The catalog's sha256 (when the entry carries one) is checked before any write.
    if (!shaMatches(bytes, entry.sha256)) throw new Error(CORE_CHECKSUM_ERROR);
    if (!validatePbpackHeader(bytes)) {
      // Do NOT write the bad body — leave nothing on disk so the next attempt
      // re-downloads. Distinct message from NACK_HINT: the watch never saw this.
      throw new Error("The downloaded language pack was corrupt or invalid — please try again.");
    }
    await fs.mkdirp(boardDir).catch(() => {});
    // Temp-write + rename so a crash mid-write can't leave a torn file that the
    // size>0 check above would half-trust.
    await atomicWrite(dst, bytes);
    return dst;
  }

  /** No sha256 on the entry (a persisted selection's re-assert) → header check only. */
  function shaMatches(bytes: Uint8Array, sha256: string | undefined): boolean {
    return !sha256 || createHash("sha256").update(bytes).digest("hex") === sha256.toLowerCase();
  }

  /** Download (once) and verify a Core Devices pack. Everything is checked BEFORE a
   * byte is written: size (when given), sha256, then the pbpack header. A pack
   * without a sha256 (a re-assert of a persisted selection) is only accepted from
   * Studio's own previously verified download. */
  async function resolveCorePack(board: string, boardDir: string, entry: CatalogEntry): Promise<string> {
    const rawUrl = entry.url ?? entry.file;
    if (!isCoreUrl(rawUrl)) throw new Error(CORE_NOT_ALLOWED);
    // Pin the PARSED, normalized URL (resolves `..` / `%2e%2e`), and refuse anything
    // that smuggles a separator into the PATH (a query string may carry them, e.g. a
    // signed token). From here on only `url` (the normalized href) is used.
    const parsed = new URL(rawUrl);
    const url = parsed.href;
    const rawPath = rawUrl.split(/[?#]/, 1)[0];
    if (!url.startsWith(CORE_PACK_PREFIX) || /%2f|%5c|\\/i.test(rawPath) || /%2f|%5c/i.test(parsed.pathname)) {
      throw new Error(CORE_PIN_ERROR);
    }
    const tag = createHash("sha256").update(url).digest("hex").slice(0, 12);
    const dst = winPath.join(boardDir, `core-${tag}-${baseName(url).replace(/[^\w.-]/g, "_")}`);
    const existing = await fs.stat(dst);
    if (existing && existing.size > 0) {
      const cached = await fs.readFile(dst).catch(() => null);
      if (cached && validatePbpackHeader(cached) &&
          (!entry.sha256 || createHash("sha256").update(cached).digest("hex") === entry.sha256.toLowerCase())) {
        return dst;
      }
    }
    if (!entry.sha256) throw new Error("That language pack isn't downloaded — pick it again from the catalog.");
    const limit = Math.min(entry.size ?? CORE_PACK_MAX_BYTES, CORE_PACK_MAX_BYTES);
    const res = await getBoundedBytes(url, limit);
    if (!res.ok) throw new Error(`Couldn't download the language pack (HTTP ${res.status}).`);
    const bytes = res.bytes;
    if (typeof entry.size === "number" && bytes.length !== entry.size) throw new Error(CORE_CHECKSUM_ERROR);
    if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256.toLowerCase()) throw new Error(CORE_CHECKSUM_ERROR);
    if (!validatePbpackHeader(bytes)) {
      throw new Error("The downloaded language pack was corrupt or invalid — please try again.");
    }
    await fs.mkdirp(boardDir).catch(() => {});
    await atomicWrite(dst, bytes);
    return dst;
  }

  function runHelper(args: string[]): Promise<RunResult> {
    return spawn(deps.pythonExe, [deps.langHelperPath, ...args], undefined, HELPER_TIMEOUT_MS);
  }

  /** One helper attempt (`install <pbl>` / `english`). Returns the language on
   * success, or a classified error. */
  async function attemptHelper(
    port: number,
    command: string[],
  ): Promise<{ ok: true; language: string } | { ok: false; retry: boolean; error: Error }> {
    let r: RunResult;
    try {
      r = await runHelper(["--port", String(port), ...command]);
    } catch (e) {
      // spawn itself failed — treat as a connection-class (retryable) fault.
      return { ok: false, retry: true, error: e instanceof Error ? e : new Error(String(e)) };
    }
    const out = parseHelperResult(r.stdout);
    if (out?.ok) return { ok: true, language: out.language || "unknown" };
    if (out && !out.ok) {
      if (out.kind === "nack") return { ok: false, retry: false, error: new Error(NACK_HINT) };
      if (out.kind === "connect" || out.kind === "timeout") {
        return { ok: false, retry: true, error: new Error(out.error || out.kind) };
      }
      return { ok: false, retry: false, error: new Error(out.error || "Language install failed.") };
    }
    // No parseable JSON line (helper crashed / process timeout) → retryable.
    return {
      ok: false,
      retry: true,
      error: new Error((r.stderr || `helper exited ${r.code} with no result`).trim()),
    };
  }

  /** Run a helper command with the shared retry policy (connection-class faults
   * retry up to INSTALL_MAX_ATTEMPTS; NACK / other faults are terminal). */
  async function runWithRetry(command: string[]): Promise<{ language: string }> {
    let lastErr: Error = new Error("Language install failed.");
    for (let attempt = 0; attempt < INSTALL_MAX_ATTEMPTS; attempt++) {
      const port = deps.readPort();
      if (port == null) {
        lastErr = new Error("The emulator isn't running yet."); // connection-class → retry
      } else {
        const res = await attemptHelper(port, command);
        if (res.ok) return { language: res.language };
        lastErr = res.error;
        if (!res.retry) throw res.error; // NACK / other terminal fault
      }
      if (attempt < INSTALL_MAX_ATTEMPTS - 1) await sleep(INSTALL_RETRY_MS);
    }
    throw lastErr;
  }

  async function installPack(board: string, pack: PackRef): Promise<{ language: string }> {
    const pblPath = await resolveLocalPack(board, pack); // download once (before retries)
    const res = await runWithRetry(["install", pblPath]);
    if (pack.source === "catalog" && pack.entry.source === "core" && pack.entry.version > 0) {
      await recordCoreInstalled(board, pack.entry.isoLocal, pack.entry.version).catch(() => {});
    }
    return res;
  }

  /** Switch the watch back to its built-in English (Core boards have no en_US pack:
   * the helper writes the firmware's `langEnglish` setting). On success the saved
   * selection is cleared so nothing re-installs a pack on the next boot; on failure
   * the error propagates and the selection is kept. The pref persists in the
   * watch's settings file, so no boot-time action is needed. */
  async function resetToEnglish(board: string): Promise<{ language: string }> {
    const res = await runWithRetry(["english"]);
    await setSelection(board, null);
    return res;
  }

  // -- selection persistence -------------------------------------------------

  async function readSelections(): Promise<Record<string, Selection>> {
    const text = await fs.readText(selectionsPath).catch(() => null);
    if (!text) return {};
    try {
      const o = JSON.parse(text) as Record<string, Selection>;
      return o && typeof o === "object" ? o : {};
    } catch {
      return {};
    }
  }

  async function writeSelections(map: Record<string, Selection>): Promise<void> {
    await fs.mkdirp(langPacksDir).catch(() => {});
    // Temp-write + rename: a crash mid-write must not corrupt selections.json
    // (readSelections would silently treat a torn file as "no selections").
    await atomicWrite(selectionsPath, JSON.stringify(map, null, 2));
  }

  async function selection(board: string): Promise<Selection | null> {
    const map = await readSelections();
    return map[board] ?? null;
  }

  async function setSelection(board: string, sel: Selection | null): Promise<void> {
    const map = await readSelections();
    if (sel) map[board] = sel;
    else delete map[board];
    await writeSelections(map);
  }

  /** Build a PackRef from a persisted selection (null when it lacks the fields
   * needed to install). */
  function selectionToRef(sel: Selection): PackRef | null {
    if (sel.source === "sideload") {
      if (!sel.path) return null;
      return { source: "sideload", path: sel.path, fileName: sel.name };
    }
    if (!sel.url) return null;
    return {
      source: "catalog",
      entry: { isoLocal: sel.isoLocal || "", name: sel.name || "", localName: "", version: 0, file: sel.url },
    };
  }

  async function reassertOnLive(board: string): Promise<void> {
    const sel = await selection(board);
    if (!sel) return; // nothing selected → no-op
    const ref = selectionToRef(sel);
    if (!ref) return;
    try {
      // installPack already caps its retries at 8 × 400ms (one bounded attempt),
      // exactly like the health/battery reassert — it never loops forever.
      await installPack(board, ref);
    } catch (e) {
      log(`[lang] reassert (${board}) failed: ${String(e)}`);
    }
  }

  // -- query -----------------------------------------------------------------

  async function queryActive(board: string): Promise<{ language: string; languageVersion: number } | null> {
    void board; // active language is a watch-global; board is accepted for symmetry
    const port = deps.readPort();
    if (port == null) return null;
    try {
      const r = await runHelper(["--port", String(port), "query"]);
      const out = parseHelperResult(r.stdout);
      if (out?.ok && out.language) {
        return { language: out.language, languageVersion: Number(out.languageVersion) || 0 };
      }
    } catch {
      /* swallow — query is best-effort */
    }
    return null;
  }

  return {
    fetchCatalog,
    sideload,
    installPack,
    selection,
    setSelection,
    reassertOnLive,
    queryActive,
    resetToEnglish,
    coreManifest,
    installedCorePacks,
  };
}

/** Run `fn` with an AbortSignal that aborts after `ms`, clearing the timer on
 * settle. Keeps every HTTP call bounded even if the default fetch has no timeout. */
async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
}
