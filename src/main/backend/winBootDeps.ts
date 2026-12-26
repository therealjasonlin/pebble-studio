import type { PlatformId } from "../../shared/types.js";
import type { BootToken, SpawnDeps, BootProbe } from "./bootEmulator.js";
import { pollUntil } from "./bootEmulator.js";
import { winHostPaths } from "./hostPaths.js";
import { tasklistArgs, tasklistPidArgs, parseTasklistPids, parseTasklistImage, parseStatePids } from "./winProc.js";
import { VNC_RFB_PORT, WS_PORT } from "./ports.js";
import { connect as netConnect } from "node:net";
import { spawn } from "node:child_process";
import { readFile as fsReadFile, rm as fsRm, stat as fsStat } from "node:fs/promises";
import type { PebbleCommand } from "./pebbleCli.js";
/** Max wait for a `tasklist` enumeration before we give up on it. tasklist can
 * HANG indefinitely (Windows process enumeration wedges just like `taskkill /T`
 * under load / a bad process state); an unbounded wait here would freeze the
 * startup reap and `backend:init`. On timeout we report "no pids" (degraded) —
 * the state-file pids are still killed directly. */
const TASKLIST_TIMEOUT_MS = 1500;

/** Injectable spawn (tests pass a fake child). */
interface ChildLike {
  stdout: { on(ev: "data", cb: (d: Buffer) => void): void } | null;
  on(ev: "close", cb: (code: number | null) => void): void;
  on(ev: "error", cb: (e: Error) => void): void;
  kill(): void;
}
export interface TasklistDeps {
  spawn?: (cmd: string, args: string[]) => ChildLike;
  timeoutMs?: number;
}

/**
 * Run one `tasklist` query to completion and resolve its raw stdout, BOUNDED by a
 * timeout so a hung tasklist can never wedge the caller. On timeout/spawn error
 * the child is killed best-effort and NULL is returned — distinct from "" so
 * callers can tell "tasklist wedged, answer unknown" apart from a real empty
 * result (killSweep must not drop the state file on an unknown). Pure-ish
 * (spawn + timeout injectable).
 */
function tasklistStdout(args: string[], deps: TasklistDeps = {}): Promise<string | null> {
  const doSpawn = deps.spawn ?? ((c, a) => spawn(c, a, { windowsHide: true }) as unknown as ChildLike);
  const timeoutMs = deps.timeoutMs ?? TASKLIST_TIMEOUT_MS;
  return new Promise<string | null>((resolve) => {
    let out = "";
    let done = false;
    const child = doSpawn("tasklist", args);
    const finish = (s: string | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(s);
    };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish(null); }, timeoutMs);
    child.stdout?.on("data", (d) => { out += d.toString(); });
    child.on("error", () => finish(null));
    child.on("close", () => finish(out));
  });
}

/**
 * Enumerate the pids of a running image via `tasklist`, BOUNDED by a timeout so a
 * hung tasklist can never wedge the caller. On timeout the child is killed
 * best-effort and [] is returned. Pure-ish (spawn + timeout injectable for tests).
 */
export async function tasklistPids(image: string, deps: TasklistDeps = {}): Promise<number[]> {
  return (await tasklistPidsOrNull(image, deps)) ?? [];
}

/**
 * {@link tasklistPids}, but NULL when tasklist timed out / failed to spawn — an
 * unknown, distinct from a real "no pids". killSweep treats null as [] for the
 * kill itself (unchanged), but a teardown that saw one is never marked clean.
 */
export async function tasklistPidsOrNull(image: string, deps: TasklistDeps = {}): Promise<number[] | null> {
  const out = await tasklistStdout(tasklistArgs(image), deps);
  return out === null ? null : parseTasklistPids(out);
}

/**
 * Resolve ONE pid's image name via `tasklist /FI "PID eq <pid>"`, BOUNDED like
 * tasklistPids. Returns "" when the pid no longer exists (a definitive answer:
 * tasklist ran and printed its "No tasks…" banner), and NULL when tasklist
 * hung/errored (indeterminate — the pid may still be alive). Used to VERIFY a
 * state-file pid is one of ours before force-killing it; killSweep keeps the
 * state file when a verification came back null.
 */
export async function tasklistImage(pid: number, deps: TasklistDeps = {}): Promise<string | null> {
  const out = await tasklistStdout(tasklistPidArgs(pid), deps);
  return out === null ? null : parseTasklistImage(out);
}
/** Max time the kill settle/retry loop polls for the ports to free. */
const KILL_SETTLE_TIMEOUT_MS = 5000;
/**
 * After a sweep that killed something, poll the ports at this cadence for up to
 * the grace window before any re-sweep: TerminateProcess returns before Windows
 * releases the dead process's sockets, so the ports read held for a few ms and an
 * immediate re-sweep (~200 ms of tasklist that finds nothing) is wasted — and its
 * "killed 0 but held" verdict wrongly read our own dying stack as a foreign owner.
 */
const POST_KILL_POLL_MS = 25;
const POST_KILL_GRACE_MS = 1000;

/** Argv runner (shell:false). Injected so tests don't spawn real processes. */
export type WinRunner = (cmd: string, args: string[], env?: Record<string, string>) => Promise<{ code: number; stdout: string; stderr: string }>;

/**
 * Builds the bundled pebble-tool invocation for a given pebble argv (see
 * winRuntime.pebbleCmd: cmd=bundled python, args prefixed with run_tool(), env
 * carrying PEBBLE_QEMU_PATH + XDG_DATA_HOME). Injected by createDriver; the
 * default below is bare `pebble` on PATH for non-bundled/legacy use.
 */
export type PebbleCmdBuilder = (args: string[]) => PebbleCommand;

export interface WinBootDepsImpl {
  run: WinRunner;
  /** Read a file as utf8; resolves "" if missing. Injected for tests. */
  readFile?: (path: string) => Promise<string>;
  /** Remove a file (ignore-missing). Injected for tests. */
  rm?: (path: string) => Promise<void>;
  /** Launch a long-running detached process (Job Object assignment lives here in
   * production). The `env` (merged over process.env by the spawner) carries the
   * bundled-pebble runtime env. Resolves once launched. Injected for tests. */
  detachSpawn?: (cmd: string, args: string[], env?: Record<string, string>) => Promise<void>;
  /** Build the bundled pebble-tool invocation. Defaults to bare `pebble` on PATH. */
  pebble?: PebbleCmdBuilder;
  /** Override host paths (tests). Defaults to winHostPaths(). */
  paths?: { emuInfo: string; emuLog: string; sdkRoot: string };
  /**
   * Probe whether a TCP port is open; resolve true if open.
   * Injected for tests so the killAll settle loop doesn't touch real sockets.
   * Defaults to portOpen() which uses net.connect with a 1s timeout.
   */
  portOpen?: (host: string, port: number) => Promise<boolean>;
  /**
   * Force-kill ONE pid via a DIRECT TerminateProcess (Node `process.kill`), with
   * NO child-tree walk. This is the core orphan fix: `taskkill /T` builds the full
   * descendant tree before killing, and that enumeration times out (then silently
   * fails) when the box is loaded by a CPU-pegged qemu — so the stack survives
   * every kill. A direct TerminateProcess is immune (Stop-Process killed the same
   * wedged orphans in ~10ms where `taskkill /T /F` timed out). Injected for tests
   * so they never signal a real pid. Default swallows "already gone"/no-perms.
   */
  killPid?: (pid: number) => Promise<void>;
  /**
   * Enumerate the pids of a running image (via `tasklist /FO CSV /NH` + parse).
   * Used to find OUR emulator processes (qemu-pebble.exe / PebbleStudioEmu.exe)
   * for the direct kill above, independent of a possibly-stale state file.
   * Injected for tests. Default = bounded tasklist. NULL means the enumeration
   * timed out / failed (unknown): treated as no pids, but never verified-clean.
   */
  pidsByImage?: (image: string) => Promise<number[] | null>;
  /**
   * Resolve a pid's image name (bounded tasklist by PID). Used to VERIFY a
   * state-file pid is one of OUR images before force-killing it: %TEMP%\
   * pb-emulator.json survives crashes AND reboots, and Windows recycles pids
   * aggressively, so a stale entry can name an unrelated same-user process — which
   * we must NOT TerminateProcess. Injected for tests. Default = bounded tasklist.
   */
  imageOfPid?: (pid: number) => Promise<string | null>;
  /**
   * Last-modified time (ms since epoch) of a file, or 0 if missing/unreadable.
   * Used to decide whether the emu-control boot log is stale (older than the
   * current boot) so readBootLog can't mine an error from a prior run. Injected
   * for tests. Default = fs.stat (best-effort; never throws).
   */
  statMtimeMs?: (path: string) => Promise<number>;
  /**
   * QEMU snapshot restore policy, forwarded onto SpawnDeps.restore (see there).
   * Provided by createDriver from the SnapshotManager; absent ⇒ no restore.
   */
  restore?: { beforeAttempt: (attempt: number, board: PlatformId) => Promise<string | null> };
  /**
   * Whether a pid is running, for the boot's websockify/pypkjs liveness check
   * (SpawnDeps.deadChild). Injected for tests. Default = {@link isPidAlive}.
   */
  pidAlive?: (pid: number) => boolean;
}

/**
 * Is `pid` running? Node's `process.kill(pid, 0)` sends no signal, only checks:
 * ESRCH means gone; EPERM means it exists but isn't ours to signal (alive). Any
 * other error reads as alive so a probe glitch never fails a good boot.
 */
export function isPidAlive(pid: number, kill: (pid: number, signal: 0) => unknown = process.kill.bind(process)): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: unknown } | null)?.code !== "ESRCH";
  }
}

/** The emulator children whose early exit fails a boot attempt, in spawn order. */
const BOOT_CHILDREN = ["pypkjs", "websockify"] as const;

/**
 * OUR emulator image names, in TEARDOWN ORDER. The PebbleStudioEmu.exe supervisor
 * (emu-control) RESPAWNS qemu if qemu dies alone, so it must go first; qemu second.
 * Both names are uniquely ours, so an image-wide kill is safe (it never touches a
 * user's own python.exe — the reason we must NOT kill by the generic interpreter).
 * Studio's jobs that are not part of the stack (SDK extraction, the weather-cache
 * clear) run as PebbleStudioTool.exe (pebbleToolPyExe) so this sweep spares them.
 */
const EMU_IMAGES = ["PebbleStudioEmu.exe", "qemu-pebble.exe"] as const;

function portOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = netConnect({ host, port });
    s.setTimeout(1000);
    const no = () => { s.destroy(); resolve(false); };
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", no);
    s.once("timeout", no);
  });
}

function stateHasLivePid(json: string, id: PlatformId): boolean {
  try {
    const o = JSON.parse(json) as Record<string, Record<string, { qemu?: { pid?: number } }>>;
    const vers = o[id];
    if (!vers) return false;
    for (const v of Object.values(vers)) if (v?.qemu?.pid) return true;
    return false;
  } catch { return false; }
}

export function makeWinBootDeps(impl: WinBootDepsImpl): SpawnDeps & { reap: () => Promise<void> } {
  const run = impl.run;
  const readFile = impl.readFile ?? (async (p: string) => fsReadFile(p, "utf8").catch(() => ""));
  const rm = impl.rm ?? (async (p: string) => { await fsRm(p, { force: true }).catch(() => {}); });
  // no real default — the production caller (createDriver) MUST provide this; the real impl needs detached-spawn + Job Object wiring.
  const detachSpawn = impl.detachSpawn ?? (async () => { throw new Error("detachSpawn not provided"); });
  // Default: bare `pebble` on PATH (legacy / non-bundled). Production injects the
  // bundled-python invocation (winRuntime.pebbleCmd) carrying the runtime env.
  const pebble = impl.pebble ?? ((args: string[]): PebbleCommand => ({ cmd: "pebble", args }));
  const paths = impl.paths ?? winHostPaths();
  const checkPortOpen = impl.portOpen ?? portOpen;
  // Default kill = DIRECT TerminateProcess. Node maps process.kill() to
  // TerminateProcess on Windows; ESRCH (already gone) / EPERM are swallowed.
  const killPid = impl.killPid ?? (async (pid: number): Promise<void> => {
    try { process.kill(pid); } catch { /* already dead or not ours */ }
  });
  // Default image enumeration = BOUNDED tasklist (a hung tasklist must not wedge
  // teardown / the startup reap / backend:init — the v3.0.4-test1 regression).
  const pidsByImage = impl.pidsByImage ?? ((image: string): Promise<number[] | null> => tasklistPidsOrNull(image));
  // Default pid→image resolution = BOUNDED tasklist by PID (same wedge guard).
  // Resolves null when tasklist itself wedged (indeterminate ≠ "pid gone").
  const imageOfPid = impl.imageOfPid ?? ((pid: number): Promise<string | null> => tasklistImage(pid));
  // Default mtime probe = fs.stat; missing/unreadable → 0 so a nonexistent log
  // reads as "infinitely stale" and readBootLog returns "" (never mines it).
  const statMtimeMs = impl.statMtimeMs ?? (async (p: string): Promise<number> => fsStat(p).then((s) => s.mtimeMs).catch(() => 0));
  // Timestamp of the most recent bootControl (emu-control launch). readBootLog
  // treats a log file untouched since this instant as stale (see readBootLog).
  let lastBootAt = 0;
  // Set by a teardown that ended with every sweep verdict definitive AND both
  // emulator ports free; cleared by bootControl (a new stack is being spawned) and
  // at the start of every full teardown (so a failed/indeterminate one leaves it
  // clear). While set, killAll only re-probes the ports — a switch's second
  // teardown (emu:stop's killAll, then bootEmulator's) costs two port connects
  // instead of four tasklists + the settle loop. A busy port always forces the
  // full teardown, so a foreign/leftover listener still reaches preflight.
  // The ports are only a proxy: a leftover holding neither port is skipped once
  // by this short-circuit (the next full teardown still reaps it).
  let verifiedClean = false;
  // Bumped by every bootControl. A reap whose tasklist snapshot was taken before a
  // spawn (the startup reap outliving its cap, or a stop's reap still settling
  // when emu:start spawns) sees our new stack's ports still unbound and would
  // otherwise read "clean"; reap marks clean only if no spawn happened meanwhile.
  let spawnGen = 0;
  const portsFree = async (): Promise<boolean> => {
    const [rfb, ws] = await Promise.all([
      checkPortOpen("127.0.0.1", VNC_RFB_PORT),
      checkPortOpen("127.0.0.1", WS_PORT),
    ]);
    return !rfb && !ws;
  };

  const diagnose = async (): Promise<BootProbe> => {
    // qemu liveness goes through the BOUNDED pid enumeration (alive ⇔ non-empty),
    // NOT the raw unbounded runner: diagnose runs on the boot critical path and on
    // the progress ticker (every ~1.5s during a stall), so a hung `tasklist` here
    // must not freeze the boot — pidsByImage kills a wedged tasklist on timeout.
    const stateRaw = await readFile(paths.emuInfo);
    const [qpids, rfbOpen, wsOpen] = await Promise.all([
      pidsByImage("qemu-pebble.exe"),
      checkPortOpen("127.0.0.1", VNC_RFB_PORT),
      checkPortOpen("127.0.0.1", WS_PORT),
    ]);
    return { qemuAlive: (qpids ?? []).length > 0, stateFile: stateRaw.trim().length > 0, rfbOpen, wsOpen };
  };

  // Both readiness gates share the adaptive cadence (50ms hot for 6s, then
  // 300ms) via pollUntil, which also honors the token (abort within one interval)
  // and the per-attempt timeout — identical semantics to the old fixed-300ms loops.
  const waitForEmuInfo = (id: PlatformId, timeoutMs: number, token?: BootToken): Promise<void> =>
    pollUntil(async () => {
      const raw = await readFile(paths.emuInfo);
      return raw.trim().length > 0 && stateHasLivePid(raw, id);
    }, { timeoutMs, token, timeoutMessage: `timeout waiting for emulator info for ${id}` });

  // A websockify/pypkjs that emu-control recorded for this boot and that has since
  // exited (bootEmulator checks while waiting for ws :6080 and once at Live).
  const pidAlive = impl.pidAlive ?? ((pid: number) => isPidAlive(pid));
  const deadChild = async (id: PlatformId): Promise<string | null> => {
    const raw = await readFile(paths.emuInfo);
    for (const name of BOOT_CHILDREN) {
      if (parseStatePids(raw, { platform: id, names: [name] }).some((pid) => !pidAlive(pid))) return name;
    }
    return null;
  };

  const waitForPort = (host: string, port: number, timeoutMs: number, token?: BootToken): Promise<void> =>
    pollUntil(() => checkPortOpen(host, port), {
      timeoutMs,
      token,
      timeoutMessage: `timeout waiting for ${host}:${port}`,
    });

  const isEmuImage = (image: string): boolean =>
    (EMU_IMAGES as readonly string[]).includes(image);

  /**
   * One kill pass: collect every pid we own — by enumerating OUR images (the
   * supervisor + qemu, whose names are uniquely ours so these pids are VERIFIED)
   * AND from the state file (qemu/pypkjs/websockify — the python-hosted bridge +
   * proxy an image kill can't safely target) — and force-kill each via the DIRECT
   * TerminateProcess primitive.
   *
   * State-file pids are UNTRUSTED: %TEMP%\pb-emulator.json survives crashes AND
   * reboots, and Windows recycles pids aggressively, so a stale entry can point at
   * an unrelated same-user process. We therefore VERIFY each state pid's image is
   * one of ours before killing it (image-enumerated pids are already verified and
   * skip the second check), and never signal our own process. If EVERY state pid
   * DEFINITIVELY fails verification the file is stale — drop it; but when a
   * verification is INDETERMINATE (tasklist itself wedged, imageOfPid → null) the
   * pid may still be a live orphan of ours, so the file is KEPT for a later sweep
   * — dropping it would erase the orphan's only record while killing nothing.
   * Returns the count killed (so callers can tell whether anything of ours was
   * still there) plus the indeterminate flag (so reap keeps the state file too).
   */
  // Set when any image enumeration came back null (tasklist wedged) since the
  // current reap began; only blocks the verified-clean mark, nothing else.
  let enumUnknown = false;
  const killSweep = async (): Promise<{ killed: number; indeterminate: boolean }> => {
    const fromState = parseStatePids(await readFile(paths.emuInfo));
    // Enumerate images CONCURRENTLY, but keep EMU_IMAGES order (supervisor before
    // qemu) so the kill loop below still fires supervisor-first — a killed qemu
    // can't be respawned before the supervisor itself dies.
    const perImage = await Promise.all(EMU_IMAGES.map((img) => pidsByImage(img)));
    if (perImage.some((pids) => pids === null)) enumUnknown = true;
    const fromImage = perImage.flatMap((pids) => pids ?? []);
    const imageSet = new Set(fromImage);

    // Verify each state pid before trusting it.
    const stateVerified: number[] = [];
    let indeterminate = false;
    for (const pid of fromState) {
      if (pid === process.pid) continue; // never TerminateProcess ourselves
      if (imageSet.has(pid)) { stateVerified.push(pid); continue; }
      const image = await imageOfPid(pid);
      if (image === null) { indeterminate = true; continue; } // unknown — don't kill, don't forget
      if (isEmuImage(image)) stateVerified.push(pid);
    }
    // Stale state file: it named pids but NONE are ours (post-reboot pid reuse).
    // Only when every verdict was definitive — an indeterminate pass keeps it.
    if (fromState.length > 0 && stateVerified.length === 0 && !indeterminate) await rm(paths.emuInfo);

    const pids = [...new Set([...fromImage, ...stateVerified])].filter((p) => p !== process.pid);
    for (const pid of pids) await killPid(pid);
    return { killed: pids.length, indeterminate };
  };

  /**
   * Poll the VNC/ws ports until BOTH are free, RE-SWEEPING each pass: a still-held
   * port means a kill hasn't landed yet (or the supervisor respawned qemu), so we
   * kill again rather than returning on a silent failure. Bounded so it can never
   * hang the app.
   *
   * `killed` is the preceding sweep's count. When it killed something, first give
   * those kills the post-kill grace to release their sockets (no re-sweep while
   * polling); only a port still held after the grace falls through to the
   * re-sweep loop. The grace sits INSIDE the settle budget, so stopFast stays
   * bounded by KILL_SETTLE_TIMEOUT_MS. A sweep that killed nothing skips it.
   */
  const settleKilled = async (killed: number): Promise<boolean> => {
    const deadline = Date.now() + KILL_SETTLE_TIMEOUT_MS;
    if (killed > 0) {
      const graceEnd = Math.min(Date.now() + POST_KILL_GRACE_MS, deadline);
      for (;;) {
        if (await portsFree()) return true;
        if (Date.now() >= graceEnd) break;
        await new Promise((r) => setTimeout(r, POST_KILL_POLL_MS));
      }
    }
    for (;;) {
      if (await portsFree()) return true;
      if (Date.now() >= deadline) return false; // give up gracefully; never hang the app
      // If a sweep found NOTHING of ours yet a port is still held, the owner is a
      // FOREIGN process (e.g. a WSL Pebble emulator that mirrors localhost) — we
      // can't free it, so don't burn the full settle budget polling next to it.
      if ((await killSweep()).killed === 0) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  /**
   * Force-reap our stack with NO graceful `pebble kill` first. Used at app startup
   * to clear orphans from a prior session (a crash / Task-Manager "End process" /
   * the old taskkill-timeout bug) BEFORE the first boot — skipping the bundled-
   * interpreter spawn keeps startup snappy. Safe to call pre-boot: there is no
   * legitimate emulator yet, so the image-wide kill can only hit orphans.
   */
  const reap = async (): Promise<void> => {
    verifiedClean = false; // a throw or an unclean pass below leaves it clear
    const gen = spawnGen;
    enumUnknown = false;
    const { killed, indeterminate } = await killSweep();
    // Keep the state file when the sweep couldn't verify its pids (wedged
    // tasklist): they may be live orphans and the file is their only record.
    if (!indeterminate) await rm(paths.emuInfo);
    const free = await settleKilled(killed);
    verifiedClean = free && !indeterminate && !enumUnknown && gen === spawnGen;
  };

  const killAll = async (): Promise<void> => {
    // Nothing spawned since a verified-clean teardown and the ports are still
    // free: there is nothing to kill. Any busy port falls through to the full
    // teardown (and then preflight's foreign-port error if it stays busy).
    if (verifiedClean && (await portsFree())) return;
    // Force-kill OUR stack via direct TerminateProcess (NOT taskkill /T, whose
    // tree-walk times out and silently fails under load — the orphan bug) and
    // settle the ports with re-sweep retry. No graceful `pebble kill` first: the
    // sweep already terminates the supervisor (first, so it can't respawn qemu),
    // qemu, and the state file's pypkjs + websockify, and removes the state file —
    // everything `pebble kill` did — without a bundled-interpreter spawn.
    await reap();
  };

  const preflight = async (): Promise<void> => {
    // Runs ONCE before the boot retry loop, AFTER killAll has freed OUR stack. If
    // the VNC/ws ports are STILL occupied, a FOREIGN process owns them — most
    // commonly a WSL Pebble emulator (WSL2 mirrors localhost to Windows) or a
    // second Pebble Studio instance. emu-control hardcodes -vnc :1 (5901), so we
    // cannot pick alternate ports for v0.0.1; surface a clear, actionable error
    // instead of letting the fresh qemu die on the cryptic "address already in use".
    const [rfb, ws] = await Promise.all([
      checkPortOpen("127.0.0.1", VNC_RFB_PORT),
      checkPortOpen("127.0.0.1", WS_PORT),
    ]);
    if (!rfb && !ws) return;
    const which = [rfb ? String(VNC_RFB_PORT) : null, ws ? String(WS_PORT) : null].filter(Boolean).join(" and ");
    throw new Error(
      `Emulator port ${which} is already in use by another process — likely a WSL Pebble emulator or a second Pebble Studio instance. Close it, then try again.`,
    );
  };

  const ensureKeymap = async (): Promise<void> => {
    // No-op: keymaps are seeded ONCE at first-run provisioning
    // (winSdkProvision.provisionWinSdk), which copies the qemu bundle's
    // pc-bios\keymaps into the WRITABLE persist dir (XDG_DATA_HOME) that
    // pebble-tool resolves SDKs\current against — the correct location. The old
    // per-boot stub targeted winHostPaths().sdkRoot (%LOCALAPPDATA%), which the
    // invocation contract does not use, so it never seeded the keymaps qemu reads.
  };

  return {
    bootControl: (id: PlatformId, incoming?: string | null) => {
      // Stamp the launch time so readBootLog can reject a log left over from a
      // prior run (see readBootLog).
      lastBootAt = Date.now();
      verifiedClean = false; // a new stack is being spawned
      spawnGen += 1;
      const c = pebble(["emu-control", "--emulator", id, "--vnc"]);
      // Snapshot restore: thread the migration URI into THIS spawn's env only
      // (PEBBLE_QEMU_INCOMING) so the patched pebble-tool appends `-incoming <uri>`
      // and the guest restores instead of cold-booting. Inert on a normal boot.
      const env = incoming ? { ...c.env, PEBBLE_QEMU_INCOMING: incoming } : c.env;
      return detachSpawn(c.cmd, c.args, env);
    },
    ensureKeymap,
    preflight,
    diagnose,
    waitForPort,
    waitForEmuInfo,
    deadChild,
    killAll,
    reap,
    restore: impl.restore,
    wipe: async () => { const c = pebble(["wipe"]); await run(c.cmd, c.args, c.env).catch(() => {}); },
    readBootLog: async () => {
      // Guard against mining a STALE error: on windows-native the detached
      // supervisor is spawned with stdio "ignore", so NOTHING currently writes
      // %TEMP%\pebble-emu.log — the file, if present, is left over from an earlier
      // run and its errors don't belong to this boot. Return "" unless the log was
      // written AFTER this attempt's emu-control launch. (If createDriver is later
      // changed to pipe the supervisor's stdio here, a fresh write dates past
      // lastBootAt and surfaces normally.)
      if ((await statMtimeMs(paths.emuLog)) < lastBootAt) return "";
      return readFile(paths.emuLog);
    },
  };
}
