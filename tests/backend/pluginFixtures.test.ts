import { describe, it, expect, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import nodeFs from "node:fs";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  PluginFixturesStore, FIXTURES_FILE, STUDIO_LOCATION_ID, WEATHER_BLOCKED,
  shortLong, numeric, musicTrack, calendarEvent, validateFixtures, weatherFromSim,
  seedFixturesFromSim, EVENTS_ROTATE_BYTES, validateDrafts, type FsLike,
} from "../../src/main/backend/pluginFixtures.js";
import { readFileSync as rf } from "node:fs";
import { DEFAULT_SIM_ENV, type SimEnvConfig } from "../../src/shared/simEnv.js";
import { findPython, pythonHas, skipNote } from "../helpers/python.js";

const PY = findPython() ?? "";
const noPypkjs = skipNote(!PY, "no Python found (vendor exe, py -3, python): pypkjs builder parity skipped")
  || skipNote(!pythonHas(PY, "pypkjs.plugins.builtin"), `${PY} can't import pypkjs (vendor pebble-py not staged): pypkjs builder parity skipped`);

const SIM_ON: SimEnvConfig = { ...DEFAULT_SIM_ENV, enabled: true };
const SIM_OFF: SimEnvConfig = { ...DEFAULT_SIM_ENV, enabled: false };
const NOW = 1767225600; // 2026-01-01T00:00:00Z

function mk(opts: { fs?: FsLike } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pfx-"));
  const store = new PluginFixturesStore({ dir, fs: opts.fs, clock: () => ({ nowUnix: NOW, tzOffsetMin: 0 }) });
  store.noteSim(SIM_ON);
  return { dir, store, file: join(dir, FIXTURES_FILE) };
}
const PHONE = { battery: 42, wifi: true, cell: "LTE", mobileData: false };
const TRACK = { title: "Hello", artist: "World", album: "Greeting", playing: true };

describe.skipIf(noPypkjs)("builders match pypkjs", () => {
  it("short_long / numeric / music_track / calendar_event deep-equal the python output", () => {
    const dir = mkdtempSync(join(tmpdir(), "pfx-py-"));
    const script = join(dir, "probe.py");
    writeFileSync(script, [
      "import json, datetime",
      "from pypkjs.plugins import builtin as b",
      "tz = datetime.timezone(datetime.timedelta(hours=-8))",
      "s = datetime.datetime.fromtimestamp(1767229200, tz)",
      "e = datetime.datetime.fromtimestamp(1767232800, tz)",
      "print(json.dumps({",
      "  'sl': b.short_long('A'), 'num': b.numeric(87, '%', 0, 100),",
      "  'music': b.music_track(0), 'cal': b.calendar_event(3, 'Standup', s, e, 'Work', location='Room 4'),",
      "}))",
    ].join("\n"), "utf-8");
    const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: "utf-8" };
    delete env.PEBBLE_SIM_ENV_FILE; delete env.PEBBLE_FAKETIME_FILE;
    const r = spawnSync(PY, [script], { env, encoding: "utf-8", timeout: 60_000, cwd: dir });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    const py = JSON.parse(r.stdout.trim().split("\n").pop()!);
    expect(shortLong("A")).toEqual(py.sl);
    expect(numeric(87, "%", 0, 100)).toEqual(py.num);
    expect(musicTrack({ title: "Pebble Song", artist: "The Watchmakers", album: "Time After Time", playing: true })).toEqual(py.music);
    // 1767229200 = 2026-01-01T01:00:00Z, shown in UTC-8 (-480 min) as 17:00; +60 min => 18:00
    const cal = calendarEvent(3, { name: "Standup", calendar: "Work", location: "Room 4", allDay: false, startInMin: 60, durationMin: 60, daysAhead: 0 }, NOW, -480);
    expect(cal).toEqual(py.cal);
  });
});

describe("validateFixtures", () => {
  it("rejects non-objects, arrays, bad keys and non-list values, naming the key", () => {
    expect(validateFixtures(null).ok).toBe(false);
    expect(validateFixtures([]).ok).toBe(false);
    expect(validateFixtures("x").ok).toBe(false);
    const bad = validateFixtures({ music: [] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("music");
    expect(validateFixtures({ "music/track": {} })).toEqual({ ok: false, error: "music/track must be a list" });
    expect(validateFixtures({ "music/track": [] }).ok).toBe(true);
  });
});

describe("PluginFixturesStore", () => {
  let ctx: ReturnType<typeof mk>;
  beforeEach(() => { ctx = mk(); });

  it("invalid JSON never touches the file", () => {
    writeFileSync(ctx.file, '{"phone/phone_state": []}');
    const before = readFileSync(ctx.file);
    const r = ctx.store.saveAll("{bad", 0);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/^That isn't valid JSON/);
    expect(readFileSync(ctx.file).equals(before)).toBe(true);
  });

  it("writes atomically: *.tmp-* then rename to plugin-fixtures.json", () => {
    const log: string[] = [];
    const mem = new Map<string, string>();
    const fs: FsLike = {
      readFileSync: (p) => { if (!mem.has(p)) throw new Error("ENOENT"); return Buffer.from(mem.get(p)!); },
      writeFileSync: (p, d) => { log.push(`write ${p}`); mem.set(p, d); },
      renameSync: (a, b) => { log.push(`rename ${a} -> ${b}`); mem.set(b, mem.get(a)!); mem.delete(a); },
      existsSync: (p) => mem.has(p),
      mkdirSync: () => undefined,
      unlinkSync: (p) => { mem.delete(p); },
    };
    const m = mk({ fs });
    expect(m.store.saveForm("phone", PHONE, 0).ok).toBe(true);
    const i = log.findIndex((l) => /^write .*plugin-fixtures\.json\.tmp-/.test(l));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(log[i + 1]).toMatch(/^rename .*plugin-fixtures\.json\.tmp-.* -> .*plugin-fixtures\.json$/);
  });

  it("saveForm phone builds phone/phone_state", () => {
    const r = ctx.store.saveForm("phone", PHONE, 0);
    expect(r.ok).toBe(true);
    const inst = JSON.parse(readFileSync(ctx.file, "utf-8"))["phone/phone_state"][0];
    expect(inst.properties.battery_level.numericValue.value).toBe(42);
    expect(inst.properties.battery_level.shortText.text).toBe("42%");
    expect(r.state?.drafts.phone).toEqual(PHONE);
    expect(r.state!.rev).toBeGreaterThan(0);
  });

  it("saveForm null removes the form's keys and its draft", () => {
    ctx.store.saveForm("phone", PHONE, 0);
    const r = ctx.store.saveForm("phone", null, ctx.store.read().rev);
    expect(r.ok).toBe(true);
    expect(JSON.parse(readFileSync(ctx.file, "utf-8"))["phone/phone_state"]).toBeUndefined();
    expect(ctx.store.read().drafts.phone).toBeUndefined();
  });

  it("refuses the weather form while the sim is enabled, with the verbatim copy", () => {
    const r = ctx.store.saveForm("weather", { name: "X", tempC: 5, condition: "sun" }, 0);
    expect(r).toEqual({ ok: false, error: "Weather follows Simulated location and weather. Turn that off to edit it here." });
    expect(WEATHER_BLOCKED).toBe(r.error);
    ctx.store.noteSim(SIM_OFF);
    expect(ctx.store.saveForm("weather", { name: "X", tempC: 5, condition: "sun" }, 0).ok).toBe(true);
    const fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    expect(fx["weather/location"][0].properties.name.shortText.text).toBe("X");
  });

  it("a stale rev reports a conflict for a key the watch changed; force overrides", () => {
    ctx.store.saveForm("music", TRACK, 0);
    const base = ctx.store.read().rev;
    appendFileSync(ctx.file + ".events", JSON.stringify({ t: 1, by: "watch", keys: ["music/track"] }) + "\n");
    const before = readFileSync(ctx.file);
    const r = ctx.store.saveForm("music", { ...TRACK, title: "Other" }, base);
    expect(r).toEqual({ ok: false, conflict: ["music/track"] });
    expect(readFileSync(ctx.file).equals(before)).toBe(true);
    expect(ctx.store.saveForm("music", { ...TRACK, title: "Other" }, base, true).ok).toBe(true);
  });

  it("pollWatchEvents ignores passthrough lines, returns new keys once, and updates the music draft", () => {
    ctx.store.saveForm("music", TRACK, 0);
    // pypkjs would have written the key back first
    const fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    fx["music/track"] = [musicTrack({ title: "From Watch", artist: "A", album: "B", playing: false })];
    writeFileSync(ctx.file, JSON.stringify(fx));
    appendFileSync(ctx.file + ".events",
      JSON.stringify({ t: 1, by: "watch", action: "next_track", args: {} }) + "\n" +
      JSON.stringify({ t: 2, by: "watch", keys: ["music/track"] }) + "\n");
    expect(ctx.store.pollWatchEvents()).toEqual(["music/track"]);
    expect(ctx.store.pollWatchEvents()).toEqual([]);
    const s = ctx.store.read();
    expect(s.watchChanged).toEqual(["music/track"]);
    expect(s.drafts.music).toEqual({ title: "From Watch", artist: "A", album: "B", playing: false });
  });

  it("while PC music is on, a watch/* event never turns the PC track into the form draft", () => {
    ctx.store.saveForm("music", TRACK, 0);
    ctx.store.setPcMusicMarker(true);
    ctx.store.writeKeyRaw("music/track", [musicTrack({ title: "PC Song", artist: "X", album: "Y", playing: true })]);
    appendFileSync(ctx.file + ".events", JSON.stringify({ t: 1, by: "watch", keys: ["watch/x"] }) + "\n");
    ctx.store.pollWatchEvents();
    expect(ctx.store.musicDraft()).toEqual(TRACK);
    expect(ctx.store.read().drafts.music).toEqual(TRACK);
  });

  it("applySim keeps extra locations and rewrites instance 0", () => {
    const user = { instanceId: "x", properties: { name: { shortText: { text: "Mine" } } } };
    writeFileSync(ctx.file, JSON.stringify({
      "weather/location": [{ instanceId: STUDIO_LOCATION_ID, properties: {} }, user],
      "preferences/weather_location": [{ instanceId: STUDIO_LOCATION_ID, properties: {} }, user],
    }));
    ctx.store.applySim({ ...SIM_ON, location: { lat: 1, lon: 2, name: "Zed" } });
    const fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    for (const k of ["weather/location", "preferences/weather_location"]) {
      expect(fx[k][0].properties.name.shortText.text).toBe("Zed");
      expect(fx[k][1]).toEqual(user);
    }
    expect(fx["weather/hour"]).toHaveLength(6);
  });

  it("the first write drops London (sim-derived weather replaces the defaults)", () => {
    expect(existsSync(ctx.file)).toBe(false);
    ctx.store.saveForm("phone", PHONE, 0);
    const fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    expect(fx["weather/location"]).toHaveLength(1);
    expect(fx["weather/location"][0].instanceId).toBe(STUDIO_LOCATION_ID);
    expect(fx["weather/location"][0].properties.name.shortText.text).toBe(DEFAULT_SIM_ENV.location.name);
    expect(fx["preferences/weather_location"]).toHaveLength(1);
    expect(fx["weather/hour"].length).toBeGreaterThan(0);
  });

  it("renderCalendar uses the emulator clock; all-day shows 'All day'", () => {
    ctx.store.saveForm("calendar", [
      { name: "Soon", calendar: "Work", allDay: false, startInMin: 60, durationMin: 30, daysAhead: 0 },
      { name: "Holiday", calendar: "Personal", allDay: true, startInMin: 0, durationMin: 1440, daysAhead: 1 },
    ], 0);
    const ev = JSON.parse(readFileSync(ctx.file, "utf-8"))["calendar/event"];
    expect(ev[0].properties.starts_at.timestamp.value).toBe(1767229200);
    expect(ev[1].properties.starts_at.shortText.text).toBe("All day");
    // clock moves -> renderCalendar re-renders relative to the new now
    let now = NOW + 600;
    const s2 = new PluginFixturesStore({ dir: ctx.dir, clock: () => ({ nowUnix: now, tzOffsetMin: 0 }) });
    s2.renderCalendar();
    expect(JSON.parse(readFileSync(ctx.file, "utf-8"))["calendar/event"][0].properties.starts_at.timestamp.value).toBe(1767229800);
    now += 0;
  });

  it("noteLoadError surfaces pypkjs fixture errors and clears on a successful load", () => {
    ctx.store.noteLoadError("[12:00] Couldn't load plugin fixtures from C:\\x.json: boom");
    expect(ctx.store.read().error).toBe("Couldn't load plugin fixtures from C:\\x.json: boom");
    ctx.store.noteLoadError("Loaded plugin fixtures for music/track from C:\\x.json");
    expect(ctx.store.read().error).toBeUndefined();
  });

  it("a per-key 'Plugin fixtures:' error survives the 'Loaded' line of the same load, and clears on the next clean load", () => {
    ctx.store.noteLoadError("Plugin fixtures: instances for x/y must be a list");
    ctx.store.noteLoadError("Loaded plugin fixtures for music/track, x/y from C:\\x.json");
    expect(ctx.store.read().error).toBe("Plugin fixtures: instances for x/y must be a list");
    ctx.store.noteLoadError("Loaded plugin fixtures for music/track from C:\\x.json");
    expect(ctx.store.read().error).toBeUndefined();
  });

  it("saveAll with the sim on re-applies sim weather (omitted keys come back; user instances stay)", () => {
    const user = { instanceId: "x", properties: {} };
    const r = ctx.store.saveAll(JSON.stringify({ "music/track": [], "weather/location": [user] }), 0);
    expect(r.ok).toBe(true);
    const fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    expect(fx["weather/location"][0].instanceId).toBe(STUDIO_LOCATION_ID);
    expect(fx["weather/location"].some((i: any) => i.instanceId === "x")).toBe(true);
    expect(fx["weather/hour"]).toHaveLength(6);
    expect(fx["preferences/weather_location"][0].instanceId).toBe(STUDIO_LOCATION_ID);
    const r2 = ctx.store.saveAll(JSON.stringify({ "music/track": [] }), r.state!.rev);
    expect(JSON.parse(readFileSync(ctx.file, "utf-8"))["weather/location"]).toHaveLength(1);
    expect(r2.ok).toBe(true);
  });

  it("first write with the sim off and no draft writes one Studio location (no London); applySim(off) keeps it", () => {
    ctx.store.noteSim(SIM_OFF);
    ctx.store.saveForm("phone", PHONE, 0);
    let fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    expect(fx["weather/location"]).toHaveLength(1);
    expect(fx["weather/location"][0].instanceId).toBe(STUDIO_LOCATION_ID);
    ctx.store.applySim(SIM_OFF);
    fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    expect(fx["weather/location"]).toHaveLength(1);
    expect(fx["weather/location"][0].instanceId).toBe(STUDIO_LOCATION_ID);
    expect(fx["weather/hour"]).toHaveLength(6);
  });

  it("setPcMusicMarker creates and removes <path>.pcmusic", () => {
    ctx.store.setPcMusicMarker(true);
    expect(existsSync(ctx.file + ".pcmusic")).toBe(true);
    ctx.store.setPcMusicMarker(false);
    expect(existsSync(ctx.file + ".pcmusic")).toBe(false);
  });

  it("writeKeyRaw sets and removes a key", () => {
    ctx.store.writeKeyRaw("music/track", [{ instanceId: "track", properties: {} }]);
    expect(JSON.parse(readFileSync(ctx.file, "utf-8"))["music/track"]).toHaveLength(1);
    ctx.store.writeKeyRaw("music/track", null);
    expect(JSON.parse(readFileSync(ctx.file, "utf-8"))["music/track"]).toBeUndefined();
  });

  it("saveAll drops the draft of a form whose keys a JSON save changed", () => {
    ctx.store.saveForm("phone", PHONE, 0);
    ctx.store.saveForm("calendar", [{ name: "A", calendar: "Work", allDay: false, startInMin: 60, durationMin: 30, daysAhead: 0 }], 0);
    const fx = JSON.parse(readFileSync(ctx.file, "utf-8"));
    fx["phone/phone_state"] = [{ instanceId: "x", properties: {} }];
    const r = ctx.store.saveAll(JSON.stringify(fx), ctx.store.read().rev, true);
    expect(r.ok).toBe(true);
    const d = ctx.store.read().drafts;
    expect(d.phone).toBeUndefined();
    expect(d.calendar).toBeDefined(); // untouched form keeps its draft
    expect(JSON.parse(readFileSync(join(ctx.dir, "phone-data.json"), "utf-8")).drafts.phone).toBeUndefined();
    // a later JSON edit of calendar/event is not undone by renderCalendar
    const fx2 = JSON.parse(readFileSync(ctx.file, "utf-8"));
    fx2["calendar/event"] = [];
    ctx.store.saveAll(JSON.stringify(fx2), ctx.store.read().rev, true);
    expect(ctx.store.read().drafts.calendar).toBeUndefined();
    ctx.store.renderCalendar();
    expect(JSON.parse(readFileSync(ctx.file, "utf-8"))["calendar/event"]).toEqual([]);
  });

  it("renderCalendar bumps the rev and emits when it writes", () => {
    let emitted = 0;
    const s = new PluginFixturesStore({ dir: ctx.dir, clock: () => ({ nowUnix: NOW, tzOffsetMin: 0 }), onChanged: () => { emitted++; } });
    s.noteSim(SIM_ON);
    s.saveForm("calendar", [{ name: "A", calendar: "Work", allDay: false, startInMin: 60, durationMin: 30, daysAhead: 0 }], 0);
    const s2 = new PluginFixturesStore({ dir: ctx.dir, clock: () => ({ nowUnix: NOW + 600, tzOffsetMin: 0 }), onChanged: () => { emitted++; } });
    const rev = s2.read().rev;
    emitted = 0;
    s2.renderCalendar();
    expect(emitted).toBe(1);
    expect(s2.read().rev).toBe(rev + 1);
    s2.renderCalendar(); // nothing to rewrite
    expect(emitted).toBe(1);
  });

  it("writeKeyRaw emits fixtures changed", () => {
    let emitted = 0;
    const s = new PluginFixturesStore({ dir: ctx.dir, onChanged: () => { emitted++; } });
    s.writeKeyRaw("music/track", [{ instanceId: "track", properties: {} }]);
    expect(emitted).toBe(1);
  });

  it("maps sim conditions to pypkjs codes (unmapped -> partly_cloudy)", () => {
    const code = (c: string) => (weatherFromSim({ ...SIM_ON, weather: { ...SIM_ON.weather, condition: c as never } }).location as any)
      .properties.condition_code.longText.text;
    expect(code("clear")).toBe("sun");
    expect(code("snow")).toBe("heavy_snow");
    expect(code("nonsense")).toBe("partly_cloudy");
  });
});

describe("seedFixturesFromSim (backend:init)", () => {
  it("applies the sim before boot when enabled; writes nothing when disabled", async () => {
    const calls: string[] = [];
    const fake = { applySim: () => { calls.push("apply"); }, noteSim: () => { calls.push("note"); } };
    await seedFixturesFromSim(fake, async () => SIM_ON);
    await seedFixturesFromSim(fake, async () => SIM_OFF);
    await seedFixturesFromSim(fake, async () => { throw new Error("x"); });
    expect(calls).toEqual(["apply", "note"]);
  });
  it("real store: fixtures file exists with sim weather and no London", async () => {
    const { store, file } = mk();
    await seedFixturesFromSim(store, async () => ({ ...SIM_ON, location: { lat: 1, lon: 2, name: "Zed" } }));
    const fx = JSON.parse(rf(file, "utf-8"));
    expect(fx["weather/location"]).toHaveLength(1);
    expect(fx["weather/location"][0].properties.name.shortText.text).toBe("Zed");
  });
  it("ipc.ts calls it in backend:init before the driver boot path", () => {
    const src = rf(resolve(__dirname, "../../src/main/ipc.ts"), "utf-8");
    const init = src.indexOf('"backend:init"');
    const seed = src.indexOf("seedFixturesFromSim(fixtures", init);
    expect(seed).toBeGreaterThan(init);
    expect(seed).toBeLessThan(src.indexOf("startup reap", init) > 0 ? src.indexOf("STARTUP REAP", init) : Infinity);
  });
});

describe("PluginFixturesStore v3.4.1 hardening", () => {
  const CAL = [{ name: "A", calendar: "Work", allDay: false, startInMin: 60, durationMin: 30, daysAhead: 0 }];

  it("saveAll: render-only calendar change keeps drafts.calendar", () => {
    const dir = mkdtempSync(join(tmpdir(), "pfx-"));
    let now = NOW;
    const store = new PluginFixturesStore({ dir, clock: () => ({ nowUnix: now, tzOffsetMin: 0 }) });
    store.noteSim(SIM_ON);
    expect(store.saveForm("calendar", CAL, 0).ok).toBe(true);
    const baseRev = store.read().rev;
    const pre = readFileSync(join(dir, FIXTURES_FILE), "utf-8");
    now += 600;
    store.renderCalendar(); // clock moved: Studio rewrites calendar/event
    expect(store.read().rev).toBeGreaterThan(baseRev);
    const r = store.saveAll(pre, baseRev);
    expect(r.ok).toBe(false);
    expect(r.conflict).toContain("calendar/event");
    expect(store.read().drafts.calendar).toBeDefined();
  });

  it("saveForm calendar after renderCalendar saves without force", () => {
    const dir = mkdtempSync(join(tmpdir(), "pfx-"));
    let now = NOW;
    const store = new PluginFixturesStore({ dir, clock: () => ({ nowUnix: now, tzOffsetMin: 0 }) });
    store.noteSim(SIM_ON);
    expect(store.saveForm("calendar", CAL, 0).ok).toBe(true);
    const baseRev = store.read().rev;
    now += 600;
    store.renderCalendar(); // Studio's own re-render must not look like a watch change to a form
    const r = store.saveForm("calendar", CAL, baseRev);
    expect(r.conflict).toBeUndefined();
    expect(r.ok).toBe(true);
  });

  it("pollWatchEvents: never empties the file while the PC-music helper is tailing (.pcmusic marker)", () => {
    const { store, file } = mk();
    const line = ev("music/track");
    appendFileSync(file + ".events", line.repeat(Math.ceil(EVENTS_ROTATE_BYTES / line.length) + 1));
    store.setPcMusicMarker(true);
    expect(store.pollWatchEvents()).toEqual(["music/track"]);
    expect(nodeFs.statSync(file + ".events").size).toBeGreaterThan(60 * 1024);
    store.setPcMusicMarker(false);
    appendFileSync(file + ".events", line.repeat(Math.ceil(EVENTS_ROTATE_BYTES / line.length) + 1));
    store.pollWatchEvents();
    expect(nodeFs.statSync(file + ".events").size).toBe(0);
  });

  it("rotation with pcmusic keeps the tail lines", () => {
    const { store, file } = mk();
    const lines: string[] = [];
    let total = 0;
    for (let i = 0; total < EVENTS_ROTATE_BYTES + 1000; i++) {
      const l = JSON.stringify({ t: i, by: "watch", keys: ["music/track"] }) + "\n";
      lines.push(l); total += l.length;
    }
    appendFileSync(file + ".events", lines.join(""));
    store.setPcMusicMarker(true);
    store.pollWatchEvents();
    const kept = nodeFs.readFileSync(file + ".events", "utf-8");
    expect(kept.length).toBeLessThanOrEqual(64 * 1024);
    expect(kept.length).toBeGreaterThan(60 * 1024);
    expect(kept.endsWith("\n")).toBe(true);
    for (const l of kept.split("\n").filter(Boolean)) expect(() => JSON.parse(l)).not.toThrow();
    expect(lines.join("").endsWith(kept)).toBe(true);
    expect(existsSync(file + ".pcmusic")).toBe(true);
    // A new line is still seen after rotation.
    appendFileSync(file + ".events", ev("phone/phone_state"));
    expect(store.pollWatchEvents()).toEqual(["phone/phone_state"]);
  });

  it("rotation writes the dropped-bytes sidecar", () => {
    const order: string[] = [];
    const base = spyFs().fs;
    const fs: FsLike = {
      ...base,
      writeFileSync: (p, d) => { order.push(p.endsWith(".events.rot") ? "rot" : p.endsWith(".events") ? "events" : "other"); base.writeFileSync(p, d); },
    };
    const { store, file } = mk({ fs });
    const lines: string[] = [];
    let total = 0;
    for (let i = 0; total < EVENTS_ROTATE_BYTES + 1000; i++) {
      const l = JSON.stringify({ t: i, by: "watch", keys: ["music/track"] }) + "\n";
      lines.push(l); total += l.length;
    }
    appendFileSync(file + ".events", lines.join(""));
    const oldSize = nodeFs.statSync(file + ".events").size;
    store.setPcMusicMarker(true);
    order.length = 0;
    store.pollWatchEvents();
    const kept = nodeFs.statSync(file + ".events").size;
    const rot = JSON.parse(nodeFs.readFileSync(file + ".events.rot", "utf-8"));
    expect(rot).toEqual({ dropped: oldSize - kept });
    expect(order.filter((o) => o !== "other")).toEqual(["rot", "events"]);
  });

  it("writeKeyRaw first write applies the single Studio weather location", () => {
    const { store, file } = mk();
    store.noteSim(SIM_OFF);
    expect(existsSync(file)).toBe(false);
    store.writeKeyRaw("music/track", [{ instanceId: "track", properties: {} }]);
    const fx = JSON.parse(readFileSync(file, "utf-8"));
    expect(fx["weather/location"]).toHaveLength(1);
    expect(fx["weather/location"][0].instanceId).toBe(STUDIO_LOCATION_ID);
    expect(fx["music/track"]).toHaveLength(1);
  });

  it("invalid file sets state.error without the app-log", () => {
    const { store, file } = mk();
    writeFileSync(file, "{not json");
    expect(store.read().error).toMatch(/Phone data file/);
    expect(readFileSync(file, "utf-8")).toBe("{not json");
    writeFileSync(file, "{}");
    expect(store.read().error).toBeUndefined();
  });

  function spyFs() {
    const calls = { readFileEvents: 0, ranges: [] as number[] };
    const fs: FsLike = {
      readFileSync: (p) => { if (p.endsWith(".events")) calls.readFileEvents++; return nodeFs.readFileSync(p); },
      writeFileSync: (p, d) => nodeFs.writeFileSync(p, d, "utf-8"),
      renameSync: (a, b) => nodeFs.renameSync(a, b),
      existsSync: (p) => nodeFs.existsSync(p),
      mkdirSync: (p, o) => nodeFs.mkdirSync(p, o),
      unlinkSync: (p) => nodeFs.unlinkSync(p),
      readRange: (p, start) => {
        calls.ranges.push(start);
        const size = nodeFs.statSync(p).size;
        if (start >= size) return { size, data: Buffer.alloc(0) };
        const fd = nodeFs.openSync(p, "r");
        try { const b = Buffer.alloc(size - start); nodeFs.readSync(fd, b, 0, b.length, start); return { size, data: b }; } finally { nodeFs.closeSync(fd); }
      },
      truncateSync: (p) => nodeFs.truncateSync(p, 0),
    };
    return { fs, calls };
  }
  const ev = (k: string) => JSON.stringify({ t: 1, by: "watch", keys: [k] }) + "\n";

  it("pollWatchEvents: reads incrementally from the offset", () => {
    const { fs, calls } = spyFs();
    const { store, file } = mk({ fs });
    appendFileSync(file + ".events", ev("music/track"));
    expect(store.pollWatchEvents()).toEqual(["music/track"]);
    const first = ev("music/track").length;
    appendFileSync(file + ".events", ev("phone/phone_state"));
    expect(store.pollWatchEvents()).toEqual(["phone/phone_state"]);
    expect(calls.ranges.at(-1)).toBe(first);
    expect(calls.readFileEvents).toBe(0);
  });

  it("pollWatchEvents: rotates after consuming, no lost lines", () => {
    const { fs } = spyFs();
    const { store, file } = mk({ fs });
    const line = ev("music/track");
    appendFileSync(file + ".events", line.repeat(Math.ceil(EVENTS_ROTATE_BYTES / line.length) + 1));
    expect(store.pollWatchEvents()).toEqual(["music/track"]);
    expect(nodeFs.statSync(file + ".events").size).toBe(0);
    appendFileSync(file + ".events", ev("phone/phone_state"));
    expect(store.pollWatchEvents()).toEqual(["phone/phone_state"]);
  });

  it("validateDrafts rejects wrong shapes", () => {
    expect(typeof validateDrafts("phone", { battery: "x" })).toBe("string");
    expect(validateDrafts("music", { title: "a", artist: "b", album: "c", playing: true })).toBeNull();
    expect(validateDrafts("calendar", [{ name: 1 }])).toEqual(expect.any(String));
    expect(validateDrafts("phone", null)).toBeNull();
    const { store, file } = mk();
    const r = store.saveForm("phone", { battery: "x" } as never, 0);
    expect(r.ok).toBe(false);
    expect(r.error).toEqual(expect.any(String));
    expect(existsSync(file)).toBe(false);
  });

  it("rejects a weather draft with a non-number tempC", () => {
    expect(validateDrafts("weather", { name: "Home", tempC: "20", condition: "Sunny" }))
      .toBe("The weather form has a value of the wrong type. Check the values and try again.");
  });

  it("rejects a notification draft missing title", () => {
    expect(validateDrafts("notifications", [{ app: "Mail", body: "Hi", color: "#ff0000" }]))
      .toBe("The notifications form has a notification with a value of the wrong type. Check the values and try again.");
  });

  it("rejects a slot draft with a negative index", () => {
    expect(validateDrafts("slots", [{ category: "phone", item: "battery", index: -1, prop: "level" }]))
      .toBe("The slots form has a slot with a value of the wrong type. Check the values and try again.");
  });
});
