import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UpdateCheck, type UpdateCheckDeps } from "../../src/main/backend/updateCheck.js";
import type { CatalogEntry } from "../../src/main/backend/languageController.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "upd-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const entry = (isoLocal: string, version: number): CatalogEntry =>
  ({ isoLocal, name: isoLocal, localName: isoLocal, version, file: "u", source: "core" });

function make(over: Partial<UpdateCheckDeps> = {}) {
  const emit = vi.fn();
  const deps: UpdateCheckDeps = {
    sdkRemoteVersions: async () => ["4.9.169", "4.10.0"],
    sdkLocalVersions: async () => ["4.9.169"],
    coreManifest: async () => [],
    installedPacks: async () => ({}),
    seenFile: join(dir, "updates-seen.json"),
    emit,
    ...over,
  };
  return { uc: new UpdateCheck(deps), emit, deps };
}

describe("updateCheck", () => {
  it("no local SDKs sets no newSdk", async () => {
    const { uc } = make({ sdkLocalVersions: async () => [] });
    const f = await uc.run();
    expect(f.newSdk).toBeNull();
    expect(f.settingsDot).toBe(false);
  });

  it("newer sdk sets newSdk and dot; seen clears dot and persists", async () => {
    const { uc, emit, deps } = make();
    const f = await uc.run();
    expect(f.newSdk).toBe("4.10.0");
    expect(f.settingsDot).toBe(true);
    expect(emit).toHaveBeenLastCalledWith(f);
    uc.seen();
    expect(uc.flags().settingsDot).toBe(false);
    expect(uc.flags().newSdk).toBe("4.10.0");
    expect(JSON.parse(readFileSync(deps.seenFile, "utf8")).lastSeen).toBe("4.10.0");
    expect(existsSync(deps.seenFile)).toBe(true);
    // a fresh launch with the same SDK: flagged but no dot
    const again = make();
    expect((await again.uc.run())).toMatchObject({ newSdk: "4.10.0", settingsDot: false });
  });

  it("compares numerically, not lexically", async () => {
    const { uc } = make({ sdkRemoteVersions: async () => ["4.9.169", "4.44"], sdkLocalVersions: async () => ["4.9.169"] });
    expect((await uc.run()).newSdk).toBe("4.44");
  });

  it("equal versions yield no flags", async () => {
    const { uc } = make({ sdkRemoteVersions: async () => ["4.9.169"] });
    expect(await uc.run()).toEqual({ newSdk: null, settingsDot: false, packUpdates: {} });
  });

  it("offline yields no flags and no throw", async () => {
    const boom = async (): Promise<never> => { throw new Error("offline"); };
    const { uc } = make({ sdkRemoteVersions: boom, coreManifest: boom });
    await expect(uc.run()).resolves.toEqual({ newSdk: null, settingsDot: false, packUpdates: {} });
  });

  it("higher pack version lists locale under board", async () => {
    const { uc } = make({
      coreManifest: async () => [entry("fr_FR", 5), entry("de_DE", 3)],
      installedPacks: async () => ({ emery: [{ locale: "fr_FR", version: 4 }, { locale: "de_DE", version: 3 }] }),
    });
    expect((await uc.run()).packUpdates).toEqual({ emery: ["fr_FR"] });
  });
});
