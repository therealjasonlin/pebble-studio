import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { VENDOR_PY, findPython, skipNote } from "../helpers/python.js";

// scripts/apply-pebble-tool-patches.py re-ports the native-Windows patches onto
// every pebble-tool / pypkjs bump. A patch whose anchor has moved must stop the
// build, never skip silently, so these tests drive the script's own patch_file
// through its --self-test-* modes.
const repo = resolve(__dirname, "..", "..");
const script = join(repo, "scripts", "apply-pebble-tool-patches.py");
const python = findPython() ?? "";
const noPy = skipNote(!python, "no Python found (vendor exe, py -3, python): apply-pebble-tool-patches.py tests skipped");
// Probes that import the vendor pypkjs / libpebble2 run only on the bundled interpreter.
const noVendor = noPy || skipNote(python !== VENDOR_PY, `${python} is not the bundled PebbleStudioEmu.exe: vendor pypkjs/libpebble2 probes skipped`);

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

describe.skipIf(noPy)("apply-pebble-tool-patches.py", () => {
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

    it.skipIf(noVendor)("the patched connect retries an unanswered WatchVersion and succeeds", () => {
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
        expect(first.stdout.split("[apply]").length - 1).toBe(8);
        expect(first.stdout).not.toContain("[skip]");
        const once = readFileSync(file, "utf-8");
        expect(once.split("Pebble Studio patch 19").length - 1).toBe(1);
        const c = spawnSync(python, ["-I", "-c", "import py_compile,sys; py_compile.compile(sys.argv[1], cfile=sys.argv[1]+'.pyc', doraise=True)", file], { encoding: "utf-8" });
        expect(c.status, c.stderr).toBe(0);
        const second = spawnSync(python, ["-I", script, "--patch-builtin", file], { encoding: "utf-8" });
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file, "utf-8")).toBe(once);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // Drives the patched FixtureStore against stub imports (the real pypkjs plugin
    // package isn't needed: builtin.py only pulls names from it at import time).
    function runStore(scenario: string): { out: string; status: number | null; dir: string; file: string } {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch19s-"));
      const pkg = join(dir, "pk", "plugins");
      mkdirSync(pkg, { recursive: true });
      writeFileSync(join(dir, "pk", "__init__.py"), "");
      writeFileSync(join(pkg, "__init__.py"), "INVALID_ARGS=INVALID_REQUEST=PLUGIN_UNAVAILABLE=1\ndef action_error(*a, **k): return None\n");
      writeFileSync(join(pkg, "images.py"), "");
      writeFileSync(join(pkg, "manifest.py"), "");
      writeFileSync(join(pkg, "base.py"), "class Plugin(object):\n    pass\n");
      writeFileSync(join(dir, "gevent.py"), "def sleep(*a, **k): pass\n");
      const target = join(pkg, "builtin.py");
      writeFileSync(target, readFileSync(fixture));
      const ap = spawnSync(python, ["-I", script, "--patch-builtin", target], { encoding: "utf-8" });
      expect(ap.status, ap.stderr).toBe(0);
      const file = join(dir, "fixtures.json");
      const driver = join(dir, "driver.py");
      writeFileSync(driver, [
        "import sys, os, json, glob",
        "sys.path.insert(0, sys.argv[1])",
        "from pk.plugins import builtin",
        "path = sys.argv[2]",
        "logs = []",
        scenario,
      ].join("\n"));
      const r = spawnSync(python, ["-I", driver, dir, file], { encoding: "utf-8" });
      return { out: r.stdout + r.stderr, status: r.status, dir, file };
    }
    it("patch19: write-back after host edit reloads host keys", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "json.dump({'watch/x': [{'v': 1}], 'host/new': [{'h': 2}]}, open(path, 'w'))",
        "os.utime(path, (s._mtime + 10, s._mtime + 10))",
        "s._current['watch/x'] = [{'v': 99}]",
        "s._write_back('watch/x')",
        "data = json.load(open(path))",
        "assert data['host/new'] == [{'h': 2}], data",
        "assert data['watch/x'] == [{'v': 99}], data",
        "assert s.instances('host/new') == [{'h': 2}], s._current",
        "assert s.instances('watch/x') == [{'v': 99}]",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
    it("patch19: os.replace failure removes tmp", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "s._current['watch/x'] = [{'v': 5}]",
        "def boom(a, b): raise OSError('nope')",
        "builtin.os.replace = boom",
        "s._write_back('watch/x')",
        "left = glob.glob(os.path.dirname(path) + '/*.tmp*')",
        "assert left == [], left",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
    it("patch19: TypeError in write-back does not break the action", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "s._current['watch/x'] = [{'v': object()}]",
        "s._write_back('watch/x')",
        "assert any('write-back failed' in m for m in logs), logs",
        "assert glob.glob(os.path.dirname(path) + '/*.tmp*') == []",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
    it("write-back log names the key and path", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "s._current['watch/x'] = [{'v': object()}]",
        "s._write_back('watch/x')",
        "want = 'Plugin fixtures write-back failed for watch/x (%s): ' % path",
        "assert any(m.startswith(want) for m in logs), logs",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
    it("same-mtime host edit with a new size reloads", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "st = os.stat(path)",
        "json.dump({'watch/x': [{'v': 1}], 'host/new': [{'h': 2}]}, open(path, 'w'))",
        // Same mtime tick as the load: only the size tells the edit apart.
        "os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))",
        "assert os.stat(path).st_mtime_ns == st.st_mtime_ns and os.stat(path).st_size != st.st_size",
        "s._current['watch/x'] = [{'v': 99}]",
        "s._write_back('watch/x')",
        "data = json.load(open(path))",
        "assert data.get('host/new') == [{'h': 2}], data",
        "assert data['watch/x'] == [{'v': 99}], data",
        "assert s.instances('host/new') == [{'h': 2}], s._current",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
    it("patch19: a tmp that can't be removed is logged", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "s._current['watch/x'] = [{'v': 5}]",
        "def boom(a, b): raise OSError('nope')",
        "def stuck(p): raise PermissionError('in use')",
        "builtin.os.replace = boom",
        "builtin.os.remove = stuck",
        "s._write_back('watch/x')",
        "assert any(m.startswith(\"Couldn't remove \" + path + '.tmp-') and m.endswith('in use') for m in logs), logs",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
    it("patch19: a successful write-back logs nothing about the tmp", () => {
      const r = runStore([
        "json.dump({'watch/x': [{'v': 1}]}, open(path, 'w'))",
        "s = builtin.FixtureStore(path, logs.append)",
        "s.load_file()",
        "s._current['watch/x'] = [{'v': 5}]",
        "s._write_back('watch/x')",
        "assert not any('remove' in m or 'failed' in m for m in logs), logs",
        "assert json.load(open(path))['watch/x'] == [{'v': 5}]",
        "print('ok')",
      ].join("\n"));
      try {
        expect(r.out).toContain("ok");
        expect(r.status).toBe(0);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    });
  });

  describe("patch 20: pypkjs websocket.py per-socket real-phone passthrough", () => {
    const fixture = join(repo, "tests", "scripts", "fixtures", "pypkjs-3.1.0-websocket.py");
    const vendorPkg = join(repo, "vendor", "pebble-py", "Lib", "site-packages", "pypkjs");
    const noPkg = noVendor || skipNote(!existsSync(vendorPkg), `${vendorPkg} is missing: patch 20 probes skipped`);

    it("--patch-websocket is idempotent", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch20-"));
      try {
        const file = join(dir, "websocket.py");
        writeFileSync(file, readFileSync(fixture));
        const first = spawnSync(python, ["-I", script, "--patch-websocket", file], { encoding: "utf-8" });
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout).toContain("[apply]");
        expect(first.stdout).not.toContain("[skip]");
        const once = readFileSync(file, "utf-8");
        expect(once.split("def do_studio_passthrough(").length - 1).toBe(1);
        expect(once.split("0x10: self.do_studio_passthrough").length - 1).toBe(1);
        const c = spawnSync(python, ["-I", "-c", "import py_compile,sys; py_compile.compile(sys.argv[1], cfile=sys.argv[1]+'.pyc', doraise=True)", file], { encoding: "utf-8" });
        expect(c.status, c.stderr).toBe(0);
        const second = spawnSync(python, ["-I", script, "--patch-websocket", file], { encoding: "utf-8" });
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file, "utf-8")).toBe(once);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("--patch-websocket fails loudly on a missing anchor", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch20e-"));
      try {
        const file = join(dir, "websocket.py");
        writeFileSync(file, "");
        const r = spawnSync(python, ["-I", script, "--patch-websocket", file], { encoding: "utf-8" });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain("anchor not found");
        expect(readFileSync(file, "utf-8")).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // Copies the vendor pypkjs package to a temp dir, patches the copy's
    // runner/websocket.py, then drives WebsocketRunner's methods on a bare
    // instance whose pebble.pebble is a recording stub.
    function runProbe(scenario: string): { out: string; status: number | null } {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch20s-"));
      try {
        cpSync(vendorPkg, join(dir, "pypkjs"), { recursive: true });
        const target = join(dir, "pypkjs", "runner", "websocket.py");
        // Start from the pristine fixture, whatever state vendor's copy is in.
        writeFileSync(target, readFileSync(fixture));
        const ap = spawnSync(python, ["-I", script, "--patch-websocket", target], { encoding: "utf-8" });
        expect(ap.status, ap.stderr).toBe(0);
        const driver = join(dir, "..", `pb-patch20-driver-${process.pid}-${Date.now()}.py`);
        writeFileSync(driver, [
          "import sys, logging, types",
          "sys.path.insert(0, sys.argv[1])",
          "import pypkjs.runner.websocket as W",
          "assert W.__file__.startswith(sys.argv[1]), W.__file__",
          "from libpebble2.communication import _EventType",
          "rec = []",
          "class Handler(object):",
          "    def broadcast_event(self, event, *args): rec.append(('event', event))",
          "class Conn(object):",
          "    def __init__(self): self.event_handler = Handler()",
          "    def send_packet(self, packet): rec.append(('packet', packet))",
          "    def send_raw(self, message): rec.append(('raw', message))",
          "class Sock(object):",
          "    def __init__(self, fail=False): self.authed = True; self.fail = fail; self.sent = []",
          "    def send(self, m):",
          "        if self.fail: raise W.WebSocketError('gone')",
          "        self.sent.append(m)",
          "    def close(self): pass",
          "r = W.WebsocketRunner.__new__(W.WebsocketRunner)",
          "r.requires_auth = False",
          "r.websockets = []",
          "logging.basicConfig(level=logging.INFO)",
          "r.logger = logging.getLogger('probe')",
          "conn = Conn()",
          "r.pebble = types.SimpleNamespace(pebble=conn)",
          "def sock(fail=False):",
          "    s = Sock(fail)",
          "    r.websockets.append(s)",
          "    W.WebsocketRunner.on_open(r, s)",
          "    return s",
          "def msg(s, b): W.WebsocketRunner.on_message(r, s, bytearray(b))",
          "WATCH = (_EventType.Watch, int)",
          "TRANSPORT = (_EventType.Transport, int, int)",
          "def exercise():",
          "    del rec[:]",
          "    conn.event_handler.broadcast_event(WATCH, 1)",
          "    conn.event_handler.broadcast_event('raw_inbound', b'i')",
          "    conn.event_handler.broadcast_event('raw_outbound', b'o')",
          "    conn.event_handler.broadcast_event(TRANSPORT, 2)",
          "    conn.send_packet('P')",
          "    conn.send_raw(b'R')",
          "    return list(rec)",
          "ALL = [('event', WATCH), ('event', 'raw_inbound'), ('event', 'raw_outbound'), ('event', TRANSPORT), ('packet', 'P'), ('raw', b'R')]",
          "PASS = [('event', 'raw_inbound'), ('event', 'raw_outbound'), ('event', TRANSPORT), ('raw', b'R')]",
          scenario,
          "print('ok')",
        ].join("\n"));
        try {
          const r = spawnSync(python, ["-I", driver, dir], { encoding: "utf-8" });
          return { out: r.stdout + r.stderr, status: r.status };
        } finally {
          rmSync(driver, { force: true });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it.skipIf(noPkg)("passthrough on drops watch events and pypkjs sends, keeps raw", () => {
      const r = runProbe([
        "owner = sock(); other = sock()",
        "assert r.studio_passthrough_ws is None",
        "msg(owner, b'\\x10\\x01')",
        "assert r.studio_passthrough_ws is owner",
        "assert exercise() == PASS, rec",
        // Relays from every socket keep working.
        "del rec[:]",
        "msg(owner, b'\\x01abc'); msg(other, b'\\x01def')",
        "assert rec == [('raw', b'abc'), ('raw', b'def')], rec",
        "msg(owner, b'\\x10\\x00')",
        "assert r.studio_passthrough_ws is None",
        "assert exercise() == ALL, rec",
        // Wrappers are installed once: a second on/off cycle still behaves.
        "msg(owner, b'\\x10\\x01')",
        "assert exercise() == PASS, rec",
        "msg(owner, b'\\x10\\x00')",
        "assert exercise() == ALL, rec",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.out).toContain("Pebble Studio patch 20: real phone passthrough on");
      expect(r.out).toContain("Pebble Studio patch 20: real phone passthrough off");
      expect(r.status).toBe(0);
    });

    it.skipIf(noPkg)("non-owner off is ignored", () => {
      const r = runProbe([
        "owner = sock(); other = sock()",
        "msg(owner, b'\\x10\\x01')",
        "msg(other, b'\\x10\\x00')",
        "assert r.studio_passthrough_ws is owner",
        "assert exercise() == PASS, rec",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.status).toBe(0);
    });

    it.skipIf(noPkg)("second socket cannot take passthrough", () => {
      const r = runProbe([
        "owner = sock(); other = sock()",
        "msg(owner, b'\\x10\\x01')",
        "msg(owner, b'\\x10\\x01')",  // same owner again: no-op
        "msg(other, b'\\x10\\x01')",
        "assert r.studio_passthrough_ws is owner",
        "W.WebsocketRunner.on_close(r, other)",
        "assert r.studio_passthrough_ws is owner",
        "msg(owner, b'\\x10\\x00')",
        "assert r.studio_passthrough_ws is None",
        // Once the owner lets go, another socket may take it.
        "msg(other, b'\\x10\\x01')",
        "assert r.studio_passthrough_ws is other",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.out).toContain("Pebble Studio patch 20: passthrough already held by another client");
      expect(r.out.split("Pebble Studio patch 20: real phone passthrough on").length - 1).toBe(2);
      expect(r.status).toBe(0);
    });

    it.skipIf(noPkg)("owner unknown sub-opcode is ignored", () => {
      const r = runProbe([
        "owner = sock()",
        "msg(owner, b'\\x10\\x01')",
        "msg(owner, b'\\x10')",
        "assert r.studio_passthrough_ws is owner",
        "msg(owner, b'\\x10\\x02')",
        "assert r.studio_passthrough_ws is owner",
        "msg(owner, b'\\x10\\xff\\x00')",
        "assert r.studio_passthrough_ws is owner",
        "assert exercise() == PASS, rec",
        "msg(owner, b'\\x10\\x00')",
        "assert r.studio_passthrough_ws is None",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.status).toBe(0);
    });

    it.skipIf(noPkg)("wrapped flag is set only after both wrappers install", () => {
      const r = runProbe([
        "owner = sock()",
        "r.pebble = types.SimpleNamespace(pebble=types.SimpleNamespace(event_handler=Handler()))",
        "try:",
        "    msg(owner, b'\\x10\\x01')",
        "except AttributeError:",
        "    pass",
        "assert not r._studio_passthrough_wrapped",
        "assert r.studio_passthrough_ws is None",
        "r.pebble = types.SimpleNamespace(pebble=conn)",
        "msg(owner, b'\\x10\\x01')",
        "assert r._studio_passthrough_wrapped",
        "assert exercise() == PASS, rec",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.status).toBe(0);
    });

    it.skipIf(noPkg)("owner socket close turns passthrough off", () => {
      const r = runProbe([
        "owner = sock(); other = sock()",
        "msg(owner, b'\\x10\\x01')",
        "W.WebsocketRunner.on_close(r, owner)",
        "assert r.studio_passthrough_ws is None",
        "assert exercise() == ALL, rec",
        // broadcast's drop-a-socket path clears it too.
        "dead = sock(fail=True)",
        "msg(dead, b'\\x10\\x01')",
        "assert r.studio_passthrough_ws is dead",
        "W.WebsocketRunner.broadcast(r, b'\\x02hi')",
        "assert dead not in r.websockets",
        "assert r.studio_passthrough_ws is None",
        "assert exercise() == ALL, rec",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.status).toBe(0);
    });

    it.skipIf(noPkg)("non-owner close keeps passthrough", () => {
      const r = runProbe([
        "owner = sock(); helper = sock()",
        "msg(owner, b'\\x10\\x01')",
        "W.WebsocketRunner.on_close(r, helper)",
        "assert r.studio_passthrough_ws is owner",
        "flaky = sock(fail=True)",
        "W.WebsocketRunner.broadcast(r, b'\\x02hi')",
        "assert flaky not in r.websockets",
        "assert r.studio_passthrough_ws is owner",
        "assert exercise() == PASS, rec",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.status).toBe(0);
    });
  });

  describe("patch 21: pebble-tool emulator.py drops emu-control's fixed sleeps", () => {
    // The fixture is vendor's emulator.py with every earlier Studio patch applied
    // (1+2, 9, 10, 17b) and patch 21 absent.
    const fixture = join(repo, "tests", "scripts", "fixtures", "pebble-tool-5.5.1-emulator.py");
    const vendorPkg = join(repo, "vendor", "pebble-py", "Lib", "site-packages", "pebble_tool");
    const noPkg = noVendor || skipNote(!existsSync(vendorPkg), `${vendorPkg} is missing: patch 21 probes skipped`);

    function patchTimingCopy(dir: string) {
      const file = join(dir, "emulator.py");
      writeFileSync(file, readFileSync(fixture));
      const r = spawnSync(python, ["-I", script, "--patch-emulator-timing", file], { encoding: "utf-8" });
      return { file, r };
    }
    function withPatched(fn: (text: string) => void) {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch21-"));
      try {
        const { file, r } = patchTimingCopy(dir);
        expect(r.status, r.stderr).toBe(0);
        fn(readFileSync(file, "utf-8").replace(/\r\n/g, "\n"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const pristine = () => readFileSync(fixture, "utf-8").replace(/\r\n/g, "\n");
    /** The body of `def name(` inside `cls` (up to the next method). */
    function method(text: string, cls: string, name: string): string {
      const start = text.indexOf(`\nclass ${cls}(`);
      expect(start, cls).toBeGreaterThanOrEqual(0);
      const next = text.indexOf("\nclass ", start + 1);
      const body = text.slice(start, next < 0 ? undefined : next);
      const m = body.indexOf(`    def ${name}(`);
      expect(m, `${cls}.${name}`).toBeGreaterThanOrEqual(0);
      const end = body.indexOf("\n    def ", m + 1);
      return body.slice(m, end < 0 ? undefined : end);
    }
    const CODESPACES = /self\._spawn_websockify\(\)\n(?:[ \t]*#[^\n]*\n)*[ \t]*time\.sleep\(1\)/;

    it.skipIf(noVendor)("patch 21 removes the codespaces sleep", () => {
      expect(pristine()).toMatch(CODESPACES);
      withPatched((text) => {
        expect(text).not.toMatch(CODESPACES);
        expect(method(text, "ManagedEmulatorTransport", "_spawn_processes")).not.toContain("time.sleep(");
      });
    });

    it.skipIf(noVendor)("patch 21 shortens crash-check sleeps", () => {
      withPatched((text) => {
        for (const name of ["_spawn_qemu", "_spawn_websockify", "_spawn_pypkjs"]) {
          const body = method(text, "ManagedEmulatorTransport", name);
          expect(body, name).toMatch(/\n[ \t]*time\.sleep\(0\.05\)\n[ \t]*if process\.poll\(\) is not None:/);
          expect(body.match(/time\.sleep\(/g), name).toHaveLength(1);
        }
        // Out of scope: the external-qemu transport's own pypkjs spawn is unchanged.
        expect(method(text, "ExternalQemuTransport", "_spawn_pypkjs")).toMatch(/time\.sleep\(0\.5\)\n[ \t]*if process\.poll\(\) is not None:/);
      });
    });

    it.skipIf(noVendor)("patch 21 connects first, sleeps between retries", () => {
      withPatched((text) => {
        const body = method(text, "ManagedEmulatorTransport", "connect");
        expect(body).toContain("time.sleep(0.5 if i else 0)");
        // 15 tries keep the window from the pypkjs spawn at about 7 s, as before.
        expect(body).toContain("for i in range(15):");
        // Before each try, a websockify/pypkjs that has exited fails the launch.
        expect(body).toMatch(/for i in range\(15\):\n[ \t]*time\.sleep\(0\.5 if i else 0\)\n[ \t]*self\._studio_check_children\(\)\n/);
        expect(body).not.toContain("time.sleep(0.5)\n");
        expect(method(text, "ExternalQemuTransport", "connect")).toContain("time.sleep(0.5)\n");
      });
    });

    it.skipIf(noVendor)("patch 21 is idempotent", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch21i-"));
      try {
        const { file, r: first } = patchTimingCopy(dir);
        expect(first.status, first.stderr).toBe(0);
        expect(first.stdout).not.toContain("[skip]");
        const applied = first.stdout.split("\n").filter((l) => l.includes("[apply]"));
        expect(applied.length).toBe(6);
        const once = readFileSync(file);
        expect(once.toString("utf-8").split("Pebble Studio patch 21").length - 1).toBe(7);
        const c = spawnSync(python, ["-I", "-c", "import py_compile,sys; py_compile.compile(sys.argv[1], cfile=sys.argv[1]+'.pyc', doraise=True)", file], { encoding: "utf-8" });
        expect(c.status, c.stderr).toBe(0);
        const second = spawnSync(python, ["-I", script, "--patch-emulator-timing", file], { encoding: "utf-8" });
        expect(second.status, second.stderr).toBe(0);
        const lines = second.stdout.split("\n").filter((l) => l.trim());
        expect(lines.length).toBe(applied.length);
        for (const l of lines) expect(l).toContain("[skip]");
        expect(readFileSync(file).equals(once)).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.skipIf(noVendor)("full emulator.py patch list twice never re-inserts the tasklist probe", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch21f-"));
      try {
        const file = join(dir, "emulator.py");
        writeFileSync(file, readFileSync(fixture));
        const first = spawnSync(python, ["-I", script, "--patch-emulator", file], { encoding: "utf-8" });
        expect(first.status, first.stderr).toBe(0);
        // The earlier patches are already in the fixture; patch 21 (6), patch 22 (websockify origin)
        // and patch 23 (the monitor gate, 5) apply.
        expect(first.stdout.split("\n").filter((l) => l.includes("[apply]"))).toHaveLength(12);
        const once = readFileSync(file);
        const second = spawnSync(python, ["-I", script, "--patch-emulator", file], { encoding: "utf-8" });
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file).equals(once)).toBe(true);
        const text = once.toString("utf-8");
        expect(text).not.toContain('["tasklist"');
        expect(text.split("# Pebble Studio patch 21 (pid check)").length - 1).toBe(2);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // Copies the vendor pebble_tool package to a temp dir, puts the fixture (patched
    // or not) in as sdk/emulator.py, then drives it from a driver script.
    function runProbe(patched: boolean, scenario: string): { out: string; status: number | null } {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch21s-"));
      try {
        cpSync(vendorPkg, join(dir, "pebble_tool"), { recursive: true });
        rmSync(join(dir, "pebble_tool", "sdk", "__pycache__"), { recursive: true, force: true });
        const target = join(dir, "pebble_tool", "sdk", "emulator.py");
        writeFileSync(target, readFileSync(fixture));
        if (patched) {
          const ap = spawnSync(python, ["-I", script, "--patch-emulator-timing", target], { encoding: "utf-8" });
          expect(ap.status, ap.stderr).toBe(0);
        }
        const driver = join(dir, "..", `pb-patch21-driver-${process.pid}-${Date.now()}.py`);
        writeFileSync(driver, [
          "import os, sys, subprocess, types, time",
          "sys.path.insert(0, sys.argv[1])",
          "import pebble_tool.sdk.emulator as E",
          "assert E.__file__.startswith(sys.argv[1]), E.__file__",
          "def boom(*a, **k): raise AssertionError('subprocess called: %r' % (a,))",
          scenario,
          "print('ok')",
        ].join("\n"));
        try {
          const r = spawnSync(python, ["-I", driver, dir], { encoding: "utf-8" });
          return { out: r.stdout + r.stderr, status: r.status };
        } finally {
          rmSync(driver, { force: true });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it.skipIf(noPkg)("pid check uses OpenProcess", () => {
      const r = runProbe(true, [
        "p = subprocess.Popen([sys.executable, '-I', '-c', 'pass']); p.wait()",
        "gone = p.pid",
        "E.subprocess = types.SimpleNamespace(run=boom, Popen=boom, check_output=boom, call=boom, check_call=boom)",
        "for cls in (E.ManagedEmulatorTransport, E.ExternalQemuTransport):",
        "    assert cls._is_pid_running(os.getpid()) is True, cls",
        "    assert cls._is_pid_running(gone) is False, (cls, gone)",
        "t0 = time.perf_counter()",
        "for _ in range(50): E.ManagedEmulatorTransport._is_pid_running(os.getpid())",
        "print('per-call ms %.3f' % ((time.perf_counter() - t0) * 1000 / 50))",
      ].join("\n"));
      expect(r.out).toContain("ok");
      expect(r.status).toBe(0);
    });

    // A child that dies at once must still be reported as a launch failure, with the
    // child's own output, exactly like the unpatched code reports it.
    const CRASH = [
      "class Dead(object):",
      "    pid = 4242",
      "    def poll(self): return 1",
      "def check_output(cmd, **k): raise subprocess.CalledProcessError(1, cmd, output='boom: ' + cmd[2])",
      "E.subprocess = types.SimpleNamespace(Popen=lambda *a, **k: Dead(), check_output=check_output,",
      "    STDOUT=subprocess.STDOUT, CalledProcessError=subprocess.CalledProcessError, list2cmdline=subprocess.list2cmdline)",
      "E.sdk_manager = types.SimpleNamespace(path_for_sdk=lambda v: sys.argv[1])",
      "E.get_sdk_persist_dir = lambda p, v: sys.argv[1]",
      "E.get_default_account = lambda: types.SimpleNamespace(is_logged_in=False)",
      "E.pypkjs_env = lambda account: {}",
      "for name in ('_spawn_websockify', '_spawn_pypkjs'):",
      "    t = E.ManagedEmulatorTransport.__new__(E.ManagedEmulatorTransport)",
      "    t.platform, t.version, t.qemu_port, t.qemu_serial_port, t.pypkjs_port = 'basalt', '4.9', 1, 2, 3",
      "    t.websockify_pid = t.pypkjs_pid = None",
      "    t0 = time.perf_counter()",
      "    try:",
      "        getattr(t, name)()",
      "    except E.MissingEmulatorError as e:",
      "        print('%s raised %r' % (name, str(e)))",
      "    else:",
      "        raise AssertionError(name + ' did not report the crash')",
      "    assert t.websockify_pid is None and t.pypkjs_pid is None, name",
      "    print('%s took %.2f s' % (name, time.perf_counter() - t0))",
    ].join("\n");

    it.skipIf(noPkg)("crash right after spawn is still caught", () => {
      const before = runProbe(false, CRASH);
      const after = runProbe(true, CRASH);
      expect(before.status, before.out).toBe(0);
      expect(after.status, after.out).toBe(0);
      const raised = (o: string) => o.split("\n").filter((l) => l.includes(" raised "));
      expect(raised(after.out)).toHaveLength(2);
      expect(raised(after.out)).toEqual(raised(before.out));
      expect(after.out).toContain("_spawn_websockify raised \"Couldn't launch websockify:\\nboom: websockify\"");
      expect(after.out).toContain("_spawn_pypkjs raised \"Couldn't launch pypkjs:\\nboom: pypkjs\"");
    });

    // A Python child takes longer than the 0.05 s post-spawn check to die (bare
    // interpreter ~60 ms, websockify bad-arg ~190 ms, pypkjs ~530 ms), so connect()
    // polls the spawned websockify/pypkjs before each try and reports the same error.
    it.skipIf(noPkg)("child crash during connect is reported", () => {
      const r = runProbe(true, [
        "class Child(object):",
        "    def __init__(self): self.pid = 4242; self.polls = 0; self.returncode = None",
        "    def poll(self):",
        "        self.polls += 1",
        "        if self.polls > 1: self.returncode = 1",
        "        return self.returncode",
        "def check_output(cmd, **k): raise subprocess.CalledProcessError(1, cmd, output='boom: ' + cmd[2])",
        "E.subprocess = types.SimpleNamespace(Popen=lambda *a, **k: Child(), check_output=check_output,",
        "    STDOUT=subprocess.STDOUT, CalledProcessError=subprocess.CalledProcessError, list2cmdline=subprocess.list2cmdline)",
        "E.sdk_manager = types.SimpleNamespace(path_for_sdk=lambda v: sys.argv[1])",
        "E.get_sdk_persist_dir = lambda p, v: sys.argv[1]",
        "E.get_default_account = lambda: types.SimpleNamespace(is_logged_in=False)",
        "E.pypkjs_env = lambda account: {}",
        "slept = []",
        "E.time = types.SimpleNamespace(sleep=slept.append, time=time.time)",
        "tries = []",
        "def refuse(self): tries.append(1); raise E.ConnectionError('refused')",
        "E.WebsocketTransport.connect = refuse",
        "def make():",
        "    t = E.ManagedEmulatorTransport.__new__(E.ManagedEmulatorTransport)",
        "    t.platform, t.version, t.qemu_port, t.qemu_serial_port, t.pypkjs_port = 'basalt', '4.9', 1, 2, 3",
        "    t.websockify_pid = t.pypkjs_pid = None",
        "    return t",
        "for name in ('_spawn_pypkjs', '_spawn_websockify'):",
        "    t = make()",
        "    getattr(t, name)()  # poll() is None at the post-spawn check",
        "    t._spawn_processes = lambda: None",
        "    del slept[:], tries[:]",
        "    try:",
        "        t.connect()",
        "    except E.MissingEmulatorError as e:",
        "        print('%s connect raised %r after %d tries' % (name, str(e), len(tries)))",
        "    else:",
        "        raise AssertionError(name + ': connect did not report the crash')",
        // A healthy stack connects on the first try with no sleep and no extra polls.
        "t = make(); t._spawn_pypkjs(); t._spawn_websockify()",
        "t._studio_pypkjs[0].polls = t._studio_websockify[0].polls = -100",
        "t._spawn_processes = lambda: None",
        "E.WebsocketTransport.connect = lambda self: tries.append(1)",
        "del slept[:], tries[:]",
        "t.connect()",
        "assert slept == [0] and tries == [1], (slept, tries)",
      ].join("\n"));
      expect(r.status, r.out).toBe(0);
      expect(r.out).toContain("_spawn_pypkjs connect raised \"Couldn't launch pypkjs:\\nboom: pypkjs\" after 0 tries");
      expect(r.out).toContain("_spawn_websockify connect raised \"Couldn't launch websockify:\\nboom: websockify\" after 0 tries");
      expect(r.out).toContain("ok");
    });
  });
  // Security round B2/B3/C5: the pypkjs phone websocket and websockify (the watch screen,
  // fixed :6080) took any Origin, so any web page could drive the emulator.
  describe("patch 22: local websockets refuse other web pages' origins", () => {
    const wsFixture = join(repo, "tests", "scripts", "fixtures", "pypkjs-3.1.0-websocket.py");
    const emuFixture = join(repo, "tests", "scripts", "fixtures", "pebble-tool-5.5.1-emulator.py");
    const vendorPkg = join(repo, "vendor", "pebble-py", "Lib", "site-packages", "pypkjs");
    const noPkg = noVendor || skipNote(!existsSync(vendorPkg), `${vendorPkg} is missing: patch 22 probes skipped`);
    const cpFixture = join(repo, "tests", "scripts", "fixtures", "pypkjs-3.1.0-config_pages.py");
    // A browser page (any Origin) needs Studio's origin AND its per-launch token; no Origin
    // (a non-browser client) needs neither. Loopback pages are refused: pypkjs serves (and
    // re-serves remote) config pages from loopback.
    const TOKEN = "t0k-STUDIO";
    const LOOPBACK = ["'http://localhost:5173'", "'http://127.0.0.1:50123'", "'http://localhost'"];
    const FOREIGN = ["'null'", "'https://evil.example'", "'http://localhost.evil.example'", "'http://127.0.0.1.nip.io:80'", "'file://evil'", "''"];
    // A config page's bridge takes only its own app's page origin, <uuid>.localhost on this
    // server's port (50123 in the probe): not the shared loopback origin, not another app's.
    const SELF = ["'http://0123abcd-0123-4abc-8def-0123456789ab.localhost:50123'", "'http://0123ABCD-0123-4abc-8def-0123456789ab.localhost:50123'"];
    const BRIDGE_REFUSED = [...FOREIGN, "'file://'", "'http://localhost:5173'", "'http://localhost'", "'http://localhost:50123'",
      "'http://127.0.0.1:50123'", "'http://99999999-0123-4abc-8def-0123456789ab.localhost:50123'",
      "'http://0123abcd-0123-4abc-8def-0123456789ab.localhost:50124'", "'https://0123abcd-0123-4abc-8def-0123456789ab.localhost:50123'"];
    const DEV = "http://localhost:5173/";

    it("--patch-websocket adds the origin check once and stays idempotent", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch22-"));
      try {
        const file = join(dir, "websocket.py");
        writeFileSync(file, readFileSync(wsFixture));
        const first = spawnSync(python, ["-I", script, "--patch-websocket", file], { encoding: "utf-8" });
        expect(first.status, first.stderr).toBe(0);
        const once = readFileSync(file, "utf-8");
        expect(once.split("_studio_uuid = environ").length - 1).toBe(1);
        expect(once.split("%s.localhost:%d%s").length - 1).toBe(1);
        const second = spawnSync(python, ["-I", script, "--patch-websocket", file], { encoding: "utf-8" });
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file, "utf-8")).toBe(once);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.skipIf(noPkg)("pypkjs handle_ws admits Studio's window with its token, a page's own bridge, and non-browser clients", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch22s-"));
      try {
        cpSync(vendorPkg, join(dir, "pypkjs"), { recursive: true });
        const target = join(dir, "pypkjs", "runner", "websocket.py");
        writeFileSync(target, readFileSync(wsFixture));
        const ap = spawnSync(python, ["-I", script, "--patch-websocket", target], { encoding: "utf-8" });
        expect(ap.status, ap.stderr).toBe(0);
        const driver = join(dir, "driver.py");
        writeFileSync(driver, [
          "import sys, logging",
          "sys.path.insert(0, sys.argv[1])",
          "import pypkjs.runner.websocket as W",
          "class Raw(object):",
          "    def __init__(self): self.closed = False",
          "    def receive(self): raise W.WebSocketError('gone')",
          "    def send(self, m): pass",
          "    def close(self): self.closed = True",
          "r = W.WebsocketRunner.__new__(W.WebsocketRunner)",
          "r.requires_auth = False; r.websockets = []; r.logger = logging.getLogger('p')",
          "opened = []",
          "r.on_open = lambda ws, *a, **k: opened.append(ws)",
          "r.on_close = lambda ws: None",
          "class Pages(object):",
          "    def handle(self, environ, start_response): opened.append('page'); return []",
          "r.config_pages = Pages()",
          "def go(origin, path='/', qs=''):",
          "    raw = Raw(); env = {'PATH_INFO': path, 'QUERY_STRING': qs, 'wsgi.websocket': raw, 'SERVER_PORT': '50123'}",
          "    if origin is not None: env['HTTP_ORIGIN'] = origin",
          "    del opened[:]",
          "    W.WebsocketRunner.handle_ws(r, env, lambda *a: None)",
          "    return (len(opened) == 1, raw.closed)",
          "OPEN, SHUT = (True, False), (False, True)",
          "BRIDGE = '/config/0123abcd-0123-4abc-8def-0123456789ab/bridge/abc'",
          "import os",
          "os.environ.pop('VITE_DEV_SERVER_URL', None)",
          `os.environ['PEBBLE_STUDIO_WS_TOKEN'] = '${TOKEN}'`,
          `GOOD = 'studio_token=${TOKEN}'`,
          "assert go(None) == OPEN",
          "assert go('file://', qs=GOOD) == OPEN",
          // Studio's own origin is not enough without the token, nor with a wrong one.
          "assert go('file://') == SHUT",
          "assert go('file://', qs='studio_token=nope') == SHUT",
          "assert go('file://', qs='studio_token=%C3%A9') == SHUT",
          // The token does not let any other page in.
          ...[...FOREIGN, ...LOOPBACK].map((o) => `assert go(${o}, qs=GOOD) == SHUT, ${o}`),
          // The config-page bridge is a websocket too (Pebble.sendMessage into the app's PKJS).
          "assert go(None, BRIDGE) == OPEN",
          ...SELF.map((o) => `assert go(${o}, BRIDGE) == OPEN, ('bridge', ${o})`),
          ...BRIDGE_REFUSED.map((o) => `assert go(${o}, BRIDGE, GOOD) == SHUT, ('bridge', ${o})`),
          // Under the dev server, its own origin (with the token) reaches the phone socket.
          `os.environ['VITE_DEV_SERVER_URL'] = '${DEV}'`,
          "assert go('http://localhost:5173', qs=GOOD) == OPEN",
          "assert go('http://localhost:5173') == SHUT",
          "assert go('http://localhost:5174', qs=GOOD) == SHUT",
          "os.environ.pop('VITE_DEV_SERVER_URL')",
          // pebble-tool run outside Studio (no token configured): the origin rule alone.
          "os.environ.pop('PEBBLE_STUDIO_WS_TOKEN')",
          "assert go('file://') == OPEN",
          "assert go('https://evil.example') == SHUT",
          // A plain (non-websocket) config page GET is unaffected by any Origin.
          "opened[:] = []",
          "W.WebsocketRunner.handle_ws(r, {'PATH_INFO': '/config/0123abcd-0123-4abc-8def-0123456789ab/', 'HTTP_ORIGIN': 'https://evil.example'}, lambda *a: None)",
          "assert opened == ['page'], opened",
          // The page URL pypkjs hands out for an app is on that app's own origin.
          "class HasPages(object):",
          "    def has_page(self, uuid): return True",
          "    path_for = staticmethod(lambda uuid: '/config/%s/' % uuid)",
          "r.config_pages = HasPages(); r.port = 50123",
          "u = W.WebsocketRunner.config_page_url(r, '0123ABCD-0123-4abc-8def-0123456789ab')",
          "assert u == 'http://0123abcd-0123-4abc-8def-0123456789ab.localhost:50123/config/0123ABCD-0123-4abc-8def-0123456789ab/', u",
          "print('PROBE-OK')",
        ].join("\n"));
        const r = spawnSync(python, ["-I", driver, dir], { encoding: "utf-8" });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("PROBE-OK");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("--patch-config-pages applies once and stays idempotent", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch22c-"));
      try {
        const file = join(dir, "config_pages.py");
        writeFileSync(file, readFileSync(cpFixture));
        const first = spawnSync(python, ["-I", script, "--patch-config-pages", file], { encoding: "utf-8" });
        expect(first.status, first.stderr).toBe(0);
        const once = readFileSync(file, "utf-8");
        expect(once.split("def _studio_bridge_token").length - 1).toBe(1);
        expect(once.split("HTTP_SEC_FETCH_DEST").length - 1).toBe(1);
        const second = spawnSync(python, ["-I", script, "--patch-config-pages", file], { encoding: "utf-8" });
        expect(second.status, second.stderr).toBe(0);
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file, "utf-8")).toBe(once);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // One app's config page must not reach another app's bridge: they share pypkjs's origin.
    it.skipIf(noPkg)("each config page gets its own bridge token, and pages load only top-level", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch22b-"));
      try {
        cpSync(vendorPkg, join(dir, "pypkjs"), { recursive: true });
        const target = join(dir, "pypkjs", "runner", "config_pages.py");
        writeFileSync(target, readFileSync(cpFixture));
        const ap = spawnSync(python, ["-I", script, "--patch-config-pages", target], { encoding: "utf-8" });
        expect(ap.status, ap.stderr).toBe(0);
        const driver = join(dir, "driver.py");
        writeFileSync(driver, [
          "import sys, re",
          "sys.path.insert(0, sys.argv[1])",
          "import pypkjs.runner.config_pages as C",
          "A = '0123abcd-0123-4abc-8def-0123456789ab'; B = '99999999-0123-4abc-8def-0123456789ab'",
          "class Pbw(object):",
          "    def __init__(self): self.manifest = {'configPage': 'index.html'}",
          "class Runner(object):",
          "    pbws = {A: Pbw(), B: Pbw()}",
          "    config_page_files = {A: '<html><head></head><body>A</body></html>', B: '<html><head></head><body>B</body></html>'}",
          "pages = C.ConfigPages(Runner())",
          "sessions = []",
          "class Rec(object):",
          "    def __init__(self, pages, uuid, ws): self.uuid = uuid",
          "    def run(self): sessions.append(self.uuid)",
          "C.ConfigPageSession = Rec",
          "class WS(object):",
          "    closed = False",
          "    def close(self): self.closed = True",
          "def get(uuid, dest=None, host=None):",
          "    st = []; env = {'PATH_INFO': '/config/%s/' % uuid, 'HTTP_HOST': ('%s.localhost:50123' % uuid) if host is None else host}",
          "    if dest is not None: env['HTTP_SEC_FETCH_DEST'] = dest",
          "    body = b''.join(pages.handle(env, lambda status, headers: st.append((status, dict(headers)))))",
          "    return st[0][0], st[0][1], body.decode()",
          "def bridge(uuid, rest):",
          "    ws = WS(); del sessions[:]",
          "    pages.handle({'PATH_INFO': '/config/%s/%s' % (uuid, rest), 'wsgi.websocket': ws}, lambda *a: None)",
          "    return (sessions == [uuid], ws.closed)",
          "def token(uuid, html):",
          "    return re.search(r'/config/%s/bridge/([A-Za-z0-9_-]+)' % uuid, html).group(1)",
          "status, headers, html = get(A)",
          "assert status.startswith('200'), status",
          "assert headers.get('X-Frame-Options') == 'DENY', headers",
          "assert \"frame-ancestors 'none'\" in headers.get('Content-Security-Policy', ''), headers",
          "tok_a = token(A, html)",
          "assert len(tok_a) >= 24, tok_a",
          "tok_b = token(B, get(B, 'document')[2])",
          "assert tok_a != tok_b",
          "assert bridge(A, 'bridge/' + tok_a) == (True, False)",
          "assert bridge(A, 'bridge/' + tok_b) == (False, True)  # another app's page token",
          "assert bridge(A, 'bridge') == (False, True)",
          "assert bridge(A, 'bridge/') == (False, True)",
          "assert bridge(A, 'bridge/nope') == (False, True)",
          // An app's page only on its own origin: not the shared loopback one, not another app's.
          "for host in ('localhost:50123', '127.0.0.1:50123', B + '.localhost:50123', 'evil.example', ''):",
          "    assert get(A, host=host)[0].startswith('404'), host",
          "assert get(A, host=A.upper() + '.LOCALHOST:50123')[0].startswith('200')",
          // fetch(), an iframe, a script tag: none gets the page (and so its token).
          "for dest in ('empty', 'iframe', 'frame', 'script', 'object'):",
          "    assert get(A, dest)[0].startswith('403'), dest",
          // Bounded: old tokens age out.
          "for _ in range(70): get(A)",
          "assert len(pages._studio_bridge_tokens) == 64",
          "assert bridge(A, 'bridge/' + tok_a) == (False, True)",
          "print('PROBE-OK')",
        ].join("\n"));
        const r = spawnSync(python, ["-I", driver, dir], { encoding: "utf-8" });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("PROBE-OK");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("websockify is spawned with Studio's origin plugin", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch22e-"));
      try {
        const file = join(dir, "emulator.py");
        writeFileSync(file, readFileSync(emuFixture));
        const r = spawnSync(python, ["-I", script, "--patch-emulator", file], { encoding: "utf-8" });
        expect(r.status, r.stderr).toBe(0);
        const text = readFileSync(file, "utf-8");
        expect(text.split("'--auth-plugin', 'pebble_studio_origin.StudioOrigin',").length - 1).toBe(1);
        expect(text.indexOf("'--auth-plugin'")).toBeLessThan(text.indexOf("'127.0.0.1:6080'"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it.skipIf(noVendor)("the websockify origin plugin admits Studio's window (with its token) and non-browser clients only", () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-patch22p-"));
      try {
        const w = spawnSync(python, ["-I", script, "--write-origin-plugin", dir], { encoding: "utf-8" });
        expect(w.status, w.stderr).toBe(0);
        const driver = join(dir, "..", `pb-patch22p-${process.pid}-${Date.now()}.py`);
        writeFileSync(driver, [
          "import sys",
          "sys.path.insert(0, sys.argv[1])",
          "import pebble_studio_origin as P",
          "from websockify.auth_plugins import AuthenticationError",
          "plug = P.StudioOrigin(None)",
          "import os",
          "os.environ.pop('VITE_DEV_SERVER_URL', None)",
          `os.environ['PEBBLE_STUDIO_WS_TOKEN'] = '${TOKEN}'`,
          "def admits(origin, protocols=None):",
          "    h = {} if origin is None else {'Origin': origin}",
          "    if protocols is not None: h['Sec-WebSocket-Protocol'] = protocols",
          "    try: plug.authenticate(headers=h, target_host='localhost', target_port=5901); return True",
          "    except AuthenticationError: return False",
          `GOOD = 'binary, studio.${TOKEN}'`,
          "assert admits(None)",
          "assert admits('file://', GOOD)",
          "assert not admits('file://')",
          "assert not admits('file://', 'binary')",
          "assert not admits('file://', 'binary, studio.nope')",
          "assert not admits('file://', 'binary, studio.\\u00e9')",
          ...[...FOREIGN, ...LOOPBACK].map((o) => `assert not admits(${o}, GOOD), ${o}`),
          `os.environ['VITE_DEV_SERVER_URL'] = '${DEV}'`,
          "assert admits('http://localhost:5173', GOOD)",
          "assert not admits('http://localhost:5174', GOOD)",
          "os.environ.pop('PEBBLE_STUDIO_WS_TOKEN')",
          "assert admits('file://')",
          "assert not admits('https://evil.example')",
          "print('PROBE-OK')",
        ].join("\n"));
        try {
          const r = spawnSync(python, ["-I", driver, dir], { encoding: "utf-8" });
          expect(r.status, r.stdout + r.stderr).toBe(0);
          expect(r.stdout).toContain("PROBE-OK");
        } finally {
          rmSync(driver, { force: true });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // pebble-tool's own clients connect to the phone socket: they must send no Origin.
    const CLIENTS: Array<[string, string, string]> = [
      ["libpebble2", "            self.ws = websocket.create_connection(self.url)\n",
        "create_connection(self.url, suppress_origin=True)"],
      ["phonesim", "    ws = websocket.create_connection('ws://localhost:{}/'.format(transport.pypkjs_port), timeout=10)\n",
        "timeout=10,\n                                     suppress_origin=True)"],
    ];
    for (const [key, anchor, expected] of CLIENTS) {
      it(`--patch-origin-client ${key} suppresses the Origin once, and fails on a moved anchor`, () => {
        const dir = mkdtempSync(join(tmpdir(), "pb-patch22c-"));
        try {
          const file = join(dir, "client.py");
          writeFileSync(file, `import websocket\n\ndef connect(self, transport):\n${anchor}    return 1\n`);
          const first = spawnSync(python, ["-I", script, "--patch-origin-client", key, file], { encoding: "utf-8" });
          expect(first.status, first.stderr).toBe(0);
          const once = readFileSync(file, "utf-8");
          const lf = once.replace(/\r\n/g, "\n");
          expect(lf.split(expected).length - 1).toBe(1);
          expect(lf).not.toContain(anchor);
          const second = spawnSync(python, ["-I", script, "--patch-origin-client", key, file], { encoding: "utf-8" });
          expect(second.status, second.stderr).toBe(0);
          expect(second.stdout).not.toContain("[apply]");
          expect(readFileSync(file, "utf-8")).toBe(once);
          writeFileSync(file, "import websocket\n");
          const moved = spawnSync(python, ["-I", script, "--patch-origin-client", key, file], { encoding: "utf-8" });
          expect(moved.status).not.toBe(0);
          expect(moved.stderr).toContain("anchor not found");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  });

  describe("patch 23: the QEMU monitor sits behind a token gate", () => {
    // Any web page can POST lines to a loopback port, and each line reaching qemu's
    // monitor is a command (migrate "exec:..." runs one on the host).
    const emuFixture = join(repo, "tests", "scripts", "fixtures", "pebble-tool-5.5.1-emulator.py");
    const shotFixture = join(repo, "tests", "scripts", "fixtures", "pebble-tool-5.5.1-screenshot.py");
    const probe = join(repo, "tests", "scripts", "probes", "mongate_probe.py");
    const toolPkg = join(repo, "vendor", "pebble-py", "Lib", "site-packages", "pebble_tool");
    const noTool = noVendor || skipNote(!existsSync(toolPkg), `${toolPkg} is missing: patch 23 probes skipped`);
    const TOKEN = "cd".repeat(24);

    function inTmp(prefix: string, fn: (dir: string) => void) {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      try {
        fn(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    function run(args: string[]) {
      const r = spawnSync(python, ["-I", ...args], { encoding: "utf-8" });
      return { ...r, all: r.stdout + r.stderr };
    }

    it.skipIf(noPy)("--write-mongate writes the gate once and stays idempotent", () => {
      inTmp("pb-patch23w-", (dir) => {
        const first = run([script, "--write-mongate", dir]);
        expect(first.status, first.all).toBe(0);
        expect(first.stdout).toContain("[apply] pebble_studio_mongate.py");
        const text = readFileSync(join(dir, "pebble_studio_mongate.py"), "utf-8");
        const second = run([script, "--write-mongate", dir]);
        expect(second.stdout).toContain("[skip] pebble_studio_mongate.py");
        expect(readFileSync(join(dir, "pebble_studio_mongate.py"), "utf-8")).toBe(text);
      });
    });

    it.skipIf(noPy)("the gate admits only the token line, drains stale output, forwards whole lines, exits after qemu", () => {
      inTmp("pb-patch23g-", (dir) => {
        expect(run([script, "--write-mongate", dir]).status).toBe(0);
        const r = run([probe, dir, TOKEN]);
        expect(r.status, r.all).toBe(0);
        expect(r.stdout).toContain("PROBE-OK");
      });
    });

    it.skipIf(noPy)("the gate says ready once it listens", () => {
      inTmp("pb-patch23r-", (dir) => {
        expect(run([script, "--write-mongate", dir]).status).toBe(0);
        const driver = join(dir, "driver.py");
        writeFileSync(driver, [
          "import os, socket, subprocess, sys",
          "def free():",
          "    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p",
          "q, c = free(), free()",
          `env = dict(os.environ, PEBBLE_STUDIO_WS_TOKEN='${TOKEN}', PYTHONPATH=sys.argv[1])`,
          "p = subprocess.Popen([sys.executable, '-m', 'pebble_studio_mongate', str(q), str(c)], stdout=subprocess.PIPE, env=env)",
          "try:",
          "    assert p.stdout.readline().strip() == b'ready'",
          "    socket.create_connection(('127.0.0.1', c), timeout=1).close()",
          "    socket.create_connection(('127.0.0.1', q), timeout=1).close()",
          "finally:",
          "    p.kill()",
          "print('PROBE-OK')",
        ].join("\n"));
        const r = spawnSync(python, [driver, dir], { encoding: "utf-8" });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("PROBE-OK");
      });
    });

    it.skipIf(noPy)("the gate refuses to run without Studio's token", () => {
      inTmp("pb-patch23n-", (dir) => {
        expect(run([script, "--write-mongate", dir]).status).toBe(0);
        const env = { ...process.env };
        delete env.PEBBLE_STUDIO_WS_TOKEN;
        const r = spawnSync(python, ["-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import pebble_studio_mongate as G; sys.exit(G.main(['x', '1', '2']))", dir], { encoding: "utf-8", env });
        expect(r.status).toBe(2);
      });
    });

    it.skipIf(noPy)("--patch-emulator gates the monitor once and stays idempotent", () => {
      inTmp("pb-patch23e-", (dir) => {
        const file = join(dir, "emulator.py");
        writeFileSync(file, readFileSync(emuFixture));
        const first = run([script, "--patch-emulator", file]);
        expect(first.status, first.all).toBe(0);
        const once = readFileSync(file, "utf-8").replace(/\r\n/g, "\n");
        expect(once.split("*self._studio_gdb_args(tcp_opts),").length - 1).toBe(1);
        expect(once.split('"-monitor", self._studio_monitor_spec(tcp_opts, qemu_major),').length - 1).toBe(1);
        expect(once).not.toContain('"-monitor", "tcp:localhost:{},{}".format(self.qemu_monitor_port, tcp_opts),');
        expect(once.split("self._studio_mon_hello(sock)  # Pebble Studio patch 23").length - 1).toBe(1);
        // The gate starts before qemu's version check, so its start overlaps it.
        const spawnQemu = once.slice(once.indexOf("    def _spawn_qemu(self):"));
        expect(spawnQemu.indexOf("self._studio_start_gate()")).toBeGreaterThan(-1);
        expect(spawnQemu.indexOf("self._studio_start_gate()")).toBeLessThan(spawnQemu.indexOf("get_qemu_version()"));
        // The gate listens on 127.0.0.1; "localhost" would try ::1 first (about 1 s on Windows).
        expect(once).toContain("sock = socket.create_connection(('127.0.0.1', self.qemu_monitor_port), timeout=1)");
        expect(once).not.toContain("socket.create_connection(('localhost', self.qemu_monitor_port)");
        const second = run([script, "--patch-emulator", file]);
        expect(second.stdout).not.toContain("[apply]");
        expect(readFileSync(file, "utf-8").replace(/\r\n/g, "\n")).toBe(once);
      });
    });

    it.skipIf(noTool)("under Studio qemu gets the gate and no gdb stub; outside Studio both are as before", () => {
      inTmp("pb-patch23s-", (dir) => {
        cpSync(toolPkg, join(dir, "pebble_tool"), { recursive: true });
        rmSync(join(dir, "pebble_tool", "sdk", "__pycache__"), { recursive: true, force: true });
        const target = join(dir, "pebble_tool", "sdk", "emulator.py");
        writeFileSync(target, readFileSync(emuFixture));
        expect(run([script, "--patch-emulator", target]).status).toBe(0);
        expect(run([script, "--write-mongate", dir]).status).toBe(0);
        const driver = join(dir, "driver.py");
        writeFileSync(driver, [
          "import os, socket, sys, types",
          "sys.path.insert(0, sys.argv[1])",
          "import pebble_tool.sdk.emulator as E",
          "assert E.__file__.startswith(sys.argv[1]), E.__file__",
          "T = E.ManagedEmulatorTransport",
          "t = T.__new__(T)",
          "t.qemu_gdb_port, t.qemu_monitor_port = 50001, 50002",
          "spawned = []",
          "import io",
          "READY = [b'ready\\n']",
          "class Proc(object):",
          "    pid = 4242",
          "    def __init__(self): self.stdout = io.BytesIO(READY[0])",
          "    def poll(self): return None",
          "real = E.subprocess",
          "E.subprocess = types.SimpleNamespace(Popen=lambda cmd, **k: (spawned.append((cmd, k)), Proc())[1],",
          "    list2cmdline=real.list2cmdline, PIPE=real.PIPE)",
          "T._choose_port = classmethod(lambda cls: 50003)",
          "OPTS = 'server=on,wait=off'",
          "os.environ.pop('PEBBLE_STUDIO_WS_TOKEN', None); os.environ.pop('PEBBLE_STUDIO_GDB', None)",
          // Outside Studio: exactly the upstream arguments, nothing spawned.
          "assert t._studio_gdb_args(OPTS) == ['-gdb', 'tcp:localhost:50001,server=on,wait=off']",
          "assert t._studio_monitor_spec(OPTS, 10) == 'tcp:localhost:50002,server=on,wait=off'",
          "assert spawned == []",
          // Under Studio: no gdb stub, the monitor dials out to a gate on its own port.
          `os.environ['PEBBLE_STUDIO_WS_TOKEN'] = '${TOKEN}'`,
          "assert t._studio_gdb_args(OPTS) == []",
          "assert t._studio_monitor_spec(OPTS, 10) == 'tcp:127.0.0.1:50003,reconnect-ms=100'",
          "cmd, kw = spawned[-1]",
          "assert cmd == [sys.executable, '-m', 'pebble_studio_mongate', '50003', '50002'], cmd",
          "assert kw.get('creationflags') == E._CHILD_POPEN_KW.get('creationflags'), kw",
          // qemu starts only after the gate says it listens.
          "assert kw.get('stdout') == real.PIPE, kw",
          "assert t._studio_gate[1] == cmd",
          // Started early (as _spawn_qemu does), the same gate is used, not a second one.
          "n = len(spawned); t._studio_start_gate()",
          "assert len(spawned) == n + 1 and t._studio_monitor_spec(OPTS, 10) == 'tcp:127.0.0.1:50003,reconnect-ms=100'",
          "assert len(spawned) == n + 1, spawned",
          "assert t._studio_monitor_spec(OPTS, 9) == 'tcp:127.0.0.1:50003,reconnect=1'",
          "assert t._studio_monitor_spec(OPTS, None) == 'tcp:127.0.0.1:50003,reconnect=1'",
          // A gate that dies before it listens fails the launch, visibly.
          "READY[0] = b''",
          "try: t._studio_monitor_spec(OPTS, 10); raise SystemExit('no error')",
          "except E.MissingEmulatorError as e: assert 'monitor gate' in str(e), e",
          "READY[0] = b'ready\\n'",
          // PEBBLE_STUDIO_GDB brings the stub back for someone debugging the firmware.
          "os.environ['PEBBLE_STUDIO_GDB'] = '1'",
          "assert t._studio_gdb_args(OPTS) == ['-gdb', 'tcp:localhost:50001,server=on,wait=off']",
          // The restore path's token line, and nothing without a token.
          "a, b = socket.socketpair()",
          "T._studio_mon_hello(a)",
          `assert b.recv(200) == b'studio-token ${TOKEN}\\n'`,
          "os.environ.pop('PEBBLE_STUDIO_WS_TOKEN')",
          "T._studio_mon_hello(a); a.close()",
          "assert b.recv(200) == b''",
          "print('PROBE-OK')",
        ].join("\n"));
        const r = run([driver, dir]);
        expect(r.status, r.all).toBe(0);
        expect(r.stdout).toContain("PROBE-OK");
      });
    });

    it.skipIf(noTool)("pebble-tool's screenshot monitor commands open with the token line", () => {
      inTmp("pb-patch23c-", (dir) => {
        cpSync(toolPkg, join(dir, "pebble_tool"), { recursive: true });
        rmSync(join(dir, "pebble_tool", "commands", "__pycache__"), { recursive: true, force: true });
        const target = join(dir, "pebble_tool", "commands", "screenshot.py");
        writeFileSync(target, readFileSync(shotFixture));
        const ap = run([script, "--patch-screenshot", target]);
        expect(ap.status, ap.all).toBe(0);
        expect(run([script, "--patch-screenshot", target]).stdout).not.toContain("[apply]");
        expect(run([script, "--write-mongate", dir]).status).toBe(0);
        const driver = join(dir, "driver.py");
        writeFileSync(driver, [
          "import os, socket, sys, threading",
          "sys.path.insert(0, sys.argv[1])",
          `os.environ['PEBBLE_STUDIO_WS_TOKEN'] = '${TOKEN}'`,
          "import pebble_tool.commands.screenshot as S",
          "assert S.__file__.startswith(sys.argv[1]), S.__file__",
          "srv = socket.socket(); srv.bind(('127.0.0.1', 0)); srv.listen(1)",
          "got = []",
          "def serve():",
          "    c, _ = srv.accept(); buf = b''",
          "    while buf.count(b'\\n') < 2:",
          "        d = c.recv(4096)",
          "        if not d: break",
          "        buf += d",
          "        if b'\\n' in buf and not got: c.sendall(b'QEMU monitor (Pebble Studio gate)\\r\\n(qemu) ')",
          "        got.append(1)",
          "    c.sendall(b'(qemu) '); got.append(buf); c.close()",
          "th = threading.Thread(target=serve); th.start()",
          "S.ScreenshotCommand._qemu_monitor_command(srv.getsockname()[1], 'sendkey left')",
          "th.join(5)",
          `assert got[-1] == b'studio-token ${TOKEN}\\nsendkey left\\n', got[-1]`,
          "print('PROBE-OK')",
        ].join("\n"));
        const r = run([driver, dir]);
        expect(r.status, r.all).toBe(0);
        expect(r.stdout).toContain("PROBE-OK");
      });
    });
  });
});
