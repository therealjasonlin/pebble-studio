/**
 * phoneRelayPy.ts — the real-phone relay helper (pb-phone-relay.py).
 *
 * The Core Devices Pebble app's debug "QEMU watch" connects over TCP (through
 * `adb reverse`) and speaks the PebbleOS console framing:
 *   ESC '_' <channel> base64([seq] ++ payload ++ crc32_le) ESC '\'
 * where the CRC is zlib CRC-32 over [seq] ++ payload, seeded with the CRC-32 of
 * the channel byte. This helper answers that framing and relays Pebble Protocol
 * packets to and from the emulator's pypkjs websocket, turning pypkjs's phone
 * passthrough on (0x10 0x01) for the life of each session and off (0x10 0x00)
 * at its end.
 *
 * CLI: pb-phone-relay.py --port <pypkjs ws port>. It listens on 127.0.0.1:0 and
 * prints, one line per event: LISTENING <port>, CONNECTED, DISCONNECTED <reason>
 * (closed | phone-closed | send-timeout | emulator-closed | error), ERR <text>.
 * One client at a time; it keeps listening after a session ends and exits when
 * stdin reaches EOF.
 *
 * String.raw: the Python keeps its own backslash escapes. It must contain no
 * backtick and no dollar-brace.
 */
export const PHONE_RELAY_PY = String.raw`import sys, os, re, socket, threading, base64, binascii, zlib, select, struct, time

ESC = 0x1b
MTU = 512
SLICE = MTU - 1
RESEND_S = 1.0
SEND_TIMEOUT_S = 20.0
OPEN_TIMEOUT_S = 15.0
MAX_B64 = 1024
# A web page can POST to this loopback port with our framing in the body (the parser
# skips non-frame bytes). A connection that opens like an HTTP request is not a phone.
# Method + space + the start of a request target: always inside the first few bytes,
# however long the path.
HTTP_REQUEST = re.compile(rb'(?:GET|HEAD|POST|PUT|DELETE|OPTIONS|PATCH|CONNECT|TRACE) (?:/|\*|[A-Za-z][A-Za-z0-9+.-]*:)')
PREAMBLE_MAX = 64
PASSTHROUGH_ON = b'\x10\x01'
PASSTHROUGH_OFF = b'\x10\x00'


def crc32(data, seed=0):
    return zlib.crc32(data, seed) & 0xffffffff


def frame(channel, seq, payload):
    ch = channel.encode('ascii')
    body = bytes([seq & 0xff]) + bytes(payload)
    crc = crc32(body, crc32(ch))
    return b'\x1b_' + ch + base64.b64encode(body + struct.pack('<I', crc)) + b'\x1b\\'


def next_seq(n):
    return 1 if n >= 255 else n + 1


class FrameParser:
    """Picks console frames out of a byte stream that may also carry log text."""

    def __init__(self):
        self.buf = bytearray()

    def feed(self, data):
        self.buf += data
        out = []
        while True:
            start = self.buf.find(b'\x1b_')
            if start < 0:
                # keep a trailing ESC: it may be the first half of a start marker
                if self.buf.endswith(b'\x1b'):
                    del self.buf[:-1]
                else:
                    del self.buf[:]
                return out
            del self.buf[:start]
            if len(self.buf) < 3:
                return out
            # the body runs to the next ESC; a frame cut short loses to the next start marker
            end = self.buf.find(b'\x1b', 3)
            if end < 0:
                if len(self.buf) - 3 > MAX_B64:
                    del self.buf[:2]
                    continue
                return out
            if end + 1 >= len(self.buf):
                return out
            if self.buf[end + 1] != 0x5c:
                del self.buf[:end]
                continue
            channel = chr(self.buf[2])
            text = bytes(self.buf[3:end])
            del self.buf[:end + 2]
            got = self._decode(channel, text)
            if got is not None:
                out.append(got)

    @staticmethod
    def _decode(channel, text):
        try:
            raw = base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError):
            return None
        if len(raw) < 5:
            return None
        body, tail = raw[:-4], raw[-4:]
        if struct.unpack('<I', tail)[0] != crc32(body, crc32(channel.encode('latin-1'))):
            return None
        return (channel, body[0], body[1:])


class PpReassembler:
    """Joins Pebble Protocol bytes into whole packets (4-byte header: BE length, BE endpoint)."""

    def __init__(self):
        self.buf = bytearray()

    def feed(self, data):
        self.buf += data
        out = []
        while len(self.buf) >= 4:
            total = 4 + ((self.buf[0] << 8) | self.buf[1])
            if len(self.buf) < total:
                break
            out.append(bytes(self.buf[:total]))
            del self.buf[:total]
        return out


def _is_timeout(e):
    return isinstance(e, socket.timeout) or 'Timeout' in type(e).__name__


def run_session(sock, ws_connect, out):
    """Serve one phone connection. Returns the reason it ended."""
    state = {'reason': None, 'ws': None, 'open': False, 'tx_seq': 0}
    done = threading.Event()
    lock = threading.Lock()
    phone_lock = threading.Lock()
    acked = threading.Event()
    pending = {'seq': None}
    outq = []
    outq_cv = threading.Condition(lock)

    def end(reason):
        with lock:
            if state['reason'] is None:
                state['reason'] = reason
            done.set()
            outq_cv.notify_all()
        acked.set()

    def to_phone(data):
        with phone_lock:
            sock.sendall(data)

    def sender():
        try:
            while True:
                with lock:
                    while not outq and not done.is_set():
                        outq_cv.wait(0.5)
                    if done.is_set():
                        return
                    chunk = outq.pop(0)
                    state['tx_seq'] = next_seq(state['tx_seq'])
                    seq = state['tx_seq']
                data = frame('P', seq, b'\x01' + chunk)
                acked.clear()
                pending['seq'] = seq
                first = time.monotonic()
                while True:
                    to_phone(data)
                    acked.wait(RESEND_S)
                    if done.is_set():
                        return
                    if acked.is_set():
                        break
                    if time.monotonic() - first >= SEND_TIMEOUT_S:
                        end('send-timeout')
                        return
                pending['seq'] = None
        except socket.timeout:
            end('send-timeout')
        except OSError:
            end('closed')
        except Exception as e:
            out('ERR sender: %s' % e)
            end('error')

    def ws_reader(ws):
        try:
            while not done.is_set():
                try:
                    msg = ws.recv()
                except Exception as e:
                    if _is_timeout(e):
                        continue
                    raise
                if not msg:
                    end('emulator-closed')
                    return
                if isinstance(msg, str) or msg[0] != 0x00:
                    continue
                pkt = msg[1:]
                with lock:
                    for i in range(0, len(pkt), SLICE):
                        outq.append(pkt[i:i + SLICE])
                    outq_cv.notify_all()
        except Exception:
            end('emulator-closed')

    parser = FrameParser()
    preamble = bytearray()
    reasm = PpReassembler()
    last_seq = None
    accepted = time.monotonic()
    threads = []
    try:
        # Sends block (up to SEND_TIMEOUT_S, so a phone that stops reading during a long install
        # doesn't end the session or cut a frame in half); the read wait is select()'s 0.25 s.
        sock.settimeout(SEND_TIMEOUT_S)
        while not done.is_set():
            if not state['open'] and time.monotonic() - accepted > OPEN_TIMEOUT_S:
                end('closed')
                break
            try:
                ready, _, _ = select.select([sock], [], [], 0.25)
                if not ready:
                    continue
                data = sock.recv(4096)
            except OSError:
                end('closed')
                break
            if not data:
                end('closed')
                break
            if not state['open'] and len(preamble) < PREAMBLE_MAX:
                preamble += data[:PREAMBLE_MAX - len(preamble)]
                if HTTP_REQUEST.match(bytes(preamble)):
                    # Ends only this connection, silently: the relay keeps listening for the phone.
                    end('refused')
                    break
            for channel, seq, payload in parser.feed(data):
                if done.is_set():
                    break
                if not state['open']:
                    if channel != 'P' or payload != b'\x02':
                        continue
                    try:
                        ws = ws_connect()
                    except Exception as e:
                        out('ERR pypkjs connect failed: %s' % e)
                        end('error')
                        break
                    state['ws'] = ws
                    try:
                        ws.settimeout(1.0)
                        ws.send_binary(PASSTHROUGH_ON)
                    except Exception as e:
                        out('ERR pypkjs passthrough failed: %s' % e)
                        end('error')
                        break
                    to_phone(frame('P', 0, b'\x02'))
                    state['open'] = True
                    out('CONNECTED')
                    for target, args in ((sender, ()), (ws_reader, (ws,))):
                        t = threading.Thread(target=target, args=args, daemon=True)
                        t.start()
                        threads.append(t)
                    continue
                if channel == 'A':
                    if payload and pending['seq'] is not None and payload[0] == pending['seq']:
                        acked.set()
                    continue
                if channel != 'P':
                    continue
                if seq != 0:
                    to_phone(frame('A', 0, bytes([seq])))
                    if seq == last_seq:
                        continue
                    last_seq = seq
                if not payload:
                    continue
                kind = payload[0]
                if kind == 2:
                    # a repeat open restarts the link: fresh sequence and reassembly state
                    last_seq = None
                    reasm = PpReassembler()
                    with lock:
                        state['tx_seq'] = 0
                    to_phone(frame('P', 0, b'\x02'))
                elif kind == 3:
                    end('phone-closed')
                    break
                elif kind == 1:
                    for pkt in reasm.feed(payload[1:]):
                        try:
                            state['ws'].send_binary(b'\x01' + pkt)
                        except Exception:
                            end('emulator-closed')
                            break
    except socket.timeout:
        end('send-timeout')
    except OSError:
        end('closed')
    except Exception as e:
        out('ERR session: %s' % e)
        end('error')
    finally:
        end('error')
        ws = state['ws']
        if ws is not None:
            try:
                ws.send_binary(PASSTHROUGH_OFF)
            except Exception:
                pass
            try:
                ws.close()
            except Exception:
                pass
        try:
            sock.close()
        except Exception:
            pass
        for t in threads:
            t.join(2)
    if state['open']:
        out('DISCONNECTED %s' % state['reason'])
    return state['reason']


_out_lock = threading.Lock()


def emit(line):
    with _out_lock:
        print(line, flush=True)


def _watch_stdin():
    try:
        while sys.stdin.buffer.read(4096):
            pass
    except Exception:
        pass
    os._exit(0)


def main():
    import argparse
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument('--port', type=int, required=True)
    try:
        args = ap.parse_args()
    except SystemExit:
        emit('ERR invalid arguments (see stderr)')
        os._exit(1)

    def ws_connect():
        import websocket
        # No Origin: pypkjs refuses browser origins on its phone socket (patch 22).
        return websocket.create_connection('ws://127.0.0.1:%d/' % args.port, timeout=5, suppress_origin=True)

    threading.Thread(target=_watch_stdin, daemon=True).start()
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(('127.0.0.1', 0))
    srv.listen(1)
    emit('LISTENING %d' % srv.getsockname()[1])
    while True:
        try:
            conn, _ = srv.accept()
        except OSError as e:
            emit('ERR accept: %s' % e)
            time.sleep(0.5)
            continue
        try:
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        try:
            run_session(conn, ws_connect, emit)
        except Exception as e:
            emit('ERR %s' % e)


if __name__ == "__main__":
    main()
`;
