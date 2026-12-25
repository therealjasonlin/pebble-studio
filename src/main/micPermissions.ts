import { boardHasMic, type MicPermission } from "../shared/phone.js";
import type { RunResult } from "./backend/BackendDriver.js";
import { permissionArgs } from "./backend/pebbleCli.js";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Lowercased uuid, or null when it isn't a strict UUID. */
export function normalizeUuid(u: unknown): string | null {
  if (typeof u !== "string") return null;
  const l = u.toLowerCase();
  return UUID_RE.test(l) ? l : null;
}

/**
 * Run `pebble emu-permission` for one app. The `--emulator <board>` pair is REQUIRED:
 * without it the driver's withVnc() doesn't add --vnc and pebble-tool kills the live VNC qemu.
 * Resolves to an error message, or null on success.
 */
export async function applyMicPermission(
  runPebble: ((args: string[]) => Promise<RunResult>) | undefined,
  board: string | null,
  uuid: string,
  p: MicPermission,
): Promise<string | null> {
  if (!runPebble || !boardHasMic(board)) return "The emulator isn't running on a board with a microphone.";
  try {
    const r = await runPebble([...permissionArgs(uuid, p), "--emulator", board as string]);
    if (r.code !== 0) return `emu-permission failed (code ${r.code}): ${(r.stderr || r.stdout).trim().split("\n").pop() ?? ""}`;
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Re-apply every saved non-default permission; resolves to the first error (all are attempted). */
export async function reapplyMicPermissions(
  runPebble: ((args: string[]) => Promise<RunResult>) | undefined,
  board: string | null,
  entries: [string, MicPermission][],
): Promise<string | null> {
  if (!boardHasMic(board)) return null;
  let first: string | null = null;
  for (const [uuid, p] of entries) {
    const e = await applyMicPermission(runPebble, board, uuid, p);
    if (e && !first) first = e;
  }
  return first;
}
