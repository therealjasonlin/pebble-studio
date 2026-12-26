import { describe, it, expect } from "vitest";
import * as realFs from "node:fs";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INPUT_HELPER_PY, LANG_HELPER_PY, CLOCK_SYNC_HELPER_PY, CLOCK_OFFSET_PY, MUSIC_BRIDGE_PY, deployWinHelpers } from "../../src/main/backend/winHelpers.js";
import { PHONE_RELAY_PY } from "../../src/main/backend/phoneRelayPy.js";

describe("INPUT_HELPER_PY pin support", () => {
  it("imports the timeline protocol messages", () => {
    expect(INPUT_HELPER_PY).toContain("WebSocketTimelinePin");
    expect(INPUT_HELPER_PY).toContain("InsertPin");
    expect(INPUT_HELPER_PY).toContain("DeletePin");
  });
  it("handles the pin and unpin verbs", () => {
    expect(INPUT_HELPER_PY).toContain("cmd == 'pin'");
    expect(INPUT_HELPER_PY).toContain("cmd == 'unpin'");
    expect(INPUT_HELPER_PY).toContain("def send_pin");
  });
  it("reports pin/unpin errors on stdout so the ack can resolve", () => {
    expect(INPUT_HELPER_PY).toContain("'screenshot', 'pin', 'unpin'");
  });
});

describe("INPUT_HELPER_PY app-log stream (#6)", () => {
  it("registers the watch + pkjs log endpoints on the shared connection", () => {
    expect(INPUT_HELPER_PY).toContain("from libpebble2.protocol.logs import AppLogMessage, AppLogShippingControl");
    expect(INPUT_HELPER_PY).toContain("WebSocketPhoneAppLog");
    expect(INPUT_HELPER_PY).toContain("register_endpoint(AppLogMessage");
    expect(INPUT_HELPER_PY).toContain("register_transport_endpoint(MessageTargetPhone, WebSocketPhoneAppLog");
    expect(INPUT_HELPER_PY).toContain("AppLogShippingControl(enable=True)");
  });
  it("handles the 'logs' verb idempotently and emits 'LOG ' lines", () => {
    expect(INPUT_HELPER_PY).toContain("cmd == 'logs'");
    expect(INPUT_HELPER_PY).toContain("_ensure_logs(transport)");
    expect(INPUT_HELPER_PY).toContain("_emit('LOG ");
  });
  it("serializes stdout so LOG lines can't interleave with acks", () => {
    expect(INPUT_HELPER_PY).toContain("_stdout_lock");
    expect(INPUT_HELPER_PY).toContain("def _emit(");
  });
  it("keeps multi-line log messages on ONE protocol line", () => {
    expect(INPUT_HELPER_PY).toContain("def _one_line(");
    expect(INPUT_HELPER_PY).toContain("splitlines()");
  });
});

describe("LANG_HELPER_PY language-pack helper", () => {
  it("pushes the .pbl as a raw PutBytes File object named 'lang'", () => {
    expect(LANG_HELPER_PY).toContain("from libpebble2.services.putbytes import PutBytes, PutBytesType");
    expect(LANG_HELPER_PY).toContain('PutBytes(pebble, PutBytesType.File, data, bank=0, filename="lang").send()');
  });
  it("reads the active language from the WatchVersion handshake", () => {
    expect(LANG_HELPER_PY).toContain("from libpebble2.protocol.system import WatchVersion, WatchVersionRequest");
    expect(LANG_HELPER_PY).toContain("info.language");
    expect(LANG_HELPER_PY).toContain("language_version");
  });
  it("distinguishes the nack / connect / timeout error kinds", () => {
    expect(LANG_HELPER_PY).toContain('"nack"');
    expect(LANG_HELPER_PY).toContain('"connect"');
    expect(LANG_HELPER_PY).toContain('"timeout"');
  });
  it("bounds every socket op with an overall watchdog so it never hangs", () => {
    expect(LANG_HELPER_PY).toContain("_OVERALL_TIMEOUT");
    expect(LANG_HELPER_PY).toContain("t.join(_OVERALL_TIMEOUT)");
    expect(LANG_HELPER_PY).toContain("os._exit(1)");
  });
  it("translates argparse SystemExit into the one-JSON-line contract", () => {
    // Malformed invocations (bad --port, missing/unknown subcommand) must still
    // print exactly one JSON line and exit 1 — bare argparse would exit(2) with
    // nothing on stdout. Help is disabled so even -h/--help can't print
    // argparse's help text to stdout ahead of the JSON line.
    expect(LANG_HELPER_PY).toContain("except SystemExit:");
    expect(LANG_HELPER_PY).toContain("invalid arguments (see stderr)");
    expect(LANG_HELPER_PY).toContain("add_help=False");
  });
  it("stays backslash-free so it embeds verbatim in the TS template literal", () => {
    expect(LANG_HELPER_PY).not.toContain("\\");
  });
});

describe("deployWinHelpers", () => {
  it("writes BOTH the input helper and the language helper into the dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { inputHelperPath, langHelperPath, clockSyncHelperPath } = deployWinHelpers(dir);
    expect(inputHelperPath).toBe(join(dir, "pb-input-helper.py"));
    expect(clockSyncHelperPath).toBe(join(dir, "pb-sync-clock.py"));
    expect(readFileSync(clockSyncHelperPath, "utf8")).toBe(CLOCK_SYNC_HELPER_PY);
    expect(langHelperPath).toBe(join(dir, "pb-lang-helper.py"));
    expect(readFileSync(langHelperPath, "utf8")).toBe(LANG_HELPER_PY);
    expect(readFileSync(inputHelperPath, "utf8")).toBe(INPUT_HELPER_PY);
  });

  it("writes the phone relay helper as pb-phone-relay.py", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { phoneRelayPath } = deployWinHelpers(dir);
    expect(phoneRelayPath).toBe(join(dir, "pb-phone-relay.py"));
    expect(phoneRelayPath.endsWith("pb-phone-relay.py")).toBe(true);
    expect(readFileSync(phoneRelayPath, "utf8")).toBe(PHONE_RELAY_PY);
  });

  it("writes no file when the content is unchanged, and replaces a changed one atomically", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { clockSyncHelperPath, langHelperPath } = deployWinHelpers(dir);
    const old = new Date("2020-01-01T00:00:00Z");
    for (const p of [clockSyncHelperPath, langHelperPath]) utimesSync(p, old, old);
    deployWinHelpers(dir);
    expect(statSync(clockSyncHelperPath).mtimeMs).toBe(old.getTime());
    expect(statSync(langHelperPath).mtimeMs).toBe(old.getTime());
    writeFileSync(langHelperPath, "stale", "utf8");
    deployWinHelpers(dir);
    expect(readFileSync(langHelperPath, "utf8")).toBe(LANG_HELPER_PY);
    expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });

  it("put() removes the tmp file when the rename fails, and the error propagates", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const failing = { ...realFs, renameSync: () => { throw new Error("EPERM: rename blocked"); } };
    expect(() => deployWinHelpers(dir, failing)).toThrow(/EPERM/);
    expect(readdirSync(dir).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });
});

describe("CLOCK_SYNC_HELPER_PY (pebble-tool 5.5.1 no longer re-syncs the clock on connect)", () => {
  it("sends SetUTC carrying time.time() (faked by sitecustomize) and the host utc offset", () => {
    expect(CLOCK_SYNC_HELPER_PY).toContain("from libpebble2.protocol.system import TimeMessage, SetUTC");
    expect(CLOCK_SYNC_HELPER_PY).toContain("ts = time.time()");
    expect(CLOCK_SYNC_HELPER_PY).toContain(CLOCK_OFFSET_PY);
    expect(CLOCK_SYNC_HELPER_PY).toContain("SetUTC(unix_time=int(ts), utc_offset=");
  });
  it("uses the host's CURRENT real utc offset, not the faked date's DST regime", () => {
    // Studio bakes the custom target with the offset at the current instant
    // (fakeTargetUnix), so the push must carry that same offset: localtime() of
    // the faked July date would add the PDT hour to a December session.
    expect(CLOCK_OFFSET_PY).toContain("datetime.datetime.now().astimezone().utcoffset()");
    expect(CLOCK_SYNC_HELPER_PY).not.toContain("time.localtime(ts)");
  });
  it("connects to the pypkjs port passed as argv[1] (the driver picks the running board's port)", () => {
    expect(CLOCK_SYNC_HELPER_PY).toContain("port = int(sys.argv[1])");
    expect(CLOCK_SYNC_HELPER_PY).toContain("ws://localhost:%d/");
    // no state-file scan in the helper: a stale entry from a prior board must not win
    expect(CLOCK_SYNC_HELPER_PY).not.toContain("json.load(");
  });
  it("is bounded by a watchdog so a dead bridge can't hang it", () => {
    expect(CLOCK_SYNC_HELPER_PY).toContain("os._exit(");
  });
});

describe("INPUT_HELPER_PY 'clock' command (cheap SetUTC keepalive over the persistent channel)", () => {
  it("sends SetUTC of the faked time.time() with the host's current offset", () => {
    expect(INPUT_HELPER_PY).toContain("from libpebble2.protocol.system import TimeMessage, SetUTC");
    expect(INPUT_HELPER_PY).toContain("elif cmd == 'clock':");
    expect(INPUT_HELPER_PY).toContain(CLOCK_OFFSET_PY);
    expect(INPUT_HELPER_PY).toContain("transport.send_packet(TimeMessage(message=SetUTC(unix_time=int(ts), utc_offset=off");
    // a raw WebsocketTransport relays bytes: the packet must be serialised first
    expect(INPUT_HELPER_PY).toMatch(/TimeMessage\(message=SetUTC\([^\n]*\)\)\.serialise_packet\(\)\)/);
  });
});

describe("pb-music-bridge.py", () => {
  it("is deployed and drives SMTC + libpebble2 music messages", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { musicBridgePath } = deployWinHelpers(dir);
    expect(musicBridgePath).toBe(join(dir, "pb-music-bridge.py"));
    const src = readFileSync(musicBridgePath, "utf8");
    expect(src).toContain("GlobalSystemMediaTransportControlsSessionManager");
    expect(src).toContain("MusicControlUpdateCurrentTrack");
    expect(src).toContain("MusicControlUpdatePlayStateInfo");
    expect(src).not.toContain("\\");
  });
  const PY = resolve(__dirname, "../../vendor/pebble-py/PebbleStudioEmu.exe");
  const hasPy = process.platform === "win32" && existsSync(PY);
  it.skipIf(!hasPy)("py_compile of the deployed helper succeeds", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { musicBridgePath } = deployWinHelpers(dir);
    const r = spawnSync(PY, ["-I", "-c", "import py_compile,sys; py_compile.compile(sys.argv[1], doraise=True)", musicBridgePath], { encoding: "utf8", windowsHide: true });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("keeps the bridge alive: only transport errors end it, long fields are clipped by bytes", () => {
    expect(MUSIC_BRIDGE_PY).toContain("def clip(");
    expect(MUSIC_BRIDGE_PY).toContain("WebSocketException");
    expect(MUSIC_BRIDGE_PY).not.toMatch(/except Exception:\n\s+break/);
  });
  it.skipIf(!hasPy)("a 300-character CJK track serializes without raising once clipped", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { musicBridgePath } = deployWinHelpers(dir);
    const script = join(dir, "check.py");
    writeFileSync(script, [
      "import sys, re",
      "src = open(sys.argv[1], encoding='utf-8').read()",
      "m = re.search(r'^def clip\\(.*?(?=^\\S)', src, re.S | re.M)",
      "ns = {}",
      "exec(m.group(0), ns)",
      "from libpebble2.protocol.music import MusicControl, MusicControlUpdateCurrentTrack",
      "t = chr(0x4e2d) * 300",
      "c = ns['clip'](t)",
      "assert len(c.encode('utf-8')) <= 250, len(c.encode('utf-8'))",
      "MusicControl(data=MusicControlUpdateCurrentTrack(artist=c, album=c, title=c, track_length=0, track_count=1, current_track=1)).serialise()",
      "try:",
      "    MusicControl(data=MusicControlUpdateCurrentTrack(artist=t, album=t, title=t, track_length=0, track_count=1, current_track=1)).serialise()",
      "    print('unclipped-ok')",
      "except Exception:",
      "    print('unclipped-raises')",
      "print('OK')",
    ].join(String.fromCharCode(10)), "utf8");
    const r = spawnSync(PY, ["-I", script, musicBridgePath], { encoding: "utf8", windowsHide: true });
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
    expect(r.status).toBe(0);
  });

  const helperNs = (names: string[]): string => [
    "import sys, re, os, json",
    "src = open(sys.argv[1], encoding='utf-8').read()",
    "ns = {'os': os, 'json': json}",
    `for n in ${JSON.stringify(names)}:`,
    "    m = re.search(r'^(def|class) ' + n + r'\\b.*?(?=^\\S)', src, re.S | re.M)",
    "    assert m, n",
    "    exec(m.group(0), ns)",
    "globals().update(ns)",
  ].join(String.fromCharCode(10));
  const runPy = (lines: string[], names: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
    const { musicBridgePath } = deployWinHelpers(dir);
    const script = join(dir, "check.py");
    writeFileSync(script, [helperNs(names), ...lines].join(String.fromCharCode(10)), "utf8");
    return spawnSync(PY, ["-I", script, musicBridgePath], { encoding: "utf8", windowsHide: true });
  };

  it("music helper exits when the read thread dies", () => {
    expect(MUSIC_BRIDGE_PY).toContain("reader.is_alive()");
    expect(MUSIC_BRIDGE_PY).toContain("should_exit(");
  });
  it.skipIf(!hasPy)("should_exit is true when either the link or the reader is gone", () => {
    const r = runPy([
      "assert should_exit(True, True) is False",
      "assert should_exit(False, True) is True",
      "assert should_exit(True, False) is True",
      "assert should_exit(False, False) is True",
      "print('OK')",
    ], ["should_exit"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it.skipIf(!hasPy)("music helper: resets offset on truncation", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-ev-"));
    const ev = join(dir, "x.events").split(String.fromCharCode(92)).join("/");
    const r = runPy([
      `p = '${ev}'`,
      "open(p, 'wb').write(b'{\"action\":\"next_track\"}\\n{\"action\":\"set_playing\",\"args\":{\"on\":true}}\\n')",
      "acts, off = tail_events(p, 0)",
      "assert [a['action'] for a in acts] == ['next_track', 'set_playing'], acts",
      "assert off == os.path.getsize(p)",
      "open(p, 'wb').write(b'{\"action\":\"previous_track\"}\\n')",
      "assert os.path.getsize(p) < off",
      "acts, off2 = tail_events(p, off)",
      "assert [a['action'] for a in acts] == ['previous_track'], acts",
      "assert off2 == os.path.getsize(p)",
      "assert tail_events(p + '.missing', 5) == ([], 5)",
      "print('OK')",
    ], ["tail_events"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it.skipIf(!hasPy)("music helper retries a failed push", () => {
    const r = runPy([
      "calls = []",
      "def boom():",
      "    calls.append(1)",
      "    raise RuntimeError('x')",
      "st = PushState()",
      "k = {'title': 'a'}",
      "try:",
      "    st.update(k, boom)",
      "    raise SystemExit('should raise')",
      "except RuntimeError:",
      "    pass",
      "ok = []",
      "assert st.update(k, lambda: ok.append(1)) is True",
      "assert len(calls) == 1 and ok == [1]",
      "assert st.update(k, lambda: ok.append(1)) is False",
      "st.reset()",
      "assert st.update(k, lambda: ok.append(1)) is True",
      "print('OK')",
    ], ["PushState"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it("raw OSError resets end the loop", () => {
    expect(MUSIC_BRIDGE_PY).toMatch(/except \(PebbleConnectionError, websocket\.WebSocketException, OSError\)/);
    expect(MUSIC_BRIDGE_PY).toContain("is_alive()");
  });
});

describe("embedded helpers define names before module-level use", () => {
  const PY = resolve(__dirname, "../../vendor/pebble-py/PebbleStudioEmu.exe");
  const hasPy = process.platform === "win32" && existsSync(PY);
  // AST walk: a module-level statement (outside def/lambda bodies) must not read a name that is
  // only bound LATER at module level (that is a NameError at start-up).
  const CHECK_PY = [
    "import ast, sys, builtins",
    "tree = ast.parse(open(sys.argv[1], encoding='utf-8').read())",
    "def binds(st):",
    "    out = set()",
    "    for n in ast.walk(st):",
    "        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)): out.add(n.name)",
    "        elif isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)): out.add(n.id)",
    "        elif isinstance(n, (ast.Import, ast.ImportFrom)):",
    "            for a in n.names: out.add((a.asname or a.name).split('.')[0])",
    "        elif isinstance(n, ast.ExceptHandler) and n.name: out.add(n.name)",
    "    return out",
    "def loads(st):",
    "    out = []",
    "    def visit(n):",
    "        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):",
    "            for d in n.decorator_list: visit(d)",
    "            for d in n.args.defaults + n.args.kw_defaults:",
    "                if d is not None: visit(d)",
    "            return",
    "        if isinstance(n, ast.Lambda): return",
    "        if isinstance(n, ast.ClassDef):",
    "            for b in n.bases: visit(b)",
    "            return",
    "        if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load): out.append((n.id, n.lineno))",
    "        for c in ast.iter_child_nodes(n): visit(c)",
    "    visit(st)",
    "    return out",
    "bound = set(dir(builtins)); bad = []",
    "top = [(st, ({st.name} if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) else binds(st))) for st in tree.body]",
    "allb = set().union(*[b for _, b in top])",
    "for st, b in top:",
    "    for name, ln in loads(st):",
    "        if name not in bound and name in allb and name not in b: bad.append('%s (line %d)' % (name, ln))",
    "    bound |= b",
    "print(chr(10).join(bad)); sys.exit(1 if bad else 0)",
  ].join(String.fromCharCode(10));
  const helpers: Array<[string, string]> = [
    ["inputHelperPath", "input"], ["langHelperPath", "lang"], ["clockSyncHelperPath", "clock"], ["musicBridgePath", "music"], ["phoneRelayPath", "phone relay"],
  ];
  for (const [key, label] of helpers) {
    it.skipIf(!hasPy)(`${label} helper has no module-level use-before-define`, () => {
      const dir = mkdtempSync(join(tmpdir(), "pb-helpers-"));
      const deployed = deployWinHelpers(dir) as unknown as Record<string, string>;
      const script = join(dir, "check-order.py");
      writeFileSync(script, CHECK_PY, "utf8");
      const r = spawnSync(PY, ["-I", script, deployed[key]], { encoding: "utf8", windowsHide: true });
      expect(r.stdout.trim()).toBe("");
      expect(r.status).toBe(0);
    });
  }
});
