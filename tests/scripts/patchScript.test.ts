import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// scripts/apply-pebble-tool-patches.py re-ports the native-Windows patches onto
// every pebble-tool / pypkjs bump. A patch whose anchor has moved must stop the
// build, never skip silently, so these tests drive the script's own patch_file
// through its --self-test-* modes.
const repo = resolve(__dirname, "..", "..");
const script = join(repo, "scripts", "apply-pebble-tool-patches.py");
const bundled = join(repo, "vendor", "pebble-py", "PebbleStudioEmu.exe");
const python = existsSync(bundled) ? bundled : "python";

function runSelfTest(mode: string, dir: string) {
  return spawnSync(python, ["-I", script, mode, dir], { encoding: "utf-8" });
}

function withTempFile(fn: (dir: string, file: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "pb-patch-"));
  const file = join(dir, "a.py");
  writeFileSync(file, "x = 1\n");
  try {
    fn(dir, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("apply-pebble-tool-patches.py", () => {
  it("patch_file fails loudly when an anchor is missing", () => {
    withTempFile((dir, file) => {
      const r = runSelfTest("--self-test-missing-anchor", dir);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("anchor not found");
      expect(r.stderr).toContain("self-test missing anchor");
      expect(readFileSync(file, "utf-8")).toBe("x = 1\n");
    });
  });

  it("patch_file applies a present anchor exactly once", () => {
    withTempFile((dir, file) => {
      const first = runSelfTest("--self-test-present-anchor", dir);
      expect(first.status).toBe(0);
      const once = readFileSync(file, "utf-8");
      expect(once).not.toBe("x = 1\n");
      expect(once.split("self-test patched").length - 1).toBe(1);

      // Re-running is a no-op: the sentinel stops a second application.
      const second = runSelfTest("--self-test-present-anchor", dir);
      expect(second.status).toBe(0);
      expect(readFileSync(file, "utf-8")).toBe(once);
    });
  });
});
