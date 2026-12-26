import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PHONE_RELAY_PY } from "../../src/main/backend/phoneRelayPy.js";
import { findPython, pythonHas, skipNote } from "../helpers/python.js";

const PY = findPython() ?? "";
const noPy = skipNote(!PY, "no Python found (vendor exe, py -3, python): phone relay probes skipped");
// The helper's main() imports websocket-client (the bundled python has it; a fallback may not).
const noWs = noPy || skipNote(!pythonHas(PY, "websocket"), `${PY} can't import websocket (websocket-client): second-client subprocess test skipped`);
const T = 30_000;

/** Loads the helper as `m` and gives every probe a scripted phone end and a fake pypkjs ws. */
const PRELUDE = String.raw`
import sys, importlib.util, socket, threading, time, queue
spec = importlib.util.spec_from_file_location('pb_phone_relay', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Phone:
    def __init__(self, s, paused=False):
        self.s = s; self.p = m.FrameParser(); self.q = queue.Queue(); self.seen = []
        self.go = threading.Event()
        if not paused: self.go.set()
        threading.Thread(target=self._rd, daemon=True).start()
    def _rd(self):
        self.go.wait()
        while True:
            try:
                d = self.s.recv(4096)
            except OSError:
                d = b''
            if not d:
                self.q.put(None); return
            for f in self.p.feed(d):
                self.q.put(f)
    def send(self, ch, seq, payload):
        self.s.sendall(m.frame(ch, seq, payload))
    def pump(self, timeout):
        try:
            f = self.q.get(timeout=timeout)
        except queue.Empty:
            return False
        if f is None:
            self.seen.append(None); return False
        self.seen.append(f); return True
    def until(self, want, count=1, timeout=5):
        end = time.time() + timeout
        while self.seen.count(want) < count:
            left = end - time.time()
            assert left > 0, ('never got', want, self.seen)
            self.pump(left)
        return self.seen

class FakeWs:
    def __init__(self, serve=()):
        self.sent = []; self.closed = False; self.q = queue.Queue()
        for x in serve: self.q.put(x)
    def send_binary(self, b):
        if self.closed: raise ConnectionError('ws closed')
        self.sent.append(bytes(b))
    def recv(self):
        x = self.q.get()
        if x is None: raise ConnectionError('ws closed')
        return x
    def close(self):
        self.closed = True; self.q.put(None)
    def settimeout(self, t):
        pass

def wait(pred, timeout=5):
    end = time.time() + timeout
    while not pred():
        assert time.time() < end, 'timed out waiting'
        time.sleep(0.02)

def start_session(serve=(), paused=False, small_buffers=False, connect_error=None):
    a, b = socket.socketpair()
    if small_buffers:
        a.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1024)
        b.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1024)
    wss = []; lines = []; res = {}
    def connect():
        if connect_error: raise ConnectionRefusedError(connect_error)
        w = FakeWs(serve); wss.append(w); return w
    t = threading.Thread(target=lambda: res.setdefault('r', m.run_session(a, connect, lines.append)), daemon=True)
    t.start()
    return Phone(b, paused), wss, lines, res, t
`;

function runProbe(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "pr-"));
  const helper = join(dir, "pb-phone-relay.py");
  writeFileSync(helper, PHONE_RELAY_PY, "utf8");
  const probe = join(dir, "probe.py");
  writeFileSync(probe, PRELUDE + "\n" + body + "\nprint('OK')\n", "utf8");
  return spawnSync(PY, ["-I", probe, helper], { encoding: "utf8", windowsHide: true, timeout: T - 2000 });
}
const expectOk = (r: ReturnType<typeof runProbe>) => {
  expect(r.stderr).toBe("");
  expect(r.stdout).toContain("OK");
  expect(r.status).toBe(0);
};

const FRAMES = String.raw`
open_frame = m.frame('P', 0, b'\x02')
data_frame = m.frame('P', 7, b'\x01hello')
def chunked(buf, n):
    p = m.FrameParser(); out = []
    for i in range(0, len(buf), n): out += p.feed(buf[i:i + n])
    return out
`;

describe("PHONE_RELAY_PY source", () => {
  it("guards main() and binds only 127.0.0.1", () => {
    expect(PHONE_RELAY_PY).toContain('if __name__ == "__main__":');
    expect(PHONE_RELAY_PY).toContain("127.0.0.1");
    expect(PHONE_RELAY_PY).not.toContain("0.0.0.0");
  });
  it("bounds the pypkjs connect with a timeout", () => {
    expect(PHONE_RELAY_PY).toContain("create_connection('ws://127.0.0.1:%d/' % args.port, timeout=5, suppress_origin=True)");
  });
  it("has no test-only hooks", () => {
    expect(PHONE_RELAY_PY).not.toContain("FAKE");
    expect(PHONE_RELAY_PY).not.toContain("os.environ");
  });
});

describe.skipIf(noPy)("bundled python: phone relay framing", () => {
  it("crc vector", () => {
    expectOk(runProbe("assert m.crc32(b'123456789') == 0xCBF43926"));
  }, T);
  it("frame vectors", () => {
    expectOk(runProbe(String.raw`
assert m.frame('P', 0, b'\x02') == b'\x1b_PAAKOlvN9\x1b\\', m.frame('P', 0, b'\x02')
assert m.frame('P', 7, b'\x01hello') == b'\x1b_PBwFoZWxsbx+Qzc4=\x1b\\', m.frame('P', 7, b'\x01hello')
`));
  }, T);
  it("parser picks frames out of log text across 3-byte reads", () => {
    expectOk(runProbe(FRAMES + String.raw`
got = chunked(b"D app 12:00 foo.c:1> hi\r\n" + data_frame + b"pbl> " + open_frame, 3)
assert [g[0] for g in got] == ['P', 'P'], got
assert got[0][1] == 7 and got[0][2] == b'\x01hello', got
assert got[1] == ('P', 0, b'\x02'), got
`));
  }, T);
  it("parser drops a damaged frame and keeps the next", () => {
    expectOk(runProbe(FRAMES + String.raw`
bad = bytearray(data_frame); bad[5] = ord('A')
got = chunked(bytes(bad) + open_frame, 3)
assert [g[1] for g in got] == [0], got
`));
  }, T);
  it("cut-short frame does not swallow the next", () => {
    expectOk(runProbe(FRAMES + String.raw`
got = chunked(data_frame[:8] + open_frame, 3)
assert [g[1] for g in got] == [0], got
got = chunked(data_frame[:8] + open_frame, 1000)
assert [g[1] for g in got] == [0], got
`));
  }, T);
  it("reassembler splits and joins packets", () => {
    expectOk(runProbe(String.raw`
p1 = b'\x00\x01\x00\x10\x00'
p2 = b'\x00\x03\x07\xd1abc'
r = m.PpReassembler()
assert r.feed(p1 + p2) == [p1, p2]
assert r.feed(p2[:2]) == []
assert r.feed(p2[2:5]) == []
assert r.feed(p2[5:]) == [p2]
`));
  }, T);
  it("data seq runs 1 to 255 and wraps to 1", () => {
    expectOk(runProbe("assert m.next_seq(1) == 2 and m.next_seq(254) == 255 and m.next_seq(255) == 1"));
  }, T);
});

describe.skipIf(noPy)("bundled python: phone relay session", () => {
  it("frames before open are ignored", () => {
    expectOk(runProbe(String.raw`
ph, wss, lines, res, t = start_session()
ph.send('P', 3, b'\x01x')
ph.send('A', 0, b'\x03')
ph.pump(0.6)
assert wss == [], wss
assert ph.seen == [], ph.seen
ph.s.close()
t.join(5)
assert res.get('r') == 'closed', res
assert lines == [], lines
`));
  }, T);

  // Security round B4: a web page can POST to the relay's loopback port (no-cors) with
  // the relay's framing in the body. The parser skips non-frame bytes, so the HTTP
  // preamble must end the connection before any open frame is honoured.
  it("a connection that opens like an HTTP request never connects", () => {
    expectOk(runProbe(String.raw`
ph, wss, lines, res, t = start_session()
ph.s.sendall(b'POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: text/plain\r\n\r\n' + m.frame('P', 0, b'\x02'))
t.join(5)
assert not t.is_alive()
assert wss == [], wss
assert 'CONNECTED' not in lines, lines
assert res.get('r') == 'refused', res
`));
  }, T);

  it("an HTTP request with a long path (past the preamble window) never connects either", () => {
    expectOk(runProbe(String.raw`
ph, wss, lines, res, t = start_session()
ph.s.sendall(b'POST /' + b'a' * 300 + b' HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n' + m.frame('P', 0, b'\x02'))
t.join(5)
assert wss == [], wss
assert res.get('r') == 'refused', res
`));
  }, T);

  it("log text before the open frame still connects", () => {
    expectOk(runProbe(String.raw`
ph, wss, lines, res, t = start_session()
ph.s.sendall(b'I/PebbleRelay: starting\n')
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'))
wait(lambda: lines == ['CONNECTED'])
ph.send('P', 0, b'\x03')
t.join(5)
`));
  }, T);

  it("session relays both ways", () => {
    expectOk(runProbe(String.raw`
WATCH = b'\x00\x05\x00\x10hello'
PKT = b'\x00\x01\x00\x10\x00'
ph, wss, lines, res, t = start_session([b'\x00' + WATCH])
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'))
wait(lambda: lines == ['CONNECTED'])
ws = wss[0]
assert ws.sent[0] == b'\x10\x01', ws.sent
ph.until(('P', 1, b'\x01' + WATCH))
ph.send('A', 0, b'\x01')
ph.send('P', 1, b'\x01' + PKT)
ph.until(('A', 0, b'\x01'))
wait(lambda: b'\x01' + PKT in ws.sent)
assert ws.sent[:2] == [b'\x10\x01', b'\x01' + PKT], ws.sent
ph.send('P', 0, b'\x03')
t.join(5)
assert res.get('r') == 'phone-closed', res
assert ws.sent[-1] == b'\x10\x00', ws.sent
assert ws.closed
assert lines == ['CONNECTED', 'DISCONNECTED phone-closed'], lines
assert len(wss) == 1
`));
  }, T);

  it("repeat seq is acked but not relayed twice", () => {
    expectOk(runProbe(String.raw`
PKT = b'\x00\x01\x00\x10\x00'
PKT2 = b'\x00\x01\x00\x11\x01'
ph, wss, lines, res, t = start_session()
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'))
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'), count=2)
ph.send('P', 1, b'\x01' + PKT)
ph.send('P', 1, b'\x01' + PKT)
ph.until(('A', 0, b'\x01'), count=2)
ph.send('P', 2, b'\x01' + PKT2)
ph.until(('A', 0, b'\x02'))
ws = wss[0]
wait(lambda: b'\x01' + PKT2 in ws.sent)
assert ws.sent.count(b'\x01' + PKT) == 1, ws.sent
assert ws.sent.count(b'\x10\x01') == 1, ws.sent
assert lines == ['CONNECTED'], lines
assert len(wss) == 1
ph.s.close()
t.join(5)
assert res.get('r') == 'closed', res
assert lines == ['CONNECTED', 'DISCONNECTED closed'], lines
`));
  }, T);

  it("long watch packets go out in 511-byte slices, one in flight at a time", () => {
    expectOk(runProbe(String.raw`
body = bytes(range(256)) * 5
WATCH = (1196).to_bytes(2, 'big') + b'\x00\x10' + body[:1196]
ph, wss, lines, res, t = start_session([b'\x00' + WATCH])
ph.send('P', 0, b'\x02')
ph.until(('P', 1, b'\x01' + WATCH[:511]))
ph.pump(0.4)
assert not any(f and f[1] == 2 for f in ph.seen), ph.seen
ph.send('A', 0, b'\x01')
ph.until(('P', 2, b'\x01' + WATCH[511:1022]))
ph.send('A', 0, b'\x02')
ph.until(('P', 3, b'\x01' + WATCH[1022:]))
ph.send('A', 0, b'\x03')
ph.send('P', 0, b'\x03')
t.join(5)
assert res.get('r') == 'phone-closed', res
`));
  }, T);

  it("an unacked frame is resent, then the session ends with send-timeout", () => {
    expectOk(runProbe(String.raw`
m.RESEND_S = 0.2
m.SEND_TIMEOUT_S = 1.0
WATCH = b'\x00\x01\x00\x10\x07'
ph, wss, lines, res, t = start_session([b'\x00' + WATCH])
ph.send('P', 0, b'\x02')
ph.until(('P', 1, b'\x01' + WATCH), count=3)
t.join(5)
assert res.get('r') == 'send-timeout', res
assert wss[0].sent[-1] == b'\x10\x00' and wss[0].closed
assert lines == ['CONNECTED', 'DISCONNECTED send-timeout'], lines
`));
  }, T);

  it("pypkjs going away ends the session with emulator-closed", () => {
    expectOk(runProbe(String.raw`
ph, wss, lines, res, t = start_session()
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'))
wss[0].q.put(None)
t.join(5)
assert res.get('r') == 'emulator-closed', res
assert lines == ['CONNECTED', 'DISCONNECTED emulator-closed'], lines
ph.pump(2)
assert ph.seen[-1] is None, ph.seen
`));
  }, T);

  it("a phone that stops reading for a while does not end the session", () => {
    expectOk(runProbe(String.raw`
m.RESEND_S = 0.0005
body = bytes(range(256)) * 8
WATCH = (2040).to_bytes(2, 'big') + b'\x00\x10' + body[:2040]
slices = [WATCH[i:i + 511] for i in range(0, len(WATCH), 511)]
ph, wss, lines, res, t = start_session([b'\x00' + WATCH], paused=True, small_buffers=True)
ph.send('P', 0, b'\x02')
wait(lambda: lines == ['CONNECTED'])
time.sleep(2.0)
assert t.is_alive() and 'r' not in res, (res, lines)
ph.go.set()
for i, sl in enumerate(slices):
    ph.until(('P', i + 1, b'\x01' + sl), timeout=10)
    ph.send('A', 0, bytes([i + 1]))
assert t.is_alive() and 'r' not in res, (res, lines)
assert lines == ['CONNECTED'], lines
ph.send('P', 0, b'\x03')
t.join(10)
assert res.get('r') == 'phone-closed', res
`));
  }, T);

  it("a pypkjs connect failure prints ERR and closes the phone socket", () => {
    expectOk(runProbe(String.raw`
ph, wss, lines, res, t = start_session(connect_error='boom')
ph.send('P', 0, b'\x02')
t.join(5)
assert res.get('r') == 'error', res
assert len(lines) == 1 and lines[0].startswith('ERR ') and 'boom' in lines[0], lines
ph.pump(2)
assert ph.seen == [None], ph.seen
`));
  }, T);

  it("a repeat open while open starts the sequence state fresh", () => {
    expectOk(runProbe(String.raw`
PKT = b'\x00\x01\x00\x10\x00'
W1 = b'\x00\x01\x00\x20\x01'
W2 = b'\x00\x01\x00\x20\x02'
ph, wss, lines, res, t = start_session()
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'))
ws = wss[0]
ws.q.put(b'\x00' + W1)
ph.until(('P', 1, b'\x01' + W1))
ph.send('A', 0, b'\x01')
ph.send('P', 1, b'\x01' + PKT)
ph.until(('A', 0, b'\x01'))
ph.send('P', 2, b'\x01' + PKT[:3])
ph.until(('A', 0, b'\x02'))
ph.send('P', 0, b'\x02')
ph.until(('P', 0, b'\x02'), count=2)
ph.send('P', 1, b'\x01' + PKT)
ph.until(('A', 0, b'\x01'), count=2)
wait(lambda: ws.sent.count(b'\x01' + PKT) == 2)
assert ws.sent == [b'\x10\x01', b'\x01' + PKT, b'\x01' + PKT], ws.sent
ws.q.put(b'\x00' + W2)
ph.until(('P', 1, b'\x01' + W2))
assert lines == ['CONNECTED'], lines
assert len(wss) == 1
`));
  }, T);

  it.skipIf(noWs)("second client after first disconnects gets a fresh session", () => {
    // A tiny stdlib RFC6455 server stands in for pypkjs, so the helper runs its real ws_connect.
    expectOk(runProbe(String.raw`
import subprocess, base64, hashlib
GUID = b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
WATCH = b'\x00\x05\x00\x10hello'
srv = socket.socket(); srv.bind(('127.0.0.1', 0)); srv.listen(4)
wsport = srv.getsockname()[1]
sessions = []

def read_n(c, buf, n):
    while len(buf[0]) < n:
        d = c.recv(4096)
        if not d: raise EOFError()
        buf[0] += d
    out = buf[0][:n]; buf[0] = buf[0][n:]
    return out

def serve(c):
    msgs = []
    try:
        head = b''
        while b'\r\n\r\n' not in head:
            d = c.recv(4096)
            if not d: return
            head += d
        head, rest = head.split(b'\r\n\r\n', 1)
        key = [l.split(b':', 1)[1].strip() for l in head.split(b'\r\n') if l.lower().startswith(b'sec-websocket-key:')][0]
        acc = base64.b64encode(hashlib.sha1(key + GUID).digest())
        c.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + b'\r\n\r\n')
        sessions.append(msgs)
        payload = b'\x00' + WATCH
        c.sendall(bytes([0x82, len(payload)]) + payload)
        buf = [rest]
        while True:
            b0, b1 = read_n(c, buf, 2)
            ln = b1 & 0x7f
            if ln == 126: ln = int.from_bytes(read_n(c, buf, 2), 'big')
            elif ln == 127: ln = int.from_bytes(read_n(c, buf, 8), 'big')
            mask = read_n(c, buf, 4) if b1 & 0x80 else b'\x00\x00\x00\x00'
            data = bytes(x ^ mask[i % 4] for i, x in enumerate(read_n(c, buf, ln)))
            op = b0 & 0x0f
            if op == 8:
                msgs.append('CLOSE')
                c.sendall(b'\x88\x00')
                return
            if op == 2:
                msgs.append(data)
    except (EOFError, OSError):
        msgs.append('EOF')
    finally:
        c.close()

def accept_loop():
    while True:
        c, _ = srv.accept()
        threading.Thread(target=serve, args=(c,), daemon=True).start()
threading.Thread(target=accept_loop, daemon=True).start()

p = subprocess.Popen([sys.executable, '-I', sys.argv[1], '--port', str(wsport)],
                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
out = queue.Queue()
def rd():
    for l in p.stdout: out.put(l.decode().strip())
threading.Thread(target=rd, daemon=True).start()
def line():
    return out.get(timeout=10)

l = line()
assert l.startswith('LISTENING '), l
port = int(l.split()[1])
for rnd in range(2):
    s = socket.create_connection(('127.0.0.1', port))
    ph = Phone(s)
    ph.send('P', 3, b'\x01stale')
    ph.send('P', 0, b'\x03')
    ph.send('P', 0, b'\x02')
    ph.until(('P', 0, b'\x02'))
    assert line() == 'CONNECTED'
    ph.until(('P', 1, b'\x01' + WATCH))
    ph.send('A', 0, b'\x01')
    s.close()
    assert line() == 'DISCONNECTED closed'
    wait(lambda: len(sessions) > rnd and sessions[rnd] and sessions[rnd][-1] in ('CLOSE', 'EOF'))
    assert sessions[rnd][0] == b'\x10\x01', sessions[rnd]
    assert b'\x10\x00' in sessions[rnd], sessions[rnd]
assert len(sessions) == 2, sessions
assert out.empty()
p.stdin.close()
assert p.wait(5) == 0
err = p.stderr.read().decode()
assert err == '', err
`));
  }, T);
});
