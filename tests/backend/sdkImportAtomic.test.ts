import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The copy step can be made to fail part-way (after landing some files), the way
// a full disk or a quit mid-copy does. Everything else is the real fs.
const copyFail: { next: NodeJS.ErrnoException | null; dests: string[] } = { next: null, dests: [] };
// rename can be made to fail (as AV or the indexer holding a file does) for any
// (from, to) the predicate picks, on every retry.
const renameFail: { when: ((from: string, to: string) => boolean) | null } = { when: null };
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (renameFail.when?.(from, to)) {
        throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
      }
      return real.rename(from, to);
    },
    cp: async (src: string, dst: string, opts?: Parameters<typeof real.cp>[2]) => {
      copyFail.dests.push(dst);
      await real.cp(src, dst, opts);
      const err = copyFail.next;
      if (err) {
        copyFail.next = null;
        throw err;
      }
    },
  };
});

const { importSdkCore, restorePendingSdks } = await import("../../src/main/backend/sdkController.js");

const manifest = (ver: string): string => JSON.stringify({ type: "sdk-core", version: ver });
const noRun = async () => ({ code: 1, stdout: "", stderr: "" });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "impatomic-"));
  const ctx = { packaged: false, resourcesPath: root, repoRoot: root, userDataDir: join(root, "ud") };
  const persist = join(root, "ud", "pebble-data", "pebble-sdk");
  const src = join(root, "src", "sdk-core");
  await mkdir(join(src, "pebble", "emery", "qemu"), { recursive: true });
  await writeFile(join(src, "manifest.json"), manifest("4.33.1"));
  await writeFile(join(src, "pebble", "emery", "qemu", "qemu_micro_flash.bin"), "NEW");
  return { root, ctx, persist, pick: join(root, "src") };
}

const enospc = (): NodeJS.ErrnoException =>
  Object.assign(new Error("ENOSPC: no space left on device, copyfile 'a' -> 'b'"), { code: "ENOSPC" });

beforeEach(() => {
  copyFail.next = null;
  copyFail.dests.length = 0;
  renameFail.when = null;
});

describe("importSdkCore is atomic (spec: stage in the persist root, then rename into SDKs\\<ver>)", () => {
  it("stages the copy under .download-tmp, never straight into SDKs\\<ver>", async () => {
    const t = await setup();
    try {
      expect(await importSdkCore(t.ctx, t.pick, { run: noRun })).toBe("4.33.1");
      expect(copyFail.dests).toHaveLength(1);
      expect(copyFail.dests[0].startsWith(join(t.persist, ".download-tmp"))).toBe(true);
      const core = join(t.persist, "SDKs", "4.33.1", "sdk-core");
      expect(existsSync(join(core, ".complete"))).toBe(true);
      expect(await readFile(join(core, "pebble", "emery", "qemu", "qemu_micro_flash.bin"), "utf8")).toBe("NEW");
      // The staging dir is gone once the import lands.
      expect(await readdir(join(t.persist, ".download-tmp")).catch(() => [])).toEqual([]);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("a disk-full copy leaves no SDKs\\<ver>, no staging dir, and names the free space", async () => {
    const t = await setup();
    try {
      copyFail.next = enospc();
      const err = await importSdkCore(t.ctx, t.pick, { run: noRun }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/^Not enough free disk space to install the SDK/);
      expect((err as Error).message).not.toMatch(/ENOSPC|copyfile/);
      expect(existsSync(join(t.persist, "SDKs", "4.33.1"))).toBe(false);
      expect(await readdir(join(t.persist, ".download-tmp")).catch(() => [])).toEqual([]);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("a failed re-import keeps the existing SDKs\\<ver> tree whole", async () => {
    const t = await setup();
    try {
      const verDir = join(t.persist, "SDKs", "4.33.1");
      const old = join(verDir, "sdk-core");
      await mkdir(old, { recursive: true });
      await writeFile(join(old, "manifest.json"), manifest("4.33.1"));
      await writeFile(join(old, ".complete"), "4.33.1");
      await writeFile(join(verDir, ".full-launcher"), "1");
      await mkdir(join(verDir, "toolchain"), { recursive: true });
      copyFail.next = enospc();
      await expect(importSdkCore(t.ctx, t.pick, { run: noRun })).rejects.toThrow(/free disk space/);
      expect(existsSync(join(old, ".complete"))).toBe(true);
      expect(existsSync(join(old, "pebble"))).toBe(false); // nothing half-copied over it
      expect(existsSync(join(verDir, ".full-launcher"))).toBe(true);
      expect(existsSync(join(verDir, "toolchain"))).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("a successful re-import replaces sdk-core and drops the old overlay state, keeping siblings", async () => {
    const t = await setup();
    try {
      const verDir = join(t.persist, "SDKs", "4.33.1");
      await mkdir(join(verDir, "sdk-core"), { recursive: true });
      await writeFile(join(verDir, "sdk-core", "stale.txt"), "old");
      await writeFile(join(verDir, ".full-launcher"), "1");
      await mkdir(join(verDir, ".stock-fw", "emery"), { recursive: true });
      await mkdir(join(verDir, "toolchain"), { recursive: true });
      await importSdkCore(t.ctx, t.pick, { run: noRun });
      expect(existsSync(join(verDir, "sdk-core", "stale.txt"))).toBe(false);
      expect(existsSync(join(verDir, "sdk-core", ".complete"))).toBe(true);
      expect(existsSync(join(verDir, ".full-launcher"))).toBe(false);
      expect(existsSync(join(verDir, ".stock-fw"))).toBe(false);
      expect(existsSync(join(verDir, "toolchain"))).toBe(true);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("maps a Python 'No space left' traceback to the free-space message", async () => {
    const t = await setup();
    try {
      const archive = join(t.root, "sdk-core.tar.bz2");
      await writeFile(archive, "x");
      const run = async () => ({
        code: 1,
        stdout: "",
        stderr: "Traceback (most recent call last):\n  File \"<string>\", line 14, in <module>\nOSError: [Errno 28] No space left on device\n",
      });
      await expect(importSdkCore(t.ctx, archive, { run })).rejects.toThrow(/^Not enough free disk space to install the SDK/);
      expect(await readdir(join(t.persist, ".download-tmp")).catch(() => [])).toEqual([]);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("surfaces the last meaningful stderr line of a failed extract, not the traceback header", async () => {
    const t = await setup();
    try {
      const archive = join(t.root, "sdk-core.tar.bz2");
      await writeFile(archive, "x");
      const run = async () => ({
        code: 1,
        stdout: "",
        stderr: "Traceback (most recent call last):\n  File \"<string>\", line 13, in <module>\ntarfile.ReadError: file could not be opened successfully\n\n",
      });
      await expect(importSdkCore(t.ctx, archive, { run })).rejects.toThrow(
        "Couldn't extract the SDK archive: tarfile.ReadError: file could not be opened successfully",
      );
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });
});

describe("the previous SDK survives a swap that can't finish (re-review fix)", () => {
  async function withPrevious() {
    const t = await setup();
    const verDir = join(t.persist, "SDKs", "4.33.1");
    await mkdir(join(verDir, "sdk-core"), { recursive: true });
    await writeFile(join(verDir, "sdk-core", "manifest.json"), manifest("4.33.1"));
    await writeFile(join(verDir, "sdk-core", ".complete"), "4.33.1");
    await writeFile(join(verDir, "sdk-core", "old.txt"), "previous build");
    await writeFile(join(verDir, ".full-launcher"), "1");
    return { ...t, verDir };
  }

  it("keeps the previous files when the forward rename and a restore rename both fail, and restores them at init", async () => {
    const t = await withPrevious();
    try {
      const target = join(t.verDir, "sdk-core");
      // Forward rename (staged copy -> SDKs\<ver>\sdk-core) fails, and so does
      // putting the old sdk-core back.
      renameFail.when = (from, to) => to === target;
      const err = await importSdkCore(t.ctx, t.pick, { run: noRun }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe(
        "Couldn't finish installing SDK 4.33.1, and its previous copy couldn't be put back yet. " +
          "It is kept and will be restored the next time Pebble Studio starts.",
      );
      // The previous files still exist on disk, outside the swept .download-tmp.
      const pending = join(t.persist, ".sdk-restore");
      const [entry] = await readdir(pending);
      expect(await readFile(join(pending, entry, "sdk-core", "old.txt"), "utf8")).toBe("previous build");
      // The marker, whose restore succeeded, is back in place.
      expect(existsSync(join(t.verDir, ".full-launcher"))).toBe(true);

      // Next launch: the init restore puts the previous sdk-core back.
      renameFail.when = null;
      await restorePendingSdks(t.persist);
      expect(await readFile(join(target, "old.txt"), "utf8")).toBe("previous build");
      expect(existsSync(join(target, ".complete"))).toBe(true);
      expect(await readdir(pending).catch(() => [])).toEqual([]);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  }, 20000);

  it("init restores a previous tree left aside by a quit mid-swap", async () => {
    const t = await setup();
    try {
      const aside = join(t.persist, ".sdk-restore", "4.17-0a1b2c3d4e5f");
      await mkdir(join(aside, "sdk-core"), { recursive: true });
      await writeFile(join(aside, "sdk-core", ".complete"), "4.17");
      await writeFile(join(aside, ".full-launcher"), "1");
      await mkdir(join(t.persist, "SDKs", "4.17", "toolchain"), { recursive: true });
      await restorePendingSdks(t.persist);
      expect(existsSync(join(t.persist, "SDKs", "4.17", "sdk-core", ".complete"))).toBe(true);
      expect(existsSync(join(t.persist, "SDKs", "4.17", ".full-launcher"))).toBe(true);
      expect(existsSync(aside)).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("keeps the marker and stash when only their put-back fails, and restores them at init", async () => {
    const t = await withPrevious();
    try {
      await mkdir(join(t.verDir, ".stock-fw", "emery"), { recursive: true });
      await writeFile(join(t.verDir, ".stock-fw", "emery", "qemu_micro_flash.bin"), "STOCK");
      const target = join(t.verDir, "sdk-core");
      // The forward rename fails, the sdk-core put-back succeeds, and the
      // marker and stash put-backs fail.
      renameFail.when = (from, to) =>
        (to === target && from.includes(".download-tmp")) ||
        to === join(t.verDir, ".full-launcher") ||
        to === join(t.verDir, ".stock-fw");
      await expect(importSdkCore(t.ctx, t.pick, { run: noRun })).rejects.toThrow(/will be restored the next time/);
      expect(await readFile(join(target, "old.txt"), "utf8")).toBe("previous build");
      expect(existsSync(join(target, ".complete"))).toBe(true);
      expect(existsSync(join(t.verDir, ".full-launcher"))).toBe(false);

      renameFail.when = null;
      await restorePendingSdks(t.persist);
      expect(existsSync(join(t.verDir, ".full-launcher"))).toBe(true);
      expect(await readFile(join(t.verDir, ".stock-fw", "emery", "qemu_micro_flash.bin"), "utf8")).toBe("STOCK");
      expect(await readFile(join(target, "old.txt"), "utf8")).toBe("previous build");
      expect(await readdir(join(t.persist, ".sdk-restore")).catch(() => [])).toEqual([]);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  }, 20000);

  it("init drops a previous tree once the new copy did land", async () => {
    const t = await setup();
    try {
      const aside = join(t.persist, ".sdk-restore", "4.17-0a1b2c3d4e5f");
      await mkdir(join(aside, "sdk-core"), { recursive: true });
      await writeFile(join(aside, "sdk-core", "old.txt"), "old");
      await writeFile(join(aside, ".full-launcher"), "1");
      await writeFile(join(aside, ".landed"), "4.17");
      const core = join(t.persist, "SDKs", "4.17", "sdk-core");
      await mkdir(core, { recursive: true });
      await writeFile(join(core, ".complete"), "4.17");
      await restorePendingSdks(t.persist);
      expect(existsSync(join(core, "old.txt"))).toBe(false);
      // The new import loads stock, so the old overlay marker stays gone.
      expect(existsSync(join(t.persist, "SDKs", "4.17", ".full-launcher"))).toBe(false);
      expect(existsSync(aside)).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("init ignores entries that aren't a version-id name", async () => {
    const t = await setup();
    try {
      // Not <version>-<lowercase hex>: neither may be restored or deleted.
      const notes = join(t.persist, ".sdk-restore", "notes");
      const odd = join(t.persist, ".sdk-restore", "4.17-NOT-HEX");
      await mkdir(notes, { recursive: true });
      await mkdir(join(odd, "sdk-core"), { recursive: true });
      await writeFile(join(odd, "sdk-core", ".complete"), "4.17");
      await restorePendingSdks(t.persist);
      expect(existsSync(notes)).toBe(true);
      expect(existsSync(join(odd, "sdk-core", ".complete"))).toBe(true);
      expect(existsSync(join(t.persist, "SDKs", "4.17"))).toBe(false);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });
});
