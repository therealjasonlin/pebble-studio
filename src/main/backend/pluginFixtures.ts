// Phone data store: the fake phone data pypkjs's built-in plugins serve.
// Builders here must produce exactly what pypkjs/plugins/builtin.py produces for the
// same inputs (tests/backend/pluginFixtures.test.ts runs both and deep-equals).
import nodeFs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  FORM_KEYS,
  type CalendarEventDraft, type Fixtures, type FixturesSaveResult, type FixturesState,
  type FormDrafts, type FormId, type MusicTrack, type NotificationDraft, type PhoneStateDraft,
  type SlotDraft, type WeatherDraft,
} from "../../shared/phone.js";
import type { ConditionKey, SimEnvConfig } from "../../shared/simEnv.js";

export const FIXTURES_FILE = "plugin-fixtures.json";
export const DRAFTS_FILE = "phone-data.json";
export const STUDIO_LOCATION_ID = "5d6b7a2e-3c41-4b6e-9a3f-1f0c2b7d8e90"; // pypkjs PALO_ALTO_ID, reused as instance 0

/** Absolute fixtures path pypkjs is pointed at (PYPKJS_PLUGIN_FIXTURES). */
export function pluginFixturesPath(userDataDir: string): string {
  return path.join(userDataDir, FIXTURES_FILE);
}

/** Truncate the watch-events file once it has been fully consumed and is at least this big. */
export const EVENTS_ROTATE_BYTES = 256 * 1024;
const EVENTS_KEEP_TAIL_BYTES = 64 * 1024;
export const WEATHER_BLOCKED = "Weather follows Simulated location and weather. Turn that off to edit it here.";

type Obj = Record<string, unknown>;

// ------------------------------------------------------------------ shape helpers
export function shortText(t: string): object { return { shortText: { text: t } }; }
export function shortLong(t: string): object { return { shortText: { text: t }, longText: { text: t } }; }
export function numeric(value: number, unit?: string, low?: number, high?: number): object {
  const shape: Obj = { value: Number(value) };
  if (unit !== undefined && unit !== null) shape.unit = unit;
  if (low !== undefined && low !== null) shape.min = Number(low);
  if (high !== undefined && high !== null) shape.max = Number(high);
  return shape;
}
function placeholder(kind: string, color: string, glyph?: string | null): object {
  const s: Obj = { placeholder: kind, color };
  if (glyph !== undefined && glyph !== null) s.glyph = glyph;
  return s;
}
function temperature(deg: number, unit = "°C"): object {
  const text = `${Math.trunc(deg)}${unit}`;
  return { shortText: { text }, longText: { text }, numericValue: numeric(deg, unit) };
}

// ------------------------------------------------------------------ music
const MUSIC_TRACKS: [string, string, string, string][] = [
  ["Pebble Song", "The Watchmakers", "Time After Time", "#FF5500"],
  ["Tick Tock", "Second Hand", "Movements", "#00AA55"],
  ["Lap Timer", "Chronographs", "Splits", "#5500AA"],
];
export function musicTrack(t: { title: string; artist: string; album: string; playing: boolean }): object {
  const known = MUSIC_TRACKS.find((m) => m[0] === t.title);
  let sum = 0;
  for (const ch of t.title) sum += ch.codePointAt(0) ?? 0;
  const color = (known ?? MUSIC_TRACKS[sum % MUSIC_TRACKS.length])[3];
  return {
    instanceId: "track",
    properties: {
      title: shortLong(t.title), artist: shortLong(t.artist), album: shortLong(t.album),
      playing: { boolean: { value: !!t.playing }, shortText: { text: t.playing ? "Playing" : "Paused" } },
      artwork: { image: placeholder("fill", color) },
    },
  };
}

// ------------------------------------------------------------------ calendar
const pad2 = (n: number): string => String(n).padStart(2, "0");
function clockText(unix: number, tzOffsetMin: number): string {
  const local = ((Math.floor(unix + tzOffsetMin * 60) % 86400) + 86400) % 86400;
  return `${pad2(Math.floor(local / 3600))}:${pad2(Math.floor((local % 3600) / 60))}`;
}
export function calendarEvent(i: number, e: CalendarEventDraft, nowUnix: number, tzOffsetMin: number): object {
  let starts: number;
  let ends: number;
  if (e.allDay) {
    const localMidnight = Math.floor((nowUnix + tzOffsetMin * 60) / 86400) * 86400 - tzOffsetMin * 60;
    starts = localMidnight + Math.trunc(e.daysAhead || 0) * 86400;
    ends = starts + Math.max(1, Math.round((e.durationMin || 0) / 1440)) * 86400;
  } else {
    starts = Math.trunc(nowUnix + (e.startInMin || 0) * 60 + Math.trunc(e.daysAhead || 0) * 86400);
    ends = starts + Math.max(0, Math.trunc(e.durationMin || 0)) * 60;
  }
  const clock = (u: number): string => (e.allDay ? "All day" : clockText(u, tzOffsetMin));
  const properties: Obj = { name: shortLong(e.name) };
  if (e.location) properties.location = shortLong(e.location);
  properties.starts_at = { shortText: { text: clock(starts) }, longText: { text: clock(starts) }, timestamp: { value: starts } };
  properties.ends_at = { shortText: { text: clock(ends) }, timestamp: { value: ends } };
  properties.all_day = { boolean: { value: !!e.allDay } };
  properties.calendar = shortText(e.calendar);
  return { instanceId: String(i), properties };
}

// ------------------------------------------------------------------ phone / notifications / slots
export function phoneState(p: PhoneStateDraft): object {
  const b = Math.max(0, Math.min(100, Math.round(Number(p.battery))));
  return {
    instanceId: "phone",
    properties: {
      battery_level: { numericValue: numeric(b, "%", 0, 100), shortText: { text: `${b}%` } },
      cell: shortText(p.cell),
      wifi: { boolean: { value: !!p.wifi }, shortText: { text: p.wifi ? "Wi-Fi" : "Off" } },
      mobile_data: { boolean: { value: !!p.mobileData }, shortText: { text: p.mobileData ? "On" : "Off" } },
    },
  };
}
export function notification(n: NotificationDraft, i: number): object {
  const slug = (n.app || "app").toLowerCase().replace(/[^a-z0-9]+/g, "") || "app";
  return {
    instanceId: `0|com.studio.${slug}|${i + 1}|null|${10000 + i}`,
    properties: {
      name: shortLong(n.title), body: shortLong(n.body), app: shortText(n.app),
      app_icon: { image: placeholder("fill", n.color) },
    },
  };
}
export function complication(position: number, s: SlotDraft): object {
  return {
    instanceId: String(position),
    properties: {
      category: shortText(s.category), item: shortText(s.item),
      index: { numericValue: numeric(s.index) }, property: shortText(s.prop),
    },
  };
}

// ------------------------------------------------------------------ weather
const WEATHER_CONDITIONS: Record<string, [string, string, string | null]> = {
  partly_cloudy: ["Partly cloudy", "#FFAA00", "cloud"],
  cloudy: ["Cloudy", "#AAAAAA", "cloud"],
  light_snow: ["Light snow", "#00AAFF", "snow"],
  light_rain: ["Light rain", "#0055FF", "rain"],
  heavy_rain: ["Heavy rain", "#0055FF", "rain"],
  heavy_snow: ["Heavy snow", "#00AAFF", "snow"],
  sun: ["Sunny", "#FFAA00", "sun"],
  rain_and_snow: ["Rain and snow", "#0055FF", "snow"],
  unknown: ["Unknown", "#AAAAAA", null],
};
/** Sim ConditionKey -> pypkjs condition code. Unmapped -> partly_cloudy. */
const SIM_TO_CONDITION: Record<ConditionKey, string> = {
  clear: "sun", partly: "partly_cloudy", cloudy: "cloudy", fog: "cloudy", drizzle: "light_rain",
  rain: "heavy_rain", sleet: "rain_and_snow", snow: "heavy_snow", thunder: "heavy_rain", wind: "cloudy",
};
export function conditionCodeFor(c: string): string {
  if (c in WEATHER_CONDITIONS) return c;
  return (SIM_TO_CONDITION as Record<string, string>)[c] ?? "partly_cloudy";
}
function conditionShape(code: string, forecast?: string): object {
  const [name, color, glyph] = WEATHER_CONDITIONS[code];
  const shape: Obj = { shortText: { text: name } };
  if (forecast !== undefined) shape.longText = { text: forecast };
  shape.icon = placeholder("disc", "#000000", glyph);
  shape.image = placeholder("disc", color, glyph);
  return shape;
}
function weatherBundle(name: string, tempC: number, code: string, lat?: number, lon?: number) {
  const t = Math.round(tempC);
  const [label] = WEATHER_CONDITIONS[code];
  const high = t + 2;
  const location = {
    instanceId: STUDIO_LOCATION_ID,
    properties: {
      name: shortText(name), temperature: temperature(t), feels_like: temperature(t),
      high: temperature(high), low: temperature(t - 4),
      condition: conditionShape(code, `${label}, high of ${high}°C.`),
      condition_code: { longText: { text: code } },
    },
  };
  const hours = Array.from({ length: 6 }, (_, i) => ({
    instanceId: String(i),
    properties: {
      temperature: { numericValue: numeric(t, "°C"), shortText: { text: `${t}°C` } },
      condition: conditionShape(code),
      condition_code: { longText: { text: code } },
    },
  }));
  const saved = {
    instanceId: STUDIO_LOCATION_ID,
    properties: {
      name: shortText(name),
      latitude: { numericValue: numeric(lat ?? 0) }, longitude: { numericValue: numeric(lon ?? 0) },
      current: { boolean: { value: false } },
    },
  };
  return { location, hours, saved };
}
export function weatherFromSim(sim: SimEnvConfig) {
  return weatherBundle(sim.location.name, sim.weather.tempC, conditionCodeFor(sim.weather.condition), sim.location.lat, sim.location.lon);
}
export function weatherFromDraft(w: WeatherDraft) {
  return weatherBundle(w.name, w.tempC, conditionCodeFor(w.condition));
}

// ------------------------------------------------------------------ validation
export function validateFixtures(v: unknown): { ok: true; value: Fixtures } | { ok: false; error: string } {
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    return { ok: false, error: 'The fixtures must be a JSON object of "<category>/<item>": [instances].' };
  }
  for (const [key, val] of Object.entries(v as Obj)) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(key)) {
      return { ok: false, error: `"${key}" isn't a "<category>/<item>" key.` };
    }
    if (!Array.isArray(val)) return { ok: false, error: `${key} must be a list` };
    for (let i = 0; i < val.length; i++) {
      const inst = val[i];
      if (inst === null || typeof inst !== "object" || Array.isArray(inst)) {
        return { ok: false, error: `${key}[${i}] must be an object` };
      }
    }
  }
  return { ok: true, value: v as Fixtures };
}

// ------------------------------------------------------------------ draft shapes
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

function draftShapeError(form: FormId, d: unknown): string | null {
  const bad = (what: string): string => `The ${form} form has ${what}. Check the values and try again.`;
  switch (form) {
    case "phone":
      if (!isObj(d) || !isNum(d.battery) || !isBool(d.wifi) || !isStr(d.cell) || !isBool(d.mobileData)) return bad("a value of the wrong type");
      return null;
    case "music":
      if (!isObj(d) || !isStr(d.title) || !isStr(d.artist) || !isStr(d.album) || !isBool(d.playing)) return bad("a value of the wrong type");
      return null;
    case "weather":
      if (!isObj(d) || !isStr(d.name) || !isNum(d.tempC) || !isStr(d.condition)) return bad("a value of the wrong type");
      return null;
    case "calendar": {
      if (!Array.isArray(d)) return bad("a value that isn't a list");
      const ok = d.every((e) => isObj(e) && isStr(e.name) && isStr(e.calendar) && (e.location === undefined || isStr(e.location))
        && isBool(e.allDay) && isNum(e.startInMin) && isNum(e.durationMin) && isNum(e.daysAhead));
      return ok ? null : bad("an event with a value of the wrong type");
    }
    case "notifications": {
      if (!Array.isArray(d)) return bad("a value that isn't a list");
      return d.every((n) => isObj(n) && isStr(n.app) && isStr(n.title) && isStr(n.body) && isStr(n.color)) ? null : bad("a notification with a value of the wrong type");
    }
    case "slots": {
      if (!Array.isArray(d)) return bad("a value that isn't a list");
      return d.every((x) => isObj(x) && isStr(x.category) && isStr(x.item) && isNum(x.index) && x.index >= 0 && isStr(x.prop)) ? null : bad("a slot with a value of the wrong type");
    }
  }
}
/** Check a form draft's shape before Studio builds fixtures from it. null draft = reset to defaults (valid). */
export function validateDrafts(form: FormId, draft: unknown): string | null {
  if (draft === null) return null;
  return draftShapeError(form, draft);
}

// ------------------------------------------------------------------ store
export interface FsLike {
  readFileSync(p: string): Buffer;
  writeFileSync(p: string, data: string): void;
  renameSync(a: string, b: string): void;
  existsSync(p: string): boolean;
  mkdirSync(p: string, o: { recursive: boolean }): unknown;
  unlinkSync(p: string): void;
  /** Bytes of `p` from `start` to the end, plus the file's current size. Empty data when start >= size. */
  readRange(p: string, start: number): { size: number; data: Buffer };
  truncateSync(p: string): void;
}
const realFs: FsLike = {
  readFileSync: (p) => nodeFs.readFileSync(p),
  writeFileSync: (p, d) => nodeFs.writeFileSync(p, d, "utf-8"),
  renameSync: (a, b) => nodeFs.renameSync(a, b),
  existsSync: (p) => nodeFs.existsSync(p),
  mkdirSync: (p, o) => nodeFs.mkdirSync(p, o),
  unlinkSync: (p) => nodeFs.unlinkSync(p),
  readRange: (p, start) => {
    const fd = nodeFs.openSync(p, "r");
    try {
      const size = nodeFs.fstatSync(fd).size;
      if (start >= size) return { size, data: Buffer.alloc(0) };
      const data = Buffer.alloc(size - start);
      let got = 0;
      while (got < data.length) {
        const n = nodeFs.readSync(fd, data, got, data.length - got, start + got);
        if (n <= 0) break;
        got += n;
      }
      return { size, data: got === data.length ? data : data.subarray(0, got) };
    } finally { nodeFs.closeSync(fd); }
  },
  truncateSync: (p) => nodeFs.truncateSync(p, 0),
};

const ERROR_PREFIXES = ["Couldn't load plugin fixtures from", "Plugin fixtures:"];
const LOADED_PREFIX = "Loaded plugin fixtures for";

export interface PluginFixturesDeps {
  dir: string;
  fs?: FsLike;
  now?: () => number;
  clock?: () => { nowUnix: number; tzOffsetMin: number };
  /** Called after a background write (calendar re-render, music bridge) so the UI can repaint. */
  onChanged?: () => void;
}

export class PluginFixturesStore {
  private readonly fs: FsLike;
  private readonly dir: string;
  private readonly now: () => number;
  private readonly clock: () => { nowUnix: number; tzOffsetMin: number };
  private readonly file: string;
  private readonly draftsFile: string;
  private drafts: FormDrafts = {};
  private revN = 0;
  private watchRev = new Map<string, number>();
  private studioRev = new Map<string, number>(); // keys last rewritten by a Studio render/restore, not by the user's save
  private fileError: string | undefined; // the fixtures file itself is unreadable (set by state())
  private watchChanged: string[] = [];
  private loadError: string | undefined;
  private keyErrorInLoad = false; // a per-key "Plugin fixtures:" error was logged in the current load
  private sim: SimEnvConfig | null = null;
  private eventsOffset = 0;
  private readonly onChanged: () => void;

  constructor(deps: PluginFixturesDeps) {
    this.onChanged = deps.onChanged ?? (() => {});
    this.fs = deps.fs ?? realFs;
    this.dir = deps.dir;
    this.now = deps.now ?? (() => Date.now());
    this.clock = deps.clock ?? (() => ({ nowUnix: Math.floor(this.now() / 1000), tzOffsetMin: -new Date(this.now()).getTimezoneOffset() }));
    this.file = pluginFixturesPath(deps.dir);
    this.draftsFile = path.join(deps.dir, DRAFTS_FILE);
    try { this.drafts = JSON.parse(this.fs.readFileSync(this.draftsFile).toString("utf-8"))?.drafts ?? {}; } catch { this.drafts = {}; }
    try { this.eventsOffset = this.fs.readRange(this.file + ".events", Number.MAX_SAFE_INTEGER).size; } catch { this.eventsOffset = 0; }
  }

  get path(): string { return this.file; }

  /** The Music form's saved draft (what the form shows when PC music is off). */
  musicDraft(): FormDrafts["music"] { return this.drafts.music; }

  // ---- file helpers
  private atomicWrite(target: string, text: string): void {
    this.fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${randomBytes(4).toString("hex")}`;
    this.fs.writeFileSync(tmp, text);
    this.fs.renameSync(tmp, target);
  }
  /** null = file absent; throws if present but not a JSON object. */
  private loadFile(): Fixtures | null {
    if (!this.fs.existsSync(this.file)) return null;
    const parsed = JSON.parse(this.fs.readFileSync(this.file).toString("utf-8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Fixtures;
  }
  private saveFile(fx: Fixtures): void { this.atomicWrite(this.file, JSON.stringify(fx, null, 2)); }
  private saveDrafts(): void { this.atomicWrite(this.draftsFile, JSON.stringify({ drafts: this.drafts }, null, 2)); }
  private cur(): Fixtures {
    try { const fx = this.loadFile() ?? {}; this.fileError = undefined; return fx; } catch (e) {
      this.fileError = `Phone data file isn't valid JSON (${(e as Error).message}). Fix it in Edit raw, or reset it.`;
      return {};
    }
  }

  private state(): FixturesState {
    const fixtures = this.cur(); // also refreshes fileError
    const error = this.fileError ?? this.loadError;
    return {
      fixtures, drafts: this.drafts, rev: this.revN,
      watchChanged: [...this.watchChanged], ...(error ? { error } : {}),
    };
  }

  read(): FixturesState { this.pollWatchEvents(); return this.state(); }

  noteSim(sim: SimEnvConfig): void { this.sim = sim; }

  // ---- watch events
  pollWatchEvents(): string[] {
    const events = this.file + ".events";
    let r: { size: number; data: Buffer };
    try {
      r = this.fs.readRange(events, this.eventsOffset);
      if (r.size < this.eventsOffset) { this.eventsOffset = 0; r = this.fs.readRange(events, 0); } // truncated/rotated
    } catch { this.eventsOffset = 0; return []; }
    const chunk = r.data;
    const lastNl = chunk.lastIndexOf(0x0a);
    if (lastNl < 0) return [];
    this.eventsOffset += lastNl + 1;
    const seen: string[] = [];
    for (const line of chunk.subarray(0, lastNl).toString("utf-8").split("\n")) {
      if (!line.trim()) continue;
      let ev: { keys?: unknown };
      try { ev = JSON.parse(line); } catch { continue; }
      if (!ev || !Array.isArray(ev.keys)) continue; // PC-music passthrough lines have no keys
      for (const k of ev.keys) {
        if (typeof k !== "string") continue;
        this.revN++;
        this.watchRev.set(k, this.revN);
        if (!this.watchChanged.includes(k)) this.watchChanged.push(k);
        if (!seen.includes(k)) seen.push(k);
      }
    }
    // While PC music is on, music/track holds the PC's track, never the user's form value: don't adopt it as the draft.
    if (seen.some((k) => k === "music/track" || k.startsWith("watch/")) && !this.fs.existsSync(this.file + ".pcmusic")) this.musicDraftFromFile();
    // Everything up to the end of the file is consumed, so rotate it to keep it from growing forever. A reader sees the size shrink.
    // Without PC music the file is truncated. While the PC-music marker exists its helper tails this file with its own
    // offset, so we keep the last 64 KiB (line-aligned) and write the `.events.rot` sidecar first; see rotateKeepingTail.
    // Lost-line window: a line appended between our read and the rewrite/truncate is dropped. That is accepted: rotation
    // happens once per EVENTS_ROTATE_BYTES, the window is a few microseconds, and that key's next change is seen.
    if (r.size >= EVENTS_ROTATE_BYTES && this.eventsOffset >= r.size) {
      try {
        if (!this.fs.existsSync(this.file + ".pcmusic")) { this.fs.truncateSync(events); this.eventsOffset = 0; }
        else this.rotateKeepingTail(events, r.size);
      } catch { /* best-effort: try again next poll */ }
    }
    return seen;
  }
  /**
   * PC music is on: keep the last EVENTS_KEEP_TAIL_BYTES starting at a line boundary, so no partial line stays. The marker
   * file is untouched. The PC-music helper has its own read offset, so BEFORE the rewrite we write `<events>.rot`
   * ({"dropped": n}: the bytes removed from the front of the old file); the helper maps its offset with it and keeps
   * reading unread lines. Lines appended between our read and the rewrite are lost (a short window, once per
   * EVENTS_ROTATE_BYTES); the helper's mapping tolerates that by waiting for the file to reach the mapped offset.
   */
  private rotateKeepingTail(events: string, size: number): void {
    const readStart = size - EVENTS_KEEP_TAIL_BYTES - 1; // one extra byte in front: is the window already at a line start?
    const { data } = this.fs.readRange(events, readStart);
    let tail = data.subarray(1);
    let skipped = 1;
    if (data[0] !== 0x0a) {
      const nl = tail.indexOf(0x0a);
      skipped = nl < 0 ? data.length : 1 + nl + 1;
      tail = nl < 0 ? Buffer.alloc(0) : tail.subarray(nl + 1);
    }
    this.fs.writeFileSync(events + ".rot", JSON.stringify({ dropped: readStart + skipped }));
    this.fs.writeFileSync(events, tail.toString("utf-8"));
    // Only the bytes up to the old size were consumed; anything appended after is still unread.
    this.eventsOffset = Math.max(0, tail.length - Math.max(0, data.length - (size - readStart)));
  }
  private musicDraftFromFile(): void {
    try {
      const p = (this.cur()["music/track"]?.[0] as { properties?: Obj } | undefined)?.properties as Obj | undefined;
      if (!p) return;
      const txt = (k: string): string => ((p[k] as { shortText?: { text?: string } } | undefined)?.shortText?.text ?? "");
      const playing = (p.playing as { boolean?: { value?: boolean } } | undefined)?.boolean?.value;
      this.drafts = { ...this.drafts, music: { title: txt("title"), artist: txt("artist"), album: txt("album"), playing: playing !== false } };
      this.saveDrafts();
    } catch { /* keep the old draft */ }
  }

  // ---- load-error feed from the app log
  noteLoadError(line: string): boolean {
    for (const pre of ERROR_PREFIXES) {
      const at = line.indexOf(pre);
      if (at >= 0) {
        // pypkjs logs "Loaded plugin fixtures…" unconditionally after per-key errors in the same load.
        if (pre === "Plugin fixtures:") this.keyErrorInLoad = true;
        this.loadError = line.slice(at).trim();
        return true;
      }
    }
    if (line.includes(LOADED_PREFIX)) {
      if (this.keyErrorInLoad) { this.keyErrorInLoad = false; return false; } // this load had errors: keep them
      if (this.loadError) { this.loadError = undefined; return true; }
    }
    return false;
  }

  // ---- writes
  /** Keys changed since the editor loaded. Studio's own renders only count for the JSON editor (includeStudio), never for a form. */
  private conflicts(keys: string[], baseRev: number, opts: { includeStudio?: boolean } = {}): string[] {
    return keys.filter((k) => Math.max(this.watchRev.get(k) ?? 0, opts.includeStudio ? (this.studioRev.get(k) ?? 0) : 0) > baseRev);
  }
  /** Studio changed these keys itself (calendar render, music restore): an editor loaded earlier is now stale for them. */
  private bumpStudio(keys: string[]): void {
    this.revN++;
    for (const k of keys) this.studioRev.set(k, this.revN);
  }
  /** The first write of the file always drops London: sim weather when the sim is on, else the weather draft, else one Studio location. */
  private applyFirstWrite(fx: Fixtures): void {
    if (this.sim?.enabled === false && this.drafts.weather) this.applyWeatherDraft(fx, this.drafts.weather);
    else this.simWeather(fx);
  }
  private simWeather(fx: Fixtures): void {
    const b = weatherFromSim(this.sim ?? { enabled: true, location: { lat: 0, lon: 0, name: "Studio" }, weather: { condition: "clear", tempC: 20, isDay: true }, units: "C" });
    this.putStudioInstance(fx, "weather/location", b.location);
    fx["weather/hour"] = b.hours;
    this.putStudioInstance(fx, "preferences/weather_location", b.saved);
  }
  private putStudioInstance(fx: Fixtures, key: string, inst: object): void {
    const list = Array.isArray(fx[key]) ? [...fx[key]] : [];
    const at = list.findIndex((x) => (x as Obj)?.instanceId === STUDIO_LOCATION_ID);
    if (at >= 0) list[at] = inst; else list.unshift(inst);
    fx[key] = list;
  }
  private calendarInstances(): object[] {
    const { nowUnix, tzOffsetMin } = this.clock();
    return (this.drafts.calendar ?? []).map((e, i) => calendarEvent(i, e, nowUnix, tzOffsetMin));
  }
  private commit(fx: Fixtures): void {
    this.saveFile(fx);
    this.loadError = undefined;
    this.keyErrorInLoad = false;
  }

  saveForm<F extends FormId>(form: F, draft: FormDrafts[F] | null, baseRev: number, force?: boolean): FixturesSaveResult {
    this.pollWatchEvents();
    const shapeError = validateDrafts(form, draft);
    if (shapeError) return { ok: false, error: shapeError };
    if (form === "weather" && this.sim?.enabled) return { ok: false, error: WEATHER_BLOCKED };
    const keys = FORM_KEYS[form];
    if (!force) {
      const c = this.conflicts(keys, baseRev);
      if (c.length) return { ok: false, conflict: c };
    }
    let fx: Fixtures | null;
    try { fx = this.loadFile(); } catch {
      return { ok: false, error: "The fixtures file isn't valid JSON. Fix it in Edit raw, or reset it, before saving a form." };
    }
    const first = fx === null;
    fx = fx ?? {};
    if (first && form !== "weather") this.applyFirstWrite(fx);
    const prevDrafts = this.drafts;
    const nextDrafts: FormDrafts = { ...this.drafts };
    if (draft === null) {
      for (const k of keys) delete fx[k];
      delete nextDrafts[form];
    } else {
      (nextDrafts as Obj)[form] = draft;
      this.drafts = nextDrafts;
      this.buildForm(fx, form, draft as never);
    }
    this.drafts = nextDrafts;
    try { this.commit(fx); this.saveDrafts(); } catch (e) {
      this.drafts = prevDrafts;
      return { ok: false, error: `Couldn't write the fixtures file: ${(e as Error).message}` };
    }
    this.revN++;
    this.watchChanged = this.watchChanged.filter((k) => !keys.includes(k));
    return { ok: true, state: this.state() };
  }
  private applyWeatherDraft(fx: Fixtures, w: WeatherDraft): void {
    const b = weatherFromDraft(w);
    this.putStudioInstance(fx, "weather/location", b.location);
    fx["weather/hour"] = b.hours;
  }
  private buildForm(fx: Fixtures, form: FormId, draft: never): void {
    switch (form) {
      case "phone": fx["phone/phone_state"] = [phoneState(draft as PhoneStateDraft)]; break;
      case "music": fx["music/track"] = [musicTrack(draft as MusicTrack)]; break;
      case "calendar": fx["calendar/event"] = this.calendarInstances(); break;
      case "notifications": fx["notifications/notification"] = (draft as NotificationDraft[]).map((n, i) => notification(n, i)); break;
      case "slots": fx["preferences/complications"] = (draft as SlotDraft[]).map((s, i) => complication(i, s)); break;
      case "weather": this.applyWeatherDraft(fx, draft as WeatherDraft); break;
    }
  }

  saveAll(json: string, baseRev: number, force?: boolean): FixturesSaveResult {
    this.pollWatchEvents();
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch (e) {
      return { ok: false, error: `That isn't valid JSON: ${(e as Error).message}` };
    }
    const v = validateFixtures(parsed);
    if (!v.ok) return { ok: false, error: v.error };
    if (this.sim?.enabled) this.simWeather(v.value); // weather keeps following the sim; other instances stay
    const old = this.cur();
    const touched = [...new Set([...Object.keys(old), ...Object.keys(v.value)])]
      .filter((k) => JSON.stringify(old[k]) !== JSON.stringify(v.value[k]));
    if (!force) {
      const c = this.conflicts(touched, baseRev, { includeStudio: true });
      if (c.length) return { ok: false, conflict: c };
    }
    try { this.commit(v.value); } catch (e) {
      return { ok: false, error: `Couldn't write the fixtures file: ${(e as Error).message}` };
    }
    this.revN++;
    this.watchChanged = this.watchChanged.filter((k) => !touched.includes(k));
    // A raw edit supersedes the saved form values for the keys it changed; otherwise the forms
    // repaint stale values and renderCalendar would write the old calendar draft back.
    const stale = (Object.keys(FORM_KEYS) as FormId[]).filter((f) => this.drafts[f] !== undefined && FORM_KEYS[f].some((k) => touched.includes(k)));
    if (stale.length) {
      const next: FormDrafts = { ...this.drafts };
      for (const f of stale) delete next[f];
      this.drafts = next;
      try { this.saveDrafts(); } catch { /* best-effort: the in-memory drafts are already dropped */ }
    }
    return { ok: true, state: this.state() };
  }

  /** Make weather follow the sim: rewrites instance 0 of weather/location, weather/hour
   *  and preferences/weather_location only. Sim off: the weather draft wins, else the single Studio instance stays. */
  applySim(sim: SimEnvConfig): void {
    this.sim = sim;
    let fx: Fixtures;
    try { fx = this.loadFile() ?? {}; } catch { return; } // never overwrite a hand-broken file
    if (sim.enabled) this.simWeather(fx);
    else {
      if (!this.fs.existsSync(this.file)) return;
      if (this.drafts.weather) this.applyWeatherDraft(fx, this.drafts.weather);
      else this.simWeather(fx); // keep the single Studio instance (from the stored sim config)
    }
    try { this.commit(fx); this.revN++; } catch { /* best-effort */ }
  }

  /** Re-render the calendar drafts against the emulator clock (it is relative to "now"). */
  renderCalendar(): void {
    if (!this.drafts.calendar) return;
    let fx: Fixtures;
    try { fx = this.loadFile() ?? {}; } catch { return; }
    const next = this.calendarInstances();
    if (JSON.stringify(fx["calendar/event"]) === JSON.stringify(next)) return;
    fx["calendar/event"] = next;
    try { this.saveFile(fx); this.bumpStudio(["calendar/event"]); this.onChanged(); } catch { /* best-effort */ }
  }

  /** The music bridge's restore only: put a key's instances back (null removes the key). */
  writeKeyRaw(key: string, instances: unknown[] | null): void {
    let fx: Fixtures | null;
    try { fx = this.loadFile(); } catch { return; }
    const first = fx === null;
    fx = fx ?? {};
    if (first) this.applyFirstWrite(fx);
    if (instances === null) delete fx[key]; else fx[key] = instances;
    try { this.saveFile(fx); this.bumpStudio([key]); this.onChanged(); } catch { /* best-effort */ }
  }

  setPcMusicMarker(on: boolean): void {
    const marker = this.file + ".pcmusic";
    try {
      if (on) { this.fs.mkdirSync(this.dir, { recursive: true }); this.fs.writeFileSync(marker, ""); }
      else if (this.fs.existsSync(marker)) this.fs.unlinkSync(marker);
    } catch { /* best-effort */ }
  }
}

/** backend:init, before any driver start or warm-standby preboot: make the fixtures file carry the
 *  sim's weather so pypkjs never serves Palo Alto/London for a simulated location. Sim off: write nothing
 *  (only the first-write rule applies later). Never throws. */
export async function seedFixturesFromSim(
  store: Pick<PluginFixturesStore, "applySim" | "noteSim">,
  readSim: () => Promise<SimEnvConfig>,
): Promise<void> {
  try {
    const sim = await readSim();
    if (sim.enabled) store.applySim(sim); else store.noteSim(sim);
  } catch { /* best-effort */ }
}
