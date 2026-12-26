# Patch 23 probe: drives pebble_studio_mongate.Gate against a fake qemu monitor.
# usage: python -I mongate_probe.py <dir holding pebble_studio_mongate.py> <token>
import os, socket, sys, threading, time
sys.path.insert(0, sys.argv[1])
TOKEN = sys.argv[2]
os.environ['PEBBLE_STUDIO_WS_TOKEN'] = TOKEN
import pebble_studio_mongate as G


def free_port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p


QP, CP = free_port(), free_port()
gate = G.Gate(TOKEN, QP, CP)
done = threading.Event()
threading.Thread(target=lambda: (gate.run(first_wait=20, grace=1), done.set()), daemon=True).start()

got = []  # every line the fake qemu received


class FakeQemu(object):
    """A qemu monitor in client mode: banner, then echo + reply + prompt per line."""
    def __init__(self, banner=b"QEMU 10.1.5 monitor - type 'help' for more information\r\n(qemu) "):
        self.s = socket.create_connection(('127.0.0.1', QP))
        self.s.sendall(banner)
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        buf = b""
        try:
            while True:
                d = self.s.recv(4096)
                if not d: return
                buf += d
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    got.append(line)
                    if line == b"slow":
                        time.sleep(0.3)
                    if line.startswith(b"studio-sync-") or line == b"POST / HTTP/1.1":
                        reply = b"unknown command: '" + line + b"'"
                    else:
                        reply = b"did:" + line
                    self.s.sendall(line + b"\r\n" + reply + b"\r\n(qemu) ")
        except OSError:
            return


def client(hello=True, first=b""):
    c = socket.create_connection(('127.0.0.1', CP), timeout=3)
    if hello:
        c.sendall(b"studio-token " + TOKEN.encode() + b"\n")
    if first:
        c.sendall(first)
    return c


def read_until(c, needle, after=b""):
    buf = b""
    end = time.time() + 3
    while time.time() < end:
        try:
            d = c.recv(4096)
        except socket.timeout:
            break
        if not d:
            break
        buf += d
        i = buf.find(after) if after else 0
        if i >= 0 and needle in buf[i + len(after):]:
            return buf
    return buf


def closed(c):
    try:
        c.settimeout(3)
        return c.recv(100) == b""
    except (ConnectionResetError, ConnectionAbortedError):
        return True


# Not qemu: something that isn't a qemu banner is dropped at the qemu side.
imp = socket.create_connection(('127.0.0.1', QP))
imp.sendall(b"POST / HTTP/1.1\r\nHost: x\r\n\r\n(qemu) ")
assert closed(imp), "impostor kept"

q = FakeQemu()
time.sleep(0.2)

# Refused: no hello, a wrong token, an HTTP request, a token too long.
for bad in (b"info status\n", b"studio-token nope\n", b"POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\nquit\n",
            b"studio-token " + TOKEN.encode() + b"x\n", b"x" * 2000):
    c = client(hello=False, first=bad)
    assert closed(c), bad[:40]
time.sleep(0.2)
assert got == [], got

# Admitted: greeting, then the monitor as before. Hello and command may share a packet.
c = client(first=b"info status\n")
buf = read_until(c, b"did:info status", after=b"(qemu) ")
assert buf.startswith(G.GREETING), buf
assert b"did:info status" in buf, buf
assert b"studio-sync-" not in buf, buf
c.close()

# A client gone mid-line leaves no half command.
c = client(first=b"qui")
assert read_until(c, b"(qemu) ").startswith(G.GREETING)
c.close()
time.sleep(0.2)
assert b"qui" not in got, got

# Output owed to a previous client never reaches the next one.
c = client(first=b"slow\n")
read_until(c, b"(qemu) ")
c.close()
c2 = client(first=b"info version\n")
buf = read_until(c2, b"did:info version", after=b"(qemu) ")
assert b"did:info version" in buf, buf
assert b"did:slow" not in buf, buf
assert buf.startswith(G.GREETING), buf
c2.close()

# The client's own token line never reaches qemu.
assert not any(l.startswith(b"studio-token") for l in got), got

# qemu gone: an attached client is dropped and the gate exits after its grace.
c = client()
read_until(c, b"(qemu) ")
q.s.close()
assert closed(c), "client kept after qemu left"
assert done.wait(5), "gate did not exit"
print("PROBE-OK")
