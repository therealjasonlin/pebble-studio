// Pure library model for the App Library panel: grouping, the filter, the meta line
// and the group-local to library-index mapping used by reorder. No DOM here.
import type { LibraryEntry, PlatformId } from "../../shared/types.js";
import { FRAME_PLATFORMS, frameModel } from "../chrome/frames.js";

export type LibFilter = "all" | "face" | "app";
export const FILTER_KEY = "pebble-studio:lib-filter";

const FILTERS: readonly LibFilter[] = ["all", "face", "app"];
const ROUND = new Set<string>(FRAME_PLATFORMS.filter((p) => frameModel(p).round));

/** The saved filter, or "all" when nothing (or something unknown) is saved. */
export function loadFilter(storage: Pick<Storage, "getItem">): LibFilter {
  let v: string | null = null;
  try { v = storage.getItem(FILTER_KEY); } catch { /* storage unavailable */ }
  return (FILTERS as readonly string[]).includes(v ?? "") ? (v as LibFilter) : "all";
}

/** The first line of an error's message, trimmed ("" when there is none). */
export function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split("\n")[0].trim();
}

/** An ipcRenderer.invoke rejection's message without Electron's "Error invoking remote method '…': Error: " prefix. */
export function ipcMessage(err: unknown): string {
  return firstLine(err).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
}

/** Extract the filename from an absolute path (works on both / and \ separators). */
export function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

/** The row's name: the app's own name, else its file name (unreadable .pbw). */
export function displayName(e: LibraryEntry): string {
  return e.info?.name || basename(e.path);
}

/** Entries without info (unreadable files) group under Apps. */
export function groupOf(e: LibraryEntry): "face" | "app" {
  return e.info?.kind === "face" ? "face" : "app";
}

/** Split into Watchfaces and Apps, keeping library order inside each. */
export function groupEntries(entries: LibraryEntry[], filter: LibFilter): { faces: LibraryEntry[]; apps: LibraryEntry[] } {
  const faces: LibraryEntry[] = [];
  const apps: LibraryEntry[] = [];
  for (const e of entries) (groupOf(e) === "face" ? faces : apps).push(e);
  return { faces: filter === "app" ? [] : faces, apps: filter === "face" ? [] : apps };
}

/**
 * The `toIndex` for `LibraryStore.move` (which removes `from`, then inserts at the index)
 * that puts `from` at position `toGroupIndex` within its group, leaving every entry
 * outside the group where it is. `groupPaths` is the group in library order.
 */
export function libraryIndexForGroupMove(paths: string[], groupPaths: string[], from: string, toGroupIndex: number): number {
  const rest = paths.filter((p) => p !== from);
  const peers = groupPaths.filter((p) => p !== from);
  if (peers.length === 0) return paths.indexOf(from);
  const cur = groupPaths.indexOf(from);
  const k = Math.min(Math.max(toGroupIndex, 0), peers.length);
  if (k === cur) return paths.indexOf(from); // no-op drop: nothing moves
  // Moving up: land just before the peer now at k. Moving down: just after the peer at k-1.
  return k < cur ? rest.indexOf(peers[k]) : rest.indexOf(peers[k - 1]) + 1;
}

export interface MetaItem { text: string; tone?: "warn" }

/** The meta line, in order: Running or On watch (live only), the version, then a platform warning. */
export function rowMeta(
  e: LibraryEntry,
  s: { live: boolean; runningPath: string | null; loaded: ReadonlySet<string>; platform: PlatformId },
): MetaItem[] {
  const out: MetaItem[] = [];
  if (s.live) {
    if (s.runningPath === e.path) out.push({ text: "Running" });
    else if (s.loaded.has(e.path)) out.push({ text: "On watch" });
  }
  if (!e.info) {
    if (e.error) out.push({ text: e.error });
    return out;
  }
  if (e.info.version) out.push({ text: e.info.version });
  if (e.info.platforms.length > 0 && !e.info.platforms.includes(s.platform)) {
    out.push({ text: `Not built for ${frameModel(s.platform).name}`, tone: "warn" });
  }
  return out;
}

/** Settings shows while live, for configurable apps and (as a fallback) unreadable files. */
export function showsGear(e: LibraryEntry, live: boolean): boolean {
  return live && (!e.info || e.info.configurable);
}

/** Round thumbnail when every target platform is round. */
export function isRoundOnly(e: LibraryEntry): boolean {
  const ps = e.info?.platforms ?? [];
  return ps.length > 0 && ps.every((p) => ROUND.has(p));
}
