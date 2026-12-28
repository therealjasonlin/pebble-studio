/**
 * sdkController.ts — user-facing Pebble SDK management for the native-Windows
 * track: report the active SDK version, install an uploaded SDK ("Replace &
 * persist"), and reset back to the bundled one.
 *
 * Pebble SDKs ship as an `sdk-core` tree (a `manifest.json` of type "sdk-core"
 * plus per-board firmware), distributed as a `.tar.bz2` archive (e.g.
 * `sdk-core-4.3.tar.bz2`). We accept either an archive (.tar.bz2/.tar.gz/.zip/…)
 * or an already-extracted folder, locate the sdk-core inside it, copy it into the
 * writable persist dir as `SDKs\<version>\sdk-core`, and write the `.active-sdk`
 * override marker that winSdkProvision honours over the bundled SDK. Then we
 * re-run provisioning (which seeds keymaps + points the `current` junction at the
 * new version). A missing/corrupt override silently falls back to the bundle, so
 * a bad upload can never wedge boot, and "Reset to bundled" just drops the marker.
 *
 * The PURE helpers (locateSdkCore) are unit-tested; the orchestrator takes an
 * injectable runner + reprovision fn so it is testable against a tmp dir.
 */

import { win32 as winPath } from "node:path";
import { mkdir, readdir, readFile, rm, cp, stat, writeFile, statfs, realpath, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { WinRuntimeCtx } from "./winRuntime.js";
import { pebbleDataDir, pebbleToolPyExe, sdkBundleRoot } from "./winRuntime.js";
import type { RunResult } from "./BackendDriver.js";
import {
  ACTIVE_SDK_MARKER,
  SDK_COMPLETE_MARKER,
  FW_REFRESH_BOARDS,
  FW_REFRESH_BLOBS,
  isSdkCoreManifestValid,
  parseSdkCoreManifest,
  pickSdkVersion,
  provisionWinSdk,
  readActiveSdkOverride,
  realProvisionFs,
  _resetProvisionState,
  type ProvisionFs,
} from "./winSdkProvision.js";

export type SdkSource = "custom" | "bundled";

export interface SdkInfo {
  /** The SDK version pebble-tool will resolve via `SDKs\current`. */
  version: string;
  /** Whether that version is a user upload (`.active-sdk`) or the shipped bundle. */
  source: SdkSource;
  /** True when the active SDK carries Pebble Studio's full-launcher firmware
   * (unlocked PebbleOS — Settings/Health/full menu). The bundle always has it;
   * a custom upload has it once the overlay below runs (`.full-launcher` marker). */
  fullLauncher: boolean;
}

/** Marker written into a custom SDK version dir once the full-launcher firmware
 * overlay has been applied to it. */
export const FULL_LAUNCHER_MARKER = ".full-launcher";

/** Per-board stash dir name for an uploaded SDK's ORIGINAL qemu firmware, so the
 * full-launcher overlay is reversible. Lives at
 * `<persistSdkRoot>\SDKs\<ver>\.stock-fw\<board>`. */
export const STOCK_FW_STASH = ".stock-fw";

/** Per-board outcome of a full-launcher overlay attempt. `applied` = boards now
 * running our launcher; `skippedNewer` = boards left alone because the SDK's own
 * firmware is newer than ours (never downgrade); `skippedMissing` = boards the
 * bundle or the SDK doesn't ship. */
export interface FullLauncherReport {
  applied: string[];
  skippedNewer: string[];
  skippedMissing: string[];
}

/**
 * Firmware version each board's BUNDLED overlay blobs actually are. The overlay
 * must never DOWNGRADE an uploaded SDK (#8/#11: a 4.17 upload overlaid with these
 * boots old firmware, and 4.17-built .pbws are rejected with "requires a newer
 * version of the Pebble firmware"). Modern boards carry the normal-shell v4.48.3
 * build (coredevices/PebbleOS release v4.48.3); legacy boards carry the 4.9.169
 * sdk-core firmware (health-seeded SPI). Update alongside vendor/pebble-sdk fw.
 */
export const BUNDLED_FW_VERSIONS: Readonly<Record<string, string>> = {
  emery: "4.48.3",
  gabbro: "4.48.3",
  flint: "4.48.3",
  basalt: "4.9.169",
  chalk: "4.9.169",
  diorite: "4.9.169",
};

/**
 * The app-compat SDK-version MINOR each board's BUNDLED overlay firmware
 * ADVERTISES (firmware accepts an app iff app.minor <= this AND major==5 — see
 * PebbleOS app_install_manager.c). Modern boards carry the stock normal-shell
 * v4.48.3 build (PROCESS_INFO_CURRENT_SDK_VERSION_MINOR 0x74 = 116, from
 * pebble/process_management/pebble_process_info.h:195); legacy boards carry the 4.9.169 firmware (minor 86). This is the REAL
 * "will apps be rejected?" signal — a per-board number, not the SDK's release
 * string. Update alongside vendor/pebble-sdk fw. (Major is 5 for all.)
 */
/** pebble-tool reads `pebble/<board>/qemu/qemu.json` (when present) for the qemu
 * machine to run that board's firmware on, instead of guessing from the SDK
 * version. */
export const QEMU_MACHINE_FILE = "qemu.json";
/** Stash entry recording that the SDK shipped no qemu.json of its own. */
const QEMU_MACHINE_ABSENT = "qemu.json.absent";

/**
 * The machine the overlaid v4.48.3 firmware needs, per modern board. These are
 * the new qemu-pebble boards pebble-tool 5.5.1 uses for SDKs newer than 4.9.148.
 * For 4.9.148 and older it guesses legacy machines (emery: pebble-snowy-emery-bb,
 * 16 MiB flash), which can't load the 32 MiB v4.48.3 spi image, so the overlay
 * writes these into qemu.json. Legacy boards keep their machines (their overlay
 * is the 4.9.169 firmware), so they get none.
 */
export const OVERLAY_QEMU_MACHINES: Readonly<Record<string, { machine: string; cpu: string; audio?: boolean }>> = {
  emery: { machine: "pebble-emery", cpu: "cortex-m33", audio: true },
  gabbro: { machine: "pebble-gabbro", cpu: "cortex-m33" },
  flint: { machine: "pebble-flint", cpu: "cortex-m4", audio: true },
};

export const BUNDLED_FW_MINORS: Readonly<Record<string, number>> = {
  emery: 116, gabbro: 116, flint: 116,
  basalt: 86, chalk: 86, diorite: 86,
};

/** Decimal value of PROCESS_INFO_CURRENT_SDK_VERSION_MINOR in a board's
 * pebble_process_info.h (hex `0x..` or decimal), or null when absent/unparseable.
 * PURE. */
export function parseAppSdkMinor(headerText: string): number | null {
  const m = /PROCESS_INFO_CURRENT_SDK_VERSION_MINOR\s+(0x[0-9a-fA-F]+|\d+)/.exec(headerText);
  if (!m) return null;
  const v = m[1].startsWith("0x") ? parseInt(m[1], 16) : parseInt(m[1], 10);
  return Number.isFinite(v) ? v : null;
}

/**
 * True when dotted version `a` is strictly newer than `b` (numeric per segment,
 * missing segments are 0). Unparseable input → false, so callers conservatively
 * keep today's behavior for weird version strings. PURE.
 */
export function isVersionNewer(a: string, b: string): boolean {
  const parse = (v: string): number[] | null =>
    /^\d+(\.\d+)*$/.test(v.trim()) ? v.trim().split(".").map(Number) : null;
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Paths the full-launcher firmware overlay touches (PURE — resolved by caller). */
export interface FullLauncherPaths {
  /** Bundled (full-launcher) sdk-core to copy firmware FROM. */
  bundleSdkCore: string;
  /** The uploaded SDK's sdk-core to copy firmware INTO (replace-only). */
  targetSdkCore: string;
  /** `<persistSdkRoot>\SDKs\<ver>\.full-launcher` marker to stamp on success. */
  marker: string;
  /** pebble-tool's decompressed spi for a board (deleted so it regenerates). */
  decompressedSpi: (board: string) => string;
  /** Per-board stash dir for the SDK's ORIGINAL qemu blobs (revert source).
   * Resolved by the caller to `<persistSdkRoot>\SDKs\<ver>\.stock-fw\<board>`. */
  stashQemuDir: (board: string) => string;
  /** The uploaded SDK's declared version. Informational only now (used in the
   * skip log line) — the never-downgrade gate is driven by `appMinorFor` below,
   * not this release string. */
  uploadVersion?: string;
  /** Per-board app SDK-minor reader for the UPLOADED SDK (from its
   * pebble/<board>/include/pebble_process_info.h). null → unknown, treated as
   * compatible (preserve legacy overlay-when-unknown behavior). This is the real
   * compat signal (app accepted iff app.minor <= fw.minor), superseding the
   * uploadVersion/isVersionNewer manifest heuristic. */
  appMinorFor?: (board: string) => number | null;
}

/**
 * Overlay Pebble Studio's bundled full-launcher firmware (the unlocked-PebbleOS
 * `qemu_micro_flash.bin` + `qemu_spi_flash.bin.bz2` per board) onto an uploaded
 * SDK, so a stock upload doesn't downgrade the watch to the locked sdkshell
 * launcher (no Settings/Health). REPLACE-ONLY: a board is overlaid only when BOTH
 * the bundle has the firmware AND the uploaded SDK already ships that board, so we
 * never inject a board the SDK doesn't know about. Best-effort per board (a
 * missing board is skipped, not fatal). Returns the boards actually overlaid and
 * stamps the `.full-launcher` marker when any were. Injectable fs for testing —
 * mirrors refreshWinSdkFirmware.
 */
export async function applyFullLauncherFirmware(
  fs: ProvisionFs,
  p: FullLauncherPaths,
  log: (msg: string) => void = () => {},
  opts: { force?: boolean; dryRun?: boolean; noStash?: boolean } = {},
): Promise<FullLauncherReport> {
  const { win32: wp } = await import("node:path");
  const applied: string[] = [];
  const skippedNewer: string[] = [];
  const skippedMissing: string[] = [];
  for (const board of FW_REFRESH_BOARDS) {
    // Never make apps un-installable: skip a board whose bundled firmware
    // advertises a LOWER app SDK-minor than the uploaded SDK stamps into apps
    // (firmware accepts an app iff app.minor <= fw.minor). This is the real compat
    // test — not the SDK's release string. `force` bypasses it (still stashes, so
    // it stays reversible). Unknown app-minor (null) → treat as compatible.
    const appMinor = p.appMinorFor?.(board) ?? null;
    const fwMinor = BUNDLED_FW_MINORS[board];
    if (!opts.force && appMinor != null && fwMinor != null && appMinor > fwMinor) {
      skippedNewer.push(board);
      continue;
    }
    const src = wp.join(p.bundleSdkCore, "pebble", board, "qemu");
    const dst = wp.join(p.targetSdkCore, "pebble", board, "qemu");
    if (!(await fs.exists(wp.join(src, FW_REFRESH_BLOBS[0])))) { skippedMissing.push(board); continue; }
    if (!(await fs.exists(dst))) { skippedMissing.push(board); continue; }
    // dryRun: report what WOULD apply, but perform no fs mutation.
    if (!opts.dryRun) {
      // Stash the SDK's OWN blobs BEFORE overwriting so revert can restore them.
      // PER-BLOB guard: stash a blob only when it isn't already stashed. A single
      // blob[0]-only guard was unsafe — a crash between the two copyFiles left a
      // half stash (blob[0] only) that a later apply then trusted, overwriting the
      // still-original blob[1] in dst with launcher bytes that revert could never
      // undo. Per-blob, an interrupted apply re-stashes the missing blob next time,
      // while a fully-stashed board is still never overwritten with overlaid bytes.
      // noStash: the SDK's current blobs are an older Studio overlay, not
      // stock (see isOverlayBuiltIn), so they must never become the revert source.
      const stashDir = p.stashQemuDir(board);
      if (!opts.noStash) {
        await fs.mkdirp(stashDir);
        for (const blob of FW_REFRESH_BLOBS) {
          const cur = wp.join(dst, blob);
          const stashed = wp.join(stashDir, blob);
          if (!(await fs.exists(stashed)) && (await fs.exists(cur))) {
            await fs.copyFile(cur, stashed);
          }
        }
      }
      for (const blob of FW_REFRESH_BLOBS) {
        const s = wp.join(src, blob);
        if (await fs.exists(s)) await fs.copyFile(s, wp.join(dst, blob));
      }
      // Pin the qemu machine the overlaid firmware needs (see OVERLAY_QEMU_MACHINES).
      // Stash the SDK's own qemu.json first, or record that it had none, so
      // revert can put things back exactly.
      const machine = OVERLAY_QEMU_MACHINES[board];
      if (machine) {
        const cur = wp.join(dst, QEMU_MACHINE_FILE);
        const stashed = wp.join(stashDir, QEMU_MACHINE_FILE);
        const absent = wp.join(stashDir, QEMU_MACHINE_ABSENT);
        if (!opts.noStash && !(await fs.exists(stashed)) && !(await fs.exists(absent))) {
          if (await fs.exists(cur)) await fs.copyFile(cur, stashed);
          else await fs.writeText(absent, "1");
        }
        await fs.writeText(cur, JSON.stringify(machine));
      }
      // Drop the stale decompressed spi so pebble-tool regenerates it.
      await fs.remove(p.decompressedSpi(board));
    }
    applied.push(board);
  }
  if (applied.length > 0) {
    if (!opts.dryRun) await fs.writeText(p.marker, "1");
    log(`Applied full PebbleOS launcher firmware (${applied.join(", ")}).`);
  }
  if (skippedNewer.length > 0) {
    log(
      `Apps built with SDK ${p.uploadVersion ?? "(unknown)"} need a firmware newer than ` +
      `Studio's bundled launcher — keeping each board's own firmware on ${skippedNewer.join(", ")}.`,
    );
  }
  return { applied, skippedNewer, skippedMissing };
}

/**
 * Undo a full-launcher overlay by restoring the SDK's OWN firmware from the
 * `.stock-fw` stash. Per board: copy stashed blobs back over the overlaid ones
 * and drop the decompressed spi so it regenerates. Removes the `.full-launcher`
 * marker at the end (always, so state is clean even if no board had a stash). A
 * board with no stash is skipped. Returns the boards actually reverted.
 */
export async function revertFullLauncherFirmware(
  fs: ProvisionFs,
  p: Pick<FullLauncherPaths, "targetSdkCore" | "marker" | "decompressedSpi" | "stashQemuDir">,
  log: (msg: string) => void = () => {},
): Promise<string[]> {
  const { win32: wp } = await import("node:path");
  const reverted: string[] = [];
  for (const board of FW_REFRESH_BOARDS) {
    const stashDir = p.stashQemuDir(board);
    if (!(await fs.exists(wp.join(stashDir, FW_REFRESH_BLOBS[0])))) continue; // nothing stashed
    const dst = wp.join(p.targetSdkCore, "pebble", board, "qemu");
    for (const blob of FW_REFRESH_BLOBS) {
      const s = wp.join(stashDir, blob);
      if (await fs.exists(s)) await fs.copyFile(s, wp.join(dst, blob));
    }
    // qemu.json: restore the SDK's own, or drop ours when it had none. With no
    // record (an overlay from before qemu.json was written) leave it alone.
    const stashedMachine = wp.join(stashDir, QEMU_MACHINE_FILE);
    const absentMachine = wp.join(stashDir, QEMU_MACHINE_ABSENT);
    if (await fs.exists(stashedMachine)) {
      await fs.copyFile(stashedMachine, wp.join(dst, QEMU_MACHINE_FILE));
      await fs.remove(stashedMachine);
    } else if (await fs.exists(absentMachine)) {
      await fs.remove(wp.join(dst, QEMU_MACHINE_FILE));
      await fs.remove(absentMachine);
    }
    await fs.remove(p.decompressedSpi(board));
    reverted.push(board);
  }
  await fs.remove(p.marker);
  if (reverted.length > 0) log(`Reverted to the SDK's own firmware (${reverted.join(", ")}).`);
  return reverted;
}

/**
 * Delete every board's QEMU snapshot bundle for a version
 * (`<persistSdkRoot>\<version>\<board>\.snapshot`). #8/#11: snapshot bundles are
 * keyed on {fwRev, sdkVer, exeStamp} — NOT firmware content — so swapping the
 * SDK in place (upload or reset) could otherwise serve an instant-launch restore
 * of the PREVIOUS firmware. Best-effort: enumerates whatever board dirs exist;
 * a version string that isn't a plain dotted number is refused (path safety).
 */
export async function invalidateVersionSnapshots(
  fs: Pick<ProvisionFs, "list" | "exists" | "remove">,
  persistSdkRoot: string,
  version: string,
): Promise<void> {
  if (!/^\d+(\.\d+)*$/.test(version)) return;
  const verDir = winPath.join(persistSdkRoot, version);
  for (const name of await fs.list(verDir)) {
    const snap = winPath.join(verDir, name, ".snapshot");
    if (await fs.exists(snap)) await fs.remove(snap);
  }
}

// ---------------------------------------------------------------------------
// Pure: locate the sdk-core inside an uploaded folder/extracted archive
// ---------------------------------------------------------------------------

/** Minimal directory probe so locateSdkCore is unit-testable without disk. */
export interface SdkFsProbe {
  /** Directory entry NAMES (not paths); resolve [] when missing/not a dir. */
  list(p: string): Promise<string[]>;
  /** True when the path is a directory. */
  isDir(p: string): Promise<boolean>;
  /** Read a text file; resolve "" when missing. */
  readText(p: string): Promise<string>;
}

/** Real fs implementation of SdkFsProbe. */
export function realSdkFsProbe(): SdkFsProbe {
  return {
    list: async (p) => readdir(p).catch(() => [] as string[]),
    isDir: async (p) => stat(p).then((s) => s.isDirectory()).catch(() => false),
    readText: async (p) => readFile(p, "utf8").catch(() => ""),
  };
}

/**
 * Breadth-first search `root` (up to `maxDepth` levels deep) for the directory
 * that holds an sdk-core `manifest.json` (type "sdk-core"). Returns its path +
 * declared version, or null when none is found. Handles the common shapes: the
 * picked folder IS the sdk-core, or contains `sdk-core\`, or a full
 * `SDKs\<ver>\sdk-core\` tree, or an archive that extracted to any of those.
 */
export async function locateSdkCore(
  probe: SdkFsProbe,
  root: string,
  maxDepth = 5,
): Promise<{ sdkCoreDir: string; version: string } | null> {
  // queue of [dir, depth]; check shallow dirs first so the outermost sdk-core wins.
  const queue: Array<[string, number]> = [[root, 0]];
  while (queue.length > 0) {
    const [dir, depth] = queue.shift()!;
    const parsed = parseSdkCoreManifest(await probe.readText(winPath.join(dir, "manifest.json")));
    if (parsed) return { sdkCoreDir: dir, version: parsed.version };
    if (depth >= maxDepth) continue;
    for (const name of await probe.list(dir)) {
      const child = winPath.join(dir, name);
      if (await probe.isDir(child)) queue.push([child, depth + 1]);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Archive extraction via the bundled interpreter (handles .tar.bz2/.gz/.zip)
// ---------------------------------------------------------------------------

/** True when the picked path looks like an archive we should extract (vs a folder). */
export function looksLikeArchive(p: string): boolean {
  return /\.(tar\.bz2|tbz2|tar\.gz|tgz|tar|bz2|gz|zip)$/i.test(p);
}

/**
 * True when `child` is the same path as, or nested under, `parent` (win32,
 * case-insensitive). Used to keep the install's destructive `rm`+`cp` from
 * ever pointing source and target at the same tree. PURE.
 */
export function isPathInside(parent: string, child: string): boolean {
  const rel = winPath.relative(winPath.resolve(parent), winPath.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !winPath.isAbsolute(rel));
}

/** Unique success token the extractor prints on completion. Distinctive so a
 * stray "ok" in interpreter noise can't be mistaken for success. */
export const EXTRACT_OK_TOKEN = "PB_EXTRACT_OK";

/** Reject an archive whose declared uncompressed size exceeds this (zip-bomb
 * guard). A real Pebble SDK is a few hundred MB; this leaves generous headroom. */
export const MAX_EXTRACT_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * Python snippet that safely extracts an archive to a dir. `tarfile.open`
 * auto-detects bzip2/gzip; `.zip` goes through zipfile. Extraction is hardened
 * against path traversal (zip-slip): tar uses the `filter='data'` mode (Python
 * ≥3.12) and REFUSES to run — rather than silently falling back to an unfiltered
 * extractall — on an interpreter too old to have it; zip sums declared sizes
 * against a ceiling before extracting. Both archive handles are closed via
 * `with`. Prints EXTRACT_OK_TOKEN on success.
 */
export const EXTRACT_PY = [
  "import sys,tarfile,zipfile,os",
  "src,dst=sys.argv[1],sys.argv[2]",
  `MAX=${MAX_EXTRACT_BYTES}`,
  "os.makedirs(dst,exist_ok=True)",
  "if zipfile.is_zipfile(src):",
  "    with zipfile.ZipFile(src) as z:",
  "        if sum(i.file_size for i in z.infolist()) > MAX:",
  "            sys.exit('archive too large to extract safely (possible zip bomb)')",
  "        z.extractall(dst)",
  "else:",
  "    if not hasattr(tarfile,'data_filter'):",
  "        sys.exit('Python too old to extract this archive safely (need >=3.12 tarfile data filter)')",
  "    with tarfile.open(src) as t:",
  "        t.extractall(dst, filter='data')",
  `print('${EXTRACT_OK_TOKEN}')`,
].join("\n");

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

export type RunFn = (cmd: string, args: string[], env?: Record<string, string>) => Promise<RunResult>;

export interface InstallSdkDeps {
  run: RunFn;
  /** Injectable so tests skip the (cached) real provisioning. Defaults to the
   * real reset-cache + provisionWinSdk(ctx). */
  reprovision?: (ctx: WinRuntimeCtx) => Promise<void>;
  onProgress?: (msg: string) => void;
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(() => true).catch(() => false);
}

/** Free bytes an SDK install/extract should keep clear on the persist volume. A
 * Pebble SDK is a few hundred MB and `cp` briefly doubles it. */
const SDK_INSTALL_MIN_FREE_BYTES = 512 * 1024 * 1024;

/**
 * Best-effort free-space guard: throws a clear, user-facing error when the volume
 * holding `dir` has less than `minBytes` free, so a disk-full mid-copy can't leave
 * a torn SDK tree. Silently skips when statfs is unsupported or `dir` is missing —
 * it never blocks an install on an unknowable value.
 */
async function ensureFreeSpace(dir: string, minBytes: number, action: string): Promise<void> {
  const free = await freeBytes(dir);
  if (free !== null && free < minBytes) throw new Error(freeSpaceMessage(free, minBytes, action));
}

/** Free bytes on the volume holding `dir`, or null when statfs can't tell. */
async function freeBytes(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir);
    return s.bsize * s.bavail;
  } catch {
    return null;
  }
}

function freeSpaceMessage(free: number, minBytes: number, action: string): string {
  return `Not enough free disk space to ${action} — ${Math.round(free / 1e6)}MB free, need ~${Math.round(minBytes / 1e6)}MB.`;
}

/**
 * Remove a persisted custom SDK version tree `SDKs\<version>`, asserting it is
 * confined to `<persistSdkRoot>\SDKs` before the recursive delete. A no-op for a
 * non-version-shaped name or a path that escapes the SDK store. Used on reset so a
 * same-version custom upload can't survive under the version dir bundled
 * provisioning re-uses.
 */
async function removeCustomVersionTree(persistSdkRoot: string, version: string): Promise<void> {
  if (!/^\d+(\.\d+)+$/.test(version)) return;
  const sdksRoot = winPath.join(persistSdkRoot, "SDKs");
  const tree = winPath.join(sdksRoot, version);
  // Containment assertion: never delete outside the SDK store.
  if (!isPathInside(sdksRoot, tree) || winPath.resolve(tree) === winPath.resolve(sdksRoot)) return;
  await rm(tree, { recursive: true, force: true }).catch(() => {});
}

/**
 * Steps 1-4 of an SDK install: extract (archive) / locate / copy / validate the
 * SDK at `pickedPath` into a work dir under `.download-tmp`, stamp `.complete`,
 * then rename it into `SDKs\<ver>\sdk-core`, so a failure or a quit never leaves
 * a partial tree under SDKs. Never activates it (no `.active-sdk` write).
 * Returns the imported version.
 */
export async function importSdkCore(
  ctx: WinRuntimeCtx,
  pickedPath: string,
  deps: InstallSdkDeps,
  expectedVersion?: string,
): Promise<string> {
  const log = deps.onProgress ?? (() => {});
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  // Per-import work dir on the persist volume (so the final rename is a same-
  // volume move). It lives under .download-tmp, which the init sweep clears, so
  // a quit mid-import leaves nothing that outlives the next launch. A random id
  // keeps a download's import and an Install from file from sharing it.
  const workDir = winPath.join(persistSdkRoot, ".download-tmp", `import-${randomBytes(6).toString("hex")}`);
  const tmpDir = winPath.join(workDir, "extract");

  await ensureFreeSpace(pebbleDataDir(ctx), SDK_INSTALL_MIN_FREE_BYTES, "install the SDK");

  // 1. Resolve a search root: a folder is searched in place; an archive is
  //    extracted to a scratch dir first (cleaned before + after).
  let searchRoot = pickedPath;
  const isDir = await stat(pickedPath).then((s) => s.isDirectory()).catch(() => false);
  // A folder pick that lives inside our own persist SDK root would make
  // locateSdkCore resolve source === target, and the rm below would destroy the
  // source before the cp. Reject it up front. (An archive extracts to our own
  // scratch dir, which is expected to be inside the persist root.)
  if (isDir && isPathInside(persistSdkRoot, pickedPath)) {
    throw new Error("Pick an SDK from outside Pebble Studio's data folder (that folder is already the app's SDK store).");
  }
  if (!isDir) {
    if (!looksLikeArchive(pickedPath)) {
      throw new Error("Unsupported file — pick a Pebble SDK archive (.tar.bz2 / .zip) or its folder.");
    }
    log("Extracting SDK…");
    await mkdir(tmpDir, { recursive: true });
    const r = await deps.run(pebbleToolPyExe(ctx), ["-c", EXTRACT_PY, pickedPath, tmpDir]);
    if (r.code !== 0 || !r.stdout.includes(EXTRACT_OK_TOKEN)) {
      await rm(workDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      const out = r.stderr || r.stdout || "";
      if (/No space left on device|\[Errno 28\]/i.test(out)) throw await diskFullError(persistSdkRoot, "install the SDK");
      throw new Error(`Couldn't extract the SDK archive: ${lastMeaningfulLine(out)}`);
    }
    searchRoot = tmpDir;
  }

  try {
    // 2. Locate the sdk-core inside the upload.
    const found = await locateSdkCore(realSdkFsProbe(), searchRoot);
    if (!found) {
      throw new Error("No Pebble SDK found in the upload (missing sdk-core/manifest.json).");
    }
    const { sdkCoreDir, version } = found;
    // Verify BEFORE any rm/cp/write so a mismatched archive can't overwrite an
    // existing SDKs\<version> it merely claims to be.
    if (expectedVersion !== undefined && version !== expectedVersion) {
      throw new Error(`The archive's version (${version}) doesn't match the requested version (${expectedVersion}).`);
    }
    // The bundled version's persist copy carries Studio's baked-in firmware and
    // is what the "Active, bundled" row describes. A stock archive of the same
    // version would overwrite it while the row kept saying bundled, with no
    // way back. Refuse it, before any write.
    if (version === (await bundledSdkVersion(ctx))) {
      throw new Error(`SDK ${version} is already bundled with Pebble Studio. Pick a different version.`);
    }

    // 3. Copy it into the persist dir as SDKs\<version>\sdk-core (replace any prior).
    log(`Installing Pebble SDK ${version}…`);
    const target = winPath.join(persistSdkRoot, "SDKs", version, "sdk-core");
    // Defensive: refuse when the located source and the destination overlap, so
    // the rm below can never delete the very tree we're about to copy FROM.
    if (isPathInside(sdkCoreDir, target) || isPathInside(target, sdkCoreDir)) {
      throw new Error("The selected SDK is already installed here — nothing to copy.");
    }
    await ensureFreeSpace(persistSdkRoot, SDK_INSTALL_MIN_FREE_BYTES, "install the SDK");

    // 3a. Copy into the work dir and finish it there: validate, then stamp the
    //     completeness sentinel (so provisioning treats it as a finished install
    //     and never re-copies the bundle over it). A disk-full or a quit here
    //     touches nothing under SDKs.
    const staged = winPath.join(workDir, "sdk-core");
    await cp(sdkCoreDir, staged, { recursive: true });
    const ok = isSdkCoreManifestValid(await readFile(winPath.join(staged, "manifest.json"), "utf8").catch(() => ""), version);
    if (!ok) throw new Error(`SDK copy failed validation (${version}).`);
    await writeFile(winPath.join(staged, SDK_COMPLETE_MARKER), version);

    // 3b. Swap it in with renames. A fresh upload loads as-is / stock, so the
    //     prior install's `.full-launcher` marker and `.stock-fw` stash (SIBLINGS
    //     of sdk-core) go with the old sdk-core: left behind, a same-version
    //     re-upload of a different build would report fullLauncher=true for stock
    //     firmware, and Revert would restore the PREVIOUS build's blobs. They are
    //     moved aside, not deleted, so a failed final rename can put them back.
    //     Other siblings (toolchain) stay.
    //     The aside dir is under .sdk-restore, NOT the swept work dir: if a
    //     put-back fails, or the app quits mid-swap, the previous copy survives
    //     and restorePendingSdks puts it back at the next launch.
    const versionDir = winPath.join(persistSdkRoot, "SDKs", version);
    const createdVersionDir = !(await exists(versionDir));
    await mkdir(versionDir, { recursive: true });
    const aside = winPath.join(persistSdkRoot, SDK_RESTORE_DIR, `${version}-${randomBytes(6).toString("hex")}`);
    await mkdir(aside, { recursive: true });
    const moved: string[] = [];
    try {
      for (const name of SWAPPED_ENTRIES) {
        if (!(await exists(winPath.join(versionDir, name)))) continue;
        await renameRetry(winPath.join(versionDir, name), winPath.join(aside, name));
        moved.push(name);
      }
      await renameRetry(staged, target);
    } catch (e) {
      let restored = true;
      for (const name of moved.reverse()) {
        await renameRetry(winPath.join(aside, name), winPath.join(versionDir, name)).catch(() => { restored = false; });
      }
      if (!restored) {
        // Keep the aside dir: it holds the user's previous copy.
        console.warn(`[sdk] previous SDK ${version} kept at ${aside} after a failed swap: ${String(e)}`);
        throw new Error(
          `Couldn't finish installing SDK ${version}, and its previous copy couldn't be put back yet. ` +
            "It is kept and will be restored the next time Pebble Studio starts.",
        );
      }
      await rm(aside, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      if (createdVersionDir) await rm(versionDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      throw e;
    }
    // The new copy is in place; the previous one is no longer needed. Record
    // that first, so a failed delete (or a quit) leaves an aside dir that
    // restorePendingSdks knows to drop rather than restore.
    await writeFile(winPath.join(aside, SWAP_LANDED_MARKER), version).catch(() => {});
    await rm(aside, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

    // Drop any QEMU snapshot bundles for this version: they may hold a restore
    // image of DIFFERENT firmware bytes under the same key, and an instant-launch
    // restore would boot the old firmware. Best-effort.
    await invalidateVersionSnapshots(realProvisionFs(), persistSdkRoot, version).catch(() => {});
    return version;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOSPC") throw await diskFullError(persistSdkRoot, "install the SDK");
    throw e;
  } finally {
    // The extract and (on failure) the staged copy.
    await rm(workDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Under `<persist>\pebble-sdk`: where an import moves the previous copy aside
 * during its swap. Kept outside .download-tmp so the init sweep never deletes it. */
export const SDK_RESTORE_DIR = ".sdk-restore";
/** Written into an aside dir once the new copy has been renamed into place. */
const SWAP_LANDED_MARKER = ".landed";
/** What an import's swap moves aside from `SDKs\<ver>`. */
const SWAPPED_ENTRIES = ["sdk-core", FULL_LAUNCHER_MARKER, STOCK_FW_STASH] as const;

/**
 * At init, before the download-tmp sweep: settle every swap an import left
 * unfinished (a quit mid-swap, or a put-back that failed). For each
 * `.sdk-restore\<ver>-<id>`: when it carries `.landed`, the new copy is in place
 * and the previous one is dropped. Otherwise every entry the version dir lacks
 * is moved back (the marker and stash, and sdk-core unless a complete one is
 * already there: a half-landed one is replaced). The dir is removed only when
 * nothing in it is still needed. Never throws.
 */
export async function restorePendingSdks(persistSdkRoot: string): Promise<void> {
  const root = winPath.join(persistSdkRoot, SDK_RESTORE_DIR);
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const m = /^(\d+(?:\.\d+)+)-[0-9a-f]+$/.exec(name);
    if (!m) continue;
    const aside = winPath.join(root, name);
    const versionDir = winPath.join(persistSdkRoot, "SDKs", m[1]);
    try {
      if (!(await exists(winPath.join(aside, SWAP_LANDED_MARKER)))) {
        await mkdir(versionDir, { recursive: true });
        let all = true;
        let restored = 0;
        for (const entry of SWAPPED_ENTRIES) {
          const from = winPath.join(aside, entry);
          if (!(await exists(from))) continue;
          const to = winPath.join(versionDir, entry);
          if (entry === "sdk-core") {
            // A complete sdk-core is already back (its put-back worked); a
            // half-landed one without .complete is not a usable SDK, so the
            // complete previous copy replaces it.
            if (await exists(winPath.join(to, SDK_COMPLETE_MARKER))) continue;
            await rm(to, { recursive: true, force: true, maxRetries: 3 });
          } else if (await exists(to)) {
            continue;
          }
          await renameRetry(from, to).then(() => { restored++; }, () => { all = false; });
        }
        if (!all) continue; // try again next launch
        if (restored > 0) console.log(`[sdk] restored the previous SDK ${m[1]} after an unfinished install`);
      }
      await rm(aside, { recursive: true, force: true, maxRetries: 3 });
    } catch (err) {
      console.warn(`[sdk] couldn't settle ${aside}: ${String(err)}`);
    }
  }
}

/** Last non-blank line of interpreter output (a traceback's actual error). */
function lastMeaningfulLine(out: string): string {
  return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? "unknown error";
}

/** The free-space message ensureFreeSpace gives, for a disk that filled mid-way. */
async function diskFullError(dir: string, action: string): Promise<Error> {
  const free = await freeBytes(dir);
  return new Error(
    free !== null
      ? freeSpaceMessage(free, SDK_INSTALL_MIN_FREE_BYTES, action)
      : `Not enough free disk space to ${action}. Free some space and try again.`,
  );
}

/** rename, retried briefly: on Windows a just-written tree can be held for a
 * moment (indexer, antivirus) and the move fails with EPERM/EBUSY. */
async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw e;
      await new Promise((r) => setTimeout(r, 100 * (i + 1)));
    }
  }
}

/**
 * Install an uploaded SDK from `pickedPath` (an archive file or an extracted
 * folder) as the active "Replace & persist" SDK. Returns the installed version.
 * Throws a short, user-facing message when the upload doesn't contain a Pebble
 * SDK or a step fails (callers surface `err.message`).
 */
export async function installCustomSdk(
  ctx: WinRuntimeCtx,
  pickedPath: string,
  deps: InstallSdkDeps,
): Promise<SdkInfo> {
  const log = deps.onProgress ?? (() => {});
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const version = await importSdkCore(ctx, pickedPath, deps);

  // 5. Write the override marker so provisioning prefers this SDK from now on.
  await writeFile(winPath.join(persistSdkRoot, ACTIVE_SDK_MARKER), version);

  // 6. Re-provision (seeds keymaps, points `current` at the new version). The
  //    override marker is written above because provisioning reads it to pick the
  //    version; if provisioning throws, roll the marker back so a failed install
  //    doesn't leave a live-but-broken override armed for the next launch.
  const reprovision = deps.reprovision ?? (async (c: WinRuntimeCtx) => {
    _resetProvisionState();
    await provisionWinSdk(c, { onProgress: log });
  });
  try {
    await reprovision(ctx);
  } catch (e) {
    await rm(winPath.join(persistSdkRoot, ACTIVE_SDK_MARKER), { force: true }).catch(() => {});
    throw e;
  }

  return currentSdkInfo(ctx);
}

/** Report the active SDK version, whether it's a user upload or the bundle, and
 * whether it carries the full-launcher firmware. */
export async function currentSdkInfo(ctx: WinRuntimeCtx): Promise<SdkInfo> {
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const fs = realProvisionFs();
  const override = await readActiveSdkOverride(fs, persistSdkRoot);
  if (override) {
    const fullLauncher =
      (await fs.exists(winPath.join(persistSdkRoot, "SDKs", override, FULL_LAUNCHER_MARKER))) ||
      (await isOverlayBuiltIn(ctx, override));
    return { version: override, source: "custom", fullLauncher };
  }
  // The bundled SDK always ships the full-launcher firmware.
  const bundleVersion = pickSdkVersion(await fs.list(winPath.join(sdkBundleRoot(ctx), "SDKs")));
  return { version: bundleVersion ?? "unknown", source: "bundled", fullLauncher: true };
}

/**
 * Resolve the FullLauncherPaths for the currently-active CUSTOM SDK. Throws a
 * user-facing error when no custom SDK is active — the bundled SDK is always
 * full-launcher, so there is nothing to toggle.
 */
async function activeCustomSdkPaths(
  ctx: WinRuntimeCtx,
): Promise<{ version: string; persistSdkRoot: string; paths: FullLauncherPaths }> {
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const version = await readActiveSdkOverride(realProvisionFs(), persistSdkRoot);
  if (!version) {
    throw new Error("Upload a custom SDK first — the bundled SDK already has the full launcher.");
  }
  return { version, persistSdkRoot, paths: await customSdkPaths(ctx, persistSdkRoot, version) };
}

/** FullLauncherPaths for the persisted SDK `version` (caller validated it). */
async function customSdkPaths(ctx: WinRuntimeCtx, persistSdkRoot: string, version: string): Promise<FullLauncherPaths> {
  const bundleVersion = pickSdkVersion(await realProvisionFs().list(winPath.join(sdkBundleRoot(ctx), "SDKs")));
  return {
    bundleSdkCore: bundleVersion ? winPath.join(sdkBundleRoot(ctx), "SDKs", bundleVersion, "sdk-core") : "",
    targetSdkCore: winPath.join(persistSdkRoot, "SDKs", version, "sdk-core"),
    marker: winPath.join(persistSdkRoot, "SDKs", version, FULL_LAUNCHER_MARKER),
    decompressedSpi: (board) => winPath.join(persistSdkRoot, version, board, "qemu_spi_flash.bin"),
    stashQemuDir: (board) => winPath.join(persistSdkRoot, "SDKs", version, STOCK_FW_STASH, board),
    uploadVersion: version,
    appMinorFor: (board) => {
      // The uploaded SDK stamps this board's app SDK-minor from its own
      // pebble/<board>/include/pebble_process_info.h — the real "will apps be
      // rejected?" number. Missing/unreadable → null (treated as compatible).
      const hdr = winPath.join(
        persistSdkRoot, "SDKs", version, "sdk-core",
        "pebble", board, "include", "pebble_process_info.h",
      );
      try {
        return parseAppSdkMinor(readFileSync(hdr, "utf8"));
      } catch {
        return null;
      }
    },
  };
}

/** Apply the full-launcher overlay to the active custom SDK on demand, then drop
 * its snapshots (firmware changed). Returns the per-board report + refreshed info. */
export async function applyFullLauncherToActiveSdk(
  ctx: WinRuntimeCtx,
  deps: { onProgress?: (msg: string) => void; force?: boolean; dryRun?: boolean } = {},
): Promise<{ report: FullLauncherReport; info: SdkInfo }> {
  const log = deps.onProgress ?? (() => {});
  const { version, persistSdkRoot, paths } = await activeCustomSdkPaths(ctx);
  const noStash = await isOverlayBuiltIn(ctx, version);
  try {
    const report = await applyFullLauncherFirmware(realProvisionFs(), paths, log, { force: deps.force, dryRun: deps.dryRun, noStash });
    return { report, info: await currentSdkInfo(ctx) };
  } finally {
    // Firmware bytes may have changed even on a partial/throwing apply — drop
    // snapshots on ALL paths so no stale restore can boot pre-toggle firmware.
    // dryRun mutates nothing, so leave the snapshots intact.
    if (!deps.dryRun) {
      await invalidateVersionSnapshots(realProvisionFs(), persistSdkRoot, version).catch(() => {});
    }
  }
}

/** Revert the active custom SDK to its own firmware, then drop its snapshots.
 * Returns the reverted boards + refreshed info. */
export async function revertFullLauncherOnActiveSdk(
  ctx: WinRuntimeCtx,
  deps: { onProgress?: (msg: string) => void } = {},
): Promise<{ reverted: string[]; info: SdkInfo }> {
  const log = deps.onProgress ?? (() => {});
  const { version, persistSdkRoot, paths } = await activeCustomSdkPaths(ctx);
  if (await isOverlayBuiltIn(ctx, version)) {
    throw new Error(`SDK ${version} has Full-featured firmware built in, with no stock firmware to switch back to.`);
  }
  try {
    const reverted = await revertFullLauncherFirmware(realProvisionFs(), paths, log);
    return { reverted, info: await currentSdkInfo(ctx) };
  } finally {
    // Firmware bytes may have changed even on a partial/throwing revert — drop
    // snapshots on ALL paths so no stale restore can boot pre-toggle firmware.
    await invalidateVersionSnapshots(realProvisionFs(), persistSdkRoot, version).catch(() => {});
  }
}

/**
 * Drop the user override and return to the bundled SDK. Removes the marker AND
 * the custom version tree it named, then re-provisions so `current` points back
 * at a FRESH bundled copy.
 *
 * Deleting the custom tree is essential, not just cleanup: an upload declaring
 * the SAME version as the bundle overwrote `SDKs\<bundleVer>\sdk-core` — the very
 * dir bundled provisioning re-uses. Left in place, provisioning would find a
 * valid same-version manifest, SKIP the copy, and keep serving custom files while
 * reporting `source: "bundled"`. Wiping it forces a clean re-provision from the
 * bundle (and reclaims the hundreds of MB of a non-colliding custom version too).
 */
export async function resetToBundledSdk(
  ctx: WinRuntimeCtx,
  deps: { reprovision?: (ctx: WinRuntimeCtx) => Promise<void>; onProgress?: (msg: string) => void } = {},
): Promise<SdkInfo> {
  const log = deps.onProgress ?? (() => {});
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const marker = winPath.join(persistSdkRoot, ACTIVE_SDK_MARKER);
  // Read the named version BEFORE dropping the marker so we know which tree to wipe.
  const customVersion = (await readFile(marker, "utf8").catch(() => "")).trim();
  if (await exists(marker)) await rm(marker, { force: true }).catch(() => {});
  if (customVersion) await removeCustomVersionTree(persistSdkRoot, customVersion);
  // Snapshots for the dropped custom version AND the bundle version we're
  // returning to may both hold pre-reset firmware images — drop them so the
  // next launch cold-boots the freshly provisioned firmware (see install).
  const snapFs = realProvisionFs();
  if (customVersion) await invalidateVersionSnapshots(snapFs, persistSdkRoot, customVersion).catch(() => {});
  const bundleVersion = pickSdkVersion(await snapFs.list(winPath.join(sdkBundleRoot(ctx), "SDKs")));
  if (bundleVersion) await invalidateVersionSnapshots(snapFs, persistSdkRoot, bundleVersion).catch(() => {});
  const reprovision = deps.reprovision ?? (async (c: WinRuntimeCtx) => {
    _resetProvisionState();
    await provisionWinSdk(c, { onProgress: log });
  });
  await reprovision(ctx);
  return currentSdkInfo(ctx);
}

/**
 * Startup migration: drop an `.active-sdk` that names the BUNDLED version. Only an
 * older Studio writes one (its bundle was 4.9.169 and it accepted a 4.44 upload;
 * uploads of the bundled version are refused now). Left alone, provisioning keeps
 * serving that upload's stock firmware while the picker shows it as the bundled
 * SDK with Full-featured included, and offers no switch or Use. Same effect as
 * Reset to bundled, minus the re-provision (the caller provisions next). Returns
 * the dropped version, or null when there was nothing to drop.
 */
export async function dropBundledVersionOverride(ctx: WinRuntimeCtx): Promise<string | null> {
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const version = await readActiveSdkOverride(realProvisionFs(), persistSdkRoot);
  if (!version || version !== (await bundledSdkVersion(ctx))) return null;
  await rm(winPath.join(persistSdkRoot, ACTIVE_SDK_MARKER), { force: true });
  await removeCustomVersionTree(persistSdkRoot, version);
  // The firmware changes, so drop each board's flash image as a firmware switch
  // does (applyFullLauncherFirmware): booting new firmware on the old image works
  // but its first boot takes close to a minute longer. The board's other state (timeline, app cache) stays.
  for (const board of await readdir(winPath.join(persistSdkRoot, version)).catch(() => [] as string[])) {
    if (!/^[a-z_]+$/.test(board)) continue;
    await rm(winPath.join(persistSdkRoot, version, board, "qemu_spi_flash.bin"), { force: true }).catch(() => {});
  }
  await invalidateVersionSnapshots(realProvisionFs(), persistSdkRoot, version).catch(() => {});
  return version;
}

/**
 * Which app SDK minor the running firmware on `board` accepts, for explaining a
 * refused install (see installHint.ts). The bundled SDK and a Full-featured custom
 * SDK run Studio's firmware (BUNDLED_FW_MINORS; the overlay only replaces a board's
 * firmware with one at least as new); a stock custom SDK runs its own, whose minor
 * its pebble_process_info.h states.
 */
export async function firmwareAppMinor(ctx: WinRuntimeCtx, board: string): Promise<{
  activeSdk: string; activeIsBundled: boolean; fwMinor: number | null;
  bundledSdk: string; bundledMinor: number | null; canFullFeatured: boolean;
}> {
  const info = await currentSdkInfo(ctx);
  const bundledSdk = (await bundledSdkVersion(ctx)) ?? "";
  const bundledMinor = BUNDLED_FW_MINORS[board] ?? null;
  if (info.source === "bundled") {
    return { activeSdk: info.version, activeIsBundled: true, fwMinor: bundledMinor, bundledSdk, bundledMinor, canFullFeatured: false };
  }
  const hdr = winPath.join(pebbleDataDir(ctx), "pebble-sdk", "SDKs", info.version, "sdk-core", "pebble", board, "include", "pebble_process_info.h");
  const own = parseAppSdkMinor(await readFile(hdr, "utf8").catch(() => ""));
  const known = [own, bundledMinor].filter((v): v is number => v !== null);
  const fwMinor = info.fullLauncher ? (known.length ? Math.max(...known) : null) : own;
  const canFullFeatured = !info.fullLauncher && bundledMinor !== null && !(await isOverlayBuiltIn(ctx, info.version));
  return { activeSdk: info.version, activeIsBundled: false, fwMinor, bundledSdk, bundledMinor, canFullFeatured };
}

// ---------------------------------------------------------------------------
// SDK picker: list / use / remove
// ---------------------------------------------------------------------------

const SDK_VERSION_RE = /^\d+(\.\d+)+$/;

async function bundledSdkVersion(ctx: WinRuntimeCtx): Promise<string | null> {
  return pickSdkVersion(await realProvisionFs().list(winPath.join(sdkBundleRoot(ctx), "SDKs")));
}

/**
 * `.fw-rev` tags Studio has shipped on its bundled sdk-core (v2.x to v3.2.0),
 * from the handoff and plan docs. v3.2.0 wrote `normal-shell-417-1`.
 */
export const PAST_STUDIO_FW_REVS: readonly string[] = [
  "freeze-fix-1",
  "launcher-unlock-1",
  "legacy-health-1",
  "normal-shell-417-1",
];

/**
 * True for a persisted SDK whose firmware IS a Studio overlay with no stock
 * firmware behind it: an older Studio's provisioned copy of its own bundle (an
 * upgrader's `SDKs\4.9.169`). Its sdk-core `.fw-rev` carries a Studio tag (a
 * past one, or the current bundle's), and it has no `.stock-fw` stash (an
 * overlay Studio applied to a stock SDK always stashes first). Never the bundled
 * version. Such a tree is Full-featured with nothing to switch back to.
 */
export async function isOverlayBuiltIn(ctx: WinRuntimeCtx, version: string): Promise<boolean> {
  if (!SDK_VERSION_RE.test(version)) return false;
  const bundled = await bundledSdkVersion(ctx);
  if (version === bundled) return false;
  const verDir = winPath.join(pebbleDataDir(ctx), "pebble-sdk", "SDKs", version);
  const rev = (await readFile(winPath.join(verDir, "sdk-core", ".fw-rev"), "utf8").catch(() => "")).trim();
  if (!rev) return false;
  const bundleRev = bundled
    ? (await readFile(winPath.join(sdkBundleRoot(ctx), "SDKs", bundled, "sdk-core", ".fw-rev"), "utf8").catch(() => "")).trim()
    : "";
  if (!PAST_STUDIO_FW_REVS.includes(rev) && rev !== bundleRev) return false;
  return !(await exists(winPath.join(verDir, STOCK_FW_STASH)));
}

/** SDKs on disk under `<persist>\pebble-sdk\SDKs` whose tree is complete (has the
 * `.complete` marker — a half download/copy is skipped). The bundled version always
 * counts as full-launcher; others per their `.full-launcher` marker. */
export async function listLocalSdks(ctx: WinRuntimeCtx): Promise<{ version: string; fullLauncher: boolean; builtIn: boolean }[]> {
  const fs = realProvisionFs();
  const sdksRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk", "SDKs");
  const bundled = await bundledSdkVersion(ctx);
  const out: { version: string; fullLauncher: boolean; builtIn: boolean }[] = [];
  for (const name of await fs.list(sdksRoot)) {
    if (!SDK_VERSION_RE.test(name)) continue;
    if (!(await fs.exists(winPath.join(sdksRoot, name, "sdk-core", SDK_COMPLETE_MARKER)))) continue;
    const builtIn = await isOverlayBuiltIn(ctx, name);
    const fullLauncher = name === bundled || builtIn || (await fs.exists(winPath.join(sdksRoot, name, FULL_LAUNCHER_MARKER)));
    out.push({ version: name, fullLauncher, builtIn });
  }
  return out;
}

/**
 * Re-apply the bundle's full-launcher overlay to the persisted SDK `version` when
 * it carries FULL_LAUNCHER_MARKER and its `.fw-rev` differs from the BUNDLED
 * sdk-core's `.fw-rev` (the single source of truth for the overlay revision), then
 * stamp the new rev and drop that version's snapshots. No-op (false) when the
 * bundle has no rev (logged; never stamps ""), the tree isn't marked, or it's current.
 */
export async function reapplyOverlayIfStale(
  ctx: WinRuntimeCtx,
  version: string,
  log: (m: string) => void = () => {},
): Promise<boolean> {
  if (!SDK_VERSION_RE.test(version)) return false;
  const fs = realProvisionFs();
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const paths = await customSdkPaths(ctx, persistSdkRoot, version);
  const builtIn = await isOverlayBuiltIn(ctx, version);
  if (!builtIn && !(await fs.exists(paths.marker))) return false;
  const bundleRev = paths.bundleSdkCore
    ? (await readFile(winPath.join(paths.bundleSdkCore, ".fw-rev"), "utf8").catch(() => "")).trim()
    : "";
  if (!bundleRev) {
    console.log(`[sdk] bundled .fw-rev missing/empty; not re-applying the overlay to SDK ${version}.`);
    return false;
  }
  const targetRevPath = winPath.join(paths.targetSdkCore, ".fw-rev");
  const targetRev = (await readFile(targetRevPath, "utf8").catch(() => "")).trim();
  if (targetRev === bundleRev) return false;
  // Assume firmware changed until the report says nothing was applied, so a
  // throwing (partial) apply still drops the snapshots.
  let changed = true;
  try {
    const report = await applyFullLauncherFirmware(fs, paths, log, { noStash: builtIn });
    if (report.applied.length === 0) {
      changed = false;
      return false;
    }
    await writeFile(targetRevPath, bundleRev);
    return true;
  } finally {
    // Firmware bytes changed: no stale snapshot restore. Nothing applied means
    // the snapshots still match, so keep them (no cold boot every launch).
    if (changed) await invalidateVersionSnapshots(fs, persistSdkRoot, version).catch(() => {});
  }
}

/**
 * Make an already-downloaded SDK the active one (or return to the bundled one).
 * When `fullFeatured` and the target's `.fw-rev` differs from the bundle's, the
 * bundle's full-launcher overlay is re-applied first and `.fw-rev` stamped, so an
 * upgrading user's old overlay (e.g. v4.13) is refreshed before boot. The caller
 * has already torn the emulator down.
 */
export async function useSdk(
  ctx: WinRuntimeCtx,
  version: string,
  opts: { fullFeatured: boolean; onProgress?: (m: string) => void; reprovision?: (c: WinRuntimeCtx) => Promise<void> },
): Promise<SdkInfo> {
  if (!SDK_VERSION_RE.test(version)) throw new Error(`Invalid SDK version "${version}".`);
  const log = opts.onProgress ?? (() => {});
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  const markerPath = winPath.join(persistSdkRoot, ACTIVE_SDK_MARKER);
  const bundled = await bundledSdkVersion(ctx);
  const toBundled = version === bundled;

  if (!toBundled) {
    const local = await listLocalSdks(ctx);
    if (!local.some((l) => l.version === version)) throw new Error(`SDK ${version} is not downloaded.`);
    if (opts.fullFeatured) await reapplyOverlayIfStale(ctx, version, log);
  }

  const previous = await readFile(markerPath, "utf8").catch(() => null);
  if (toBundled) await rm(markerPath, { force: true }).catch(() => {});
  else await writeFile(markerPath, version);
  const reprovision = opts.reprovision ?? (async (c: WinRuntimeCtx) => {
    _resetProvisionState();
    await provisionWinSdk(c, { onProgress: log });
  });
  try {
    await reprovision(ctx);
  } catch (e) {
    // Don't leave a live-but-broken selection armed for the next launch.
    if (previous === null) await rm(markerPath, { force: true }).catch(() => {});
    else await writeFile(markerPath, previous).catch(() => {});
    throw e;
  }
  return currentSdkInfo(ctx);
}

/** Delete one downloaded SDK tree `SDKs\<ver>` (never the active or bundled one),
 * after a realpath containment check against `SDKs`. */
export async function removeSdk(ctx: WinRuntimeCtx, version: string): Promise<void> {
  if (!SDK_VERSION_RE.test(version)) throw new Error(`Invalid SDK version "${version}".`);
  const persistSdkRoot = winPath.join(pebbleDataDir(ctx), "pebble-sdk");
  if (version === (await bundledSdkVersion(ctx))) throw new Error("The bundled SDK can't be removed.");
  if (version === (await readActiveSdkOverride(realProvisionFs(), persistSdkRoot))) {
    throw new Error("The active SDK can't be removed. Switch to another SDK first.");
  }
  // A previous copy an unfinished import kept aside would otherwise be put
  // back by the next init, resurrecting the SDK the user just removed.
  const restoreRoot = winPath.join(persistSdkRoot, SDK_RESTORE_DIR);
  for (const name of await readdir(restoreRoot).catch(() => [] as string[])) {
    if (!name.startsWith(`${version}-`) || !/^[0-9a-f]+$/.test(name.slice(version.length + 1))) continue;
    await rm(winPath.join(restoreRoot, name), { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
  const sdksRoot = winPath.join(persistSdkRoot, "SDKs");
  const tree = winPath.join(sdksRoot, version);
  if (!(await exists(tree))) return;
  const [realRoot, realTree] = await Promise.all([realpath(sdksRoot), realpath(tree)]);
  if (!isPathInside(realRoot, realTree) || winPath.resolve(realTree) === winPath.resolve(realRoot)) {
    throw new Error("Refusing to remove an SDK outside Pebble Studio's SDK folder.");
  }
  await rm(tree, { recursive: true, force: true, maxRetries: 3 });
  await invalidateVersionSnapshots(realProvisionFs(), persistSdkRoot, version).catch(() => {});
}
