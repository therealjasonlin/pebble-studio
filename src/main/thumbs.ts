import * as fs from "node:fs";
import * as path from "node:path";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const THUMB_MAX_BYTES = 512 * 1024;

/**
 * Watchface thumbnails, one PNG per app uuid. The file name comes only from a
 * strictly validated uuid, never from any other renderer-supplied value.
 */
export class ThumbStore {
  /** data URLs keyed by file, valid while mtime and size match, so listing doesn't re-read and re-encode every thumbnail. */
  private cache = new Map<string, { mtimeMs: number; size: number; url: string }>();

  constructor(private readonly dir: string) {}

  private fileFor(uuid: unknown): string | null {
    if (typeof uuid !== "string" || !UUID_RE.test(uuid)) return null;
    return path.join(this.dir, `${uuid.toLowerCase()}.png`);
  }

  async save(uuid: string, png: Uint8Array): Promise<void> {
    const file = this.fileFor(uuid);
    if (!file) throw new Error("invalid thumbnail id");
    if (!(png instanceof Uint8Array)) throw new Error("invalid thumbnail data");
    if (png.byteLength > THUMB_MAX_BYTES) throw new Error("thumbnail too large");
    if (png.byteLength < PNG_MAGIC.length || !PNG_MAGIC.every((b, i) => png[i] === b)) {
      throw new Error("thumbnail is not a PNG");
    }
    await fs.promises.mkdir(this.dir, { recursive: true });
    const tmp = `${file}.tmp`;
    try {
      await fs.promises.writeFile(tmp, png);
      await fs.promises.rename(tmp, file);
      this.cache.delete(file);
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  async dataUrl(uuid: string): Promise<string | undefined> {
    const file = this.fileFor(uuid);
    if (!file) return undefined;
    try {
      const st = await fs.promises.stat(file);
      const hit = this.cache.get(file);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.url;
      const buf = await fs.promises.readFile(file);
      const url = `data:image/png;base64,${buf.toString("base64")}`;
      this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, url });
      return url;
    } catch {
      return undefined;
    }
  }
}
