import path from "node:path";
import fs from "node:fs/promises";

/**
 * True when `file` resolves to a path strictly INSIDE `dir` (a child at any
 * depth, never the directory itself). Pure: no fs. Both paths are normalised
 * with `path.resolve`, so ".." segments are collapsed before the check, and a
 * relative `file` is refused outright (it would resolve against main's cwd).
 * `path.relative` handles the hard cases: a sibling that shares a prefix
 * ("C:\\caps2" vs "C:\\caps") comes back as "..\\caps2…", and another drive
 * comes back absolute.
 */
export function isInsideDir(file: string, dir: string): boolean {
  if (typeof file !== "string" || typeof dir !== "string" || !file || !dir) return false;
  if (!path.isAbsolute(file)) return false;
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  // ".." or "../…" climbs out; a child merely NAMED "..foo.png" is inside.
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

/**
 * The `capture:reveal` guard. Shows `file` in the OS file manager only when it
 * exists, is a regular file, and its REAL path (symlinks and junctions
 * followed) sits inside the real capture dir. Anything else is ignored.
 * Returns whether `show` was called.
 */
export async function revealCapture(
  file: string,
  dir: string,
  show: (file: string) => void,
): Promise<boolean> {
  if (!isInsideDir(file, dir)) return false;
  const [realFile, realDir] = await Promise.all([
    fs.realpath(path.resolve(file)).catch(() => null),
    fs.realpath(path.resolve(dir)).catch(() => null),
  ]);
  if (!realFile || !realDir || !isInsideDir(realFile, realDir)) return false;
  const stat = await fs.stat(realFile).catch(() => null);
  if (!stat || !stat.isFile()) return false;
  show(realFile);
  return true;
}
