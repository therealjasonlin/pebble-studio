import { describe, it, expect, beforeEach } from "vitest";
import {
  pickSdkVersion,
  isSdkCoreManifestValid,
  parseSdkCoreManifest,
  readActiveSdkOverride,
  ACTIVE_SDK_MARKER,
  SDK_COMPLETE_MARKER,
  stripExtendedPrefix,
  planWinSdkProvision,
  provisionWinSdk,
  refreshWinSdkFirmware,
  ensureWinSdkProvisioned,
  _resetProvisionState,
  FW_REFRESH_BOARDS,
  FW_REFRESH_BLOBS,
  type ProvisionFs,
} from "../../src/main/backend/winSdkProvision.js";
import type { WinRuntimeCtx } from "../../src/main/backend/winRuntime.js";

const packaged: WinRuntimeCtx = {
  packaged: true,
  resourcesPath: "C:\\Program Files\\Pebble Studio\\resources",
  repoRoot: "C:\\repo",
  userDataDir: "C:\\Users\\TestUser\\AppData\\Roaming\\Pebble Studio",
  exists: () => true,
};

// ---------------------------------------------------------------------------
// pickSdkVersion
// ---------------------------------------------------------------------------

describe("pickSdkVersion", () => {
  it("returns the single version dir, ignoring the current link", () => {
    expect(pickSdkVersion(["4.9.169", "current"])).toBe("4.9.169");
  });

  it("returns the highest version when several are present", () => {
    expect(pickSdkVersion(["4.9.169", "4.10.2", "4.9.200", "current"])).toBe("4.10.2");
  });

  it("compares numerically, not lexically (10 > 9)", () => {
    expect(pickSdkVersion(["4.9.169", "4.9.9"])).toBe("4.9.169");
  });

  it("accepts two-segment versions", () => {
    expect(pickSdkVersion(["4.9"])).toBe("4.9");
  });

  it("ignores non-version entries", () => {
    expect(pickSdkVersion(["current", "README.md", ".gitkeep"])).toBeNull();
  });

  it("returns null on an empty bundle", () => {
    expect(pickSdkVersion([])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// isSdkCoreManifestValid
// ---------------------------------------------------------------------------

describe("isSdkCoreManifestValid", () => {
  const good = JSON.stringify({ type: "sdk-core", version: "4.9.169", channel: "" });

  it("accepts a well-formed sdk-core manifest of the expected version", () => {
    expect(isSdkCoreManifestValid(good, "4.9.169")).toBe(true);
  });

  it("rejects a manifest of a different version", () => {
    expect(isSdkCoreManifestValid(good, "4.10.0")).toBe(false);
  });

  it("rejects a non-sdk-core type", () => {
    expect(isSdkCoreManifestValid(JSON.stringify({ type: "toolchain", version: "4.9.169" }), "4.9.169")).toBe(false);
  });

  it("rejects empty / missing content", () => {
    expect(isSdkCoreManifestValid("", "4.9.169")).toBe(false);
  });

  it("rejects malformed JSON", () => {
    expect(isSdkCoreManifestValid("{ not json", "4.9.169")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseSdkCoreManifest (version-agnostic locate helper)
// ---------------------------------------------------------------------------

describe("parseSdkCoreManifest", () => {
  it("returns the version for a well-formed sdk-core manifest", () => {
    expect(parseSdkCoreManifest(JSON.stringify({ type: "sdk-core", version: "4.3" }))).toEqual({ version: "4.3" });
  });
  it("rejects a non-sdk-core type", () => {
    expect(parseSdkCoreManifest(JSON.stringify({ type: "toolchain", version: "4.3" }))).toBeNull();
  });
  it("rejects a non-version-shaped version string", () => {
    expect(parseSdkCoreManifest(JSON.stringify({ type: "sdk-core", version: "latest" }))).toBeNull();
  });
  it("rejects empty / malformed JSON", () => {
    expect(parseSdkCoreManifest("")).toBeNull();
    expect(parseSdkCoreManifest("{nope")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// readActiveSdkOverride (.active-sdk marker)
// ---------------------------------------------------------------------------

const PERSIST_SDK_ROOT =
  "C:\\Users\\TestUser\\AppData\\Roaming\\Pebble Studio\\pebble-data\\pebble-sdk";
const overrideManifest = (ver: string) => `${PERSIST_SDK_ROOT}\\SDKs\\${ver}\\sdk-core\\manifest.json`;

describe("readActiveSdkOverride", () => {
  it("returns the version when the marker names a version with a valid persisted manifest", async () => {
    const fs = makeFakeFs({
      files: {
        [`${PERSIST_SDK_ROOT}\\${ACTIVE_SDK_MARKER}`]: "5.0.0\n",
        [overrideManifest("5.0.0")]: JSON.stringify({ type: "sdk-core", version: "5.0.0" }),
      },
    });
    expect(await readActiveSdkOverride(fs, PERSIST_SDK_ROOT)).toBe("5.0.0");
  });

  it("returns null when the marker is absent (no override → use the bundle)", async () => {
    const fs = makeFakeFs({});
    expect(await readActiveSdkOverride(fs, PERSIST_SDK_ROOT)).toBeNull();
  });

  it("returns null when the marker names a version whose manifest is missing/invalid", async () => {
    const fs = makeFakeFs({
      files: { [`${PERSIST_SDK_ROOT}\\${ACTIVE_SDK_MARKER}`]: "5.0.0" }, // no manifest
    });
    expect(await readActiveSdkOverride(fs, PERSIST_SDK_ROOT)).toBeNull();
  });

  it("returns null for a non-version-shaped marker (defends against a junk file)", async () => {
    const fs = makeFakeFs({ files: { [`${PERSIST_SDK_ROOT}\\${ACTIVE_SDK_MARKER}`]: "garbage" } });
    expect(await readActiveSdkOverride(fs, PERSIST_SDK_ROOT)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// stripExtendedPrefix (Windows \\?\ extended-length path normalisation)
// ---------------------------------------------------------------------------

describe("stripExtendedPrefix", () => {
  it("strips a \\\\?\\ drive prefix so an extended junction target compares equal", () => {
    expect(stripExtendedPrefix("\\\\?\\C:\\Users\\x\\SDKs\\4.9.169")).toBe("C:\\Users\\x\\SDKs\\4.9.169");
  });
  it("strips a \\\\?\\UNC\\ prefix back to a plain UNC path", () => {
    expect(stripExtendedPrefix("\\\\?\\UNC\\server\\share\\x")).toBe("\\\\server\\share\\x");
  });
  it("leaves a normal path untouched", () => {
    expect(stripExtendedPrefix("C:\\Users\\x\\SDKs\\4.9.169")).toBe("C:\\Users\\x\\SDKs\\4.9.169");
  });
});

// ---------------------------------------------------------------------------
// planWinSdkProvision (pure path resolution)
// ---------------------------------------------------------------------------

describe("planWinSdkProvision", () => {
  const p = planWinSdkProvision(packaged, "4.9.169");

  it("copies sdk-core FROM the read-only bundle under resourcesPath", () => {
    expect(p.bundleSdkCore).toBe(
      "C:\\Program Files\\Pebble Studio\\resources\\pebble-sdk\\SDKs\\4.9.169\\sdk-core",
    );
  });

  it("sources keymaps from the qemu bundle's pc-bios\\keymaps", () => {
    expect(p.keymapsSrc).toBe(
      "C:\\Program Files\\Pebble Studio\\resources\\qemu-pebble-win\\pc-bios\\keymaps",
    );
  });

  it("targets the WRITABLE persist dir (XDG_DATA_HOME = userData\\pebble-data)", () => {
    const base = "C:\\Users\\TestUser\\AppData\\Roaming\\Pebble Studio\\pebble-data\\pebble-sdk\\SDKs";
    expect(p.persistSdks).toBe(base);
    expect(p.targetVersionDir).toBe(`${base}\\4.9.169`);
    expect(p.targetSdkCore).toBe(`${base}\\4.9.169\\sdk-core`);
    expect(p.targetManifest).toBe(`${base}\\4.9.169\\sdk-core\\manifest.json`);
    expect(p.targetKeymaps).toBe(`${base}\\4.9.169\\toolchain\\lib\\pc-bios\\keymaps`);
    expect(p.currentLink).toBe(`${base}\\current`);
  });
});

// ---------------------------------------------------------------------------
// provisionWinSdk (effectful runner, fake fs)
// ---------------------------------------------------------------------------

/** A fake fs that records every effect and serves a configurable file/dir model. */
function makeFakeFs(model: {
  files?: Record<string, string>;
  dirs?: Record<string, string[]>;
}): ProvisionFs & { calls: string[] } {
  const files: Record<string, string> = { ...(model.files ?? {}) };
  const dirs: Record<string, string[]> = { ...(model.dirs ?? {}) };
  const calls: string[] = [];
  const present = new Set<string>([...Object.keys(files)]);
  return {
    calls,
    async exists(p) {
      return present.has(p) || p in dirs;
    },
    async readText(p) {
      return files[p] ?? "";
    },
    async writeText(p, content) {
      calls.push(`writeText ${p}`);
      files[p] = content;
      present.add(p);
    },
    async remove(p) {
      calls.push(`remove ${p}`);
      delete files[p];
      present.delete(p);
      delete dirs[p];
    },
    async list(p) {
      return dirs[p] ?? [];
    },
    async mkdirp(p) {
      calls.push(`mkdirp ${p}`);
      dirs[p] = dirs[p] ?? [];
    },
    async copyTree(src, dest) {
      calls.push(`copyTree ${src} -> ${dest}`);
      // Simulate a successful sdk-core copy by materialising a valid manifest.
      files[`${dest}\\manifest.json`] = JSON.stringify({ type: "sdk-core", version: "4.9.169" });
      present.add(`${dest}\\manifest.json`);
    },
    async copyFile(src, dest) {
      calls.push(`copyFile ${src} -> ${dest}`);
      files[dest] = "x";
      present.add(dest);
    },
    async ensureJunction(target, link) {
      calls.push(`junction ${link} -> ${target}`);
    },
  };
}

const BUNDLE_SDKS = "C:\\Program Files\\Pebble Studio\\resources\\pebble-sdk\\SDKs";
const KEYMAPS_SRC = "C:\\Program Files\\Pebble Studio\\resources\\qemu-pebble-win\\pc-bios\\keymaps";

describe("provisionWinSdk — clean first run", () => {
  beforeEach(() => _resetProvisionState());

  it("copies sdk-core, seeds keymaps, and creates the current junction", async () => {
    const fs = makeFakeFs({
      dirs: {
        [BUNDLE_SDKS]: ["4.9.169", "current"],
        [KEYMAPS_SRC]: ["en-us", "en-gb", "de"],
      },
    });
    const res = await provisionWinSdk(packaged, { fs });

    expect(res.version).toBe("4.9.169");
    expect(res.actions).toEqual({
      copiedSdkCore: true,
      seededKeymaps: true,
      refreshedJunction: true,
      // A fresh full copy already carries the new blobs + marker → no extra refresh.
      refreshedFirmware: false,
    });

    const p = planWinSdkProvision(packaged, "4.9.169");
    expect(fs.calls).toContain(`copyTree ${p.bundleSdkCore} -> ${p.targetSdkCore}`);
    expect(fs.calls).toContain(`copyFile ${KEYMAPS_SRC}\\en-us -> ${p.targetKeymaps}\\en-us`);
    expect(fs.calls).toContain(`junction ${p.currentLink} -> ${p.targetVersionDir}`);
  });
});

// pebble-tool creates <persist>\oauth_firebase with a check-then-makedirs (no
// exist_ok), so two `pebble` commands racing on a fresh profile can fail one with
// FileExistsError (seen as a failed first app install). Studio makes it up front.
describe("provisionWinSdk — pebble-tool's account folder", () => {
  beforeEach(() => _resetProvisionState());
  const dirs = { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] };

  it("creates oauth_firebase in the persist dir", async () => {
    const fs = makeFakeFs({ dirs });
    await provisionWinSdk(packaged, { fs });
    const persistRoot = planWinSdkProvision(packaged, "4.9.169").persistSdks.replace(/\\SDKs$/, "");
    expect(fs.calls).toContain(`mkdirp ${persistRoot}\\oauth_firebase`);
  });

  it("still provisions when that folder can't be made", async () => {
    const fs = makeFakeFs({ dirs });
    const real = fs.mkdirp.bind(fs);
    fs.mkdirp = async (p) => { if (p.endsWith("oauth_firebase")) throw new Error("EACCES"); return real(p); };
    await expect(provisionWinSdk(packaged, { fs })).resolves.toMatchObject({ version: "4.9.169" });
  });
});

describe("provisionWinSdk — idempotent re-run", () => {
  beforeEach(() => _resetProvisionState());

  it("skips the sdk-core copy and keymap seeding when both already exist", async () => {
    const p = planWinSdkProvision(packaged, "4.9.169");
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
      files: {
        [p.targetManifest]: JSON.stringify({ type: "sdk-core", version: "4.9.169" }),
        [`${p.targetKeymaps}\\en-us`]: "x",
      },
    });
    const res = await provisionWinSdk(packaged, { fs });

    expect(res.actions.copiedSdkCore).toBe(false);
    expect(res.actions.seededKeymaps).toBe(false);
    // The junction is always refreshed (cheap + self-healing).
    expect(res.actions.refreshedJunction).toBe(true);
    expect(fs.calls.some((c) => c.startsWith("copyTree"))).toBe(false);
    expect(fs.calls.some((c) => c.startsWith("copyFile"))).toBe(false);
  });

  it("re-copies sdk-core when the existing manifest is the wrong version", async () => {
    const p = planWinSdkProvision(packaged, "4.9.169");
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
      files: {
        [p.targetManifest]: JSON.stringify({ type: "sdk-core", version: "4.0.0" }),
        [`${p.targetKeymaps}\\en-us`]: "x",
      },
    });
    const res = await provisionWinSdk(packaged, { fs });
    expect(res.actions.copiedSdkCore).toBe(true);
  });
});

describe("provisionWinSdk — completeness sentinel (.complete) self-heal", () => {
  beforeEach(() => _resetProvisionState());

  it("skips the copy when the manifest is valid AND the .complete sentinel is present", async () => {
    const p = planWinSdkProvision(packaged, "4.9.169");
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
      files: {
        [p.targetManifest]: JSON.stringify({ type: "sdk-core", version: "4.9.169" }),
        [`${p.targetSdkCore}\\${SDK_COMPLETE_MARKER}`]: "4.9.169",
        [`${p.targetKeymaps}\\en-us`]: "x",
      },
    });
    const res = await provisionWinSdk(packaged, { fs });
    expect(res.actions.copiedSdkCore).toBe(false);
    expect(fs.calls.some((c) => c.startsWith("copyTree"))).toBe(false);
    expect(fs.calls.some((c) => c === `remove ${p.targetSdkCore}`)).toBe(false);
  });

  it("re-copies (self-heals) a torn tree: valid manifest but MISSING sentinel + a bundle source exists", async () => {
    const p = planWinSdkProvision(packaged, "4.9.169");
    const fs = makeFakeFs({
      dirs: {
        [BUNDLE_SDKS]: ["4.9.169", "current"],
        [KEYMAPS_SRC]: ["en-us"],
        // A real bundle sdk-core to copy FROM (makes haveBundleSource true).
        [p.bundleSdkCore]: [],
      },
      files: {
        [p.targetManifest]: JSON.stringify({ type: "sdk-core", version: "4.9.169" }),
        // NO .complete sentinel → treated as incomplete.
        [`${p.targetKeymaps}\\en-us`]: "x",
      },
    });
    const res = await provisionWinSdk(packaged, { fs });
    expect(res.actions.copiedSdkCore).toBe(true);
    // Wipes the partial tree BEFORE re-copying (self-heal), then stamps the sentinel.
    expect(fs.calls).toContain(`remove ${p.targetSdkCore}`);
    expect(fs.calls).toContain(`copyTree ${p.bundleSdkCore} -> ${p.targetSdkCore}`);
    expect(fs.calls).toContain(`writeText ${p.targetComplete}`);
    expect(fs.calls.indexOf(`remove ${p.targetSdkCore}`))
      .toBeLessThan(fs.calls.indexOf(`copyTree ${p.bundleSdkCore} -> ${p.targetSdkCore}`));
  });

  it("heals a legacy install (valid manifest, NO sentinel, NO bundle source) by writing the sentinel — no destructive re-copy", async () => {
    const ovr = planWinSdkProvision(packaged, "5.0.0");
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
      files: {
        [`${ovr.persistSdkRoot}\\${ACTIVE_SDK_MARKER}`]: "5.0.0",
        [ovr.targetManifest]: JSON.stringify({ type: "sdk-core", version: "5.0.0" }),
        [`${ovr.targetKeymaps}\\en-us`]: "x",
      },
    });
    const res = await provisionWinSdk(packaged, { fs });
    expect(res.version).toBe("5.0.0");
    expect(res.actions.copiedSdkCore).toBe(false);
    // No wipe of the upload's own tree; just a sentinel written to heal it.
    expect(fs.calls.some((c) => c === `remove ${ovr.targetSdkCore}`)).toBe(false);
    expect(fs.calls.some((c) => c.startsWith("copyTree"))).toBe(false);
    expect(fs.calls).toContain(`writeText ${ovr.targetComplete}`);
  });
});

describe("provisionWinSdk — firmware refresh is skipped under an override", () => {
  beforeEach(() => _resetProvisionState());

  it("does NOT run the bundle-keyed firmware refresh when a valid override is active", async () => {
    const ovr = planWinSdkProvision(packaged, "5.0.0");
    const files: Record<string, string> = {
      [`${ovr.persistSdkRoot}\\${ACTIVE_SDK_MARKER}`]: "5.0.0",
      [ovr.targetManifest]: JSON.stringify({ type: "sdk-core", version: "5.0.0" }),
      [`${ovr.targetSdkCore}\\${SDK_COMPLETE_MARKER}`]: "5.0.0",
      [`${ovr.targetKeymaps}\\en-us`]: "x",
      // A bundle fw-rev that DIFFERS from the (absent) target rev — would trigger a
      // refresh if it weren't gated off for overrides.
      [ovr.bundleFwRev]: "freeze-fix-9",
    };
    for (const board of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) files[`${ovr.bundleSdkCore}\\pebble\\${board}\\qemu\\${blob}`] = "fw";
    }
    const fs = makeFakeFs({
      files,
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
    });
    const res = await provisionWinSdk(packaged, { fs });
    expect(res.version).toBe("5.0.0");
    expect(res.actions.refreshedFirmware).toBe(false);
    // No firmware blobs copied under the override.
    expect(fs.calls.some((c) => c.startsWith("copyFile") && c.includes("\\qemu\\"))).toBe(false);
  });
});

describe("provisionWinSdk — user SDK override (.active-sdk)", () => {
  beforeEach(() => _resetProvisionState());

  it("provisions the OVERRIDE version (not the bundled one) and points current at it", async () => {
    const ovr = planWinSdkProvision(packaged, "5.0.0");
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
      files: {
        // The upload already materialised the override version + its marker.
        [`${ovr.persistSdkRoot}\\${ACTIVE_SDK_MARKER}`]: "5.0.0",
        [ovr.targetManifest]: JSON.stringify({ type: "sdk-core", version: "5.0.0" }),
        [`${ovr.targetKeymaps}\\en-us`]: "x",
      },
    });

    const res = await provisionWinSdk(packaged, { fs });

    expect(res.version).toBe("5.0.0");
    // The bundled 4.9.169 sdk-core is NOT copied — the override owns it.
    expect(fs.calls.some((c) => c.startsWith("copyTree"))).toBe(false);
    // current → the override version dir.
    expect(fs.calls).toContain(`junction ${ovr.currentLink} -> ${ovr.targetVersionDir}`);
  });

  it("falls back to the bundled version when the override manifest is invalid (bad upload can't wedge boot)", async () => {
    const ovr = planWinSdkProvision(packaged, "5.0.0");
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
      files: {
        [`${ovr.persistSdkRoot}\\${ACTIVE_SDK_MARKER}`]: "5.0.0",
        // marker present but NO valid manifest for 5.0.0 → override rejected
      },
    });
    const res = await provisionWinSdk(packaged, { fs });
    expect(res.version).toBe("4.9.169");
  });
});

describe("provisionWinSdk — failure modes", () => {
  beforeEach(() => _resetProvisionState());

  it("throws when the bundle has no SDK version", async () => {
    const fs = makeFakeFs({ dirs: { [BUNDLE_SDKS]: ["current", "README.md"] } });
    await expect(provisionWinSdk(packaged, { fs })).rejects.toThrow(/no SDK version/i);
  });

  it("throws when the bundle has no keymaps to seed", async () => {
    const fs = makeFakeFs({ dirs: { [BUNDLE_SDKS]: ["4.9.169"], [KEYMAPS_SRC]: [] } });
    await expect(provisionWinSdk(packaged, { fs })).rejects.toThrow(/no keymaps/i);
  });
});

describe("ensureWinSdkProvisioned — process cache", () => {
  beforeEach(() => _resetProvisionState());

  it("provisions once and reuses the cached result for concurrent callers", async () => {
    const fs = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169"], [KEYMAPS_SRC]: ["en-us"] },
    });
    const [a, b] = await Promise.all([
      ensureWinSdkProvisioned(packaged, { fs }),
      ensureWinSdkProvisioned(packaged, { fs }),
    ]);
    expect(a).toBe(b); // same cached promise result
    // Only ONE copyTree across both calls.
    expect(fs.calls.filter((c) => c.startsWith("copyTree")).length).toBe(1);
  });

  it("clears the cache on failure so a later call retries", async () => {
    const failing = makeFakeFs({ dirs: { [BUNDLE_SDKS]: [] } });
    await expect(ensureWinSdkProvisioned(packaged, { fs: failing })).rejects.toThrow();

    // A subsequent call with a healthy fs must run again (not return the failure).
    const healthy = makeFakeFs({
      dirs: { [BUNDLE_SDKS]: ["4.9.169"], [KEYMAPS_SRC]: ["en-us"] },
    });
    const res = await ensureWinSdkProvisioned(packaged, { fs: healthy });
    expect(res.version).toBe("4.9.169");
  });
});

// ---------------------------------------------------------------------------
// refreshWinSdkFirmware (fw-rev–gated firmware refresh)
// ---------------------------------------------------------------------------

describe("refreshWinSdkFirmware", () => {
  const p = planWinSdkProvision(packaged, "4.9.169");

  /** Bundle qemu dir for a board. */
  const bundleQemu = (board: string) => `${p.bundleSdkCore}\\pebble\\${board}\\qemu`;
  /** Target qemu dir for a board. */
  const targetQemu = (board: string) => `${p.targetSdkCore}\\pebble\\${board}\\qemu`;
  /** Decompressed spi for a board under the persist root. */
  const decompressedSpi = (board: string) =>
    `${p.persistSdkRoot}\\${p.version}\\${board}\\qemu_spi_flash.bin`;

  /** A fake fs whose bundle carries `.fw-rev` + every board's blobs. */
  function bundleWithFw(rev: string, boards: readonly string[] = FW_REFRESH_BOARDS) {
    const files: Record<string, string> = { [p.bundleFwRev]: rev };
    for (const board of boards) {
      for (const blob of FW_REFRESH_BLOBS) files[`${bundleQemu(board)}\\${blob}`] = "fw";
    }
    return makeFakeFs({ files });
  }

  it("(a) marker equal → no refresh, no fs writes", async () => {
    const fs = bundleWithFw("freeze-fix-1");
    // Target already stamped with the same rev.
    await fs.writeText(p.targetFwRev, "freeze-fix-1");
    fs.calls.length = 0;

    const refreshed = await refreshWinSdkFirmware(fs, p, false);
    expect(refreshed).toBe(false);
    expect(fs.calls).toEqual([]);
  });

  it("(b) marker differs → copies the 3 boards' blobs, deletes decompressed spi, writes new marker", async () => {
    const fs = bundleWithFw("freeze-fix-1");
    await fs.writeText(p.targetFwRev, "freeze-fix-0"); // stale rev present
    fs.calls.length = 0;

    const refreshed = await refreshWinSdkFirmware(fs, p, false);
    expect(refreshed).toBe(true);

    for (const board of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) {
        expect(fs.calls).toContain(`copyFile ${bundleQemu(board)}\\${blob} -> ${targetQemu(board)}\\${blob}`);
      }
      expect(fs.calls).toContain(`remove ${decompressedSpi(board)}`);
    }
    // Exactly 2 blobs × 3 boards copied.
    expect(fs.calls.filter((c) => c.startsWith("copyFile")).length).toBe(FW_REFRESH_BOARDS.length * FW_REFRESH_BLOBS.length);
    // New marker stamped last.
    expect(fs.calls).toContain(`writeText ${p.targetFwRev}`);
    expect(await fs.readText(p.targetFwRev)).toBe("freeze-fix-1");
  });

  it("(c) target marker missing → treated as differ → refresh runs", async () => {
    const fs = bundleWithFw("freeze-fix-1"); // no target .fw-rev written
    fs.calls.length = 0;

    const refreshed = await refreshWinSdkFirmware(fs, p, false);
    expect(refreshed).toBe(true);
    expect(fs.calls.filter((c) => c.startsWith("copyFile")).length).toBe(FW_REFRESH_BOARDS.length * FW_REFRESH_BLOBS.length);
    expect(await fs.readText(p.targetFwRev)).toBe("freeze-fix-1");
  });

  it("(d) bundle marker missing → skip entirely (no-op)", async () => {
    // Bundle has board blobs but no .fw-rev marker.
    const files: Record<string, string> = {};
    for (const board of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) files[`${bundleQemu(board)}\\${blob}`] = "fw";
    }
    const fs = makeFakeFs({ files });
    fs.calls.length = 0;

    const refreshed = await refreshWinSdkFirmware(fs, p, false);
    expect(refreshed).toBe(false);
    expect(fs.calls).toEqual([]);
  });

  it("(e) fresh full copy this run → don't double-refresh", async () => {
    const fs = bundleWithFw("freeze-fix-1"); // would otherwise differ (no target rev)
    fs.calls.length = 0;

    const refreshed = await refreshWinSdkFirmware(fs, p, /* alreadyCopiedFresh */ true);
    expect(refreshed).toBe(false);
    expect(fs.calls).toEqual([]);
  });

  it("(f) a board's blob missing in bundle → skip that board without throwing", async () => {
    // chalk has no blobs in the bundle; basalt + diorite do.
    const fs = bundleWithFw("freeze-fix-1", ["basalt", "diorite"]);
    await fs.writeText(p.targetFwRev, "freeze-fix-0");
    fs.calls.length = 0;

    const refreshed = await refreshWinSdkFirmware(fs, p, false);
    expect(refreshed).toBe(true);

    // chalk skipped — no copies for it.
    expect(fs.calls.some((c) => c.includes(`\\chalk\\`))).toBe(false);
    // basalt + diorite refreshed: 2 boards × 2 blobs.
    expect(fs.calls.filter((c) => c.startsWith("copyFile")).length).toBe(2 * FW_REFRESH_BLOBS.length);
    // Marker still advanced.
    expect(await fs.readText(p.targetFwRev)).toBe("freeze-fix-1");
  });

  it("is wired into provisionWinSdk: an existing install with a stale fw-rev gets refreshed", async () => {
    _resetProvisionState();
    const files: Record<string, string> = {
      // already-provisioned (valid manifest + keymaps) so no full copy happens
      [p.targetManifest]: JSON.stringify({ type: "sdk-core", version: "4.9.169" }),
      [`${p.targetKeymaps}\\en-us`]: "x",
      // bundle ships a newer fw-rev than the target
      [p.bundleFwRev]: "freeze-fix-1",
      [p.targetFwRev]: "freeze-fix-0",
    };
    for (const board of FW_REFRESH_BOARDS) {
      for (const blob of FW_REFRESH_BLOBS) files[`${bundleQemu(board)}\\${blob}`] = "fw";
    }
    const fs = makeFakeFs({
      files,
      dirs: { [BUNDLE_SDKS]: ["4.9.169", "current"], [KEYMAPS_SRC]: ["en-us"] },
    });

    const res = await provisionWinSdk(packaged, { fs });
    expect(res.actions.copiedSdkCore).toBe(false);
    expect(res.actions.refreshedFirmware).toBe(true);
    expect(await fs.readText(p.targetFwRev)).toBe("freeze-fix-1");
  });

  it("FW_REFRESH_BOARDS covers the stm32f4 trio AND the M33 full-launcher trio", () => {
    for (const board of ["basalt", "chalk", "diorite", "emery", "gabbro", "flint"]) {
      expect(FW_REFRESH_BOARDS).toContain(board);
    }
  });
});
