import type { LibraryEntry, PlatformId } from "../shared/types.js";
import type { PbwInfoCache } from "./pbwInfo.js";
import type { ThumbStore } from "./thumbs.js";

/**
 * Enrich library paths with .pbw metadata. Never rejects; a bad file degrades only its own entry.
 * The cache caps uncached reads at PBW_READ_CONCURRENCY and remembers unchanged bad files.
 */
export async function listEntries(
  paths: string[],
  cache: PbwInfoCache,
  thumbs: ThumbStore,
  platform?: PlatformId,
): Promise<LibraryEntry[]> {
  return Promise.all(
    paths.map(async (p): Promise<LibraryEntry> => {
      try {
        const info = await cache.get(p, platform);
        const entry: LibraryEntry = { path: p, info };
        const thumb = await thumbs.dataUrl(info.uuid).catch(() => undefined);
        if (thumb) entry.thumb = thumb;
        return entry;
      } catch {
        return { path: p, error: "Can't read this file" };
      }
    }),
  );
}
