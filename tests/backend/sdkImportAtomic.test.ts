import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The copy step can be made to fail part-way (after landing some files), the way
// a full disk or a quit mid-copy does. Everything else is the real fs.
const copyFail: { next: NodeJS.ErrnoException | null; dests: string[] } = { next: null, dests: [] };
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  return {
    ...real,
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

const { importSdkCore } = await import("../../src/main/backend/sdkController.js");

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
