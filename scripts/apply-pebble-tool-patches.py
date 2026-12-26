#!/usr/bin/env python3
"""Apply the native-Windows POSIX-ism patches to an installed pebble-tool + pypkjs.

Usage:  python apply-pebble-tool-patches.py <site-packages-dir>
        python apply-pebble-tool-patches.py --self-test-missing-anchor <dir>
        python apply-pebble-tool-patches.py --self-test-present-anchor <dir>
        python apply-pebble-tool-patches.py --patch-pebble-manager <pebble_manager.py>
        python apply-pebble-tool-patches.py --patch-builtin <plugins/builtin.py>
        python apply-pebble-tool-patches.py --patch-websocket <runner/websocket.py>
        python apply-pebble-tool-patches.py --patch-emulator-timing <sdk/emulator.py>
        python apply-pebble-tool-patches.py --patch-emulator <sdk/emulator.py>   (all emulator.py patches)
        python apply-pebble-tool-patches.py --patch-screenshot <commands/screenshot.py>
        python apply-pebble-tool-patches.py --write-mongate <dir>
(The --self-test-* modes run patch_file on <dir>/a.py; tests/scripts/patchScript.test.ts.)

Idempotent: re-running is a no-op. Fails loudly ("anchor not found: <patch>",
non-zero exit) if an expected anchor is missing, so a pebble-tool version bump
can't silently skip a patch. See docs/build/pebble-tool-windows-patches.md for
the rationale of each patch.

Targets pebble-tool 5.5.1 / pypkjs 3.1.0 (re-ported 2026-12-24). Upstream now
covers two of the original patches, so they are no longer applied:
  14   runtime.py   - pypkjs 3 (quickjs-ng) event_loop() already catches any
                     Exception per queued callback, logs it and keeps running.
  geo  geolocation.py float timestamp - pypkjs 3 passes the Position as a dict
                     through JSON (qjs.JSContext.to_js), so no C-long overflow.
  (websocket.py `import os` is upstream too.)

Covers (validated Phase 1b, 2026-06-13/14):
  1+2  emulator.py  - liveness via tasklist; SIGKILL/os.kill via taskkill shim
  4    manager.py   - SDKs/current symlink -> directory junction
  7    websocket.py - NamedTemporaryFile re-open (close before re-open) + import os
  8    sdk/__init__.py - add_tools_to_path: no /var/tmp symlink on win; os.pathsep
  9    emulator.py  - spawn qemu/pypkjs/websockify with CREATE_NO_WINDOW (no stray
                     terminal windows) instead of the POSIX-only start_new_session
  10   emulator.py  - bind qemu serial/gdb/monitor/vnc + websockify to 127.0.0.1
  11   websocket.py - bind the pypkjs WSGIServer to 127.0.0.1
  15   websocket.py - per-socket send lock + resilient broadcast(): fixes the
                     gevent "socket already used by another greenlet" collision
                     between the JS-runtime config-URL broadcast and watch traffic.
  16   websocket.py - broadcast send timeout (1.5s) = THE Clay re-open fix's safety
                     net. A non-draining client (e.g. a mis-behaving websocket
                     consumer) whose socket buffer fills would block ws.send
                     forever, freezing the JS runtime => "No config page". The real
                     fix is the input helper draining (winHelpers.ts); this drops
                     any still-stuck client so the runtime never freezes.
  18   pebble_manager.py - re-ask WatchVersion on a short timeout. The firmware can
                     drop the FIRST WatchVersion (seen on basalt restore and cold
                     boots: it answers only after its own AppVersion handshake);
                     pypkjs 3.1 then waits libpebble2's 15 s and dies, and its
                     websocket starts only after this call, so emu-control's ~5.5 s
                     connect window expires => "The watch stopped responding".
  19   plugins/builtin.py - watch-side changes reach the host. FixtureStore gains
                     _write_back(key): after the fake Music / Watch Settings actions
                     change a reading it is merged into the fixtures file (atomic,
                     mtime re-recorded so there is no self-reload) and one line
                     {"t","by":"watch","keys":[...]} is appended to <fixtures>.events.
                     When <fixtures>.pcmusic exists the three Music actions skip the
                     fake store and append {"by":"watch","action","args"} instead,
                     so Pebble Studio can drive the PC's real media session.
  20   websocket.py - per-socket real-phone passthrough. Opcode 0x10: 0x10 0x01 from
                     a socket (the real-phone relay) makes it the owner (refused, and
                     logged, while another live socket holds it); while owned,
                     watch-packet events ((_EventType.Watch, ...)) are not delivered
                     to pypkjs and pypkjs's send_packet is dropped, so pypkjs stops
                     acting as the phone. send_raw and the raw_inbound/raw_outbound
                     events still flow, so every socket's 0x00/0x01 relay keeps
                     working. 0x10 0x00 from the owner, the owner's close, or
                     broadcast dropping the owner turns it off; a non-owner's
                     0x10 0x00 or close (Studio's short-lived helper sockets) does not.
  21   emulator.py  - emu-control timing. ManagedEmulatorTransport drops its fixed
                     sleeps: no 1 s "Codespaces" pause after websockify, the qemu /
                     websockify / pypkjs post-spawn crash checks wait 0.05 s, and
                     connect() tries at once, sleeps 0.5 s only between retries (15
                     tries: the window from the pypkjs spawn stays about 7 s) and,
                     before every try, polls the spawned websockify/pypkjs: one that
                     has exited raises the same "Couldn't launch <name>:" error with
                     its output (a Python child takes 60-530 ms to die, longer than
                     the 0.05 s check). _is_pid_running (both transports)
                     asks kernel32 OpenProcess/GetExitCodeProcess instead of spawning
                     tasklist per call. Applied after patches 1+2/9/10, whose text it
                     anchors on. ExternalQemuTransport's own sleeps are unchanged.
  22   websocket.py + config_pages.py + emulator.py + pebble_studio_origin.py
       + libpebble2/phonesim
                     - local websockets refuse other web pages. Browsers let any page
                     open a websocket to 127.0.0.1. No Origin = not a browser page: in.
                     A browser page needs Studio's origin (file:// or the
                     VITE_DEV_SERVER_URL origin) AND Studio's per-launch token
                     (PEBBLE_STUDIO_WS_TOKEN): ?studio_token= on the pypkjs phone
                     socket (/), a "studio.<token>" subprotocol on websockify (the
                     watch screen on :6080, via the written
                     pebble_studio_origin.StudioOrigin --auth-plugin). A config page's
                     page lives on its app's own origin, http://<uuid>.localhost:<port>
                     (served only there; its /config/<uuid>/bridge/<page token> takes
                     only that origin plus the token minted when the page was served);
                     pages load only top-level (Sec-Fetch-Dest), never framed.
                     libpebble2's WebsocketTransport
                     and pebble-tool's phonesim connection send no Origin
                     (suppress_origin), as does Studio's phone relay.
  23   emulator.py + screenshot.py + pebble_studio_mongate.py
                     - the QEMU monitor behind a gate. Any web page can POST lines
                     to a loopback port, and each line reaching the monitor is a
                     command (migrate "exec:..." runs one on the host). Under Studio
                     (PEBBLE_STUDIO_WS_TOKEN set) qemu's monitor dials out to the
                     written pebble_studio_mongate gate, spawned beside qemu; the
                     state file's 'monitor' is the gate's client port, whose first
                     line must be "studio-token <token>". One client at a time;
                     output owed to an earlier client is drained first; only whole
                     lines reach qemu; the gate exits once qemu has gone. The gdb
                     stub (its "monitor" packets run the same commands) is off unless
                     PEBBLE_STUDIO_GDB is set. The serial ports stay as they are:
                     pypkjs holds both for the session, and qemu serves one client.
(Patches 9-11 remove the Windows Defender firewall prompts for qemu-pebble.exe and
 python.exe, and the trio of console windows, by keeping every emulator listener on
 loopback and every child windowless. readline is handled by installing pyreadline3.)
"""
import sys, os

def patch_file(path, replacements):
    with open(path, "r", encoding="utf-8") as f:
        src = f.read()
    orig = src
    for name, old, new, sentinel in replacements:
        if sentinel in src:
            print(f"  [skip] {name} (already applied)")
            continue
        if old not in src:
            raise SystemExit(f"ERROR: anchor not found: {name} (in {path}). "
                             f"pebble-tool/pypkjs layout changed; update the patch.")
        src = src.replace(old, new)
        print(f"  [apply] {name}")
    if src != orig:
        with open(path, "w", encoding="utf-8") as f:
            f.write(src)

def require_upstream(path, name, needle):
    """A dropped patch whose fix is now upstream: fail loudly if it disappears."""
    with open(path, "r", encoding="utf-8") as f:
        if needle not in f.read():
            raise SystemExit(f"ERROR: anchor not found: {name} (in {path}). "
                             f"The upstream fix this relies on changed; re-port the patch.")
    print(f"  [upstream] {name}")


# Patch 18 (see the module docstring). Kept as data so the build and the
# --patch-pebble-manager test mode apply the exact same text.
PEBBLE_MANAGER_PATCHES = [
    ("pebble_manager.py WatchVersion retry (call)",
     "        self.pebble.fetch_watch_info()\n        self.register_endpoints()",
     "        self._fetch_watch_info()  # Pebble Studio patch 18\n        self.register_endpoints()",
     "self._fetch_watch_info()  # Pebble Studio patch 18"),
    ("pebble_manager.py WatchVersion retry (method)",
     "    def disconnect(self):",
     "    def _fetch_watch_info(self, attempts=10, timeout=1.5):\n"
     "        # Pebble Studio patch 18: the firmware can drop the first WatchVersion\n"
     "        # (it answers only after its own AppVersion handshake), and the websocket\n"
     "        # starts only after this returns, so ask again on a short timeout rather\n"
     "        # than waiting libpebble2's 15 s past emu-control's connect window.\n"
     "        from libpebble2.exceptions import TimeoutError as _WatchTimeout\n"
     "        from libpebble2.protocol.system import WatchVersion, WatchVersionRequest\n"
     "        for attempt in range(attempts):\n"
     "            try:\n"
     "                self.pebble._watch_info = self.pebble.send_and_read(\n"
     "                    WatchVersion(data=WatchVersionRequest()), WatchVersion, timeout=timeout).data\n"
     "                return\n"
     "            except _WatchTimeout:\n"
     "                logger.warning('WatchVersion unanswered (attempt %d of %d); asking again',\n"
     "                               attempt + 1, attempts)\n"
     "        self.pebble.fetch_watch_info()\n"
     "\n"
     "    def disconnect(self):",
     "def _fetch_watch_info(self, attempts=10, timeout=1.5):"),
]


# Patch 19 (see the module docstring). Data, like patch 18, so the build and the
# --patch-builtin test mode apply the exact same text. The phrase "Pebble Studio
# patch 19" appears once (in _write_back); the other sentinels are code.
BUILTIN_PATCHES = [
    ("builtin.py import time",
     "import os\nimport uuid as uuid_mod\n",
     "import os\nimport time\nimport uuid as uuid_mod\n",
     "import os\nimport time\n"),
    ("builtin.py FixtureStore._write_back / _pc_passthrough",
     "    def watch_file(self, interval=1):",
     "    def _append_event(self, event):\n"
     "        try:\n"
     "            with open(self.path + '.events', 'a') as f:\n"
     "                f.write(json.dumps(event) + '\\n')\n"
     "        except (IOError, OSError) as e:\n"
     "            self._log_output(\"Couldn't append to %s.events: %s\" % (self.path, e))\n"
     "\n"
     "    def _write_back(self, key):\n"
     "        # Pebble Studio patch 19: a change made from the watch (Music / Watch Settings\n"
     "        # actions) is merged into the fixtures file so the host sees it, and logged\n"
     "        # to <fixtures>.events. _mtime is re-recorded so watch_file doesn't reload it.\n"
     "        # A host edit is spotted by (st_mtime_ns, st_size), so one in the same mtime\n"
     "        # tick as the last load is still picked up when its size differs.\n"
     "        if self.path is None:\n"
     "            return\n"
     "        tmp = '%s.tmp-%s' % (self.path, uuid_mod.uuid4().hex[:8])\n"
     "        try:\n"
     "            mine = self._current[key]\n"
     "            try:\n"
     "                st = os.stat(self.path)\n"
     "                if (st.st_mtime_ns, st.st_size) != getattr(self, '_studio_sig', None):\n"
     "                    # The host edited the file since we last read it: pick its changes up\n"
     "                    # first, then re-apply this watch change on top.\n"
     "                    self.load_file()\n"
     "                    self.set(key, mine)\n"
     "            except OSError:\n"
     "                pass\n"
     "            try:\n"
     "                with open(self.path) as f:\n"
     "                    data = json.load(f)\n"
     "                if not isinstance(data, dict):\n"
     "                    data = {}\n"
     "            except (IOError, OSError, ValueError):\n"
     "                data = {}\n"
     "            data[key] = mine\n"
     "            with open(tmp, 'w') as f:\n"
     "                json.dump(data, f)\n"
     "            os.replace(tmp, self.path)\n"
     "            st = os.stat(self.path)\n"
     "            self._mtime = st.st_mtime\n"
     "            self._studio_sig = (st.st_mtime_ns, st.st_size)\n"
     "        except Exception as e:\n"
     "            self._log_output(\"Plugin fixtures write-back failed for %s (%s): %s\" % (key, self.path, e))\n"
     "            return\n"
     "        finally:\n"
     "            try:\n"
     "                os.remove(tmp)\n"
     "            except FileNotFoundError:\n"
     "                pass\n"
     "            except OSError as e:\n"
     "                self._log_output(\"Couldn't remove %s: %s\" % (tmp, e))\n"
     "        self._append_event({'t': time.time(), 'by': 'watch', 'keys': [key]})\n"
     "\n"
     "    def _pc_passthrough(self, action, args):\n"
     "        \"\"\"True (after logging the action) when the PC's real media session is in charge.\"\"\"\n"
     "        if self.path is None or not os.path.exists(self.path + '.pcmusic'):\n"
     "            return False\n"
     "        self._append_event({'t': time.time(), 'by': 'watch', 'action': action, 'args': args})\n"
     "        return True\n"
     "\n"
     "    def watch_file(self, interval=1):",
     "def _write_back(self, key):"),
    ("builtin.py FixtureStore.load_file records (mtime_ns, size)",
     "            self._mtime = os.path.getmtime(self.path)\n"
     "            with open(self.path) as f:\n"
     "                fixtures = json.load(f)\n",
     "            _st = os.stat(self.path)\n"
     "            self._mtime = _st.st_mtime\n"
     "            self._studio_sig = (_st.st_mtime_ns, _st.st_size)\n"
     "            with open(self.path) as f:\n"
     "                fixtures = json.load(f)\n",
     "self._studio_sig = (_st.st_mtime_ns, _st.st_size)"),
    ("builtin.py MusicPlugin.do_set_playing",
     "        on = args.get('on') is True\n        tracks = self.store.instances('music/track')\n",
     "        on = args.get('on') is True\n"
     "        if self.store._pc_passthrough('set_playing', {'on': on}):\n"
     "            return _ok('Playing.' if on else 'Paused.', ['music/track'])\n"
     "        tracks = self.store.instances('music/track')\n",
     "_pc_passthrough('set_playing'"),
    ("builtin.py MusicPlugin.do_set_playing (write back)",
     "            self.store.set('music/track', tracks)\n        return _ok('Playing.' if on else 'Paused.', ['music/track'])",
     "            self.store.set('music/track', tracks)\n"
     "            self.store._write_back('music/track')\n"
     "        return _ok('Playing.' if on else 'Paused.', ['music/track'])",
     "self.store._write_back('music/track')\n        return _ok('Playing.'"),
    ("builtin.py MusicPlugin.do_next_track",
     "        self._track += 1\n"
     "        self.store.set('music/track', [music_track(self._track, self._playing())])\n",
     "        if self.store._pc_passthrough('next_track', {}):\n"
     "            return _ok('Skipped.', ['music/track'])\n"
     "        self._track += 1\n"
     "        self.store.set('music/track', [music_track(self._track, self._playing())])\n"
     "        self.store._write_back('music/track')\n",
     "_pc_passthrough('next_track'"),
    ("builtin.py MusicPlugin.do_previous_track",
     "        self._track -= 1\n"
     "        self.store.set('music/track', [music_track(self._track, self._playing())])\n",
     "        if self.store._pc_passthrough('previous_track', {}):\n"
     "            return _ok('Back a track.', ['music/track'])\n"
     "        self._track -= 1\n"
     "        self.store.set('music/track', [music_track(self._track, self._playing())])\n"
     "        self.store._write_back('music/track')\n",
     "_pc_passthrough('previous_track'"),
    ("builtin.py WatchSettingsPlugin._write (do_set_on / do_set_value)",
     "        self.store.set(key, instances)\n        name = instance['properties']['name']['shortText']['text']\n",
     "        self.store.set(key, instances)\n"
     "        self.store._write_back(key)\n"
     "        name = instance['properties']['name']['shortText']['text']\n",
     "self.store._write_back(key)\n        name = instance"),
]


# Patch 20 (see the module docstring). Data, like patches 18/19, so the build and
# the --patch-websocket test mode apply the exact same text. Applied after the
# websocket.py patches 7/11/15/16 (the broadcast anchor is unchanged by them).
WEBSOCKET_PATCHES = [
    ("websocket.py passthrough opcode 0x10",
     "            0x0f: self.do_permission_command,\n        }\n",
     "            0x0f: self.do_permission_command,\n"
     "            0x10: self.do_studio_passthrough,  # Pebble Studio patch 20\n"
     "        }\n",
     "0x10: self.do_studio_passthrough"),
    ("websocket.py passthrough methods + owner close",
     "    def on_close(self, ws):\n"
     "        if ws in self.websockets:\n",
     "    # Pebble Studio patch 20: a real phone is relayed to the watch through one\n"
     "    # websocket (0x10 0x01 from it turns this on, 0x10 0x00 off). While it is on,\n"
     "    # pypkjs stops acting as the phone: watch packets are not delivered to its\n"
     "    # services and its own sends are dropped. Raw traffic (the 0x00/0x01\n"
     "    # relays to and from every socket) is untouched. Only the owning socket\n"
     "    # can turn it off, and it turns off when that socket goes away.\n"
     "    studio_passthrough_ws = None\n"
     "    _studio_passthrough_wrapped = False\n"
     "\n"
     "    @must_auth\n"
     "    def do_studio_passthrough(self, ws, message):\n"
     "        sub = message[0] if len(message) > 0 else None\n"
     "        if sub == 0x01:\n"
     "            if self.studio_passthrough_ws is ws:\n"
     "                return\n"
     "            if self.studio_passthrough_ws is not None:\n"
     "                # Held by a live socket (it is cleared on close/drop): refuse.\n"
     "                self.logger.warning(\"Pebble Studio patch 20: passthrough already held by another client\")\n"
     "                return\n"
     "            self._studio_passthrough_wrap()\n"
     "            self.studio_passthrough_ws = ws\n"
     "            self.logger.info(\"Pebble Studio patch 20: real phone passthrough on\")\n"
     "        elif sub == 0x00 and ws is self.studio_passthrough_ws:\n"
     "            self._studio_passthrough_off()\n"
     "\n"
     "    def _studio_passthrough_off(self):\n"
     "        if self.studio_passthrough_ws is not None:\n"
     "            self.studio_passthrough_ws = None\n"
     "            self.logger.info(\"Pebble Studio patch 20: real phone passthrough off\")\n"
     "\n"
     "    def _studio_passthrough_wrap(self):\n"
     "        # Installed once; each call checks the flag.\n"
     "        if self._studio_passthrough_wrapped:\n"
     "            return\n"
     "        from libpebble2.communication import _EventType\n"
     "        conn = self.pebble.pebble\n"
     "        handler = conn.event_handler\n"
     "        broadcast_event = handler.broadcast_event\n"
     "        send_packet = conn.send_packet\n"
     "        runner = self\n"
     "\n"
     "        def studio_broadcast_event(event, *args):\n"
     "            if (runner.studio_passthrough_ws is not None and isinstance(event, tuple)\n"
     "                    and len(event) > 0 and event[0] is _EventType.Watch):\n"
     "                return None\n"
     "            return broadcast_event(event, *args)\n"
     "\n"
     "        def studio_send_packet(packet):\n"
     "            if runner.studio_passthrough_ws is not None:\n"
     "                return None\n"
     "            return send_packet(packet)\n"
     "\n"
     "        handler.broadcast_event = studio_broadcast_event\n"
     "        conn.send_packet = studio_send_packet\n"
     "        self._studio_passthrough_wrapped = True\n"
     "\n"
     "    def on_close(self, ws):\n"
     "        if ws is self.studio_passthrough_ws:  # Pebble Studio patch 20 (close)\n"
     "            self._studio_passthrough_off()\n"
     "        if ws in self.websockets:\n",
     "def do_studio_passthrough("),
    ("websocket.py passthrough owner dropped by broadcast",
     "        for i in reversed(to_remove):\n"
     "            del self.websockets[i]\n",
     "        for i in reversed(to_remove):\n"
     "            if self.websockets[i] is self.studio_passthrough_ws:  # Pebble Studio patch 20 (drop)\n"
     "                self._studio_passthrough_off()\n"
     "            del self.websockets[i]\n",
     "# Pebble Studio patch 20 (drop)"),
    ("websocket.py websockets refuse foreign origins",
     "    def handle_ws(self, environ, start_response):\n"
     "        if environ['PATH_INFO'].startswith('/config/'):\n",
     "    def handle_ws(self, environ, start_response):\n"
     "        # Pebble Studio patch 22: browsers let ANY web page open a websocket to\n"
     "        # 127.0.0.1. Non-browser clients send no Origin (Studio's and pebble-tool's\n"
     "        # clients suppress it) and get in. A browser page needs Studio's origin (its\n"
     "        # window's file:// or the dev server's) AND Studio's per-launch token\n"
     "        # (PEBBLE_STUDIO_WS_TOKEN) as ?studio_token= on the phone socket (/). A config\n"
     "        # page's bridge (/config/<uuid>/bridge/<page token>) takes only that app's own\n"
     "        # page origin, http://<uuid>.localhost:<this port> (config_pages.py serves each\n"
     "        # app's page only there, and checks the page token). gevent-websocket has\n"
     "        # already upgraded: a refusal closes the socket.\n"
     "        if environ.get('wsgi.websocket') is not None:\n"
     "            import hmac as _studio_hmac, os as _studio_os, re as _studio_re\n"
     "            from urllib.parse import parse_qs as _studio_parse_qs\n"
     "            _studio_origin = environ.get('HTTP_ORIGIN')\n"
     "            if _studio_origin is None:\n"
     "                _studio_ok = True\n"
     "            elif environ['PATH_INFO'].startswith('/config/'):\n"
     "                _studio_uuid = environ['PATH_INFO'].split('/')[2].lower()\n"
     "                _studio_ok = _studio_origin.lower() == 'http://%s.localhost:%s' % (_studio_uuid, environ.get('SERVER_PORT'))\n"
     "            else:\n"
     "                _studio_dev = _studio_re.match(r'https?://[^/]+', _studio_os.environ.get('VITE_DEV_SERVER_URL', ''))\n"
     "                _studio_token = _studio_os.environ.get('PEBBLE_STUDIO_WS_TOKEN', '')\n"
     "                _studio_given = (_studio_parse_qs(environ.get('QUERY_STRING', '')).get('studio_token') or [''])[0]\n"
     "                _studio_ok = ((_studio_origin == 'file://'\n"
     "                               or (_studio_dev is not None and _studio_origin == _studio_dev.group(0)))\n"
     "                              and (not _studio_token\n"
     "                                   or _studio_hmac.compare_digest(_studio_given.encode(), _studio_token.encode())))\n"
     "            if not _studio_ok:\n"
     "                self.logger.warning(\"Pebble Studio patch 22: refused websocket from origin %r\", _studio_origin)\n"
     "                try:\n"
     "                    environ['wsgi.websocket'].close()\n"
     "                except Exception:\n"
     "                    pass\n"
     "                return []\n"
     "        if environ['PATH_INFO'].startswith('/config/'):\n",
     "_studio_uuid = environ"),
    ("websocket.py config pages open on their app's own origin",
     "        return 'http://localhost:%d%s' % (self.port, self.config_pages.path_for(uuid))\n",
     "        # Pebble Studio patch 22: each app's page on its own origin, <uuid>.localhost\n"
     "        # (loopback), so one app's page can't read another's; config_pages.py\n"
     "        # serves a page only there, and handle_ws takes its bridge only from there.\n"
     "        return 'http://%s.localhost:%d%s' % (str(uuid).lower(), self.port, self.config_pages.path_for(uuid))\n",
     "%s.localhost:%d%s"),
]

# Patch 22 (client half). Studio's and pebble-tool's websocket-client connections
# to pypkjs send no Origin, so the phone socket can refuse every browser origin
# except Studio's window (see the handle_ws entry above).
ORIGIN_CLIENT_PATCHES = {
    "libpebble2": [
        ("libpebble2 WebsocketTransport sends no Origin",
         "            self.ws = websocket.create_connection(self.url)\n",
         "            self.ws = websocket.create_connection(self.url, suppress_origin=True)  # Pebble Studio patch 22\n",
         "create_connection(self.url, suppress_origin=True)"),
    ],
    "phonesim": [
        ("phonesim.py pypkjs socket sends no Origin",
         "    ws = websocket.create_connection('ws://localhost:{}/'.format(transport.pypkjs_port), timeout=10)\n",
         "    ws = websocket.create_connection('ws://localhost:{}/'.format(transport.pypkjs_port), timeout=10,\n"
         "                                     suppress_origin=True)  # Pebble Studio patch 22\n",
         "suppress_origin=True)  # Pebble Studio patch 22"),
    ],
}

# Patch 22 (config-page half): pypkjs/runner/config_pages.py. Each served page gets
# its own bridge token, and a page is served only to a top-level load.
CONFIG_PAGES_PATCHES = [
    ("config_pages.py bridge path carries a per-page token",
     "    def _html(self, uuid):\n"
     "        bridge = self.path_for(uuid) + 'bridge'\n",
     "    def _studio_bridge_token(self, uuid):\n"
     "        # Pebble Studio patch 22: every served page gets its own unguessable bridge\n"
     "        # path. Pages of all apps share this server's origin, so without it one\n"
     "        # app's page could open another app's bridge. Bounded, oldest first out.\n"
     "        import collections, secrets\n"
     "        tokens = self.__dict__.setdefault('_studio_bridge_tokens', collections.OrderedDict())\n"
     "        token = secrets.token_urlsafe(24)\n"
     "        tokens[token] = str(uuid)\n"
     "        while len(tokens) > 64:\n"
     "            tokens.popitem(last=False)\n"
     "        return token\n"
     "\n"
     "    def _html(self, uuid):\n"
     "        bridge = self.path_for(uuid) + 'bridge/' + self._studio_bridge_token(uuid)\n",
     "def _studio_bridge_token"),
    ("config_pages.py bridge needs its page's token; pages load only top-level, on their own origin",
     "        if rest == 'bridge' and environ.get('wsgi.websocket') is not None:\n"
     "            ConfigPageSession(self, uuid, environ['wsgi.websocket']).run()\n"
     "            return []\n"
     "        if rest == '':\n"
     "            html = self._html(uuid)\n"
     "            if html is not None:\n"
     "                start_response('200 OK', [('Content-Type', 'text/html; charset=utf-8'),\n"
     "                                          ('Cache-Control', 'no-store')])\n",
     "        if rest.startswith('bridge') and environ.get('wsgi.websocket') is not None:\n"
     "            # Pebble Studio patch 22: only with the token this page was served with.\n"
     "            token = rest[len('bridge/'):] if rest.startswith('bridge/') else ''\n"
     "            if not token or self.__dict__.get('_studio_bridge_tokens', {}).get(token) != uuid:\n"
     "                logger.warning(\"Pebble Studio patch 22: refused a config bridge without its page's token\")\n"
     "                try:\n"
     "                    environ['wsgi.websocket'].close()\n"
     "                except Exception:\n"
     "                    pass\n"
     "                return []\n"
     "            ConfigPageSession(self, uuid, environ['wsgi.websocket']).run()\n"
     "            return []\n"
     "        if rest == '' and (environ.get('HTTP_HOST') or '').rsplit(':', 1)[0].lower() != '%s.localhost' % uuid.lower():\n"
     "            # Pebble Studio patch 22: an app's page only on its own origin,\n"
     "            # http://<uuid>.localhost:<port>/, never on a shared or another app's one.\n"
     "            start_response('404 Not Found', [('Content-Type', 'text/plain')])\n"
     "            return [b'Open this page at its own address.']\n"
     "        if rest == '' and environ.get('HTTP_SEC_FETCH_DEST', 'document') != 'document':\n"
     "            # Pebble Studio patch 22: a page is served only to a top-level load, so\n"
     "            # another page can't fetch or frame it to read its bridge token.\n"
     "            start_response('403 Forbidden', [('Content-Type', 'text/plain')])\n"
     "            return [b'A config page opens as a page of its own.']\n"
     "        if rest == '':\n"
     "            html = self._html(uuid)\n"
     "            if html is not None:\n"
     "                start_response('200 OK', [('Content-Type', 'text/html; charset=utf-8'),\n"
     "                                          ('Cache-Control', 'no-store'),\n"
     "                                          ('X-Frame-Options', 'DENY'),\n"
     "                                          ('Content-Security-Policy', \"frame-ancestors 'none'\")])\n",
     "HTTP_HOST"),
]

# Patch 22 (websockify half). websockify --auth-plugin class, written into
# site-packages by write_origin_plugin(). Same rule as the pypkjs half above.
_ORIGIN_PLUGIN = '''\
# pebble_studio_origin.py - Pebble Studio patch 22 (websockify --auth-plugin).
# websockify serves the watch screen (RFB over ws://127.0.0.1:6080, no password).
# Browsers let any web page open a websocket to loopback. No Origin = not a browser
# page: in. A browser page needs Studio's origin (its window's file://, or the dev
# server's VITE_DEV_SERVER_URL) AND Studio's per-launch token, offered as the
# "studio.<PEBBLE_STUDIO_WS_TOKEN>" subprotocol (websockify still answers "binary").
import hmac
import os
import re


def _dev_origin():
    m = re.match(r"https?://[^/]+", os.environ.get("VITE_DEV_SERVER_URL", ""))
    return m.group(0) if m else None


def _token_ok(headers):
    token = os.environ.get("PEBBLE_STUDIO_WS_TOKEN", "")
    if not token:
        return True
    want = ("studio." + token).encode()
    offered = (headers.get("Sec-WebSocket-Protocol", "") or "").split(",")
    return any(hmac.compare_digest(p.strip().encode(), want) for p in offered)


def admits(headers):
    origin = headers.get("Origin", None)
    if origin is None:
        return True
    return (origin == "file://" or origin == _dev_origin()) and _token_ok(headers)


class StudioOrigin(object):
    def __init__(self, src=None):
        self.source = src

    def authenticate(self, headers, target_host, target_port):
        if not admits(headers):
            from websockify.auth_plugins import InvalidOriginError
            raise InvalidOriginError(expected=["file://"], actual=headers.get("Origin", None))
'''


def write_origin_plugin(sp):
    path = os.path.join(sp, "pebble_studio_origin.py")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            if f.read() == _ORIGIN_PLUGIN:
                print("  [skip] pebble_studio_origin.py (already present)")
                return
    with open(path, "w", encoding="utf-8") as f:
        f.write(_ORIGIN_PLUGIN)
    print("  [apply] pebble_studio_origin.py")


# Patch 23 (the gate). Written into site-packages by write_mongate(); emulator.py
# spawns it as `python -m pebble_studio_mongate` (EMULATOR_MONGATE_PATCHES).
_MONGATE_MODULE = r'''# pebble_studio_mongate.py - Pebble Studio patch 23 (QEMU monitor gate).
# QEMU's monitor runs host commands (migrate "exec:..."), and any web page can POST
# text to a loopback port, each line of it a monitor command. So under Studio
# (PEBBLE_STUDIO_WS_TOKEN set) qemu's monitor connects OUT to this gate, and
# clients connect to the gate, whose port the state file names as qemu's
# 'monitor'. A client's first line must be "studio-token <token>" (see hello());
# it then gets a greeting ending in the "(qemu) " prompt and talks to the monitor
# as before, one client at a time. Prints "ready" once it listens; exits once qemu
# has gone.
#   python -m pebble_studio_mongate <qemu-side port> <client port>
import hmac
import os
import secrets
import socket
import sys
import threading
import time

TOKEN_ENV = "PEBBLE_STUDIO_WS_TOKEN"
GREETING = b"QEMU monitor (Pebble Studio gate)\r\n(qemu) "
PROMPT = b"(qemu) "


def hello(sock):
    """Open a gated monitor connection: send the token line (nothing without a token)."""
    token = os.environ.get(TOKEN_ENV, "")
    if token:
        sock.sendall(b"studio-token " + token.encode() + b"\n")


def _read_line(conn, limit):
    buf = b""
    while b"\n" not in buf:
        if len(buf) > limit:
            return None, b""
        data = conn.recv(4096)
        if not data:
            return None, b""
        buf += data
    line, rest = buf.split(b"\n", 1)
    return line.rstrip(b"\r"), rest


class Gate(object):
    def __init__(self, token, qemu_port, client_port):
        self.want = b"studio-token " + token.encode()
        self.cv = threading.Condition()
        self.qemu = None
        self.ever = False
        self.since = time.time()
        self.sink = None
        self.client = None
        self.session = threading.Lock()
        self.qemu_listener = self._listen(qemu_port)
        self.client_listener = self._listen(client_port)

    @staticmethod
    def _listen(port):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.bind(("127.0.0.1", port))
        s.listen(8)
        return s

    def _accept(self, listener, handler):
        while True:
            conn, _ = listener.accept()
            threading.Thread(target=handler, args=(conn,), daemon=True).start()

    def _take_qemu(self, conn):
        # Only qemu: its banner starts "QEMU " and ends in the prompt. A browser's
        # request starts with its method, so it never passes for qemu.
        try:
            conn.settimeout(5)
            buf = b""
            while PROMPT not in buf and len(buf) < 4096:
                data = conn.recv(4096)
                if not data:
                    raise OSError("closed")
                buf += data
            if not buf.startswith(b"QEMU ") or PROMPT not in buf:
                raise OSError("not qemu")
            conn.settimeout(None)
        except OSError:
            conn.close()
            return
        with self.cv:
            if self.qemu is not None:
                conn.close()
                return
            self.qemu = conn
            self.ever = True
            self.cv.notify_all()
        try:
            while True:
                data = conn.recv(65536)
                if not data:
                    break
                sink = self.sink
                if sink is not None:
                    sink(data)
        except OSError:
            pass
        with self.cv:
            self.qemu = None
            self.since = time.time()
            client = self.client
            self.cv.notify_all()
        if client is not None:
            try:
                client.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        conn.close()

    def _wait_qemu(self, timeout):
        end = time.time() + timeout
        with self.cv:
            while self.qemu is None and time.time() < end:
                self.cv.wait(0.1)
            return self.qemu

    def _sync(self, qemu):
        # Output still owed to the previous client must not reach this one. An
        # unknown command is harmless; its error, then a prompt, marks the end.
        marker = ("studio-sync-" + secrets.token_hex(6)).encode()
        got = bytearray()
        done = threading.Event()

        def collect(data):
            got.extend(data)
            i = got.rfind(marker)
            if i >= 0 and PROMPT in got[i:]:
                done.set()

        self.sink = collect
        try:
            qemu.sendall(marker + b"\n")
            return done.wait(5)
        except OSError:
            return False
        finally:
            self.sink = None

    def _serve_client(self, conn):
        try:
            conn.settimeout(5)
            line, rest = _read_line(conn, 512)
        except OSError:
            conn.close()
            return
        if line is None or not hmac.compare_digest(line, self.want):
            conn.close()
            return
        if not self.session.acquire(timeout=30):
            conn.close()
            return
        try:
            qemu = self._wait_qemu(30)
            if qemu is None or not self._sync(qemu):
                return

            def forward(data):
                try:
                    conn.sendall(data)
                except OSError:
                    pass

            with self.cv:
                self.client = conn
            self.sink = forward
            conn.settimeout(None)
            conn.sendall(GREETING)
            pending = rest
            while True:
                # Whole lines only: a client gone mid-line leaves no half command.
                if b"\n" in pending:
                    lines, pending = pending.rsplit(b"\n", 1)
                    qemu.sendall(lines + b"\n")
                data = conn.recv(65536)
                if not data:
                    break
                pending += data
                if len(pending) > 65536 and b"\n" not in pending:
                    break
        except OSError:
            pass
        finally:
            self.sink = None
            with self.cv:
                self.client = None
            self.session.release()
            conn.close()

    def run(self, first_wait=60, grace=10):
        for listener, handler in ((self.qemu_listener, self._take_qemu),
                                  (self.client_listener, self._serve_client)):
            threading.Thread(target=self._accept, args=(listener, handler), daemon=True).start()
        start = time.time()
        while True:
            time.sleep(0.5)
            with self.cv:
                if self.qemu is not None:
                    continue
                gone = (time.time() - self.since > grace) if self.ever else (time.time() - start > first_wait)
            if gone:
                return


def main(argv):
    token = os.environ.get(TOKEN_ENV, "")
    if not token or len(argv) != 3:
        sys.stderr.write("usage: python -m pebble_studio_mongate <qemu port> <client port> "
                         "(needs %s)\n" % TOKEN_ENV)
        return 2
    gate = Gate(token, int(argv[1]), int(argv[2]))
    # The spawner starts qemu only after this line: on Windows a connect to a port
    # nobody listens on yet costs about a second of retries.
    sys.stdout.write("ready\n")
    sys.stdout.flush()
    gate.run()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
'''


def write_mongate(sp):
    path = os.path.join(sp, "pebble_studio_mongate.py")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            if f.read() == _MONGATE_MODULE:
                print("  [skip] pebble_studio_mongate.py (already present)")
                return
    with open(path, "w", encoding="utf-8") as f:
        f.write(_MONGATE_MODULE)
    print("  [apply] pebble_studio_mongate.py")


# Patches 1+2, 9, 10 and 17b on sdk/emulator.py (see the module docstring). Data,
# like patches 18-21, so main() and the --patch-emulator test mode apply the exact
# same text.
EMULATOR_PATCHES = [
        ("emulator.py shim",
         'logger = logging.getLogger("pebble_tool.sdk.emulator")',
         'logger = logging.getLogger("pebble_tool.sdk.emulator")\n'
         '\n'
         '# --- Native-Windows compat (Pebble Studio win port) ---\n'
         'if sys.platform == "win32":\n'
         '    if not hasattr(signal, "SIGKILL"):\n'
         '        signal.SIGKILL = signal.SIGTERM\n'
         '    def _win_os_kill(pid, sig):\n'
         '        if sig == 0:\n'
         '            return\n'
         '        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"],\n'
         '                       capture_output=True)\n'
         '    os.kill = _win_os_kill\n'
         '# ------------------------------------------------------',
         "_win_os_kill"),
        ("emulator.py _is_pid_running (both)",
         '        try:\n'
         '            os.kill(pid, 0)\n'
         '        except OSError as e:\n'
         '            if e.errno == 3:\n'
         '                return False\n'
         '            else:\n'
         '                raise\n'
         '        return True',
         '        if sys.platform == "win32":\n'
         '            out = subprocess.run(\n'
         '                ["tasklist", "/FI", "PID eq %d" % pid, "/FO", "CSV", "/NH"],\n'
         '                capture_output=True, text=True,\n'
         '            ).stdout\n'
         '            return (\'"%d"\' % pid) in out\n'
         '        try:\n'
         '            os.kill(pid, 0)\n'
         '        except OSError as e:\n'
         '            if e.errno == 3:\n'
         '                return False\n'
         '            else:\n'
         '                raise\n'
         '        return True',
         'tasklist'),
        # Patch 9 — windowless child spawns. Extend the win-compat shim with a
        # _CHILD_POPEN_KW that uses CREATE_NO_WINDOW (+ CREATE_NEW_PROCESS_GROUP)
        # on Windows, else start_new_session=True. Anchored to the end of the
        # shim block inserted by the first patch above (so order matters).
        ("emulator.py child popen flags",
         '    os.kill = _win_os_kill\n'
         '# ------------------------------------------------------',
         '    os.kill = _win_os_kill\n'
         '    # Spawn the emulator children (qemu, pypkjs, websockify) WITHOUT a\n'
         '    # console window. start_new_session is a POSIX no-op here, so without\n'
         '    # this each console-subsystem child pops its own terminal when the\n'
         '    # launching python has no console. CREATE_NO_WINDOW gives the child a\n'
         '    # hidden console (inherited by its children); CREATE_NEW_PROCESS_GROUP\n'
         '    # keeps a stray Ctrl+C aimed at the parent from tearing it down.\n'
         '    _CHILD_POPEN_KW = {\n'
         '        "creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP,\n'
         '    }\n'
         'else:\n'
         '    _CHILD_POPEN_KW = {"start_new_session": True}\n'
         '# ------------------------------------------------------',
         "_CHILD_POPEN_KW"),
        # Patch 9 (cont.) — route every child spawn through _CHILD_POPEN_KW.
        # Anchored on the bare kwarg (no closing paren): since 5.5.1 both pypkjs
        # spawns read `start_new_session=True, env=pypkjs_env(account))`, which the
        # old `start_new_session=True)` anchor missed (qemu + websockify only).
        ("emulator.py start_new_session -> _CHILD_POPEN_KW",
         'start_new_session=True',
         '**_CHILD_POPEN_KW',
         "**_CHILD_POPEN_KW"),
        # Patch 10 — keep qemu's listeners on loopback (no firewall prompt). Use
        # "localhost" (dual-stack 127.0.0.1 + ::1), NOT the "127.0.0.1" literal:
        # pebble-tool connects to these via ('localhost', port), and on Windows
        # localhost resolves to ::1 first; an IPv4-only bind makes that connect
        # fall back after ~2s, so _wait_for_qemu misses the firmware's one-shot
        # boot marker and the boot stalls forever.
        ("emulator.py qemu tcp loopback",
         '"tcp::{},{}".format(',
         '"tcp:localhost:{},{}".format(',
         "tcp:localhost:"),
        # Loopback VNC. NOTE: this qemu-pebble build rejects the IPv4-literal
        # form `-vnc 127.0.0.1:1` ("Failed to find an available port") but
        # accepts `localhost:1`, which binds display 1 (port 5901) on both
        # 127.0.0.1 and [::1] — what websockify (localhost:5901) proxies to.
        ("emulator.py qemu vnc loopback",
         'command.extend(["-vnc", ":1"])',
         'command.extend(["-vnc", "localhost:1"])',
         '"-vnc", "localhost:1"'),
        # Patch 10 (cont.) — websockify listens on loopback only.
        ("emulator.py websockify loopback",
         "'6080',",
         "'127.0.0.1:6080',",
         "'127.0.0.1:6080'"),
        # Patch 22 — websockify checks the Origin with Studio's plugin
        # (pebble_studio_origin.py, written by write_origin_plugin).
        ("emulator.py websockify origin plugin",
         "'127.0.0.1:6080',",
         "'--auth-plugin', 'pebble_studio_origin.StudioOrigin',\n"
         "            '127.0.0.1:6080',",
         "'pebble_studio_origin.StudioOrigin'"),
        # Patch 17 — QEMU snapshot restore. When PEBBLE_QEMU_INCOMING is set (the
        # full "file:C:/..." migration URI), append `-incoming <uri>` to the qemu
        # argv so the guest boots by loading a saved VM migration stream instead of
        # cold-booting. Studio sets this env for a SINGLE restore spawn only; when
        # it is absent the block is inert, so every other path (cold boot, wipe)
        # is unchanged. Appended last (just before env prep) so it is the final
        # argv addition regardless of board.
        ("emulator.py qemu incoming restore",
         '        # Prepare environment with bundled dylibs for macOS\n'
         '        env = os.environ.copy()',
         '        # Pebble Studio (win port) patch 17: restore from a QEMU snapshot when\n'
         '        # PEBBLE_QEMU_INCOMING is set (the full "file:C:/..." migration URI). Studio\n'
         '        # sets it for a single restore spawn only; absent => a normal cold boot, so\n'
         '        # this is inert on every other path (wipe, non-restore launches). Appended\n'
         '        # last so the guest starts paused and loads the migration stream on launch.\n'
         '        _incoming = os.environ.get("PEBBLE_QEMU_INCOMING")\n'
         '        if _incoming:\n'
         '            command.extend(["-incoming", _incoming])\n'
         '\n'
         '        # Prepare environment with bundled dylibs for macOS\n'
         '        env = os.environ.copy()',
         "PEBBLE_QEMU_INCOMING"),
        # Patch 17b — restore-aware boot wait. The normal _wait_for_qemu blocks on
        # the firmware's ONE-SHOT serial boot marker, which a restored guest never
        # re-emits; and a migration stream saved from a paused source (the manager
        # does HMP `stop` before `migrate`) restores PAUSED — qemu preserves the
        # source runstate in the stream's global_state section, so autostart does
        # not apply. Without this patch a restore boot hangs in _wait_for_qemu, the
        # state file is never written, and Studio times out + cold-boots on every
        # launch (restore would NEVER work). When PEBBLE_QEMU_INCOMING is set, wait
        # on the HMP monitor instead: poll `info status` until the incoming
        # migration finishes (runstate leaves "inmigrate"), send `cont` to resume
        # the paused guest, and verify "running". Any failure raises ToolError so
        # the launch fails CLEANLY and Studio's boot retry invalidates the bundle
        # and cold-boots. The cold path (env absent) is byte-identical.
        ("emulator.py restore-aware _wait_for_qemu",
         '    def _wait_for_qemu(self):\n'
         '        logger.info("Waiting for the firmware to boot.")',
         '    def _mon_cmd(self, sock, cmd, deadline):\n'
         '        # Pebble Studio patch 17b: one HMP command -> output up to the prompt.\n'
         '        sock.sendall(cmd + b"\\n")\n'
         '        buf = b""\n'
         '        while time.time() < deadline:\n'
         '            try:\n'
         '                data = sock.recv(4096)\n'
         '            except socket.timeout:\n'
         '                continue\n'
         '            if not data:\n'
         '                raise ToolError("Emulator restore failed (monitor closed).")\n'
         '            buf += data\n'
         '            if b"(qemu)" in buf:\n'
         '                return buf\n'
         '        raise ToolError("Emulator restore timed out (monitor unresponsive).")\n'
         '\n'
         '    def _wait_for_qemu_restore(self):\n'
         '        # Pebble Studio patch 17b: snapshot-restore readiness. A restored\n'
         '        # guest never re-emits the serial boot marker the normal wait blocks\n'
         '        # on, and a paused-source stream restores PAUSED — so wait for the\n'
         '        # incoming migration on the monitor, resume, verify "running".\n'
         '        logger.info("Waiting for snapshot restore.")\n'
         '        deadline = time.time() + 30\n'
         '        sock = None\n'
         '        while time.time() < deadline:\n'
         '            try:\n'
         '                sock = socket.create_connection((\'localhost\', self.qemu_monitor_port), timeout=1)\n'
         '                break\n'
         '            except socket.error:\n'
         '                # Fail fast if qemu already died (a corrupt/stale stream is\n'
         '                # rejected at load and the process exits).\n'
         '                if not self._is_pid_running(self.qemu_pid):\n'
         '                    post_event("qemu_launched", success=False, reason="restore_qemu_died")\n'
         '                    raise ToolError("Emulator restore failed (qemu exited during load).")\n'
         '                time.sleep(0.3)\n'
         '        if sock is None:\n'
         '            post_event("qemu_launched", success=False, reason="restore_no_monitor")\n'
         '            raise ToolError("Emulator restore timed out (no monitor).")\n'
         '        try:\n'
         '            sock.settimeout(2)\n'
         '            buf = b""\n'
         '            while time.time() < deadline and b"(qemu)" not in buf:\n'
         '                try:\n'
         '                    data = sock.recv(4096)\n'
         '                except socket.timeout:\n'
         '                    continue\n'
         '                if not data:\n'
         '                    raise ToolError("Emulator restore failed (monitor closed).")\n'
         '                buf += data\n'
         '            # Wait out the incoming migration: runstate reads "paused\n'
         '            # (inmigrate)" until the stream finishes loading.\n'
         '            status = b""\n'
         '            while time.time() < deadline:\n'
         '                status = self._mon_cmd(sock, b"info status", deadline)\n'
         '                if b"inmigrate" not in status:\n'
         '                    break\n'
         '                time.sleep(0.1)\n'
         '            # Resume the paused guest (no-op when already running).\n'
         '            if b"running" not in status:\n'
         '                self._mon_cmd(sock, b"cont", deadline)\n'
         '                status = self._mon_cmd(sock, b"info status", deadline)\n'
         '            if b"running" not in status:\n'
         '                post_event("qemu_launched", success=False, reason="restore_not_running")\n'
         '                raise ToolError("Emulator restore did not resume the guest.")\n'
         '        finally:\n'
         '            try:\n'
         '                sock.close()\n'
         '            except socket.error:\n'
         '                pass\n'
         '        post_event("qemu_launched", success=True)\n'
         '        logger.info("Firmware restored from snapshot.")\n'
         '\n'
         '    def _wait_for_qemu(self):\n'
         '        if os.environ.get("PEBBLE_QEMU_INCOMING"):\n'
         '            self._wait_for_qemu_restore()\n'
         '            return\n'
         '        logger.info("Waiting for the firmware to boot.")',
         "_wait_for_qemu_restore"),
]


# Patch 21 (see the module docstring). Data, like patches 18-20, so the build and
# the --patch-emulator-timing test mode apply the exact same text. Every anchor is
# unique in emulator.py (patch_file replaces every occurrence), except the pid
# probe, which is meant to change in both transports. The pid entry rewrites the
# earlier "_is_pid_running (both)" patch's output instead of editing that entry,
# so an already-patched tree re-runs cleanly; its comment keeps the word that
# entry's sentinel looks for, so re-running never re-inserts the old probe.
EMULATOR_TIMING_PATCHES = [
    # Adds _studio_check_children before connect(): the post-spawn crash checks
    # below wait 0.05 s, less than a Python child takes to die (bare interpreter
    # ~60 ms, websockify bad-arg ~190 ms, pypkjs ~530 ms), so connect() polls the
    # spawned websockify/pypkjs before every try and raises the same "Couldn't
    # launch <name>:" error, re-running check_output exactly as the post-spawn
    # check does, so the boot log carries the cause.
    ("emulator.py connect first, sleep between retries, child check",
     '    def connect(self):\n'
     '        self._spawn_processes()\n'
     '        for i in range(10):\n'
     '            time.sleep(0.5)\n',
     '    # Pebble Studio patch 21 (connect): the post-spawn crash checks wait only\n'
     '    # 0.05 s, less than a Python child takes to die, so before each connect try a\n'
     '    # spawned websockify/pypkjs that has exited fails the launch with the same\n'
     '    # error and output. connect() tries at once and sleeps only between retries;\n'
     '    # 15 tries keep the window from the pypkjs spawn at about 7 s.\n'
     '    _studio_pypkjs = None\n'
     '    _studio_websockify = None\n'
     '\n'
     '    def _studio_check_children(self):\n'
     '        for name, child in (("pypkjs", self._studio_pypkjs), ("websockify", self._studio_websockify)):\n'
     '            if child is None:\n'
     '                continue\n'
     '            process, command = child\n'
     '            if process.poll() is None:\n'
     '                continue\n'
     '            try:\n'
     "                subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')\n"
     '            except subprocess.CalledProcessError as e:\n'
     "                out = getattr(e, 'stdout', None) or getattr(e, 'output', None)\n"
     '                raise MissingEmulatorError("Couldn\'t launch {}:\\n{}".format(name, _to_text(out).strip()))\n'
     '            raise MissingEmulatorError("Couldn\'t launch {}: it exited during startup.".format(name))\n'
     '\n'
     '    def connect(self):\n'
     '        self._spawn_processes()\n'
     '        for i in range(15):\n'
     '            time.sleep(0.5 if i else 0)\n'
     '            self._studio_check_children()\n',
     "# Pebble Studio patch 21 (connect)"),
    ("emulator.py no Codespaces pause after websockify",
     '                self._spawn_websockify()\n'
     '                # Pause to avoid Connection Refused error in GitHub Codespaces\n'
     '                time.sleep(1)\n',
     '                self._spawn_websockify()\n'
     '                # Pebble Studio patch 21 (codespaces): no fixed pause; Studio waits\n'
     '                # for the VNC and websocket ports itself.\n',
     "# Pebble Studio patch 21 (codespaces)"),
    ("emulator.py qemu crash-check 0.05 s",
     '                                   **_CHILD_POPEN_KW)\n'
     '        time.sleep(0.2)\n'
     '        if process.poll() is not None:\n',
     '                                   **_CHILD_POPEN_KW)\n'
     '        # Pebble Studio patch 21 (qemu crash-check): poll() still catches a child that dies at once.\n'
     '        time.sleep(0.05)\n'
     '        if process.poll() is not None:\n',
     "# Pebble Studio patch 21 (qemu crash-check)"),
    ("emulator.py websockify crash-check 0.05 s",
     '                                   **_CHILD_POPEN_KW)\n'
     '        time.sleep(0.5)\n'
     '        if process.poll() is not None:\n'
     '            try:\n'
     "                subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')\n"
     '            except subprocess.CalledProcessError as e:\n'
     "                out = getattr(e, 'stdout', None) or getattr(e, 'output', None)\n"
     '                raise MissingEmulatorError("Couldn\'t launch websockify:\\n{}".format(_to_text(out).strip()))\n'
     '        self.websockify_pid = process.pid\n',
     '                                   **_CHILD_POPEN_KW)\n'
     '        # Pebble Studio patch 21 (websockify crash-check): poll() catches a child that dies at once;\n'
     '        # connect() keeps polling it (_studio_check_children).\n'
     '        time.sleep(0.05)\n'
     '        if process.poll() is not None:\n'
     '            try:\n'
     "                subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')\n"
     '            except subprocess.CalledProcessError as e:\n'
     "                out = getattr(e, 'stdout', None) or getattr(e, 'output', None)\n"
     '                raise MissingEmulatorError("Couldn\'t launch websockify:\\n{}".format(_to_text(out).strip()))\n'
     '        self.websockify_pid = process.pid\n'
     '        self._studio_websockify = (process, command)\n',
     "# Pebble Studio patch 21 (websockify crash-check)"),
    # Anchored through the method's end: ExternalQemuTransport._spawn_pypkjs has the
    # same spawn lines but goes on to record _spawned_pypkjs, and stays unchanged.
    ("emulator.py pypkjs crash-check 0.05 s",
     '                                   **_CHILD_POPEN_KW, env=pypkjs_env(account))\n'
     '        time.sleep(0.5)\n'
     '        if process.poll() is not None:\n'
     '            try:\n'
     "                subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')\n"
     '            except subprocess.CalledProcessError as e:\n'
     "                out = getattr(e, 'stdout', None) or getattr(e, 'output', None)\n"
     '                raise MissingEmulatorError("Couldn\'t launch pypkjs:\\n{}".format(_to_text(out).strip()))\n'
     '        self.pypkjs_pid = process.pid\n'
     '\n'
     '    def _get_output(self):\n',
     '                                   **_CHILD_POPEN_KW, env=pypkjs_env(account))\n'
     '        # Pebble Studio patch 21 (pypkjs crash-check): poll() catches a child that dies at once;\n'
     '        # connect() keeps polling it (_studio_check_children).\n'
     '        time.sleep(0.05)\n'
     '        if process.poll() is not None:\n'
     '            try:\n'
     "                subprocess.check_output(command, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')\n"
     '            except subprocess.CalledProcessError as e:\n'
     "                out = getattr(e, 'stdout', None) or getattr(e, 'output', None)\n"
     '                raise MissingEmulatorError("Couldn\'t launch pypkjs:\\n{}".format(_to_text(out).strip()))\n'
     '        self.pypkjs_pid = process.pid\n'
     '        self._studio_pypkjs = (process, command)\n'
     '\n'
     '    def _get_output(self):\n',
     "# Pebble Studio patch 21 (pypkjs crash-check)"),
    ("emulator.py _is_pid_running via OpenProcess (both)",
     '        if sys.platform == "win32":\n'
     '            out = subprocess.run(\n'
     '                ["tasklist", "/FI", "PID eq %d" % pid, "/FO", "CSV", "/NH"],\n'
     '                capture_output=True, text=True,\n'
     '            ).stdout\n'
     '            return (\'"%d"\' % pid) in out\n',
     '        if sys.platform == "win32":\n'
     '            # Pebble Studio patch 21 (pid check): one kernel32 query instead of\n'
     '            # spawning tasklist per call. A private WinDLL with typed prototypes:\n'
     '            # HANDLE is pointer-sized, and the shared windll.kernel32 is untouched.\n'
     '            import ctypes\n'
     '            from ctypes import wintypes\n'
     '            k32 = ctypes.WinDLL("kernel32", use_last_error=True)\n'
     '            k32.OpenProcess.restype = wintypes.HANDLE\n'
     '            k32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)\n'
     '            k32.GetExitCodeProcess.restype = wintypes.BOOL\n'
     '            k32.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))\n'
     '            k32.CloseHandle.argtypes = (wintypes.HANDLE,)\n'
     '            # 0x1000 = PROCESS_QUERY_LIMITED_INFORMATION\n'
     '            handle = k32.OpenProcess(0x1000, False, int(pid))\n'
     '            if not handle:\n'
     '                # 5 = ERROR_ACCESS_DENIED: the process exists but is not ours to open.\n'
     '                return ctypes.get_last_error() == 5\n'
     '            try:\n'
     '                code = wintypes.DWORD()\n'
     '                if not k32.GetExitCodeProcess(handle, ctypes.byref(code)):\n'
     '                    return True\n'
     '                return code.value == 259  # STILL_ACTIVE\n'
     '            finally:\n'
     '                k32.CloseHandle(handle)\n',
     "# Pebble Studio patch 21 (pid check)"),
]


# Patch 23 (emulator.py half). Under Studio (PEBBLE_STUDIO_WS_TOKEN set) qemu gets no
# gdb stub (PEBBLE_STUDIO_GDB brings it back) and its monitor dials out to the gate
# (pebble_studio_mongate, spawned here); the state file's 'monitor' is the gate's
# client port. The monitor's own clients send the gate's token line first. Applied
# after EMULATOR_PATCHES and EMULATOR_TIMING_PATCHES, whose text it anchors on.
EMULATOR_MONGATE_PATCHES = [
    ("emulator.py monitor gate starts before qemu's version check (patch 23)",
     '''    def _spawn_qemu(self):
        qemu_bin = os.environ.get('PEBBLE_QEMU_PATH', 'qemu-pebble')
''',
     '''    def _spawn_qemu(self):
        # Pebble Studio patch 23: the monitor gate starts now, alongside the qemu
        # version check below; _studio_monitor_spec waits for it.
        self._studio_start_gate()
        qemu_bin = os.environ.get('PEBBLE_QEMU_PATH', 'qemu-pebble')
''',
     "        self._studio_start_gate()\n"),
    ("emulator.py qemu monitor behind the gate, gdb stub off (patch 23)",
     '''            "-gdb", "tcp:localhost:{},{}".format(self.qemu_gdb_port, tcp_opts),
            "-monitor", "tcp:localhost:{},{}".format(self.qemu_monitor_port, tcp_opts),
''',
     '''            # Pebble Studio patch 23: under Studio no gdb stub (its "monitor" packets
            # run monitor commands) and the monitor sits behind the gate.
            *self._studio_gdb_args(tcp_opts),
            "-monitor", self._studio_monitor_spec(tcp_opts, qemu_major),
''',
     "*self._studio_gdb_args(tcp_opts),"),
    ("emulator.py monitor gate spawn + token line (patch 23)",
     '''    def _mon_cmd(self, sock, cmd, deadline):
''',
     '''    def _studio_gdb_args(self, tcp_opts):
        # Pebble Studio patch 23: no gdb stub under Studio unless PEBBLE_STUDIO_GDB is set.
        if os.environ.get('PEBBLE_STUDIO_WS_TOKEN') and not os.environ.get('PEBBLE_STUDIO_GDB'):
            return []
        return ["-gdb", "tcp:localhost:{},{}".format(self.qemu_gdb_port, tcp_opts)]

    def _studio_start_gate(self):
        # Pebble Studio patch 23: spawn the monitor gate (Studio only); see below.
        self._studio_gate_pending = None
        if not os.environ.get('PEBBLE_STUDIO_WS_TOKEN'):
            return None
        qemu_side = self._choose_port()
        command = [sys.executable, "-m", "pebble_studio_mongate", str(qemu_side), str(self.qemu_monitor_port)]
        logger.info("monitor gate command: %s", subprocess.list2cmdline(command))
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=self._get_output(),
                                   **_CHILD_POPEN_KW)
        self._studio_gate_pending = (process, command, qemu_side)
        return self._studio_gate_pending

    def _studio_monitor_spec(self, tcp_opts, qemu_major):
        # Pebble Studio patch 23: any web page can POST lines to a loopback port, and
        # every line reaching the monitor is a command (migrate "exec:..." runs one on
        # the host). Under Studio qemu's monitor dials out to the gate instead, which
        # takes clients on self.qemu_monitor_port only after Studio's token line.
        if not os.environ.get('PEBBLE_STUDIO_WS_TOKEN'):
            return "tcp:localhost:{},{}".format(self.qemu_monitor_port, tcp_opts)
        pending = getattr(self, '_studio_gate_pending', None) or self._studio_start_gate()
        self._studio_gate_pending = None
        process, command, qemu_side = pending
        # Start qemu only once the gate listens (about 65 ms): on Windows a connect to a
        # port nobody listens on yet costs qemu and the restore about a second.
        ready = process.stdout.readline()
        process.stdout.close()
        if not ready.startswith(b"ready"):
            raise MissingEmulatorError("Couldn't launch the QEMU monitor gate.")
        self._studio_gate = (process, command)
        # Client mode, re-dialling should the connection ever drop.
        reconnect = "reconnect-ms=100" if (qemu_major or 0) >= 10 else "reconnect=1"
        return "tcp:127.0.0.1:{},{}".format(qemu_side, reconnect)

    @staticmethod
    def _studio_mon_hello(sock):
        # Pebble Studio patch 23: a gated monitor wants the token line first.
        if os.environ.get('PEBBLE_STUDIO_WS_TOKEN'):
            import pebble_studio_mongate
            pebble_studio_mongate.hello(sock)

    def _mon_cmd(self, sock, cmd, deadline):
''',
     "def _studio_monitor_spec("),
    ("emulator.py snapshot restore opens the gated monitor (patch 23)",
     '''                sock = socket.create_connection(('localhost', self.qemu_monitor_port), timeout=1)
                break
''',
     '''                # Pebble Studio patch 23: 127.0.0.1, where the gate listens. "localhost"
                # tries ::1 first, and Windows spends about a second on that refusal.
                sock = socket.create_connection(('127.0.0.1', self.qemu_monitor_port), timeout=1)
                self._studio_mon_hello(sock)  # Pebble Studio patch 23
                break
''',
     "self._studio_mon_hello(sock)  # Pebble Studio patch 23"),
    ("emulator.py snapshot restore notices qemu dying behind the gate (patch 23)",
     '''            while time.time() < deadline and b"(qemu)" not in buf:
                try:
                    data = sock.recv(4096)
                except socket.timeout:
                    continue
''',
     '''            while time.time() < deadline and b"(qemu)" not in buf:
                try:
                    data = sock.recv(4096)
                except socket.timeout:
                    # Pebble Studio patch 23: the gate accepts before qemu is up, so a
                    # qemu that dies loading the stream is noticed here instead.
                    if not self._is_pid_running(self.qemu_pid):
                        post_event("qemu_launched", success=False, reason="restore_qemu_died")
                        raise ToolError("Emulator restore failed (qemu exited during load).")
                    continue
''',
     "the gate accepts before qemu is up"),
]

# Patch 23 (screenshot.py half): pebble-tool's GIF capture talks to the monitor too.
SCREENSHOT_PATCHES = [
    ("screenshot.py monitor commands open the gated monitor (patch 23)",
     '''        with socket.create_connection(("127.0.0.1", int(monitor_port)), timeout=timeout) as sock:
            sock.settimeout(timeout)
''',
     '''        with socket.create_connection(("127.0.0.1", int(monitor_port)), timeout=timeout) as sock:
            sock.settimeout(timeout)
            # Pebble Studio patch 23: a gated monitor wants the token line first.
            if os.environ.get('PEBBLE_STUDIO_WS_TOKEN'):
                import pebble_studio_mongate
                pebble_studio_mongate.hello(sock)
''',
     "Pebble Studio patch 23: a gated monitor"),
]


def self_test(mode, d):
    """--self-test-* modes: drive patch_file on <d>/a.py (contains `x = 1`)."""
    path = os.path.join(d, "a.py")
    if mode == "--self-test-missing-anchor":
        patch_file(path, [("self-test missing anchor", "y = 2", "y = 3", "y = 3")])
    else:
        patch_file(path, [("self-test present anchor", "x = 1", "x = 1  # self-test patched",
                           "self-test patched")])


def main(sp):
    emulator = os.path.join(sp, "pebble_tool", "sdk", "emulator.py")
    manager  = os.path.join(sp, "pebble_tool", "sdk", "manager.py")
    sdkinit  = os.path.join(sp, "pebble_tool", "sdk", "__init__.py")
    wsock    = os.path.join(sp, "pypkjs", "runner", "websocket.py")
    runtime  = os.path.join(sp, "pypkjs", "javascript", "runtime.py")
    geoloc   = os.path.join(sp, "pypkjs", "javascript", "navigator", "geolocation.py")
    browser  = os.path.join(sp, "pebble_tool", "util", "browser.py")

    pmanager = os.path.join(sp, "pypkjs", "runner", "pebble_manager.py")
    builtin  = os.path.join(sp, "pypkjs", "plugins", "builtin.py")
    print(f"pebble_manager.py:")
    patch_file(pmanager, PEBBLE_MANAGER_PATCHES)

    print(f"plugins/builtin.py:")
    patch_file(builtin, BUILTIN_PATCHES)

    print(f"emulator.py:")
    patch_file(emulator, EMULATOR_PATCHES)
    # Patch 21 — emu-control timing (EMULATOR_TIMING_PATCHES). Its anchors are text
    # the patches above produce (_CHILD_POPEN_KW, the tasklist probe), so it must
    # run after them.
    patch_file(emulator, EMULATOR_TIMING_PATCHES)
    # Patch 23 — the monitor gate. Anchors on text patches 1+2/9/17b/21 produce.
    patch_file(emulator, EMULATOR_MONGATE_PATCHES)

    print(f"manager.py:")
    patch_file(manager, [
        ("manager.py set_current_sdk junction",
         '        try:\n'
         '            os.unlink(self._current_path)\n'
         '        except (OSError, TypeError):\n'
         '            pass\n'
         '        os.symlink(path, self._current_path)',
         '        link = self._current_path\n'
         '        if sys.platform == "win32":\n'
         '            try:\n'
         '                if os.path.isdir(link):\n'
         '                    os.rmdir(link)\n'
         '                elif os.path.lexists(link):\n'
         '                    os.unlink(link)\n'
         '            except OSError:\n'
         '                pass\n'
         '            import _winapi\n'
         '            _winapi.CreateJunction(path, link)\n'
         '            return\n'
         '        try:\n'
         '            os.unlink(link)\n'
         '        except (OSError, TypeError):\n'
         '            pass\n'
         '        os.symlink(path, link)',
         "_winapi.CreateJunction"),
    ])

    print(f"sdk/__init__.py:")
    patch_file(sdkinit, [
        ("sdk/__init__.py import sys",
         "__author__ = 'katharine'\n\nimport os\n",
         "__author__ = 'katharine'\n\nimport os\nimport sys\n",
         "import sys"),
        ("sdk/__init__.py add_tools_to_path",
         '        os.environ[\'PATH\'] = "{}:{}".format(os.path.join(get_persist_dir(), "SDKs", sdk_version(), "toolchain", "arm-none-eabi", "bin"), os.environ[\'PATH\'])\n'
         '\n'
         '        # Create symlink from /tmp/pebble-sdk to persist directory\n'
         '        tmp_link = "/var/tmp/pebble-sdk"\n'
         '        target = get_persist_dir()\n'
         '        if not (os.path.islink(tmp_link) and os.readlink(tmp_link) == target):\n'
         '            if os.path.lexists(tmp_link):\n'
         '                os.unlink(tmp_link)\n'
         '            os.symlink(target, tmp_link)\n'
         '\n'
         '        os.environ[\'PATH\'] = "{}:{}".format(os.path.join(tmp_link, "SDKs", sdk_version(), "toolchain", "moddable-tools"), os.environ[\'PATH\'])\n'
         '        os.environ[\'MODDABLE\'] = os.path.join(tmp_link, "SDKs", sdk_version(), "toolchain", "moddable")\n'
         '        extra_path = os.environ.get(\'PEBBLE_EXTRA_PATH\')\n'
         '        if extra_path:\n'
         '            os.environ[\'PATH\'] = "{}:{}".format(extra_path, os.environ[\'PATH\'])',
         '        sep = os.pathsep\n'
         '        os.environ[\'PATH\'] = "{}{}{}".format(os.path.join(get_persist_dir(), "SDKs", sdk_version(), "toolchain", "arm-none-eabi", "bin"), sep, os.environ[\'PATH\'])\n'
         '\n'
         '        if sys.platform == "win32":\n'
         '            base = get_persist_dir()\n'
         '        else:\n'
         '            tmp_link = "/var/tmp/pebble-sdk"\n'
         '            target = get_persist_dir()\n'
         '            if not (os.path.islink(tmp_link) and os.readlink(tmp_link) == target):\n'
         '                if os.path.lexists(tmp_link):\n'
         '                    os.unlink(tmp_link)\n'
         '                os.symlink(target, tmp_link)\n'
         '            base = tmp_link\n'
         '\n'
         '        os.environ[\'PATH\'] = "{}{}{}".format(os.path.join(base, "SDKs", sdk_version(), "toolchain", "moddable-tools"), sep, os.environ[\'PATH\'])\n'
         '        os.environ[\'MODDABLE\'] = os.path.join(base, "SDKs", sdk_version(), "toolchain", "moddable")\n'
         '        extra_path = os.environ.get(\'PEBBLE_EXTRA_PATH\')\n'
         '        if extra_path:\n'
         '            os.environ[\'PATH\'] = "{}{}{}".format(extra_path, sep, os.environ[\'PATH\'])',
         "sep = os.pathsep"),
    ])

    print(f"pypkjs/runner/websocket.py:")
    # (`import os` — the old patch 7 helper — is upstream since pypkjs 3.0.)
    patch_file(wsock, [
        # Patch 7 — Windows can't re-open a NamedTemporaryFile by name while it is
        # still open, so install broke. Close it first and unlink it ourselves.
        # Re-anchored on pypkjs 3.1.0 (plugin-only pbws + AppInstallError).
        ("websocket.py NamedTemporaryFile",
         '        def go_do_install():\n'
         '            with tempfile.NamedTemporaryFile() as f:\n'
         '                f.write(message)\n'
         '                f.flush()\n'
         '                try:\n'
         '                    uuid = self.load_pbws([f.name], cache=True)[0]\n'
         '                    if not self.is_plugin_only(self.pbws[uuid]):\n'
         '                        AppInstaller(self.pebble.pebble, f.name,\n'
         '                                     blobdb_client=self.microphone.permissions.blobdb_for_install(\n'
         '                                         self.pebble.blobdb)).install()\n'
         '                except Exception as e:\n'
         '                    # The install status has no room for a reason: log it where pebble-tool shows logs.\n'
         '                    self.log_output("App install failed: %s" % (e or type(e).__name__))\n'
         '                    try:\n'
         '                        ws.send(bytearray([0x05, 0x00, 0x00, 0x00, 0x01]))\n'
         '                    except WebSocketError:\n'
         '                        pass\n'
         '                    if not isinstance(e, AppInstallError):\n'
         '                        raise\n'
         '                else:\n'
         '                    try:\n'
         '                        ws.send(bytearray([0x05, 0x00, 0x00, 0x00, 0x00]))\n'
         '                    except WebSocketError:\n'
         '                        pass',
         '        def go_do_install():\n'
         '            # Pebble Studio patch 7: close before re-open (Windows), unlink ourselves.\n'
         '            f = tempfile.NamedTemporaryFile(delete=False)\n'
         '            try:\n'
         '                f.write(message)\n'
         '                f.flush()\n'
         '                f.close()\n'
         '                try:\n'
         '                    uuid = self.load_pbws([f.name], cache=True)[0]\n'
         '                    if not self.is_plugin_only(self.pbws[uuid]):\n'
         '                        AppInstaller(self.pebble.pebble, f.name,\n'
         '                                     blobdb_client=self.microphone.permissions.blobdb_for_install(\n'
         '                                         self.pebble.blobdb)).install()\n'
         '                except Exception as e:\n'
         '                    # The install status has no room for a reason: log it where pebble-tool shows logs.\n'
         '                    self.log_output("App install failed: %s" % (e or type(e).__name__))\n'
         '                    try:\n'
         '                        ws.send(bytearray([0x05, 0x00, 0x00, 0x00, 0x01]))\n'
         '                    except WebSocketError:\n'
         '                        pass\n'
         '                    if not isinstance(e, AppInstallError):\n'
         '                        raise\n'
         '                else:\n'
         '                    try:\n'
         '                        ws.send(bytearray([0x05, 0x00, 0x00, 0x00, 0x00]))\n'
         '                    except WebSocketError:\n'
         '                        pass\n'
         '            finally:\n'
         '                try:\n'
         '                    os.unlink(f.name)\n'
         '                except OSError:\n'
         '                    pass',
         "delete=False"),
        # Patch 11 — bind the pypkjs phone websocket to loopback only. The app
        # connects via ws://localhost; a 0.0.0.0 bind makes Windows Defender
        # prompt to allow python.exe on the network.
        ("websocket.py WSGIServer loopback",
         'pywsgi.WSGIServer(("", self.port)',
         'pywsgi.WSGIServer(("127.0.0.1", self.port)',
         '("127.0.0.1", self.port)'),
        # Patch 15 (a) — make gevent.lock importable for the per-socket send lock.
        ("websocket.py import gevent.lock",
         "import gevent\nfrom gevent import pywsgi",
         "import gevent\nimport gevent.lock\nfrom gevent import pywsgi",
         "import gevent.lock"),
        # Patch 15 (b) — THE Clay re-open root cause. broadcast() does ws.send()
        # from whichever greenlet calls it; it is called BOTH from the JS runtime
        # (open_config_page broadcasting a large ~98KB Clay config URL, which
        # blocks/yields mid-send) AND from the pebble in/outbound handlers
        # broadcasting the watchface's constant traffic. Two concurrent ws.send()
        # on one socket raise gevent's uncaught "This socket is already used by
        # another greenlet" AssertionError -> the config-URL broadcast aborts so
        # Studio never receives the URL ("No config page"), and pre-patch-14 it
        # also killed the JS runtime. A per-socket send lock serializes sends so
        # the big config send and watch-traffic sends take turns.
        ("websocket.py per-socket send lock",
         "    def __init__(self, ws):\n"
         "        self.ws = ws\n"
         "        self.authed = False\n"
         "\n"
         "    def send(self, message):\n"
         "        self.ws.send(message)\n",
         "    def __init__(self, ws):\n"
         "        self.ws = ws\n"
         "        self.authed = False\n"
         "        self._send_lock = gevent.lock.Semaphore()\n"
         "\n"
         "    def send(self, message):\n"
         "        # Pebble Studio patch 15: serialize sends per socket so the JS\n"
         "        # runtime's large Clay config-URL broadcast and the watch-traffic\n"
         "        # broadcasts can't collide on one socket (gevent 'already used by\n"
         "        # another greenlet'), which otherwise aborts the broadcast and\n"
         "        # drops the Clay URL => 'No config page' on rapid re-opens.\n"
         "        with self._send_lock:\n"
         "            self.ws.send(message)\n",
         "_send_lock"),
        # Patch 15 (c) — defense in depth: one socket's send error must never
        # abort the whole broadcast loop (so the other clients, incl. Studio's
        # Clay socket, still get the frame) nor propagate to the caller.
        ("websocket.py broadcast resilient",
         "                try:\n"
         "                    ws.send(message)\n"
         "                except (WebSocketError, ssl.SSLError):\n"
         "                    to_remove.append(i)\n",
         "                try:\n"
         "                    ws.send(message)\n"
         "                except (WebSocketError, ssl.SSLError):\n"
         "                    to_remove.append(i)\n"
         "                except Exception:\n"
         "                    # Pebble Studio patch 15: never let one socket's send\n"
         "                    # error abort the broadcast to the others or bubble up.\n"
         "                    to_remove.append(i)\n",
         "never let one socket's send"),
        # Patch 16 — bound each broadcast send with a timeout (defense in depth on
        # top of the input helper now draining its socket — see winHelpers.ts). A
        # client that cannot absorb a frame within 1.5s is not draining; its full
        # socket buffer would otherwise block ws.send FOREVER, freezing pypkjs's
        # single JS-runtime greenlet so showConfiguration stops firing => Clay
        # "No config page" after a few opens. Drop the stuck client instead.
        ("websocket.py broadcast send timeout",
         "                try:\n"
         "                    ws.send(message)\n"
         "                except (WebSocketError, ssl.SSLError):\n"
         "                    to_remove.append(i)\n"
         "                except Exception:\n"
         "                    # Pebble Studio patch 15: never let one socket's send\n"
         "                    # error abort the broadcast to the others or bubble up.\n"
         "                    to_remove.append(i)\n",
         "                try:\n"
         "                    with gevent.Timeout(1.5):\n"
         "                        ws.send(message)\n"
         "                except gevent.Timeout:\n"
         "                    # Patch 16: client can't absorb this frame in 1.5s =>\n"
         "                    # not draining; a blocked send freezes the JS runtime\n"
         "                    # greenlet and wedges Clay. Drop the stuck client.\n"
         "                    try:\n"
         "                        ws.close()\n"
         "                    except Exception:\n"
         "                        pass\n"
         "                    to_remove.append(i)\n"
         "                except (WebSocketError, ssl.SSLError):\n"
         "                    to_remove.append(i)\n"
         "                except Exception:\n"
         "                    # Pebble Studio patch 15: never let one socket's send\n"
         "                    # error abort the broadcast to the others or bubble up.\n"
         "                    to_remove.append(i)\n",
         "with gevent.Timeout(1.5)"),
    ])
    # Patch 20 — per-socket real-phone passthrough (WEBSOCKET_PATCHES).
    patch_file(wsock, WEBSOCKET_PATCHES)
    print(f"pypkjs/runner/config_pages.py:")
    patch_file(os.path.join(sp, "pypkjs", "runner", "config_pages.py"), CONFIG_PAGES_PATCHES)  # patch 22

    print(f"pypkjs/javascript/runtime.py:")
    # Patch 14 (JS event-loop resilience) is DROPPED: pypkjs 3 (quickjs-ng)
    # event_loop() catches any Exception per queued callback, logs it
    # ("pypkjs internal error, please report it") and keeps servicing the queue,
    # so a non-JS error can no longer kill the runtime and wedge Clay. Assert the
    # upstream handler is still there, so a future bump that loses it fails here.
    require_upstream(runtime, "runtime.py event_loop resilience (upstream, was patch 14)",
        '                except gevent.GreenletExit:\n'
        '                    raise\n'
        '                except Exception as e:\n'
        "                    # pypkjs' own failure: say so where the developer looks, and keep the app running.\n")

    print(f"pypkjs/javascript/navigator/geolocation.py:")
    # The geolocation float-timestamp fix is DROPPED: STPyV8 overflowed a 32-bit C
    # long on the epoch-ms int. pypkjs 3 hands the Position over as a dict that
    # call_js converts through JSON (qjs.JSContext.to_js), so the int is a JS
    # number. Assert both halves of that path.
    require_upstream(geoloc, "geolocation.py Position is a dict (upstream, was float fix)",
        "    def _position(latitude, longitude, accuracy):\n"
        "        return {\n")
    require_upstream(runtime, "runtime.py call_js converts dicts via to_js (upstream, was float fix)",
        "args = [self.context.to_js(a) if isinstance(a, (dict, list)) else a for a in args]")

    print("util/browser.py:")
    # Patch 12 — emu-control starts a sensor-page HTTP server (and the app-config
    # command an HTTPServer) bound to ('', port) = all interfaces, which is the
    # remaining Windows Defender prompt for python.exe. Bind both to loopback;
    # Pebble Studio reaches them via localhost and does not use the phone/QR LAN path.
    patch_file(browser, [
        ("browser.py sensor-page loopback",
         "BaseHTTPServer.HTTPServer(('', self.port), SensorPageHandler)",
         "BaseHTTPServer.HTTPServer(('127.0.0.1', self.port), SensorPageHandler)",
         "('127.0.0.1', self.port), SensorPageHandler"),
        ("browser.py app-config loopback",
         "BaseHTTPServer.HTTPServer(('', port), AppConfigHandler)",
         "BaseHTTPServer.HTTPServer(('127.0.0.1', port), AppConfigHandler)",
         "('127.0.0.1', port), AppConfigHandler"),
    ])
    print("sitecustomize.py (fake-time shim):")
    write_sitecustomize(sp)
    print("pebble_studio_origin.py (websockify origin check, patch 22):")
    write_origin_plugin(sp)
    print("pebble_studio_mongate.py (QEMU monitor gate, patch 23):")
    write_mongate(sp)
    print("screenshot.py (gated monitor, patch 23):")
    patch_file(os.path.join(sp, "pebble_tool", "commands", "screenshot.py"), SCREENSHOT_PATCHES)
    print("websocket clients send no Origin (patch 22):")
    patch_file(os.path.join(sp, "libpebble2", "communication", "transports", "websocket", "__init__.py"),
               ORIGIN_CLIENT_PATCHES["libpebble2"])
    patch_file(os.path.join(sp, "pebble_tool", "util", "phonesim.py"), ORIGIN_CLIENT_PATCHES["phonesim"])

    print("All patches applied/verified.")


# Patch 13 — native-Windows fake-time shim for pebble-tool. The WSL track fakes
# the clock for the whole process tree via LD_PRELOAD; on native Windows only qemu
# reads PEBBLE_FAKETIME_FILE, so pebble-tool's post_connect would push the host's
# REAL time via SetUTC and fight qemu's custom clock (modern fw: time-change
# animation loops + reverts). This sitecustomize makes pebble-tool's clock track
# the SAME fake time, so post_connect/emucontrol/screenshot push the custom time.
# See docs + memory custom-time-revert-postconnect-clobber.
_SITECUSTOMIZE = '''\
# sitecustomize.py — Pebble Studio native-Windows fake-time shim for pebble-tool.
# Windows analog of vendor/timeshim/timeshim.c. When PEBBLE_FAKETIME_FILE is set,
# monkeypatch time.time/localtime/gmtime to track the fake clock qemu serves so
# pebble-tool's SetUTC pushes the CUSTOM time, not the host's real time.
#   control file (one line):  <target_unix_seconds|-> <rate>
#   fake = anchor_fake + (real_now - anchor_real) * rate
import os
import time as _time

_ctl = os.environ.get("PEBBLE_FAKETIME_FILE")
if _ctl:
    _real_time = _time.time
    _real_monotonic = _time.monotonic
    _real_localtime = _time.localtime
    _real_gmtime = _time.gmtime
    _st = {"anchor_real": _real_time(), "anchor_fake": _real_time(),
           "rate": 1.0, "mtime": None, "last_check": 0.0}

    def _refresh():
        mono = _real_monotonic()
        if mono - _st["last_check"] < 0.2:
            return
        _st["last_check"] = mono
        try:
            mtime = os.stat(_ctl).st_mtime
        except OSError:
            return
        if mtime == _st["mtime"]:
            return
        _st["mtime"] = mtime
        try:
            with open(_ctl, "r") as f:
                parts = f.read().split()
        except OSError:
            return
        if len(parts) < 2:
            return
        tgt, rate_s = parts[0], parts[1]
        real = _real_time()
        _st["anchor_real"] = real
        _st["anchor_fake"] = real if tgt == "-" else float(tgt)
        try:
            _st["rate"] = float(rate_s)
        except ValueError:
            _st["rate"] = 1.0

    def _fake_time():
        _refresh()
        return _st["anchor_fake"] + (_real_time() - _st["anchor_real"]) * _st["rate"]

    def _fake_localtime(secs=None):
        return _real_localtime(_fake_time() if secs is None else secs)

    def _fake_gmtime(secs=None):
        return _real_gmtime(_fake_time() if secs is None else secs)

    _time.time = _fake_time
    _time.localtime = _fake_localtime
    _time.gmtime = _fake_gmtime


# --- Pebble Studio simulated location & weather ---------------------------------
# Independent of the fake-clock block above. When PEBBLE_SIM_ENV_FILE is set, install
# the requests/pygeoip patches so weather watchfaces resolve a fixed location and get
# synthetic weather offline. Failure here must never break the interpreter.
_sim_file = os.environ.get("PEBBLE_SIM_ENV_FILE")
if _sim_file:
    try:
        import pebble_studio_sim
        # Deferred: must NOT import requests/ssl here (before pypkjs's gevent
        # monkey-patch) or every real HTTPS XHR fails with RecursionError.
        pebble_studio_sim.install_deferred(_sim_file)
    except Exception as _sim_err:  # pragma: no cover - defensive
        import sys as _sys
        _sys.stderr.write("pebble_studio_sim install failed: %r\\n" % (_sim_err,))
'''


def write_sitecustomize(sp):
    path = os.path.join(sp, "sitecustomize.py")
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            if "PEBBLE_FAKETIME_FILE" in f.read():
                print("  [skip] sitecustomize.py (already present)")
                return
    with open(path, "w", encoding="utf-8") as f:
        f.write(_SITECUSTOMIZE)
    print("  [apply] sitecustomize.py")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("--self-test-missing-anchor", "--self-test-present-anchor"):
        self_test(sys.argv[1], sys.argv[2])
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-pebble-manager":
        patch_file(sys.argv[2], PEBBLE_MANAGER_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-builtin":
        patch_file(sys.argv[2], BUILTIN_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) == 4 and sys.argv[1] == "--patch-origin-client":
        patch_file(sys.argv[3], ORIGIN_CLIENT_PATCHES[sys.argv[2]])
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--write-mongate":
        write_mongate(sys.argv[2])
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-screenshot":
        patch_file(sys.argv[2], SCREENSHOT_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--write-origin-plugin":
        write_origin_plugin(sys.argv[2])
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-config-pages":
        patch_file(sys.argv[2], CONFIG_PAGES_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-websocket":
        patch_file(sys.argv[2], WEBSOCKET_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-emulator":
        # Exactly main()'s emulator.py sequence: patches 1+2/9/10/17b, then 21.
        patch_file(sys.argv[2], EMULATOR_PATCHES)
        patch_file(sys.argv[2], EMULATOR_TIMING_PATCHES)
        patch_file(sys.argv[2], EMULATOR_MONGATE_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) == 3 and sys.argv[1] == "--patch-emulator-timing":
        patch_file(sys.argv[2], EMULATOR_TIMING_PATCHES)
        raise SystemExit(0)
    if len(sys.argv) != 2:
        raise SystemExit("usage: apply-pebble-tool-patches.py <site-packages-dir>")
    main(sys.argv[1])
