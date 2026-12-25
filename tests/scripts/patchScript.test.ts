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

  describe("patch 18: pypkjs pebble_manager.py re-asks WatchVersion (restore/cold-boot bridge death)", () => {
    // The firmware can drop the FIRST WatchVersion request pypkjs sends (seen on
    // basalt restore boots: it answers only after its own AppVersion handshake).
    // pypkjs 3.1 then waits libpebble2's 15 s before dying, and starts its
    // websocket only after this call, so emu-control (about 5.5 s connect window)
    // exits and the bridge is dead: "The watch stopped responding".
    const UPSTREAM = [
      "class PebbleManager(object):",
      "    def connect(self):",
      "        self.pebble.connect()",
      "        greenlet = gevent.spawn(self.pebble.run_sync)",
      "        self.pebble.fetch_watch_info()",
      "        self.register_endpoints()",
      "        return greenlet",
      "",
      "    def disconnect(self):",
      "        pass",
      "",
    ].join("\n");
    function withManager(fn: (dir: string, file: string) => void) {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch18-"));
      const file = join(dir, "pebble_manager.py");
      writeFileSync(file, UPSTREAM);
      try { fn(dir, file); } finally { rmSync(dir, { recursive: true, force: true }); }
    }

    it("replaces the single fetch_watch_info with a short-timeout retry, once", () => {
      withManager((_dir, file) => {
        const r = spawnSync(python, ["-I", script, "--patch-pebble-manager", file], { encoding: "utf-8" });
        expect(r.status, r.stderr).toBe(0);
        const once = readFileSync(file, "utf-8");
        expect(once).toContain("self._fetch_watch_info()");
        expect(once).toContain("def _fetch_watch_info(self, attempts=10, timeout=1.5):");
        expect(once).not.toContain("        self.pebble.fetch_watch_info()\n        self.register_endpoints()");
        const again = spawnSync(python, ["-I", script, "--patch-pebble-manager", file], { encoding: "utf-8" });
        expect(again.status).toBe(0);
        expect(readFileSync(file, "utf-8")).toBe(once);
      });
    });

    it.skipIf(!existsSync(bundled))("the patched connect retries an unanswered WatchVersion and succeeds", () => {
      withManager((dir, file) => {
        expect(spawnSync(python, ["-I", script, "--patch-pebble-manager", file], { encoding: "utf-8" }).status).toBe(0);
        const driver = join(dir, "drive.py");
        writeFileSync(driver, [
          "import sys, types, logging",
          "sys.path.insert(0, sys.argv[1])",
          "from libpebble2.exceptions import TimeoutError as T",
          "src = open(sys.argv[2]).read()",
          "ns = {'gevent': types.SimpleNamespace(spawn=lambda f: 'g'), 'logger': logging.getLogger('t')}",
          "exec(src, ns)",
          "calls = []",
          "class FakePebble:",
          "    _watch_info = None",
          "    def connect(self): pass",
          "    def run_sync(self): pass",
          "    def send_and_read(self, packet, endpoint, timeout=15):",
          "        calls.append(timeout)",
          "        if len(calls) < 3: raise T()",
          "        return types.SimpleNamespace(data='INFO')",
          "    def fetch_watch_info(self): raise AssertionError('fell back to the 15 s fetch')",
          "m = ns['PebbleManager'].__new__(ns['PebbleManager'])",
          "m.pebble = FakePebble()",
          "m.register_endpoints = lambda: None",
          "assert m.connect() == 'g'",
          "assert m.pebble._watch_info == 'INFO', m.pebble._watch_info",
          "assert calls == [1.5, 1.5, 1.5], calls",
          "print('ok')",
        ].join("\n"));
        const sp = join(repo, "vendor", "pebble-py", "Lib", "site-packages");
        const r = spawnSync(python, ["-I", driver, sp, file], { encoding: "utf-8" });
        expect(r.stdout + r.stderr).toContain("ok");
        expect(r.status).toBe(0);
      });
    });
  });
  describe("patch 19: pypkjs builtin.py writes watch changes back to the fixtures file", () => {
    const fixture = join(repo, "tests", "scripts", "fixtures", "pypkjs-3.1.0-builtin.py");
    it("patch 19 applies to pristine pypkjs 3.1 builtin.py and is idempotent", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch19-"));
      try {
        const file = join(dir, "builtin.py");
        writeFileSync(file, readFileSync(fixture));
        const first = spawnSync(python, ["-I", script, "--patch-builtin", file], { encoding: "utf-8" });
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout.split("[apply]").length - 1).toBe(7);
        expect(first.stdout).not.toContain("[skip]");
        const once = readFileSync(file, "utf-8");
        expect(once.split("Pebble Studio patch 19").length - 1).toBe(1);
        if (existsSync(bundled)) {
          const c = spawnSync(python, ["-I", "-c", "import py_compile,sys; py_compile.compile(sys.argv[1], cfile=sys.argv[1]+'.pyc', doraise=True)", file], { encoding: "utf-8" });
          expect(c.status, c.stderr).toBe(0);
        }
        const second = spawnSync(python, ["-I", script, "--patch-builtin", file], { encoding: "utf-8" });
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file, "utf-8")).toBe(once);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
