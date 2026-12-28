import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { PbwInfo, PlatformId } from "../shared/types.js";

export const PBW_MAX_BYTES = 64 * 1024 * 1024;
export const PBW_ENTRY_MAX_BYTES = 8 * 1024 * 1024;

export class PbwReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PbwReadError";
  }
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PBPACK = "app_resources.pbpack";
const PBPACK_CONTENT = 0x0c + 256 * 16;

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  size: number;
  localOffset: number;
}

/** Central directory only; entry names stay strings and are never used as paths. */
function listEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new PbwReadError("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new PbwReadError("corrupt zip directory");
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    if (p + 46 + nameLen > buf.length) throw new PbwReadError("corrupt zip directory");
    out.push({
      name: buf.toString("utf8", p + 46, p + 46 + nameLen),
      method: buf.readUInt16LE(p + 10),
      compSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      localOffset: buf.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Inflates one entry, counting output as it streams so a lying header cannot blow the cap. */
function readEntry(buf: Buffer, e: ZipEntry): Uint8Array {
  if (e.size > PBW_ENTRY_MAX_BYTES) throw new PbwReadError(`${e.name}: entry too large`);
  const h = e.localOffset;
  if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) throw new PbwReadError("corrupt zip entry");
  const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
  const end = start + e.compSize;
  if (end > buf.length) throw new PbwReadError("truncated zip entry");
  const raw = buf.subarray(start, end);
  if (e.method === 0) {
    if (raw.length > PBW_ENTRY_MAX_BYTES) throw new PbwReadError(`${e.name}: entry too large`);
    return new Uint8Array(raw);
  }
  if (e.method !== 8) throw new PbwReadError("unsupported zip compression");
  try {
    // maxOutputLength makes zlib stop and throw as soon as the cap is exceeded.
    return new Uint8Array(zlib.inflateRawSync(raw, { maxOutputLength: PBW_ENTRY_MAX_BYTES }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ERR_BUFFER_TOO_LARGE") {
      throw new PbwReadError(`${e.name}: entry too large`);
    }
    throw new PbwReadError("corrupt zip entry");
  }
}

export function readPbpackResource(pack: Uint8Array, resourceId: number): Uint8Array | null {
  if (pack.length < PBPACK_CONTENT) return null;
  const dv = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
  const n = Math.min(dv.getUint32(0, true), 256);
  for (let i = 0; i < n; i++) {
    const t = 0x0c + i * 16;
    if (dv.getUint32(t, true) !== resourceId) continue;
    const start = PBPACK_CONTENT + dv.getUint32(t + 4, true);
    const end = start + dv.getUint32(t + 8, true);
    if (end > pack.length) return null;
    return pack.subarray(start, end);
  }
  return null;
}

function pickPack(entries: ZipEntry[], platform?: PlatformId): ZipEntry | undefined {
  const packs = entries.filter((e) => e.name === PBPACK || /^[^/\\]+\/app_resources\.pbpack$/.test(e.name));
  return (
    (platform ? packs.find((e) => e.name === `${platform}/${PBPACK}`) : undefined) ??
    packs.find((e) => e.name !== PBPACK) ??
    packs.find((e) => e.name === PBPACK)
  );
}

function readIcon(buf: Buffer, entries: ZipEntry[], info: any, platform?: PlatformId): string | undefined {
  const media = info?.resources?.media;
  if (!Array.isArray(media)) return undefined;
  const idx = media.findIndex((m: any) => m && m.menuIcon === true);
  if (idx < 0) return undefined;
  const entry = pickPack(entries, platform);
  if (!entry || entry.size > PBW_ENTRY_MAX_BYTES) return undefined;
  let pack: Uint8Array;
  try {
    pack = readEntry(buf, entry);
  } catch {
    return undefined; // a bad icon never fails the whole read
  }
  const png = readPbpackResource(pack, idx + 1);
  if (!png || png.length < PNG_MAGIC.length || !PNG_MAGIC.every((b, i) => png[i] === b)) return undefined;
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}

export async function readPbwInfo(file: string, platform?: PlatformId): Promise<PbwInfo> {
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(file);
  } catch {
    throw new PbwReadError("cannot read file");
  }
  if (st.size > PBW_MAX_BYTES) throw new PbwReadError("too large");
  let buf: Buffer;
  try {
    buf = await fs.promises.readFile(file);
  } catch {
    throw new PbwReadError("cannot read file");
  }
  let entries: ZipEntry[];
  try {
    entries = listEntries(buf);
  } catch (e) {
    throw e instanceof PbwReadError ? e : new PbwReadError("not a zip file");
  }
  const ai = entries.find((e) => e.name === "appinfo.json");
  if (!ai) throw new PbwReadError("missing appinfo.json");
  let json: any;
  try {
    json = JSON.parse(Buffer.from(readEntry(buf, ai)).toString("utf8"));
  } catch (e) {
    throw e instanceof PbwReadError ? e : new PbwReadError("malformed appinfo.json");
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new PbwReadError("malformed appinfo.json");

  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const info: PbwInfo = {
    uuid: str(json.uuid),
    name: str(json.longName) || str(json.shortName) || path.basename(file, path.extname(file)),
    version: str(json.versionLabel),
    kind: json.watchapp?.watchface === true ? "face" : "app",
    platforms: Array.isArray(json.targetPlatforms) ? json.targetPlatforms.filter((p: unknown) => typeof p === "string") : [],
    configurable: Array.isArray(json.capabilities) && json.capabilities.includes("configurable"),
  };
  const manifestVersion = Number(json.manifestVersion) || 0;
  if (manifestVersion >= 2 && json.plugin && typeof json.plugin === "object" && !Array.isArray(json.plugin)) {
    const names = (list: unknown, f: (x: any) => string): string[] => (Array.isArray(list) ? list.map(f).filter(Boolean) : []);
    const permNames = (decl: any): string[] =>
      names(decl?.callerPermissions, (p) => (typeof p === "string" ? p : typeof p?.name === "string" ? p.name : ""));
    const srcs: any[] = Array.isArray(json.plugin.sources) ? json.plugin.sources : [];
    const acts: any[] = Array.isArray(json.plugin.actions) ? json.plugin.actions : [];
    const sources: string[] = [];
    for (const s of srcs) {
      const items = Array.isArray(s?.items) ? s.items : s?.item !== undefined ? [s.item] : [];
      for (const it of items) if (typeof s?.category === "string" && typeof it === "string") sources.push(`${s.category}/${it}`);
    }
    const permissions = [...new Set([...srcs, ...acts].flatMap(permNames))];
    const hasPage = typeof json.configPage === "string" && json.configPage !== "";
    info.plugin = {
      sources,
      actions: names(acts, (a) => (typeof a?.name === "string" ? a.name : "")),
      permissions,
      configurable: hasPage || info.configurable,
    };
    info.pluginOnly = !entries.some((e) => /(^|\/)pebble-app\.bin$/.test(e.name));
  }
  if (typeof json.configPage === "string" && json.configPage !== "") info.configPage = json.configPage;
  if (manifestVersion >= 2 && Array.isArray(json.usesPermissions)) {
    const uses = json.usesPermissions.some((p: any) => (typeof p === "string" ? p : p?.name) === "WatchMicrophone");
    if (uses) info.usesMicrophone = true;
  }
  const icon = readIcon(buf, entries, json, platform);
  if (icon) info.icon = icon;
  return info;
}

/** Uncached .pbw reads run at most this many at a time (a big library lists without a read storm). */
export const PBW_READ_CONCURRENCY = 4;

export class PbwInfoCache {
  private cache = new Map<string, PbwInfo>();
  /** Files that failed to read, by path + mtime + size: an unchanged bad file is not read again. */
  private failed = new Map<string, unknown>();
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private read: typeof readPbwInfo = readPbwInfo) {}

  async get(file: string, platform?: PlatformId): Promise<PbwInfo> {
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(file);
    } catch {
      throw new PbwReadError("cannot read file");
    }
    const fileKey = `${file}\0${st.mtimeMs}\0${st.size}`;
    if (this.failed.has(fileKey)) throw this.failed.get(fileKey);
    const key = `${fileKey}\0${platform ?? ""}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    await this.acquire();
    try {
      const info = await this.read(file, platform);
      this.cache.set(key, info);
      return info;
    } catch (e) {
      this.failed.set(fileKey, e);
      throw e;
    } finally {
      this.release();
    }
  }

  /** Sync lookup of anything already read for this path (any mtime/platform); undefined if never read. */
  peek(file: string): PbwInfo | undefined {
    const prefix = `${file}\0`;
    for (const [k, v] of this.cache) if (k.startsWith(prefix)) return v;
    return undefined;
  }

  private acquire(): Promise<void> {
    if (this.active < PBW_READ_CONCURRENCY) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** Hands the slot straight to the next waiter, or frees it. */
  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}

/**
 * The SDK minor an app binary was built with (PebbleProcessInfo.sdk_version.minor):
 * `<platform>/pebble-app.bin`, else a root `pebble-app.bin`. Firmware refuses an app
 * whose minor is newer than its own. Null when the file, binary or header can't be read.
 */
export async function readAppSdkMinor(file: string, platform: PlatformId): Promise<number | null> {
  try {
    const st = await fs.promises.stat(file);
    if (st.size > PBW_MAX_BYTES) return null;
    const buf = await fs.promises.readFile(file);
    const entries = listEntries(buf);
    const e = entries.find((x) => x.name === `${platform}/pebble-app.bin`) ?? entries.find((x) => x.name === "pebble-app.bin");
    if (!e) return null;
    const bin = readEntry(buf, e);
    if (bin.length < 12 || Buffer.from(bin.subarray(0, 6)).toString("latin1") !== "PBLAPP") return null;
    return bin[11];
  } catch {
    return null;
  }
}
