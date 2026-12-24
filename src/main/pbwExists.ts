import { stat } from "node:fs/promises";

/**
 * Reject with a plain "file not found at <path>" when a library .pbw has been
 * moved or deleted (e.g. a rebuild into a different folder), instead of letting
 * `pebble install` fail with an opaque tool error. Used by emu:install, which
 * every install path (drop, pick, Reinstall) goes through.
 */
export async function assertPbwExists(pbwPath: string): Promise<void> {
  let ok = false;
  try {
    ok = (await stat(pbwPath)).isFile();
  } catch {
    ok = false;
  }
  if (!ok) throw new Error(`file not found at ${pbwPath}`);
}
