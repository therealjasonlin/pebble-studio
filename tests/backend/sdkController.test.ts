import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { win32 as winPath } from "node:path";
import {
  locateSdkCore,
  importSdkCore,
  looksLikeArchive,
  applyFullLauncherFirmware,
  revertFullLauncherFirmware,
  isPathInside,
  isVersionNewer,
  parseAppSdkMinor,
  BUNDLED_FW_MINORS,
  BUNDLED_FW_VERSIONS,
  invalidateVersionSnapshots,
  listLocalSdks,
  useSdk,
  reapplyOverlayIfStale,
  removeSdk,
  dropBundledVersionOverride,
  firmwareAppMinor,
  restorePendingSdks,
  currentSdkInfo,
  revertFullLauncherOnActiveSdk,
  STOCK_FW_STASH,
  EXTRACT_PY,
  EXTRACT_OK_TOKEN,
  OVERLAY_QEMU_MACHINES,
  QEMU_MACHINE_FILE,
  type SdkFsProbe,
} from "../../src/main/backend/sdkController.js";
import {
  FW_REFRESH_BOARDS,
  FW_REFRESH_BLOBS,
  type ProvisionFs,
} from "../../src/main/backend/winSdkProvision.js";

/** In-memory probe. `dirs` maps a dir path → its entry names; `files` maps a
 * file path → its text. Paths are win32 (backslash), matching winPath.join. */
function probe(model: { dirs?: Record<string, string[]>; files?: Record<string, string> }): SdkFsProbe {
  const dirs = model.dirs ?? {};
  const files = model.files ?? {};
  return {
    list: async (p) => dirs[p] ?? [],
    isDir: async (p) => p in dirs,
    readText: async (p) => files[p] ?? "",
  };
}

const sdkCoreManifest = (ver: string) => JSON.stringify({ type: "sdk-core", version: ver });

describe("looksLikeArchive", () => {
  it("accepts the formats Pebble SDKs ship as", () => {
    for (const f of ["sdk-core-4.3.tar.bz2", "x.tbz2", "x.tar.gz", "x.tgz", "x.tar", "x.zip", "X.TAR.BZ2"]) {
      expect(looksLikeArchive(f)).toBe(true);
    }
  });
  it("rejects non-archives (a folder path or a stray file)", () => {
    for (const f of ["C:\\Users\\me\\sdk-folder", "manifest.json", "readme.txt", "app.pbw"]) {
      expect(looksLikeArchive(f)).toBe(false);
    }
  });
});

describe("isPathInside (self-delete / containment guard)", () => {
  it("treats an identical path as inside (source === target must be rejected)", () => {
    expect(isPathInside("C:\\data\\SDKs\\4.3\\sdk-core", "C:\\data\\SDKs\\4.3\\sdk-core")).toBe(true);
  });
  it("detects a nested child", () => {
    expect(isPathInside("C:\\data\\pebble-sdk", "C:\\data\\pebble-sdk\\SDKs\\4.3\\sdk-core")).toBe(true);
  });
  it("is case-insensitive and separator-tolerant (win32)", () => {
    expect(isPathInside("C:\\Data\\Pebble-SDK", "c:\\data\\pebble-sdk\\SDKs")).toBe(true);
  });
  it("rejects a sibling / unrelated path", () => {
    expect(isPathInside("C:\\data\\pebble-sdk", "C:\\data\\other")).toBe(false);
    expect(isPathInside("C:\\data\\SDKs\\4.3", "C:\\Downloads\\sdk")).toBe(false);
  });
  it("rejects a parent (child is above, not inside)", () => {
    expect(isPathInside("C:\\data\\pebble-sdk\\SDKs", "C:\\data\\pebble-sdk")).toBe(false);
  });
});

describe("EXTRACT_PY (hardened archive extraction)", () => {
  it("prints the unique success token and requires it, not a loose 'ok'", () => {
    expect(EXTRACT_OK_TOKEN).toBe("PB_EXTRACT_OK");
    expect(EXTRACT_PY).toContain(`print('${EXTRACT_OK_TOKEN}')`);
  });
  it("has NO unfiltered extractall fallback (drops the zip-slip path)", () => {
    // The old code had `except TypeError: t.extractall(dst)` — an unfiltered
    // extraction. It must be gone; only the filtered form remains.
    expect(EXTRACT_PY).not.toContain("except TypeError");
    expect(EXTRACT_PY).toContain("filter='data'");
  });
  it("fails loudly on an interpreter too old for the tar data filter", () => {
    expect(EXTRACT_PY).toContain("hasattr(tarfile,'data_filter')");
    expect(EXTRACT_PY).toContain("Python too old");
  });
  it("closes both archive handles via `with` and guards zip size", () => {
    expect(EXTRACT_PY).toContain("with zipfile.ZipFile(src) as z:");
    expect(EXTRACT_PY).toContain("with tarfile.open(src) as t:");
    expect(EXTRACT_PY).toContain("possible zip bomb");
  });
});

describe("locateSdkCore", () => {
  it("finds the sdk-core when the picked folder IS the sdk-core", async () => {
    const root = "C:\\up";
    const p = probe({
      dirs: { [root]: [] },
      files: { [winPath.join(root, "manifest.json")]: sdkCoreManifest("4.3") },
    });
    expect(await locateSdkCore(p, root)).toEqual({ sdkCoreDir: root, version: "4.3" });
  });

  it("finds a nested SDKs\\<ver>\\sdk-core tree (what an archive extracts to)", async () => {
    const root = "C:\\up";
    const sdks = winPath.join(root, "SDKs");
    const verDir = winPath.join(sdks, "4.9.169");
    const core = winPath.join(verDir, "sdk-core");
    const p = probe({
      dirs: { [root]: ["SDKs"], [sdks]: ["4.9.169"], [verDir]: ["sdk-core"], [core]: [] },
      files: { [winPath.join(core, "manifest.json")]: sdkCoreManifest("4.9.169") },
    });
    expect(await locateSdkCore(p, root)).toEqual({ sdkCoreDir: core, version: "4.9.169" });
  });

  it("returns null when there is no sdk-core manifest anywhere", async () => {
    const root = "C:\\up";
    const sub = winPath.join(root, "docs");
    const p = probe({
      dirs: { [root]: ["docs"], [sub]: [] },
      files: { [winPath.join(sub, "manifest.json")]: JSON.stringify({ type: "toolchain", version: "1.0" }) },
    });
    expect(await locateSdkCore(p, root)).toBeNull();
  });

  it("respects the depth bound (deeply buried sdk-core past maxDepth is not found)", async () => {
    // root/a/b/c/sdk-core/manifest.json is 4 levels deep; maxDepth 2 → not found.
    const root = "C:\\up";
    const a = winPath.join(root, "a");
    const b = winPath.join(a, "b");
    const c = winPath.join(b, "c");
    const core = winPath.join(c, "sdk-core");
    const p = probe({
      dirs: { [root]: ["a"], [a]: ["b"], [b]: ["c"], [c]: ["sdk-core"], [core]: [] },
      files: { [winPath.join(core, "manifest.json")]: sdkCoreManifest("4.3") },
    });
    expect(await locateSdkCore(p, root, 2)).toBeNull();
    // With a generous bound it IS found.
    expect(await locateSdkCore(p, root, 5)).toEqual({ sdkCoreDir: core, version: "4.3" });
  });
});

// ---------------------------------------------------------------------------
// applyFullLauncherFirmware (overlay bundled full-launcher fw onto an upload)
// ---------------------------------------------------------------------------

/** Minimal ProvisionFs recording copyFile/remove/writeText; `present` seeds
 * existing files+dirs. Only the methods applyFullLauncherFirmware uses are real. */
function fakeFwFs(present: string[]): ProvisionFs & { calls: string[]; has: (p: string) => boolean } {
  const set = new Set(present);
  const calls: string[] = [];
  return {
    calls,
    has: (p) => set.has(p),
    async exists(p) { return set.has(p); },
    async copyFile(s, d) { calls.push(`copy ${s} -> ${d}`); set.add(d); },
    async remove(p) { calls.push(`remove ${p}`); set.delete(p); },
    async writeText(p, _c) { calls.push(`write ${p}`); set.add(p); },
    async readText() { return ""; },
    async list() { return []; },
    async mkdirp() {},
    async copyTree() {},
    async ensureJunction() {},
  };
}

describe("applyFullLauncherFirmware", () => {
  const BUNDLE = "C:\\b\\sdk-core";
  const TARGET = "C:\\t\\sdk-core";
  const MARKER = "C:\\t\\.full-launcher";
  const paths = {
    bundleSdkCore: BUNDLE,
    targetSdkCore: TARGET,
    marker: MARKER,
    decompressedSpi: (board: string) => `C:\\spi\\${board}\\qemu_spi_flash.bin`,
    stashQemuDir: (board: string) => `C:\\t\\.stock-fw\\${board}`,
  };
  const STASH = (b: string) => winPath.join("C:\\t\\.stock-fw", b);
  const srcQemu = (b: string) => winPath.join(BUNDLE, "pebble", b, "qemu");
  const dstQemu = (b: string) => winPath.join(TARGET, "pebble", b, "qemu");
  /** Seed: bundle has both blobs for every board; target ships every board's qemu dir. */
  const fullPresent = (): string[] => {
    const ps: string[] = [];
    for (const b of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) ps.push(winPath.join(srcQemu(b), blob));
      ps.push(dstQemu(b)); // dst qemu dir exists (replace-only requires it)
    }
    return ps;
  };

  it("overlays both blobs onto every board, drops stale spi, and stamps the marker", async () => {
    const fs = fakeFwFs(fullPresent());
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]);
    for (const b of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) {
        expect(fs.calls).toContain(`copy ${winPath.join(srcQemu(b), blob)} -> ${winPath.join(dstQemu(b), blob)}`);
      }
      expect(fs.calls).toContain(`remove C:\\spi\\${b}\\qemu_spi_flash.bin`);
    }
    expect(fs.calls).toContain(`write ${MARKER}`);
    expect(fs.has(MARKER)).toBe(true);
  });

  it("is REPLACE-ONLY: skips a board the uploaded SDK doesn't ship (dst qemu dir absent)", async () => {
    // Drop emery's dst qemu dir → emery should be skipped, the rest overlaid.
    const present = fullPresent().filter((p) => p !== dstQemu("emery"));
    const fs = fakeFwFs(present);
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).not.toContain("emery");
    expect(r.skippedMissing).toContain("emery");
    expect(r.applied.length).toBe(FW_REFRESH_BOARDS.length - 1);
    expect(fs.calls.some((c) => c.includes(`\\emery\\`))).toBe(false);
  });

  it("skips a board the bundle lacks firmware for, without failing", async () => {
    // Remove chalk's bundle micro-flash blob → chalk skipped.
    const present = fullPresent().filter((p) => p !== winPath.join(srcQemu("chalk"), FW_REFRESH_BLOBS[0]));
    const fs = fakeFwFs(present);
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).not.toContain("chalk");
    expect(r.skippedMissing).toContain("chalk");
  });

  it("writes no marker and returns [] when nothing can be overlaid", async () => {
    const fs = fakeFwFs([]); // empty: no bundle blobs, no dst dirs
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).toEqual([]);
    expect(fs.calls.some((c) => c.startsWith("write"))).toBe(false);
  });

  // ── #8/#11 fix (v3.0.11): never make apps un-installable ──────────────────
  // The overlay keeps the unlocked launcher, but the bundled blobs advertise a
  // pinned app SDK-minor (modern 116, legacy 86 — BUNDLED_FW_MINORS). Firmware
  // accepts an app iff app.minor <= fw.minor (app_install_manager.c). So the gate
  // compares the UPLOADED SDK's per-board app-minor against the bundled firmware's
  // minor — the real "would apps be rejected?" test — NOT the SDK release string.
  it("gates on app-minor: a 4.17-style SDK (modern app 116, legacy 86) is fully compatible", async () => {
    const fs = fakeFwFs(fullPresent());
    // emery/gabbro/flint app-minor 116 <= fw 116; basalt/chalk/diorite 86 <= 86.
    const r = await applyFullLauncherFirmware(fs, {
      ...paths,
      appMinorFor: (b) => (["emery", "gabbro", "flint"].includes(b) ? 116 : 86),
    });
    expect(r.applied.sort()).toEqual([...FW_REFRESH_BOARDS].sort());
    expect(r.skippedNewer).toEqual([]);
    expect(fs.has(MARKER)).toBe(true);
  });

  it("gates on app-minor: an app needing 117 on emery is skipped as incompatible", async () => {
    const fs = fakeFwFs(fullPresent());
    const r = await applyFullLauncherFirmware(fs, {
      ...paths,
      appMinorFor: (b) => (b === "emery" ? 117 : null),
    });
    expect(r.skippedNewer).toContain("emery");
    expect(r.applied).not.toContain("emery");
    // every other board (unknown minor → treated compatible) is still overlaid.
    expect(r.applied.sort()).toEqual(FW_REFRESH_BOARDS.filter((b) => b !== "emery").sort());
    expect(fs.calls.some((c) => c.includes("\\emery\\"))).toBe(false);
  });

  it("unknown app-minor (null) overlays everything (preserve overlay-when-unknown)", async () => {
    const fs = fakeFwFs(fullPresent());
    const r = await applyFullLauncherFirmware(fs, { ...paths, appMinorFor: () => null });
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]);
  });

  it("with no appMinorFor at all, overlays everything (legacy behavior)", async () => {
    const fs = fakeFwFs(fullPresent());
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]);
  });

  it("stashes the SDK's own blobs before overwriting (reversible)", async () => {
    const present = fullPresent();
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(dstQemu(b), blob));
    const fs = fakeFwFs(present);
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]);
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) {
      expect(fs.calls).toContain(`copy ${winPath.join(dstQemu(b), blob)} -> ${winPath.join(STASH(b), blob)}`);
    }
  });

  it("does not re-stash a board already fully stashed (re-apply keeps the original)", async () => {
    const present = fullPresent();
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(dstQemu(b), blob));
    for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(STASH("basalt"), blob)); // basalt fully stashed
    const fs = fakeFwFs(present);
    await applyFullLauncherFirmware(fs, paths);
    for (const blob of FW_REFRESH_BLOBS) {
      expect(fs.calls).not.toContain(
        `copy ${winPath.join(dstQemu("basalt"), blob)} -> ${winPath.join(STASH("basalt"), blob)}`,
      );
    }
    // a board WITHOUT a prior stash is still stashed
    expect(fs.calls).toContain(
      `copy ${winPath.join(dstQemu("emery"), FW_REFRESH_BLOBS[0])} -> ${winPath.join(STASH("emery"), FW_REFRESH_BLOBS[0])}`,
    );
  });

  it("re-stashes only the MISSING blob when a prior stash is partial (crash-atomicity)", async () => {
    // Simulate an apply interrupted after stashing blob[0] but before blob[1]:
    // the next apply must stash the still-missing blob[1] (not skip the whole
    // board) so revert can restore both, while leaving the good blob[0] untouched.
    const present = fullPresent();
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(dstQemu(b), blob));
    present.push(winPath.join(STASH("basalt"), FW_REFRESH_BLOBS[0])); // only blob[0] stashed
    const fs = fakeFwFs(present);
    await applyFullLauncherFirmware(fs, paths);
    expect(fs.calls).not.toContain(
      `copy ${winPath.join(dstQemu("basalt"), FW_REFRESH_BLOBS[0])} -> ${winPath.join(STASH("basalt"), FW_REFRESH_BLOBS[0])}`,
    );
    expect(fs.calls).toContain(
      `copy ${winPath.join(dstQemu("basalt"), FW_REFRESH_BLOBS[1])} -> ${winPath.join(STASH("basalt"), FW_REFRESH_BLOBS[1])}`,
    );
  });

  it("force overlays incompatible boards too, still stashing (skippedNewer becomes empty)", async () => {
    // Seed dst blobs so the stash copy has something to copy (like the stash test).
    const present = fullPresent();
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(dstQemu(b), blob));
    const fs = fakeFwFs(present);
    // appMinorFor 999 would skip every board without force; force must overlay all.
    const r = await applyFullLauncherFirmware(fs, { ...paths, appMinorFor: () => 999 }, undefined, { force: true });
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]);
    expect(r.skippedNewer).toEqual([]);
    expect(fs.has(MARKER)).toBe(true);
    // force MUST still stash + overlay (reversibility): prove both mutations ran for a newer board.
    expect(fs.calls).toContain(
      `copy ${winPath.join(dstQemu("emery"), FW_REFRESH_BLOBS[0])} -> ${winPath.join(STASH("emery"), FW_REFRESH_BLOBS[0])}`,
    );
    expect(fs.calls).toContain(
      `copy ${winPath.join(srcQemu("emery"), FW_REFRESH_BLOBS[0])} -> ${winPath.join(dstQemu("emery"), FW_REFRESH_BLOBS[0])}`,
    );
  });

  it("dryRun computes the report without mutating anything", async () => {
    const fs = fakeFwFs(fullPresent());
    const r = await applyFullLauncherFirmware(fs, paths, undefined, { dryRun: true });
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]); // would apply all
    expect(fs.calls).toEqual([]);                       // but recorded no copy/remove/write
    expect(fs.has(MARKER)).toBe(false);                 // no marker written
  });

  it("force + dryRun: reports incompatible boards as applied but mutates nothing", async () => {
    const fs = fakeFwFs(fullPresent());
    const r = await applyFullLauncherFirmware(fs, { ...paths, appMinorFor: () => 999 }, undefined, { force: true, dryRun: true });
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]); // force reaches them
    expect(r.skippedNewer).toEqual([]);
    expect(fs.calls).toEqual([]);                       // dryRun blocked all mutation
    expect(fs.has(MARKER)).toBe(false);
  });
});

describe("revertFullLauncherFirmware", () => {
  const TARGET = "C:\\t\\sdk-core";
  const MARKER = "C:\\t\\.full-launcher";
  const STASH = (b: string) => winPath.join("C:\\t\\.stock-fw", b);
  const dstQemu = (b: string) => winPath.join(TARGET, "pebble", b, "qemu");
  const paths = {
    bundleSdkCore: "C:\\b\\sdk-core",
    targetSdkCore: TARGET,
    marker: MARKER,
    decompressedSpi: (b: string) => `C:\\spi\\${b}\\qemu_spi_flash.bin`,
    stashQemuDir: (b: string) => STASH(b),
  };

  it("restores stashed blobs, drops the spi, and clears the marker", async () => {
    const present: string[] = [MARKER];
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(STASH(b), blob));
    const fs = fakeFwFs(present);
    const reverted = await revertFullLauncherFirmware(fs, paths);
    expect(reverted).toEqual([...FW_REFRESH_BOARDS]);
    for (const b of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) {
        expect(fs.calls).toContain(`copy ${winPath.join(STASH(b), blob)} -> ${winPath.join(dstQemu(b), blob)}`);
      }
      expect(fs.calls).toContain(`remove C:\\spi\\${b}\\qemu_spi_flash.bin`);
    }
    expect(fs.calls).toContain(`remove ${MARKER}`);
  });

  it("skips a board with no stash but still clears the marker", async () => {
    const fs = fakeFwFs([MARKER]);
    const reverted = await revertFullLauncherFirmware(fs, paths);
    expect(reverted).toEqual([]);
    expect(fs.calls).toContain(`remove ${MARKER}`);
  });
});

// ---------------------------------------------------------------------------
// The overlay carries the qemu machine its v4.48.3 firmware needs (fix round 2).
// pebble-tool 5.5.1 picks legacy machines for SDKs <= 4.9.148 (emery:
// pebble-snowy-emery-bb, 16 MiB flash), which can't load the 32 MiB v4.48.3 spi
// image ("requires 16777216 bytes, spi-flash block backend provides 33554432").
// A per-board qemu.json names the machine and overrides that version guess.
// ---------------------------------------------------------------------------

/** fakeFwFs that also keeps written text, so qemu.json content can be checked. */
function fakeTextFs(present: string[]): ReturnType<typeof fakeFwFs> & { text: Map<string, string> } {
  const base = fakeFwFs(present);
  const text = new Map<string, string>();
  return Object.assign(base, {
    text,
    async writeText(p: string, c: string) { base.calls.push(`write ${p}`); text.set(p, c); await base.copyFile("(text)", p); base.calls.pop(); },
  });
}

describe("full-launcher overlay qemu machine", () => {
  const BUNDLE = "C:\\b\\sdk-core";
  const TARGET = "C:\\t\\sdk-core";
  const MARKER = "C:\\t\\.full-launcher";
  const STASH = (b: string) => winPath.join("C:\\t\\.stock-fw", b);
  const paths = {
    bundleSdkCore: BUNDLE,
    targetSdkCore: TARGET,
    marker: MARKER,
    decompressedSpi: (b: string) => `C:\\spi\\${b}\\qemu_spi_flash.bin`,
    stashQemuDir: STASH,
  };
  const srcQemu = (b: string) => winPath.join(BUNDLE, "pebble", b, "qemu");
  const dstQemu = (b: string) => winPath.join(TARGET, "pebble", b, "qemu");
  const seed = (): string[] => {
    const ps: string[] = [];
    for (const b of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) ps.push(winPath.join(srcQemu(b), blob));
      ps.push(dstQemu(b));
    }
    return ps;
  };

  it("names the new qemu-pebble boards pebble-tool uses for SDKs newer than 4.9.148", () => {
    expect(OVERLAY_QEMU_MACHINES).toEqual({
      emery: { machine: "pebble-emery", cpu: "cortex-m33", audio: true },
      gabbro: { machine: "pebble-gabbro", cpu: "cortex-m33" },
      flint: { machine: "pebble-flint", cpu: "cortex-m4", audio: true },
    });
    expect(QEMU_MACHINE_FILE).toBe("qemu.json");
  });

  it("writes qemu.json for emery, gabbro and flint only, and records that none existed", async () => {
    const fs = fakeTextFs(seed());
    const r = await applyFullLauncherFirmware(fs, paths);
    expect(r.applied).toEqual([...FW_REFRESH_BOARDS]);
    for (const b of ["emery", "gabbro", "flint"]) {
      const file = winPath.join(dstQemu(b), "qemu.json");
      expect(JSON.parse(fs.text.get(file)!)).toEqual(OVERLAY_QEMU_MACHINES[b]);
      expect(fs.has(winPath.join(STASH(b), "qemu.json.absent"))).toBe(true);
    }
    for (const b of ["basalt", "chalk", "diorite"]) {
      expect(fs.has(winPath.join(dstQemu(b), "qemu.json"))).toBe(false);
    }
  });

  it("stashes an SDK's own qemu.json before replacing it", async () => {
    const own = winPath.join(dstQemu("emery"), "qemu.json");
    const fs = fakeTextFs([...seed(), own]);
    await applyFullLauncherFirmware(fs, paths);
    expect(fs.calls).toContain(`copy ${own} -> ${winPath.join(STASH("emery"), "qemu.json")}`);
    expect(fs.has(winPath.join(STASH("emery"), "qemu.json.absent"))).toBe(false);
  });

  it("dry run writes no qemu.json", async () => {
    const fs = fakeTextFs(seed());
    await applyFullLauncherFirmware(fs, paths, () => {}, { dryRun: true });
    expect(fs.text.size).toBe(0);
  });

  it("revert removes our qemu.json, or restores the SDK's own, and leaves an unknown one alone", async () => {
    const present: string[] = [MARKER];
    for (const b of FW_REFRESH_BOARDS) for (const blob of FW_REFRESH_BLOBS) present.push(winPath.join(STASH(b), blob));
    present.push(winPath.join(STASH("emery"), "qemu.json.absent"), winPath.join(dstQemu("emery"), "qemu.json"));
    present.push(winPath.join(STASH("gabbro"), "qemu.json"), winPath.join(dstQemu("gabbro"), "qemu.json"));
    present.push(winPath.join(dstQemu("flint"), "qemu.json")); // applied before this fix: no record
    const fs = fakeTextFs(present);
    await revertFullLauncherFirmware(fs, paths);
    expect(fs.has(winPath.join(dstQemu("emery"), "qemu.json"))).toBe(false);
    expect(fs.has(winPath.join(STASH("emery"), "qemu.json.absent"))).toBe(false);
    expect(fs.calls).toContain(`copy ${winPath.join(STASH("gabbro"), "qemu.json")} -> ${winPath.join(dstQemu("gabbro"), "qemu.json")}`);
    expect(fs.has(winPath.join(dstQemu("flint"), "qemu.json"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// isVersionNewer (pure dotted-version comparator for the overlay gate)
// ---------------------------------------------------------------------------

describe("isVersionNewer", () => {
  it("compares dotted versions numerically", () => {
    expect(isVersionNewer("4.17", "4.13.0")).toBe(true);
    expect(isVersionNewer("4.13.0", "4.17")).toBe(false);
    expect(isVersionNewer("4.9.170", "4.9.169")).toBe(true);
    expect(isVersionNewer("4.10", "4.9.169")).toBe(true); // 10 > 9, not lexicographic
  });
  it("is false for equal versions (missing segments are zero)", () => {
    expect(isVersionNewer("4.13", "4.13.0")).toBe(false);
    expect(isVersionNewer("4.13.0", "4.13")).toBe(false);
  });
  it("is false when either side is unparseable (conservative: keep old behavior)", () => {
    expect(isVersionNewer("weird", "4.13.0")).toBe(false);
    expect(isVersionNewer("4.17", "")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseAppSdkMinor + BUNDLED_FW_MINORS (the real app-compat signal — a per-board
// SDK-version MINOR, not the SDK's dotted release string)
// ---------------------------------------------------------------------------

describe("parseAppSdkMinor", () => {
  it("reads the hex minor from a header", () => {
    const h = "#define PROCESS_INFO_CURRENT_SDK_VERSION_MAJOR 0x5\n" +
              "#define PROCESS_INFO_CURRENT_SDK_VERSION_MINOR 0x65\n";
    expect(parseAppSdkMinor(h)).toBe(101);
  });
  it("reads a decimal minor too", () => {
    expect(parseAppSdkMinor("PROCESS_INFO_CURRENT_SDK_VERSION_MINOR 86")).toBe(86);
  });
  it("returns null when absent", () => {
    expect(parseAppSdkMinor("nope")).toBeNull();
  });
  it("bundled modern firmware (v4.48.3) advertises 116", () => {
    expect(BUNDLED_FW_MINORS.emery).toBe(116);
    expect(BUNDLED_FW_MINORS.gabbro).toBe(116);
    expect(BUNDLED_FW_MINORS.flint).toBe(116);
    expect(BUNDLED_FW_MINORS.basalt).toBe(86);
  });
  it("bundled modern firmware version is 4.48.3, legacy 4.9.169", () => {
    expect(BUNDLED_FW_VERSIONS.gabbro).toBe("4.48.3");
    expect(BUNDLED_FW_VERSIONS.basalt).toBe("4.9.169");
  });
});

// ---------------------------------------------------------------------------
// invalidateVersionSnapshots (#8/#11 fix: SDK swap must drop stale snapshots)
// ---------------------------------------------------------------------------

describe("invalidateVersionSnapshots", () => {
  const ROOT = "C:\\persist\\pebble-sdk";
  /** Fake fs: `dirs` maps a dir path → entry names; remove() records. */
  function fakeSnapFs(dirs: Record<string, string[]>, present: string[] = []) {
    const removed: string[] = [];
    const set = new Set(present);
    return {
      removed,
      async list(p: string) { return dirs[p] ?? []; },
      async exists(p: string) { return set.has(p); },
      async remove(p: string) { removed.push(p); },
      // unused ProvisionFs members
      async copyFile() {}, async writeText() {}, async readText() { return ""; },
      async mkdirp() {}, async copyTree() {}, async ensureJunction() {},
    };
  }

  it("removes the .snapshot dir under every board dir of the version", async () => {
    const verDir = winPath.join(ROOT, "4.17");
    const fs = fakeSnapFs(
      { [verDir]: ["basalt", "emery", "robert.txt"] },
      [
        winPath.join(verDir, "basalt", ".snapshot"),
        winPath.join(verDir, "emery", ".snapshot"),
      ],
    );
    await invalidateVersionSnapshots(fs, ROOT, "4.17");
    expect(fs.removed.sort()).toEqual([
      winPath.join(verDir, "basalt", ".snapshot"),
      winPath.join(verDir, "emery", ".snapshot"),
    ]);
  });

  it("is a no-op when the version dir has no boards or no snapshots", async () => {
    const fs = fakeSnapFs({});
    await invalidateVersionSnapshots(fs, ROOT, "4.17");
    expect(fs.removed).toEqual([]);
  });

  it("rejects a version string that could escape the SDK store", async () => {
    const fs = fakeSnapFs({ [winPath.join(ROOT, "..")]: ["x"] }, [winPath.join(ROOT, "..", "x", ".snapshot")]);
    await invalidateVersionSnapshots(fs, ROOT, "..");
    expect(fs.removed).toEqual([]);
  });
});

describe("importSdkCore (import without activating)", () => {
  it("imports a folder into SDKs\\<ver>, stamps .complete, and never writes .active-sdk", async () => {
    const root = await mkdtemp(join(tmpdir(), "impcore-"));
    try {
      const src = join(root, "src", "sdk-core");
      await mkdir(src, { recursive: true });
      await writeFile(join(src, "manifest.json"), sdkCoreManifest("4.33.1"));
      const ctx = { packaged: false, resourcesPath: root, repoRoot: root, userDataDir: join(root, "ud") };
      const v = await importSdkCore(ctx, join(root, "src"), { run: async () => ({ code: 1, stdout: "", stderr: "" }) });
      expect(v).toBe("4.33.1");
      const sdkRoot = join(root, "ud", "pebble-data", "pebble-sdk");
      expect(existsSync(join(sdkRoot, "SDKs", "4.33.1", "sdk-core", "manifest.json"))).toBe(true);
      expect(existsSync(join(sdkRoot, "SDKs", "4.33.1", "sdk-core", ".complete"))).toBe(true);
      expect(existsSync(join(sdkRoot, ".active-sdk"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses the bundled version and leaves the bundled copy untouched", async () => {
    const root = await mkdtemp(join(tmpdir(), "impcore3-"));
    try {
      const bundleCore = join(root, "vendor", "pebble-sdk", "SDKs", "4.44", "sdk-core");
      await mkdir(bundleCore, { recursive: true });
      await writeFile(join(bundleCore, "manifest.json"), sdkCoreManifest("4.44"));
      const src = join(root, "src", "sdk-core");
      await mkdir(src, { recursive: true });
      await writeFile(join(src, "manifest.json"), sdkCoreManifest("4.44"));
      await writeFile(join(src, "stock.txt"), "stock");
      const ctx = { packaged: false, resourcesPath: root, repoRoot: root, userDataDir: join(root, "ud") };
      const persisted = join(root, "ud", "pebble-data", "pebble-sdk", "SDKs", "4.44", "sdk-core");
      await mkdir(persisted, { recursive: true });
      await writeFile(join(persisted, ".complete"), "4.44");
      await expect(
        importSdkCore(ctx, join(root, "src"), { run: async () => ({ code: 1, stdout: "", stderr: "" }) }),
      ).rejects.toThrow("SDK 4.44 is already bundled with Pebble Studio. Pick a different version.");
      expect(existsSync(join(persisted, ".complete"))).toBe(true);
      expect(existsSync(join(persisted, "stock.txt"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a mismatched expectedVersion throws before touching an existing SDKs\\<ver>", async () => {
    const root = await mkdtemp(join(tmpdir(), "impcore2-"));
    try {
      const src = join(root, "src", "sdk-core");
      await mkdir(src, { recursive: true });
      await writeFile(join(src, "manifest.json"), sdkCoreManifest("4.17"));
      const ctx = { packaged: false, resourcesPath: root, repoRoot: root, userDataDir: join(root, "ud") };
      const existing = join(root, "ud", "pebble-data", "pebble-sdk", "SDKs", "4.17", "sdk-core");
      await mkdir(existing, { recursive: true });
      await writeFile(join(existing, "marker.txt"), "keep me");
      await expect(
        importSdkCore(ctx, join(root, "src"), { run: async () => ({ code: 1, stdout: "", stderr: "" }) }, "4.33.1"),
      ).rejects.toThrow(/version/i);
      expect(await readFile(join(existing, "marker.txt"), "utf8")).toBe("keep me");
      expect(existsSync(join(existing, "manifest.json"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("listLocalSdks / useSdk / removeSdk", () => {
  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "usesdk-"));
    const ctx = { packaged: false, resourcesPath: root, repoRoot: root, userDataDir: join(root, "ud") };
    const persist = join(root, "ud", "pebble-data", "pebble-sdk");
    const bundleCore = join(root, "vendor", "pebble-sdk", "SDKs", "4.44", "sdk-core");
    await mkdir(join(bundleCore, "pebble", "emery", "qemu"), { recursive: true });
    await writeFile(join(bundleCore, "manifest.json"), sdkCoreManifest("4.44"));
    await writeFile(join(bundleCore, ".fw-rev"), "full-4.48.3-1");
    await writeFile(join(bundleCore, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "NEW-micro");
    await writeFile(join(bundleCore, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[1]), "NEW-spi");
    const addSdk = async (ver: string, o: { complete?: boolean; fwRev?: string } = {}) => {
      const core = join(persist, "SDKs", ver, "sdk-core");
      await mkdir(join(core, "pebble", "emery", "qemu"), { recursive: true });
      await writeFile(join(core, "manifest.json"), sdkCoreManifest(ver));
      await writeFile(join(core, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "OLD-micro");
      await writeFile(join(core, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[1]), "OLD-spi");
      if (o.complete !== false) await writeFile(join(core, ".complete"), ver);
      if (o.fwRev) await writeFile(join(core, ".fw-rev"), o.fwRev);
      return core;
    };
    return { root, ctx, persist, addSdk, reprovision: async () => {} };
  }

  it("listLocalSdks skips a version dir without .complete", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.17");
      await t.addSdk("4.30", { complete: false });
      expect((await listLocalSdks(t.ctx)).map((l) => l.version)).toEqual(["4.17"]);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("useSdk writes .active-sdk and reprovisions once; bundled drops the marker; unknown rejects", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.17");
      let calls = 0;
      const reprovision = async () => { calls++; };
      await useSdk(t.ctx, "4.17", { fullFeatured: false, reprovision });
      expect((await readFile(join(t.persist, ".active-sdk"), "utf8")).trim()).toBe("4.17");
      expect(calls).toBe(1);
      await useSdk(t.ctx, "4.44", { fullFeatured: false, reprovision });
      expect(existsSync(join(t.persist, ".active-sdk"))).toBe(false);
      expect(calls).toBe(2);
      await expect(useSdk(t.ctx, "9.9", { fullFeatured: false, reprovision })).rejects.toThrow(/not downloaded/i);
      await expect(useSdk(t.ctx, "..\\x", { fullFeatured: false, reprovision })).rejects.toThrow(/invalid/i);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("useSdk re-applies the overlay when the target .fw-rev differs from the bundle's", async () => {
    const t = await setup();
    try {
      const core = await t.addSdk("4.9.169", { fwRev: "legacy-health-1" });
      await writeFile(join(t.persist, "SDKs", "4.9.169", ".full-launcher"), "1");
      const snap = join(t.persist, "4.9.169", "emery", ".snapshot");
      await mkdir(snap, { recursive: true });
      await useSdk(t.ctx, "4.9.169", { fullFeatured: true, reprovision: t.reprovision });
      expect((await readFile(join(core, ".fw-rev"), "utf8")).trim()).toBe("full-4.48.3-1");
      expect(await readFile(join(core, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("NEW-micro");
      expect(existsSync(snap)).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("useSdk leaves firmware alone when fullFeatured is off or the rev already matches", async () => {
    const t = await setup();
    try {
      const a = await t.addSdk("4.9.169", { fwRev: "legacy-health-1" });
      await useSdk(t.ctx, "4.9.169", { fullFeatured: false, reprovision: t.reprovision });
      expect(await readFile(join(a, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("OLD-micro");
      const b = await t.addSdk("4.20", { fwRev: "full-4.48.3-1" });
      await useSdk(t.ctx, "4.20", { fullFeatured: true, reprovision: t.reprovision });
      expect(await readFile(join(b, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("OLD-micro");
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  // An older Studio (bundle 4.9.169) let users upload 4.44 as a custom SDK. Once the
  // bundle is 4.44 too, that override names the bundled version: the row reads
  // "Active, bundled · Full-featured: Included" over the upload's stock firmware,
  // with no switch and no Use. Startup drops it, as Reset to bundled would.
  it("dropBundledVersionOverride clears an override naming the bundled version, and its tree", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.44");
      await writeFile(join(t.persist, ".active-sdk"), "4.44");
      // The stock firmware's flash image: kept, the new firmware takes close to a minute longer to boot on it.
      await mkdir(join(t.persist, "4.44", "emery"), { recursive: true });
      await writeFile(join(t.persist, "4.44", "emery", "qemu_spi_flash.bin"), "stock");
      await writeFile(join(t.persist, "4.44", "emery", "timeline.db"), "keep");
      expect(await dropBundledVersionOverride(t.ctx)).toBe("4.44");
      expect(existsSync(join(t.persist, "4.44", "emery", "qemu_spi_flash.bin"))).toBe(false);
      expect(existsSync(join(t.persist, "4.44", "emery", "timeline.db"))).toBe(true);
      expect(existsSync(join(t.persist, ".active-sdk"))).toBe(false);
      expect(existsSync(join(t.persist, "SDKs", "4.44"))).toBe(false);
      expect((await currentSdkInfo(t.ctx)).source).toBe("bundled");
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("dropBundledVersionOverride leaves other overrides, and no override, alone", async () => {
    const t = await setup();
    try {
      expect(await dropBundledVersionOverride(t.ctx)).toBeNull();
      await t.addSdk("4.17");
      await writeFile(join(t.persist, ".active-sdk"), "4.17");
      expect(await dropBundledVersionOverride(t.ctx)).toBeNull();
      expect((await readFile(join(t.persist, ".active-sdk"), "utf8")).trim()).toBe("4.17");
      expect(existsSync(join(t.persist, "SDKs", "4.17", "sdk-core"))).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("firmwareAppMinor: bundled firmware's minor, a custom SDK's own header, Full-featured's overlay", async () => {
    const t = await setup();
    try {
      expect(await firmwareAppMinor(t.ctx, "emery")).toEqual({
        activeSdk: "4.44", activeIsBundled: true, fwMinor: BUNDLED_FW_MINORS.emery,
        bundledSdk: "4.44", bundledMinor: BUNDLED_FW_MINORS.emery, canFullFeatured: false,
      });
      const core = await t.addSdk("4.17");
      await mkdir(join(core, "pebble", "emery", "include"), { recursive: true });
      await writeFile(join(core, "pebble", "emery", "include", "pebble_process_info.h"), "#define PROCESS_INFO_CURRENT_SDK_VERSION_MINOR 0x65\n");
      await writeFile(join(t.persist, ".active-sdk"), "4.17");
      expect(await firmwareAppMinor(t.ctx, "emery")).toMatchObject({ activeSdk: "4.17", activeIsBundled: false, fwMinor: 0x65, canFullFeatured: true });
      await writeFile(join(t.persist, "SDKs", "4.17", ".full-launcher"), "");
      expect(await firmwareAppMinor(t.ctx, "emery")).toMatchObject({ fwMinor: BUNDLED_FW_MINORS.emery, canFullFeatured: false });
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("useSdk restores the previous marker when reprovision fails", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.17");
      await expect(useSdk(t.ctx, "4.17", { fullFeatured: false, reprovision: async () => { throw new Error("boom"); } })).rejects.toThrow("boom");
      expect(existsSync(join(t.persist, ".active-sdk"))).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("removeSdk refuses the active and bundled versions and bad names", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.17");
      await t.addSdk("4.30");
      await writeFile(join(t.persist, ".active-sdk"), "4.30");
      await expect(removeSdk(t.ctx, "4.30")).rejects.toThrow(/active/i);
      await expect(removeSdk(t.ctx, "4.44")).rejects.toThrow(/bundled/i);
      await expect(removeSdk(t.ctx, "..\\x")).rejects.toThrow(/invalid/i);
      expect(existsSync(join(t.persist, "SDKs", "4.30"))).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("removeSdk deletes only SDKs\\<ver>", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.17");
      await t.addSdk("4.30");
      await removeSdk(t.ctx, "4.17");
      expect(existsSync(join(t.persist, "SDKs", "4.17"))).toBe(false);
      expect(existsSync(join(t.persist, "SDKs", "4.30", "sdk-core", "manifest.json"))).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("removeSdk also drops a kept previous copy of that version, so init can't bring it back", async () => {
    const t = await setup();
    try {
      await t.addSdk("4.17");
      await t.addSdk("4.30");
      const restoreRoot = join(t.persist, ".sdk-restore");
      const mine = join(restoreRoot, "4.17-0a1b2c3d4e5f");
      await mkdir(join(mine, "sdk-core"), { recursive: true });
      await writeFile(join(mine, "sdk-core", ".complete"), "4.17");
      await writeFile(join(mine, ".full-launcher"), "1");
      const other = join(restoreRoot, "4.30-0a1b2c3d4e5f");
      await mkdir(join(other, "sdk-core"), { recursive: true });
      await writeFile(join(other, ".landed"), "4.30");
      const lookalike = join(restoreRoot, "4.17.1-0a1b2c3d4e5f");
      await mkdir(lookalike, { recursive: true });
      await removeSdk(t.ctx, "4.17");
      expect(existsSync(mine)).toBe(false);
      expect(existsSync(other)).toBe(true);
      expect(existsSync(lookalike)).toBe(true);
      await restorePendingSdks(t.persist);
      expect(existsSync(join(t.persist, "SDKs", "4.17"))).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("removeSdk refuses a junction whose realpath leaves SDKs and deletes nothing", async () => {
    const t = await setup();
    try {
      const outside = join(t.root, "outside");
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "keep.txt"), "x");
      await mkdir(join(t.persist, "SDKs"), { recursive: true });
      await symlink(outside, join(t.persist, "SDKs", "4.50"), "junction");
      await expect(removeSdk(t.ctx, "4.50")).rejects.toThrow(/outside/i);
      expect(existsSync(join(outside, "keep.txt"))).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("reapplyOverlayIfStale (boot path): re-applies a marked, stale active SDK and stamps the rev", async () => {
    const t = await setup();
    try {
      const core = await t.addSdk("4.9.169", { fwRev: "legacy-health-1" });
      await writeFile(join(t.persist, "SDKs", "4.9.169", ".full-launcher"), "1");
      const snap = join(t.persist, "4.9.169", "emery", ".snapshot");
      await mkdir(snap, { recursive: true });
      expect(await reapplyOverlayIfStale(t.ctx, "4.9.169")).toBe(true);
      expect((await readFile(join(core, ".fw-rev"), "utf8")).trim()).toBe("full-4.48.3-1");
      expect(await readFile(join(core, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("NEW-micro");
      expect(existsSync(snap)).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  describe("an upgrader's v3.2.0 SDKs\\4.9.169 (overlay baked in, no stock stash)", () => {
    // Exactly what v3.2.0 provisioning left behind: the bundle copied whole,
    // with its `.fw-rev` (no trailing newline) and `.complete`, but no
    // `.full-launcher` marker and no `.stock-fw` stash.
    async function v320Tree(t: Awaited<ReturnType<typeof setup>>) {
      const core = await t.addSdk("4.9.169");
      await writeFile(join(core, ".fw-rev"), "normal-shell-417-1");
      await mkdir(join(t.persist, "SDKs", "4.9.169", "toolchain"), { recursive: true });
      return core;
    }

    it("is listed and reported as Full-featured, built in", async () => {
      const t = await setup();
      try {
        await v320Tree(t);
        await t.addSdk("4.17");
        const local = await listLocalSdks(t.ctx);
        expect(local.find((l) => l.version === "4.9.169")).toEqual({ version: "4.9.169", fullLauncher: true, builtIn: true });
        expect(local.find((l) => l.version === "4.17")).toEqual({ version: "4.17", fullLauncher: false, builtIn: false });
        await writeFile(join(t.persist, ".active-sdk"), "4.9.169");
        expect(await currentSdkInfo(t.ctx)).toEqual({ version: "4.9.169", source: "custom", fullLauncher: true });
      } finally { await rm(t.root, { recursive: true, force: true }); }
    });

    it("gets the v4.48.3 overlay on Use without stashing the old overlay as stock", async () => {
      const t = await setup();
      try {
        const core = await v320Tree(t);
        await useSdk(t.ctx, "4.9.169", { fullFeatured: true, reprovision: t.reprovision });
        expect(await readFile(join(core, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("NEW-micro");
        expect((await readFile(join(core, ".fw-rev"), "utf8")).trim()).toBe("full-4.48.3-1");
        expect(existsSync(join(t.persist, "SDKs", "4.9.169", STOCK_FW_STASH))).toBe(false);
        // Still built in after the refresh.
        expect((await listLocalSdks(t.ctx)).find((l) => l.version === "4.9.169")?.builtIn).toBe(true);
      } finally { await rm(t.root, { recursive: true, force: true }); }
    });

    it("refuses to revert, since there is no stock firmware to restore", async () => {
      const t = await setup();
      try {
        const core = await v320Tree(t);
        await writeFile(join(t.persist, ".active-sdk"), "4.9.169");
        await expect(revertFullLauncherOnActiveSdk(t.ctx)).rejects.toThrow(
          "SDK 4.9.169 has Full-featured firmware built in, with no stock firmware to switch back to.",
        );
        expect(await readFile(join(core, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("OLD-micro");
      } finally { await rm(t.root, { recursive: true, force: true }); }
    });

    it("a stock SDK, or a reverted overlay that kept its stash, is not built in", async () => {
      const t = await setup();
      try {
        await t.addSdk("4.21", { fwRev: "stock" });
        await t.addSdk("4.22", { fwRev: "full-4.48.3-1" });
        await mkdir(join(t.persist, "SDKs", "4.22", STOCK_FW_STASH, "emery"), { recursive: true });
        const local = await listLocalSdks(t.ctx);
        expect(local.find((l) => l.version === "4.21")?.builtIn).toBe(false);
        expect(local.find((l) => l.version === "4.22")).toEqual({ version: "4.22", fullLauncher: false, builtIn: false });
      } finally { await rm(t.root, { recursive: true, force: true }); }
    });
  });

  it("reapplyOverlayIfStale keeps the snapshots when it applied nothing", async () => {
    const t = await setup();
    try {
      // Marked and stale, but the SDK ships none of the overlay's boards, so
      // nothing is applied. Its snapshots are still valid and must survive.
      const core = await t.addSdk("4.23", { fwRev: "legacy" });
      await rm(join(core, "pebble"), { recursive: true, force: true });
      await writeFile(join(t.persist, "SDKs", "4.23", ".full-launcher"), "1");
      const snap = join(t.persist, "4.23", "emery", ".snapshot");
      await mkdir(snap, { recursive: true });
      expect(await reapplyOverlayIfStale(t.ctx, "4.23")).toBe(false);
      expect(existsSync(snap)).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("reapplyOverlayIfStale leaves a fresh rev, an unmarked SDK, and a missing bundle rev untouched", async () => {
    const t = await setup();
    try {
      const fresh = await t.addSdk("4.20", { fwRev: "full-4.48.3-1" });
      await writeFile(join(t.persist, "SDKs", "4.20", ".full-launcher"), "1");
      expect(await reapplyOverlayIfStale(t.ctx, "4.20")).toBe(false);
      const plain = await t.addSdk("4.21", { fwRev: "stock" });
      expect(await reapplyOverlayIfStale(t.ctx, "4.21")).toBe(false);
      expect(await readFile(join(plain, "pebble", "emery", "qemu", FW_REFRESH_BLOBS[0]), "utf8")).toBe("OLD-micro");
      const stale = await t.addSdk("4.22", { fwRev: "legacy" });
      await writeFile(join(t.persist, "SDKs", "4.22", ".full-launcher"), "1");
      await writeFile(join(t.root, "vendor", "pebble-sdk", "SDKs", "4.44", "sdk-core", ".fw-rev"), "");
      expect(await reapplyOverlayIfStale(t.ctx, "4.22")).toBe(false);
      expect((await readFile(join(stale, ".fw-rev"), "utf8")).trim()).toBe("legacy");
      expect(await readFile(join(fresh, ".fw-rev"), "utf8")).toBe("full-4.48.3-1");
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });
});
