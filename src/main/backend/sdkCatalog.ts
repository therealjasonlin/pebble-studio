/**
 * Pure SDK catalog helpers for the Settings SDK picker: parse the remote
 * sdk-core index/detail JSON, gate archive URLs, and merge remote versions
 * with the SDKs on disk. No I/O.
 */

export type SdkRowState = "active" | "downloaded" | "remote" | "needs-newer" | "unavailable";
export interface SdkRow {
  version: string;
  state: SdkRowState;
  bundled: boolean;
  fullLauncher: boolean;
  /** Full-featured firmware is baked in with no stock firmware behind it (an
   * older Studio's copy of its bundle), so there is nothing to switch off. */
  builtIn?: boolean;
  error?: string;
}

export interface SdkListResult { rows: SdkRow[]; offline: boolean }

/** pebble-tool version the bundled toolchain provides (checked against SDK requirements). */
export const BUNDLED_PEBBLE_TOOL_VERSION = "5.5.1";

const VERSION_RE = /^\d+(\.\d+)+$/;
const SDK_HOST = "sdk.repebble.com";

/** Numeric, segment-wise compare (missing segments are 0): 4.44 > 4.9.169. */
export function compareSdkVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** Versions from the index JSON; only plain dotted-numeric versions pass. [] on any malformed input. */
export function parseSdkIndex(json: unknown): string[] {
  const files = (json as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) return [];
  const out: string[] = [];
  for (const f of files) {
    const v = (f as { version?: unknown } | null)?.version;
    if (typeof v === "string" && VERSION_RE.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

export function parseSdkDetail(json: unknown): { url: string; requirements: string[] } | null {
  if (!json || typeof json !== "object") return null;
  const o = json as { url?: unknown; requirements?: unknown };
  if (typeof o.url !== "string" || o.url === "") return null;
  const requirements = Array.isArray(o.requirements)
    ? o.requirements.filter((r): r is string => typeof r === "string")
    : [];
  return { url: o.url, requirements };
}

/** https: on exactly sdk.repebble.com, no credentials, default port. */
export function isAllowedSdkUrl(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === "https:" && u.hostname === SDK_HOST
    && u.username === "" && u.password === "" && u.port === "";
}

/** Only `pebble-tool>=X.Y[.Z]` requirements are enforced; anything else passes. */
export function meetsToolRequirement(requirements: string[], toolVersion: string): boolean {
  for (const r of requirements) {
    const m = /^pebble-tool\s*>=\s*(\d+(?:\.\d+)+)$/.exec(r.trim());
    if (m && compareSdkVersions(toolVersion, m[1]) < 0) return false;
  }
  return true;
}

/** Union of remote + local (+ active), newest first. remote null => local only. */
export function mergeSdkRows(opts: {
  remote: string[] | null;
  local: { version: string; fullLauncher: boolean; builtIn?: boolean }[];
  bundled: string;
  active: string;
}): SdkRow[] {
  const localMap = new Map(opts.local.map((l) => [l.version, l]));
  // The bundled SDK ships with the app, so it is always usable, even when no copy
  // of it is on disk yet (an upgrader whose active SDK is a download, #19).
  const versions = new Set<string>([...(opts.remote ?? []), ...localMap.keys(), opts.active]);
  if (opts.bundled) versions.add(opts.bundled);
  return [...versions].sort((a, b) => compareSdkVersions(b, a)).map((version): SdkRow => {
    const l = localMap.get(version);
    const bundled = version === opts.bundled;
    return {
      version,
      state: version === opts.active ? "active" : l || bundled ? "downloaded" : "remote",
      bundled,
      fullLauncher: bundled || (l?.fullLauncher ?? false),
      ...(l?.builtIn ? { builtIn: true } : {}),
    };
  });
}

/** Row for a remote (not downloaded) version, from its detail JSON (null = fetch failed). */
export function classifyRemoteRow(version: string, detailJson: unknown | null, toolVersion: string): SdkRow {
  const base = { version, bundled: false, fullLauncher: false };
  const detail = detailJson === null ? null : parseSdkDetail(detailJson);
  if (!detail) return { ...base, state: "unavailable", error: "This SDK's details couldn't be read." };
  if (!isAllowedSdkUrl(detail.url)) return { ...base, state: "unavailable", error: "This SDK's download address is not allowed." };
  if (!meetsToolRequirement(detail.requirements, toolVersion)) return { ...base, state: "needs-newer" };
  return { ...base, state: "remote" };
}
