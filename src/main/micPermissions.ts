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

/** One emu-permission may not stall the shared permission queue forever. */
export const PERMISSION_TIMEOUT_MS = 20_000;

/**
 * Run `pebble emu-permission` for one app. The `--emulator <board>` pair is REQUIRED:
 * without it the driver's withVnc() doesn't add --vnc and pebble-tool kills the live VNC qemu.
 * Resolves to an error message, or null on success.
 */
export async function applyMicPermission(
  runPebble: ((args: string[], opts?: { timeoutMs?: number }) => Promise<RunResult>) | undefined,
  board: string | null,
  uuid: string,
  p: MicPermission,
): Promise<string | null> {
  if (!runPebble || !boardHasMic(board)) return "The emulator isn't running on a board with a microphone.";
  try {
    // timeoutMs makes the driver's spawn runner kill the hung child (a Promise.race would leave it running).
    const r = await runPebble([...permissionArgs(uuid, p), "--emulator", board as string], { timeoutMs: PERMISSION_TIMEOUT_MS });
    if (r.code !== 0) return `emu-permission failed (code ${r.code}): ${(r.stderr || r.stdout).trim().split("\n").pop() ?? ""}`;
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Serializes async ops: each runs only after the previous settled (a failure doesn't block the chain). */
export function createSerialQueue(): { run<T>(fn: () => Promise<T>): Promise<T> } {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const r = tail.then(fn, fn);
      tail = r.catch(() => undefined);
      return r;
    },
  };
}

export interface ReapplyDeps {
  runPebble: ((args: string[], opts?: { timeoutMs?: number }) => Promise<RunResult>) | undefined;
  board: string | null;
  uuids: string[];
  /** Current saved value, read inside the queued op (never a boot-time copy). */
  read: (uuid: string) => MicPermission;
  /** Checked per entry, inside the queued op. */
  cancelled?: () => boolean;
  queue: { run<T>(fn: () => Promise<T>): Promise<T> };
}

/**
 * Re-apply saved permissions through the shared queue. Each entry's value is read just
 * before its apply; an entry now "default" is applied as `--reset` (the emulator may still
 * hold an earlier grant/deny). Resolves to the first error (all entries are attempted).
 */
export async function reapplyMicPermissions(d: ReapplyDeps): Promise<string | null> {
  if (!boardHasMic(d.board)) return null;
  let first: string | null = null;
  await Promise.all(d.uuids.map((uuid) => d.queue.run(async () => {
    if (d.cancelled?.()) return;
    const e = await applyMicPermission(d.runPebble, d.board, uuid, d.read(uuid));
    if (e && !first) first = e;
  })));
  return first;
}

export interface ReapplyReportDeps extends Omit<ReapplyDeps, "cancelled"> {
  /** The boot this re-apply belongs to; a cancelled token skips (and stops) the loop. */
  token?: { cancelled: boolean };
  mic: { noteError(error: string): void; clearNote(): void };
  log?: (m: string) => void;
}

/**
 * The fire-and-forget re-apply ipc.ts kicks after every successful start: a failure
 * logs and surfaces through mic status (noteError); a success drops an earlier note.
 * Never rejects.
 */
export async function reapplyAndReport(d: ReapplyReportDeps): Promise<void> {
  if (d.token?.cancelled) return;
  const { token, mic, log = (m: string) => console.error(m), ...rest } = d;
  try {
    const err = await reapplyMicPermissions({ ...rest, cancelled: () => !!token?.cancelled });
    if (err) { log(`[mic] permission re-apply: ${err}`); mic.noteError(err); } else mic.clearNote();
  } catch { /* non-fatal */ }
}
