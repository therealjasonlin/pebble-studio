// Integration test for the bundled python's sitecustomize -> pebble_studio_sim
// hook (vendor/pebble-py). Runs the REAL bundled interpreter, so it is skipped
// when the (gitignored) vendor bundle isn't staged.
//
// Regression: sitecustomize used to `import requests` at interpreter startup
// (via pebble_studio_sim.install) whenever PEBBLE_SIM_ENV_FILE was set — which
// the app ALWAYS sets. That imported ssl before pypkjs's gevent
// monkey.patch_all(), so every real HTTPS XHR from PebbleKit JS died with
// RecursionError inside urllib3's create_urllib3_context (gevent#1016). Only the
// intercepted hosts (OpenWeatherMap/WeatherAPI/ipify) "worked"; Open-Meteo,
// MET Norway, etc. silently never answered — and with simulation disabled even
// geolocation hung.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VENDOR_PY, findPython, skipNote } from "../helpers/python.js";

// These check the bundle itself (its sitecustomize, pypkjs and deps): only the bundled exe will do.
const PY = findPython() ?? "";
const noVendor = skipNote(PY !== VENDOR_PY, `${PY || "no Python"} is not the bundled PebbleStudioEmu.exe: vendor bundle tests skipped`);

function runPy(code: string, simEnv: object | null): { out: string; status: number | null } {
  const dir = mkdtempSync(join(tmpdir(), "pss-sim-"));
  const script = join(dir, "probe.py");
  writeFileSync(script, code, "utf-8");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PEBBLE_FAKETIME_FILE;
  if (simEnv) {
    const f = join(dir, "simenv.json");
    writeFileSync(f, JSON.stringify(simEnv), "utf-8");
    env.PEBBLE_SIM_ENV_FILE = f;
  } else {
    delete env.PEBBLE_SIM_ENV_FILE;
  }
  const r = spawnSync(PY, [script], { env, encoding: "utf-8", timeout: 60_000, cwd: dir });
  return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status };
}

describe.skipIf(noVendor)("bundled python: simulated weather hook", () => {
  const ENABLED = {
    enabled: true,
    location: { lat: 10, lon: 20, name: "X" },
    weather: { condition: "rain", tempC: 10, isDay: true },
    units: "F",
  };

  it("does not import requests/ssl at interpreter startup", () => {
    const r = runPy(
      "import sys\nprint('requests' in sys.modules, 'ssl' in sys.modules)\n",
      ENABLED,
    );
    expect(r.out).toContain("False False");
  });

  for (const [label, cfg] of [
    ["enabled", ENABLED],
    ["disabled", { enabled: false }],
  ] as const) {
    it(`real HTTPS still works after pypkjs's gevent patch (sim ${label})`, () => {
      // Exactly pypkjs's import order: pypkjs/__init__ monkey-patches first,
      // then the XHR module pulls in requests. Building the TLS context is what
      // recursed; it needs no network.
      const r = runPy(
        [
          "import pypkjs.javascript.xhr",
          "from urllib3.util.ssl_ import create_urllib3_context",
          "create_urllib3_context()",
          "print('CTX_OK')",
        ].join("\n"),
        cfg,
      );
      expect(r.out).not.toContain("RecursionError");
      expect(r.out).toContain("CTX_OK");
    });
  }

  it("still intercepts OpenWeatherMap + patches geolocation once requests loads", () => {
    const r = runPy(
      [
        "import pypkjs.javascript.xhr",
        "import requests, json, pygeoip",
        "print('PATCHED', getattr(requests.sessions.Session.send, '_pebble_sim', False))",
        "s = requests.Session()",
        "resp = s.send(s.prepare_request(requests.Request('GET', 'https://api.openweathermap.org/data/2.5/weather?lat=1&lon=2')))",
        "print('OWM_ID', resp.json()['weather'][0]['id'])",
        "rec = pygeoip.GeoIP.record_by_addr(None, '8.8.8.8')",
        "print('GEO', rec['latitude'], rec['longitude'])",
      ].join("\n"),
      ENABLED,
    );
    expect(r.out).toContain("PATCHED True");
    expect(r.out).toContain("OWM_ID 501");
    expect(r.out).toContain("GEO 10 20");
  });

  it("gives python-requests a non-generic User-Agent (MET Norway 403s the default)", () => {
    const r = runPy(
      [
        "import pypkjs.javascript.xhr",
        "import requests",
        "seen = {}",
        "import pebble_studio_sim as m",
        "orig = m._ORIG_SEND",
        "def fake(self, req, **kw):",
        "    seen['ua'] = req.headers.get('User-Agent')",
        "    raise requests.exceptions.ConnectionError('stop')",
        "m._ORIG_SEND = fake",
        "s = requests.Session()",
        "try:",
        "    s.send(s.prepare_request(requests.Request('GET', 'https://api.met.no/x')))",
        "except requests.exceptions.ConnectionError:",
        "    pass",
        "print('UA', seen.get('ua'))",
        "s2 = requests.Session()",
        "try:",
        "    s2.send(s2.prepare_request(requests.Request('GET', 'https://api.met.no/x', headers={'User-Agent': 'MyFace/1.0'})))",
        "except requests.exceptions.ConnectionError:",
        "    pass",
        "print('UA2', seen.get('ua'))",
      ].join("\n"),
      { enabled: false },
    );
    expect(r.out).toMatch(/UA PebbleStudio\//);
    expect(r.out).toContain("UA2 MyFace/1.0");
  });

  describe("OpenWeatherMap endpoint shapes", () => {
    const probe = (path: string, expr: string) =>
      runPy(
        [
          "import pypkjs.javascript.xhr",
          "import requests, json",
          "import pebble_studio_sim as m",
          "def fake(self, req, **kw):",
          "    raise requests.exceptions.ConnectionError('REAL_NETWORK')",
          "m._ORIG_SEND = fake",
          "s = requests.Session()",
          "try:",
          `    j = s.send(s.prepare_request(requests.Request('GET', 'https://api.openweathermap.org${path}'))).json()`,
          `    print('R', ${expr})`,
          "except requests.exceptions.ConnectionError as e:",
          "    print('R', e)",
        ].join("\n"),
        ENABLED,
      );

    it("/data/2.5/weather has cod 200 and filled weather[0]", () => {
      const r = probe(
        "/data/2.5/weather?lat=1&lon=2",
        "j['cod'], j['weather'][0]['id'], j['weather'][0]['main'], j['weather'][0]['description'], j['weather'][0]['icon']",
      );
      expect(r.out).toContain("R 200 501 Rain moderate rain 10d");
    });

    it("/data/2.5/weather honours units", () => {
      const k = probe("/data/2.5/weather", "round(j['main']['temp'], 1)");
      expect(k.out).toContain("R 283.1");
      const m = probe("/data/2.5/weather?units=metric", "round(j['main']['temp'], 1)");
      expect(m.out).toContain("R 10");
      const i = probe("/data/2.5/weather?units=imperial", "round(j['main']['temp'], 1)");
      expect(i.out).toContain("R 50");
    });

    for (const path of ["/data/3.0/onecall", "/data/2.5/onecall"]) {
      it(`${path} returns a onecall shape`, () => {
        const r = probe(
          `${path}?lat=1&lon=2&units=metric`,
          "j['lat'], j['lon'], 'timezone' in j, 'timezone_offset' in j, j['current']['temp'], j['current']['weather'][0]['icon'], len(j['hourly']) > 1, len(j['daily']) > 1, sorted(j['daily'][0]['temp'])",
        );
        expect(r.out).toContain(
          "R 10 20 True True 10 10d True True ['day', 'eve', 'max', 'min', 'morn', 'night']",
        );
      });
    }

    it("/data/2.5/forecast returns a forecast shape", () => {
      const r = probe(
        "/data/2.5/forecast?units=metric",
        "j['cod'], j['cnt'] == len(j['list']), j['list'][0]['main']['temp'], j['list'][0]['weather'][0]['main'], 'dt_txt' in j['list'][0], j['city']['name']",
      );
      expect(r.out).toContain("R 200 True 10 Rain True X");
    });

    it("other OWM paths pass through to the real network", () => {
      const r = probe("/geo/1.0/direct?q=London", "j");
      expect(r.out).toContain("R REAL_NETWORK");
    });
  });
});

describe.skipIf(noVendor)("bundled python: v3.4.0 deps", () => {
  it("imports sounddevice", () => {
    const r = runPy("import sounddevice; print(sounddevice.__version__)", null);
    expect(r.status, r.out).toBe(0);
  });

  it("imports winrt media control", () => {
    const r = runPy("import winrt.windows.media.control as m; print('ok')", null);
    expect(r.out).toContain("ok");
  });

  // Runs a MusicPlugin against a FixtureStore backed by <dir>/fx.json.
  function musicProbe(body: string, pcmusic: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "pss-wb-"));
    const fx = join(dir, "fx.json").replace(/\\/g, "/");
    const code = [
      "import json, os, sys",
      "from pypkjs.plugins.builtin import FixtureStore, MusicPlugin",
      `path = ${JSON.stringify(fx)}`,
      pcmusic ? "open(path + '.pcmusic', 'w').close()" : "",
      "store = FixtureStore(path)",
      "plugin = MusicPlugin(store)",
      body,
    ].join("\n");
    return { dir, fx, ...runPy(code, null) };
  }

  it("watch action writes back", () => {
    const r = musicProbe(
      [
        "plugin.do_set_playing({'on': False})",
        "data = json.load(open(path))",
        "print('PLAYING', data['music/track'][0]['properties']['playing']['boolean']['value'])",
        "lines = open(path + '.events').read().splitlines()",
        "print('EVENTS', len(lines), json.loads(lines[0])['by'], json.loads(lines[0])['keys'])",
        "print('MTIME', store._mtime == os.path.getmtime(path))",
      ].join("\n"),
      false,
    );
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("PLAYING False");
    expect(r.out).toContain("EVENTS 1 watch ['music/track']");
    expect(r.out).toContain("MTIME True");
  });

  it("pcmusic marker passes actions through", () => {
    const r = musicProbe(
      [
        "plugin.do_next_track({})",
        "print('EXISTS', os.path.exists(path))",
        "ev = json.loads(open(path + '.events').read().splitlines()[0])",
        "print('ACTION', ev['action'], ev['by'])",
      ].join("\n"),
      true,
    );
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("EXISTS False");
    expect(r.out).toContain("ACTION next_track watch");
    expect(existsSync(r.fx)).toBe(false);
    expect(readFileSync(join(r.dir, "fx.json.events"), "utf-8")).toContain('"action": "next_track"');
  });
});
