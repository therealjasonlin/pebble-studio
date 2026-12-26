import { describe, it, expect } from "vitest";
import * as realFs from "node:fs";
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INPUT_HELPER_PY, LANG_HELPER_PY, CLOCK_SYNC_HELPER_PY, CLOCK_OFFSET_PY, MUSIC_BRIDGE_PY, deployWinHelpers } from "../../src/main/backend/winHelpers.js";
import { PHONE_RELAY_PY } from "../../src/main/backend/phoneRelayPy.js";
import { findPython, pythonHas, skipNote } from "../helpers/python.js";

const PY = findPython() ?? "";
const noPy = skipNote(!PY, "no Python found (vendor exe, py -3, python): bundled-python helper tests skipped");
const noPebble = noPy || skipNote(!pythonHas(PY, "libpebble2"), `${PY} has no libpebble2 (vendor pebble-py not staged): libpebble2 serialisation test skipped`);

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
  it.skipIf(noPy)("py_compile of the deployed helper succeeds", () => {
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
  it.skipIf(noPebble)("a 300-character CJK track serializes without raising once clipped", () => {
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
    "import time",
    "ns = {'os': os, 'json': json, 'time': time}",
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

  it.skipIf(noPy)("should_exit is true when either the link or the reader is gone", () => {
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
  it.skipIf(noPy)("music helper does not replay events after rotation", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-ev-"));
    const ev = join(dir, "x.events").split(String.fromCharCode(92)).join("/");
    const r = runPy([
      `p = '${ev}'`,
      "open(p, 'wb').write(b'{\"action\":\"next_track\"}\\n{\"action\":\"set_playing\",\"args\":{\"on\":true}}\\n{\"action\":\"previous_track\"}\\n')",
      "acts, off = tail_events(p, 0)",
      "assert [a['action'] for a in acts] == ['next_track', 'set_playing', 'previous_track'], acts",
      "assert off == os.path.getsize(p)",
      "open(p, 'wb').write(b'{\"action\":\"set_playing\",\"args\":{\"on\":true}}\\n{\"action\":\"previous_track\"}\\n')",
      "assert os.path.getsize(p) < off",
      "acts, off2 = tail_events(p, off)",
      "assert acts == [], acts",
      "assert off2 == os.path.getsize(p), (off2, os.path.getsize(p))",
      "open(p, 'ab').write(b'{\"action\":\"next_track\"}\\n')",
      "acts, off3 = tail_events(p, off2)",
      "assert [a['action'] for a in acts] == ['next_track'], acts",
      "assert off3 == os.path.getsize(p)",
      "assert tail_events(p + '.missing', 5) == ([], 5)",
      "print('OK')",
    ], ["tail_events"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it.skipIf(noPy)("music helper resumes unread events across rotation", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-ev-"));
    const ev = join(dir, "x.events").split(String.fromCharCode(92)).join("/");
    const r = runPy([
      `p = '${ev}'`,
      "NL = chr(10).encode()",
      "pad = b'{\"pad\":\"' + b'x' * 200 + b'\"}' + NL",
      "L1 = b'{\"action\":\"next_track\"}' + NL",
      "L2 = b'{\"action\":\"previous_track\"}' + NL",
      "L3 = b'{\"action\":\"set_playing\",\"args\":{\"on\":true}}' + NL",
      "open(p, 'wb').write(pad + L1 + L2)",
      "acts, off = tail_events(p, 0)",
      "assert [a['action'] for a in acts] == ['next_track', 'previous_track'], acts",
      "open(p, 'ab').write(L3)",
      "import json as _j",
      "open(p + '.rot', 'w').write(_j.dumps({'dropped': len(pad)}))",
      "open(p, 'wb').write(L1 + L2 + L3)",
      "assert os.path.getsize(p) < off",
      "acts, off2 = tail_events(p, off)",
      "assert [a['action'] for a in acts] == ['set_playing'], acts",
      "assert off2 == os.path.getsize(p)",
      "acts, off3 = tail_events(p, off2)",
      "assert acts == [] and off3 == off2",
      "print('OK')",
    ], ["tail_events"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it.skipIf(noPy)("music helper waits while rotation rewrite is partial", () => {
    const dir = mkdtempSync(join(tmpdir(), "pb-ev-"));
    const ev = join(dir, "x.events").split(String.fromCharCode(92)).join("/");
    const r = runPy([
      `p = '${ev}'`,
      "NL = chr(10).encode()",
      "pad = b'{\"pad\":\"' + b'x' * 200 + b'\"}' + NL",
      "L1 = b'{\"action\":\"next_track\"}' + NL",
      "L2 = b'{\"action\":\"previous_track\"}' + NL",
      "L3 = b'{\"action\":\"set_playing\",\"args\":{\"on\":true}}' + NL",
      "open(p, 'wb').write(pad + L1 + L2)",
      "acts, off = tail_events(p, 0)",
      "assert [a['action'] for a in acts] == ['next_track', 'previous_track'], acts",
      "open(p, 'ab').write(L3)",
      "import json as _j",
      "open(p + '.rot', 'w').write(_j.dumps({'dropped': len(pad)}))",
      "open(p, 'wb').write(b'')",
      "acts, off2 = tail_events(p, off)",
      "assert acts == [] and off2 == off, (acts, off2, off)",
      "open(p, 'wb').write(L1 + L2 + L3)",
      "acts, off3 = tail_events(p, off2)",
      "assert [a['action'] for a in acts] == ['set_playing'], acts",
      "assert off3 == os.path.getsize(p)",
      "print('OK')",
    ], ["tail_events"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it.skipIf(noPy)("music helper retries a failed push", () => {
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
  it.skipIf(noPy)("push failure backs off", () => {
    const r = runPy([
      "clock = [100.0]",
      "st = PushState(now=lambda: clock[0])",
      "tries = []",
      "def boom():",
      "    tries.append(clock[0])",
      "    raise RuntimeError('x')",
      "def attempt(fn):",
      "    try:",
      "        return st.update('k', fn)",
      "    except RuntimeError:",
      "        st.failed()",
      "        return 'err'",
      // Poll every 0.5 s from t=100 to t=300: tries land 1, 2, 4, 8, 16 s apart, then every 30 s.
      "while clock[0] < 300.0:",
      "    attempt(boom)",
      "    clock[0] += 0.5",
      "gaps = [b - a for a, b in zip(tries, tries[1:])]",
      "assert gaps == [1.0, 2.0, 4.0, 8.0, 16.0, 30.0, 30.0, 30.0, 30.0, 30.0], gaps",
      // A success clears the back-off: the next failure waits 1 s again.
      "clock[0] = tries[-1] + 30.0",
      "ok = []",
      "assert attempt(lambda: ok.append(1)) is True and ok == [1]",
      "del tries[:]",
      "st.reset()",
      "start = clock[0]",
      "assert attempt(boom) == 'err'",
      "clock[0] = start + 0.9",
      "assert attempt(boom) is False and len(tries) == 1",
      "clock[0] = start + 1.0",
      "assert attempt(boom) == 'err' and len(tries) == 2",
      "print('OK')",
    ], ["PushState"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });

  // Runs the whole deployed helper against stub websocket / libpebble2 / winrt modules
  // (first on sys.path), so its module-level start-up and main loop are exercised for real.
  // STUB_READER: none (no read thread) | dies (thread ends after 0.3 s) | lives.
  // STUB_SEND: ok | oserror (every send_packet raises OSError).
  const MUSIC_STUBS: Record<string, string> = {
    "websocket.py": "class WebSocketException(Exception):\n    pass\n",
    "libpebble2/__init__.py": "",
    "libpebble2/exceptions.py": "class ConnectionError(Exception):\n    pass\n",
    "libpebble2/communication/__init__.py": [
      "import os, threading, time",
      "class PebbleConnection(object):",
      "    def __init__(self, transport):",
      "        self.transport = transport",
      "    def run_async(self):",
      "        mode = os.environ.get('STUB_READER', 'lives')",
      "        if mode == 'none':",
      "            return",
      "        life = 0.3 if mode == 'dies' else 3600",
      "        threading.Thread(target=time.sleep, args=(life,), name='PebbleConnection', daemon=True).start()",
      "    def register_endpoint(self, endpoint, handler):",
      "        pass",
      "    def send_packet(self, packet):",
      "        if os.environ.get('STUB_SEND') == 'oserror':",
      "            raise OSError('connection reset')",
      "        print('SENT ' + type(packet.data).__name__, flush=True)",
      "",
    ].join("\n"),
    "libpebble2/communication/transports/__init__.py": "",
    "libpebble2/communication/transports/websocket.py": [
      "class WebsocketTransport(object):",
      "    def __init__(self, url):",
      "        self.connected = False",
      "    def connect(self):",
      "        self.connected = True",
      "",
    ].join("\n"),
    "libpebble2/protocol/__init__.py": "",
    "libpebble2/protocol/music.py": [
      "class _P(object):",
      "    def __init__(self, **kw):",
      "        self.__dict__.update(kw)",
      "class MusicControl(_P): pass",
      "class MusicControlUpdateCurrentTrack(_P): pass",
      "class MusicControlUpdatePlayStateInfo(_P):",
      "    class State: Playing = 1; Paused = 2",
      "    class Shuffle: Unknown = 0",
      "    class Repeat: Unknown = 0",
      "class MusicControlPlayPause(_P): pass",
      "class MusicControlPlay(_P): pass",
      "class MusicControlPause(_P): pass",
      "class MusicControlNextTrack(_P): pass",
      "class MusicControlPreviousTrack(_P): pass",
      "",
    ].join("\n"),
    "winrt/__init__.py": "",
    "winrt/windows/__init__.py": "",
    "winrt/windows/media/__init__.py": "",
    "winrt/windows/media/control.py": [
      "class GlobalSystemMediaTransportControlsSessionPlaybackStatus:",
      "    PLAYING = 4",
      "class GlobalSystemMediaTransportControlsSessionManager(object):",
      "    @staticmethod",
      "    async def request_async():",
      "        return GlobalSystemMediaTransportControlsSessionManager()",
      "    def get_current_session(self):",
      "        return None",
      "",
    ].join("\n"),
  };
  const runBridge = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "pb-music-"));
    const { musicBridgePath } = deployWinHelpers(join(dir, "helpers"));
    const stubs = join(dir, "stubs");
    for (const [rel, text] of Object.entries(MUSIC_STUBS)) {
      const target = join(stubs, ...rel.split("/"));
      realFs.mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, text, "utf8");
    }
    const runner = join(dir, "run.py");
    writeFileSync(runner, [
      "import sys, runpy",
      "stubs, helper, fixtures = sys.argv[1:4]",
      "sys.path.insert(0, stubs)",
      "sys.argv = [helper, '--port', '1', '--fixtures', fixtures]",
      "runpy.run_path(helper, run_name='__main__')",
    ].join("\n"), "utf8");
    return spawnSync(PY, ["-I", runner, stubs, musicBridgePath, join(dir, "fixtures.json")],
      { encoding: "utf8", windowsHide: true, timeout: 20_000, env: { ...process.env, ...env } });
  };

  it.skipIf(noPy)("missing reader prints ERR", () => {
    const r = runBridge({ STUB_READER: "none" });
    expect(r.error).toBeUndefined();
    expect(r.stdout).toContain("ERR no reader thread");
    expect(r.stdout).not.toContain("SENT");
    expect(r.status).toBe(0);
  }, 30_000);
  it.skipIf(noPy)("music helper exits when the read thread dies", () => {
    const r = runBridge({ STUB_READER: "dies" });
    expect(r.error).toBeUndefined(); // not killed by the timeout: the loop noticed the dead reader
    expect(r.stdout).toContain("TRACK null");
    expect(r.stdout).not.toContain("ERR");
    expect(r.status).toBe(0);
  }, 30_000);
  it.skipIf(noPy)("raw OSError resets end the loop", () => {
    const r = runBridge({ STUB_READER: "lives", STUB_SEND: "oserror" });
    expect(r.error).toBeUndefined(); // the reader is still alive: only the OSError can end it
    expect(r.stdout).not.toContain("TRACK");
    expect(r.stdout).not.toContain("ERR");
    expect(r.status).toBe(0);
  }, 30_000);
});

describe("embedded helpers define names before module-level use", () => {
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
    it.skipIf(noPy)(`${label} helper has no module-level use-before-define`, () => {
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
