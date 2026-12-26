// Phone data view: edit what the emulated phone reports (weather, phone state, calendar,
// music, notifications, dashboard slots), or edit the whole fixtures object as JSON.
// All text that can come from outside (titles, bodies, error strings) is set with
// textContent or input.value, never innerHTML.
import {
  FORM_KEYS, PHONE_PAUSED,
  type CalendarEventDraft, type FixturesSaveResult, type FixturesState, type FormDrafts, type FormId,
  type MusicStatus, type MusicTrack, type NotificationDraft, type PhoneLinkStatus, type PhoneStateDraft, type SlotDraft, type WeatherDraft,
} from "../../shared/phone.js";
import type { SimEnvConfig } from "../../shared/simEnv.js";
import { button } from "../ui/button.js";
import { switchControl } from "../ui/switchControl.js";

/** The slice of the preload bridge this view uses. */
export interface PhoneDataApi {
  fixturesGet(): Promise<FixturesState>;
  fixturesSaveForm<F extends FormId>(form: F, draft: FormDrafts[F] | null, baseRev: number, force?: boolean): Promise<FixturesSaveResult>;
  fixturesSaveAll(json: string, baseRev: number, force?: boolean): Promise<FixturesSaveResult>;
  onFixturesChanged(cb: (s: FixturesState) => void): () => void;
  musicSetEnabled(on: boolean): Promise<MusicStatus>;
  musicStatus(): Promise<MusicStatus>;
  onMusicStatus(cb: (s: MusicStatus) => void): () => void;
  simGet(): Promise<SimEnvConfig>;
  /** v3.5.0: while a real phone is connected this data is paused (optional for older callers). */
  phoneStatus?(): Promise<PhoneLinkStatus>;
  onPhoneStatus?(cb: (s: PhoneLinkStatus) => void): () => void;
}
export interface PhoneDataView { el: HTMLElement; dispose(): void; refresh(): Promise<void> }

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ---- emulator defaults, read out of the fixtures object (pypkjs's own when absent) ----
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;
function props(fixtures: FixturesState["fixtures"], key: string, i = 0): Obj {
  const inst = fixtures?.[key]?.[i];
  return isObj(inst) && isObj(inst.properties) ? inst.properties : {};
}
function get(o: unknown, ...path: string[]): unknown {
  let cur: unknown = o;
  for (const p of path) { if (!isObj(cur)) return undefined; cur = cur[p]; }
  return cur;
}
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string): string => (typeof v === "string" ? v : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);

function phoneDefaults(f: FixturesState["fixtures"]): PhoneStateDraft {
  const p = props(f, "phone/phone_state");
  return {
    battery: num(get(p, "battery_level", "numericValue", "value"), 87),
    wifi: bool(get(p, "wifi", "boolean", "value"), true),
    cell: str(get(p, "cell", "shortText", "text"), "5G"),
    mobileData: bool(get(p, "mobile_data", "boolean", "value"), false),
  };
}
function musicDefaults(f: FixturesState["fixtures"]): MusicTrack {
  const p = props(f, "music/track");
  return {
    title: str(get(p, "title", "shortText", "text"), "No track"),
    artist: str(get(p, "artist", "shortText", "text"), ""),
    album: str(get(p, "album", "shortText", "text"), ""),
    playing: bool(get(p, "playing", "boolean", "value"), false),
  };
}
function weatherDefaults(f: FixturesState["fixtures"]): WeatherDraft {
  const p = props(f, "weather/location");
  return {
    name: str(get(p, "name", "shortText", "text"), "Palo Alto"),
    tempC: num(get(p, "temperature", "numericValue", "value"), 18),
    condition: str(get(p, "condition", "shortText", "text"), "Partly cloudy"),
  };
}
function notificationDefaults(f: FixturesState["fixtures"]): NotificationDraft[] {
  const list = f?.["notifications/notification"];
  if (!Array.isArray(list)) return [];
  return list.map((_, i) => {
    const p = props(f, "notifications/notification", i);
    return { app: str(get(p, "app", "shortText", "text"), ""), title: str(get(p, "name", "shortText", "text"), ""),
      body: str(get(p, "body", "shortText", "text"), ""), color: "#00AA55" };
  });
}
function calendarDefaults(f: FixturesState["fixtures"]): CalendarEventDraft[] {
  const list = f?.["calendar/event"];
  if (!Array.isArray(list)) return [];
  return list.map((_, i) => {
    const p = props(f, "calendar/event", i);
    const allDay = bool(get(p, "all_day", "boolean", "value"), false);
    const startTs = num(get(p, "starts_at", "timestamp", "value"), 0);
    const endTs = num(get(p, "ends_at", "timestamp", "value"), 0);
    const nowSec = Date.now() / 1000;
    return {
      name: str(get(p, "name", "shortText", "text"), ""), calendar: str(get(p, "calendar", "shortText", "text"), ""),
      location: str(get(p, "location", "shortText", "text"), "") || undefined, allDay,
      startInMin: startTs ? Math.round((startTs - nowSec) / 60) : 60,
      durationMin: startTs && endTs ? Math.max(1, Math.round((endTs - startTs) / 60)) : 60,
      daysAhead: startTs ? Math.max(0, Math.round((startTs - nowSec) / 86400)) : 0,
    };
  });
}
const DEFAULT_SLOTS: SlotDraft[] = [
  { category: "weather", item: "location", index: 0, prop: "temperature" },
  { category: "phone", item: "phone_state", index: 0, prop: "battery_level" },
  { category: "calendar", item: "event", index: 0, prop: "starts_at" },
  { category: "weather", item: "location", index: 0, prop: "condition" },
];
function slotDefaults(f: FixturesState["fixtures"]): SlotDraft[] {
  const out = DEFAULT_SLOTS.map((s) => ({ ...s }));
  const list = f?.["preferences/complications"];
  if (!Array.isArray(list)) return out;
  list.forEach((inst, i) => {
    const pos = isObj(inst) ? Number(inst.instanceId) : i;
    const p = isObj(inst) && isObj(inst.properties) ? inst.properties : {};
    if (pos >= 0 && pos < 4) {
      out[pos] = {
        category: str(get(p, "category", "shortText", "text"), out[pos].category),
        item: str(get(p, "item", "shortText", "text"), out[pos].item),
        index: num(get(p, "index", "numericValue", "value"), out[pos].index),
        prop: str(get(p, "property", "shortText", "text"), out[pos].prop),
      };
    }
  });
  return out;
}

const SLOT_SOURCES: { value: string; label: string; props: string[] }[] = [
  { value: "weather/location", label: "Weather", props: ["temperature", "feels_like", "high", "low", "condition", "uv_index", "precipitation"] },
  { value: "phone/phone_state", label: "Phone", props: ["battery_level", "cell", "wifi", "mobile_data"] },
  { value: "calendar/event", label: "Calendar", props: ["name", "location", "starts_at", "ends_at", "all_day", "calendar"] },
];
const propLabel = (p: string): string => { const s = p.replace(/_/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

// ---- small field builders ----
interface FormCtx { dirty(): void }
function labelled(label: string, control: HTMLElement): HTMLElement {
  const l = h("label", "pd-field");
  l.append(h("span", "pd-field__label", label), control);
  return l;
}
function textField(ctx: FormCtx, name: string, label: string, value: string): { row: HTMLElement; input: HTMLInputElement } {
  const input = h("input", "pd-input");
  input.type = "text"; input.value = value; input.dataset.field = name;
  input.addEventListener("input", () => ctx.dirty());
  return { row: labelled(label, input), input };
}
function numberField(ctx: FormCtx, name: string, label: string, value: number, min?: number, max?: number): { row: HTMLElement; input: HTMLInputElement } {
  const input = h("input", "pd-input pd-input--num");
  input.type = "number"; input.value = String(value); input.dataset.field = name;
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  input.addEventListener("input", () => ctx.dirty());
  return { row: labelled(label, input), input };
}
function checkField(ctx: FormCtx, name: string, label: string, value: boolean): { row: HTMLElement; input: HTMLInputElement } {
  const input = h("input", "pd-check");
  input.type = "checkbox"; input.checked = value; input.dataset.field = name;
  input.addEventListener("change", () => ctx.dirty());
  const l = h("label", "pd-field pd-field--check");
  l.append(input, h("span", "pd-field__label", label));
  return { row: l, input };
}
function selectField(ctx: FormCtx, name: string, label: string, options: { value: string; label: string }[], value: string): { row: HTMLElement; select: HTMLSelectElement } {
  const select = h("select", "pd-input settings-watch-select");
  select.dataset.field = name;
  for (const o of options) { const op = h("option", "", o.label); op.value = o.value; select.append(op); }
  select.value = value;
  select.addEventListener("change", () => ctx.dirty());
  return { row: labelled(label, select), select };
}
const clampNum = (v: string, d: number): number => { const n = Number(v); return v.trim() !== "" && Number.isFinite(n) ? n : d; };

// ---- the view ----
interface FormBuilt { read(): unknown; live?(): void }
interface FormDef {
  id: FormId; title: string; note?: string;
  build(body: HTMLElement, ctx: FormCtx): FormBuilt;
  /** Hide Save / Reset (read-only forms). */
  readOnly?(): boolean;
}
interface FormRuntime {
  def: FormDef; el: HTMLElement; body: HTMLElement; bannerHost: HTMLElement; err: HTMLElement;
  built: FormBuilt | null; dirty: boolean; loadedRev: number; saveBtn: ReturnType<typeof button>; resetBtn: ReturnType<typeof button>;
}

export function createPhoneDataView(api: PhoneDataApi, opts: { showEmulatorTab?: () => void } = {}): PhoneDataView {
  const root = h("div", "pd-view");
  const loadError = h("p", "pd-load-error pd-error");
  loadError.hidden = true;
  const hint = h("p", "pd-hint", "Values the emulated phone reports to watchfaces and apps.");
  const phoneBanner = h("div", "pd-banner pd-phone-banner", "Your phone is connected, so this data is paused.");
  phoneBanner.setAttribute("role", "status");
  phoneBanner.hidden = true;
  root.append(phoneBanner, loadError, hint);
  let phonePaused = false;
  /** Banner actions (Reload / Save anyway) follow the real-phone pause, with the PHONE_PAUSED title. */
  const paintPaused = (b: HTMLButtonElement): void => {
    b.disabled = phonePaused;
    if (phonePaused) b.title = PHONE_PAUSED; else b.removeAttribute("title");
  };

  let st: FixturesState = { fixtures: {}, drafts: {}, rev: 0, watchChanged: [] };
  let music: MusicStatus = { enabled: false, running: false, track: null };
  let sim: SimEnvConfig | null = null;
  let disposed = false;
  const unsubs: (() => void)[] = [];

  const runtimes = new Map<FormId, FormRuntime>();
  const draftOf = <F extends FormId>(id: F): FormDrafts[F] | undefined => st.drafts[id];

  const showError = (rt: FormRuntime, msg: string | null): void => {
    rt.err.hidden = msg === null;
    rt.err.textContent = msg ?? "";
  };
  const clearBanner = (rt: FormRuntime): void => { rt.bannerHost.replaceChildren(); };
  const showBanner = (rt: FormRuntime, withForce: boolean): void => {
    const b = h("div", "pd-banner");
    b.setAttribute("role", "status");
    b.append(h("span", "pd-banner__text", "Changed since you opened this."));
    const reload = h("button", "pd-link pd-paused-action", "Reload");
    reload.type = "button";
    reload.addEventListener("click", () => { void reloadForm(rt); });
    paintPaused(reload);
    b.append(reload);
    if (withForce) {
      const force = h("button", "pd-link pd-paused-action", "Save anyway");
      force.type = "button";
      force.addEventListener("click", () => { void save(rt, true); });
      paintPaused(force);
      b.append(force);
    }
    rt.bannerHost.replaceChildren(b);
  };

  const paintForm = (rt: FormRuntime): void => {
    const ctx: FormCtx = { dirty: () => { rt.dirty = true; } };
    rt.body.replaceChildren();
    rt.built = rt.def.build(rt.body, ctx);
    rt.built.live?.();
    rt.dirty = false;
    rt.loadedRev = st.rev;
    clearBanner(rt);
    showError(rt, null);
    const ro = rt.def.readOnly?.() ?? false;
    rt.saveBtn.el.hidden = ro; rt.resetBtn.el.hidden = ro;
    rt.saveBtn.el.disabled = phonePaused; rt.resetBtn.el.disabled = phonePaused;
  };
  async function reloadForm(rt: FormRuntime): Promise<void> {
    try { st = await api.fixturesGet(); } catch { /* keep the old state */ }
    paintForm(rt);
    paintJson(true);
  }
  async function save(rt: FormRuntime, force: boolean, reset = false): Promise<void> {
    if (!rt.built || rt.def.readOnly?.()) return;
    const draft = reset ? null : rt.built.read();
    let res: FixturesSaveResult;
    try { res = await api.fixturesSaveForm(rt.def.id, draft as never, rt.loadedRev, force ? true : undefined); }
    catch (e) { res = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    if (disposed) return;
    if (res.ok) {
      if (res.state) st = res.state;
      paintForm(rt);
      paintJson(true);
    } else if (res.conflict) {
      showError(rt, null);
      showBanner(rt, true);
    } else {
      showError(rt, res.error || "Couldn't save");
    }
  }

  // ---- list helpers ----
  function listEditor<T>(
    body: HTMLElement, ctx: FormCtx, initial: T[], opts2: {
      addLabel: string; deleteLabel: string; empty: string; blank(): T;
      row(item: T, ctx: FormCtx): { el: HTMLElement; read(): T };
    },
  ): () => T[] {
    const list = h("div", "pd-list");
    const rows: { el: HTMLElement; read(): T }[] = [];
    const empty = h("p", "pd-empty", opts2.empty);
    const sync = (): void => { empty.hidden = rows.length > 0; };
    const add = (item: T): void => {
      const r = opts2.row(item, ctx);
      const wrap = h("div", "pd-row");
      const del = h("button", "ui-btn ui-btn--quiet pd-row__del", "Delete");
      del.type = "button";
      del.setAttribute("aria-label", opts2.deleteLabel);
      del.addEventListener("click", () => {
        const i = rows.findIndex((x) => x.el === wrap);
        if (i >= 0) rows.splice(i, 1);
        wrap.remove(); sync(); ctx.dirty();
      });
      wrap.append(r.el, del);
      rows.push({ el: wrap, read: r.read });
      list.append(wrap); sync();
    };
    initial.forEach(add);
    const addBtn = button({ label: opts2.addLabel, variant: "quiet", onClick: () => { add(opts2.blank()); ctx.dirty(); } });
    body.append(empty, list, addBtn.el);
    sync();
    return () => rows.map((r) => r.read());
  }

  // ---- form definitions ----
  const weatherForm: FormDef = {
    id: "weather", title: "Weather",
    readOnly: () => sim?.enabled === true,
    build(body, ctx) {
      if (sim?.enabled) {
        const p = h("p", "pd-note");
        p.append("Follows Simulated location and weather in ");
        const link = h("button", "pd-link", "Emulator");
        link.type = "button";
        link.addEventListener("click", () => opts.showEmulatorTab?.());
        p.append(link);
        body.append(p);
        return { read: () => null };
      }
      const d = draftOf("weather") ?? weatherDefaults(st.fixtures);
      const name = textField(ctx, "name", "Name", d.name);
      const temp = numberField(ctx, "tempC", "Temperature in C", d.tempC);
      const cond = textField(ctx, "condition", "Condition", d.condition);
      body.append(name.row, temp.row, cond.row);
      return { read: (): WeatherDraft => ({ name: name.input.value, tempC: clampNum(temp.input.value, d.tempC), condition: cond.input.value }) };
    },
  };
  const phoneForm: FormDef = {
    id: "phone", title: "Phone",
    build(body, ctx) {
      const d = draftOf("phone") ?? phoneDefaults(st.fixtures);
      const bat = numberField(ctx, "battery", "Battery %", d.battery, 0, 100);
      const wifi = checkField(ctx, "wifi", "Wi-Fi", d.wifi);
      const cell = textField(ctx, "cell", "Cell", d.cell);
      const data = checkField(ctx, "mobileData", "Mobile data", d.mobileData);
      body.append(bat.row, wifi.row, cell.row, data.row);
      return { read: (): PhoneStateDraft => ({
        battery: Math.min(100, Math.max(0, Math.round(clampNum(bat.input.value, d.battery)))),
        wifi: wifi.input.checked, cell: cell.input.value, mobileData: data.input.checked }) };
    },
  };
  const calendarForm: FormDef = {
    id: "calendar", title: "Calendar",
    build(body, ctx) {
      const initial = draftOf("calendar") ?? calendarDefaults(st.fixtures);
      const read = listEditor<CalendarEventDraft>(body, ctx, initial, {
        addLabel: "Add event", deleteLabel: "Delete event", empty: "No events.",
        blank: () => ({ name: "", calendar: "Personal", location: "", allDay: false, startInMin: 60, durationMin: 60, daysAhead: 0 }),
        row(e, c) {
          const el = h("div", "pd-row__fields");
          const name = textField(c, "name", "Name", e.name);
          const cal = textField(c, "calendar", "Calendar", e.calendar);
          const loc = textField(c, "location", "Location", e.location ?? "");
          const all = checkField(c, "allDay", "All day", e.allDay);
          const start = numberField(c, "startInMin", "Starts in (min)", e.startInMin);
          const days = numberField(c, "daysAhead", "Days ahead", e.daysAhead, 0);
          const dur = numberField(c, "durationMin", "Duration (min)", e.durationMin, 1);
          const sync = (): void => { start.row.hidden = all.input.checked; days.row.hidden = !all.input.checked; dur.row.hidden = all.input.checked; };
          all.input.addEventListener("change", sync); sync();
          el.append(name.row, cal.row, loc.row, all.row, start.row, days.row, dur.row);
          return { el, read: (): CalendarEventDraft => ({
            name: name.input.value, calendar: cal.input.value, ...(loc.input.value ? { location: loc.input.value } : {}),
            allDay: all.input.checked, startInMin: Math.round(clampNum(start.input.value, e.startInMin)),
            durationMin: Math.max(1, Math.round(clampNum(dur.input.value, e.durationMin))),
            daysAhead: Math.max(0, Math.round(clampNum(days.input.value, e.daysAhead))) }) };
        },
      });
      return { read };
    },
  };
  const musicForm: FormDef = {
    id: "music", title: "Music",
    // The fields show the PC's track while PC music is on; saving would store it as a draft.
    readOnly: () => music.enabled,
    build(body, ctx) {
      const d = draftOf("music") ?? musicDefaults(st.fixtures);
      const sw = switchControl({ label: "Use music playing on this PC", checked: music.enabled, onChange: (on) => {
        const rt = runtimes.get("music");
        if (on && rt?.dirty && !window.confirm("Your typed music details will be replaced by what's playing on this PC. Continue?")) {
          sw.set(music.enabled);
          return;
        }
        // Confirmed: the typed values are being replaced by the PC track, so the form is no longer dirty
        // (otherwise a later repaint is skipped, Save would store the PC track, and the confirm would reappear).
        if (on && rt) rt.dirty = false;
        void api.musicSetEnabled(on).then((s) => { music = s; applyLive(); }).catch(() => { sw.set(music.enabled); });
      } });
      sw.el.dataset.role = "pc-music";
      const sub = h("p", "pd-hint", "Shows what's playing on this PC on the emulated watch.");
      const title = textField(ctx, "title", "Title", d.title);
      const artist = textField(ctx, "artist", "Artist", d.artist);
      const album = textField(ctx, "album", "Album", d.album);
      const playing = checkField(ctx, "playing", "Playing", d.playing);
      const nothing = h("p", "pd-empty", "Nothing playing");
      const musicErr = h("p", "pd-error");
      musicErr.setAttribute("role", "alert");
      const note = h("p", "pd-hint", "Watch apps that use the Music plugin show this track. The watch's Music app shows music only from \u201CUse music playing on this PC\u201D.");
      body.append(sw.el, sub, musicErr, title.row, artist.row, album.row, playing.row, nothing, note);
      function applyLive(): void {
        const on = music.enabled;
        sw.set(on);
        musicErr.textContent = music.error ?? "";
        musicErr.hidden = !music.error;
        for (const i of [title.input, artist.input, album.input, playing.input]) i.disabled = on;
        nothing.hidden = !(on && !music.track);
        const rt = runtimes.get("music");
        if (rt) { rt.saveBtn.el.hidden = on; rt.resetBtn.el.hidden = on; }
        if (on) {
          const t = music.track ?? { title: "", artist: "", album: "", playing: false };
          title.input.value = t.title; artist.input.value = t.artist; album.input.value = t.album; playing.input.checked = t.playing;
        }
      }
      applyLive();
      liveMusic = applyLive;
      return { live: applyLive, read: (): MusicTrack => ({
        title: title.input.value, artist: artist.input.value, album: album.input.value, playing: playing.input.checked }) };
    },
  };
  let liveMusic: (() => void) | null = null;
  const notificationsForm: FormDef = {
    id: "notifications", title: "Notifications",
    build(body, ctx) {
      const initial = draftOf("notifications") ?? notificationDefaults(st.fixtures);
      const read = listEditor<NotificationDraft>(body, ctx, initial, {
        addLabel: "Add notification", deleteLabel: "Delete notification", empty: "No notifications.",
        blank: () => ({ app: "", title: "", body: "", color: "#00AA55" }),
        row(n, c) {
          const el = h("div", "pd-row__fields");
          const app = textField(c, "app", "App", n.app);
          const title = textField(c, "title", "Title", n.title);
          const text = textField(c, "body", "Body", n.body);
          el.append(app.row, title.row, text.row);
          return { el, read: (): NotificationDraft => ({ app: app.input.value, title: title.input.value, body: text.input.value, color: n.color }) };
        },
      });
      return { read };
    },
  };
  const slotsForm: FormDef = {
    id: "slots", title: "Dashboard slots",
    note: "Dashboard slots show on Time 2, Round 2 and Pebble 2 Duo.",
    build(body, ctx) {
      const slots = draftOf("slots") ?? slotDefaults(st.fixtures);
      const rows = slots.slice(0, 4).map((s, i) => {
        const key = `${s.category}/${s.item}`;
        const srcOpts = SLOT_SOURCES.map((o) => ({ value: o.value, label: o.label }));
        if (!SLOT_SOURCES.some((o) => o.value === key)) srcOpts.push({ value: key, label: key });
        const src = selectField(ctx, `source${i}`, `Slot ${i + 1} source`, srcOpts, key);
        const propRow = selectField(ctx, `prop${i}`, `Slot ${i + 1} property`, [], s.prop);
        const fillProps = (selected: string): void => {
          const known = SLOT_SOURCES.find((o) => o.value === src.select.value)?.props ?? [];
          const list = known.includes(selected) ? known : [...known, selected];
          propRow.select.replaceChildren(...list.map((p) => { const op = h("option", "", propLabel(p)); op.value = p; return op; }));
          propRow.select.value = selected;
        };
        fillProps(s.prop);
        src.select.addEventListener("change", () => {
          const first = SLOT_SOURCES.find((o) => o.value === src.select.value)?.props[0] ?? s.prop;
          fillProps(first);
        });
        const line = h("div", "pd-row__fields pd-slot");
        line.append(src.row, propRow.row);
        body.append(line);
        return { src: src.select, prop: propRow.select, index: s.index };
      });
      body.append(h("p", "pd-hint", "Dashboard slots show on Time 2, Round 2 and Pebble 2 Duo."));
      return { read: (): SlotDraft[] => rows.map((r) => {
        const [category, item] = r.src.value.split("/");
        return { category, item, index: r.index, prop: r.prop.value };
      }) };
    },
  };

  const defs = [weatherForm, phoneForm, calendarForm, musicForm, notificationsForm, slotsForm];
  for (const def of defs) {
    const el = h("section", "pd-form");
    el.dataset.form = def.id;
    const head = h("div", "pd-form__head");
    head.append(h("h3", "pd-form__title", def.title));
    const bannerHost = h("div", "pd-banner-host");
    const body = h("div", "pd-form__body");
    const err = h("p", "pd-error");
    err.hidden = true;
    const foot = h("div", "pd-form__foot");
    // eslint-disable-next-line prefer-const
    let rt!: FormRuntime;
    const saveBtn = button({ label: "Save", variant: "primary", onClick: () => save(rt, false) });
    const resetBtn = button({ label: "Reset to defaults", variant: "quiet", onClick: () => save(rt, false, true) });
    foot.append(saveBtn.el, resetBtn.el);
    el.append(head, bannerHost, body, err, foot);
    rt = { def, el, body, bannerHost, err, built: null, dirty: false, loadedRev: 0, saveBtn, resetBtn };
    runtimes.set(def.id, rt);
    root.append(el);
  }

  // ---- Edit as JSON ----
  const jsonWrap = h("section", "pd-json");
  const jsonDetails = h("details", "pd-json__details");
  jsonDetails.append(h("summary", "pd-json__sum", "Edit as JSON"));
  jsonWrap.append(jsonDetails);
  const jsonBanner = h("div", "pd-banner-host");
  const jsonText = h("textarea", "pd-json__text");
  jsonText.spellcheck = false;
  jsonText.rows = 12;
  jsonText.setAttribute("aria-label", "Fixtures JSON");
  const jsonErr = h("p", "pd-error");
  jsonErr.hidden = true;
  let jsonDirty = false;
  jsonText.addEventListener("input", () => { jsonDirty = true; });
  let jsonLoadedRev = 0;
  const jsonShowBanner = (withForce: boolean): void => {
    const b = h("div", "pd-banner");
    b.setAttribute("role", "status");
    b.append(h("span", "pd-banner__text", "Changed since you opened this."));
    const reload = h("button", "pd-link pd-paused-action", "Reload"); reload.type = "button"; paintPaused(reload);
    reload.addEventListener("click", () => {
      api.fixturesGet().then((s) => {
        if (disposed) return;
        st = s; jsonBanner.replaceChildren(); jsonErr.hidden = true; paintJson(true);
      }).catch((e) => { jsonErr.hidden = false; jsonErr.textContent = e instanceof Error ? e.message : "Couldn't reload"; });
    });
    b.append(reload);
    if (withForce) {
      const force = h("button", "pd-link pd-paused-action", "Save anyway"); force.type = "button"; paintPaused(force);
      force.addEventListener("click", () => { void saveJson(true); });
      b.append(force);
    }
    jsonBanner.replaceChildren(b);
  };
  async function saveJson(force: boolean): Promise<void> {
    let res: FixturesSaveResult;
    try { res = await api.fixturesSaveAll(jsonText.value, jsonLoadedRev, force ? true : undefined); }
    catch (e) { res = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    if (disposed) return;
    if (res.ok) {
      if (res.state) st = res.state;
      jsonErr.hidden = true; jsonBanner.replaceChildren();
      paintJson(true);
      for (const rt of runtimes.values()) if (!rt.dirty) paintForm(rt);
    } else if (res.conflict) {
      jsonErr.hidden = true;
      jsonShowBanner(true);
    } else {
      jsonErr.hidden = false;
      jsonErr.textContent = res.error || "Couldn't save";
    }
  }
  const jsonSave = button({ label: "Save", variant: "primary", onClick: () => saveJson(false) });
  jsonDetails.append(
    h("p", "pd-hint", "Keys you remove go back to the emulator's defaults."),
    jsonBanner, jsonText, jsonErr, jsonSave.el,
  );
  jsonDetails.open = true;
  root.append(jsonWrap);

  function paintJson(force = false): void {
    if (!force && jsonDirty) return;
    jsonText.value = JSON.stringify(st.fixtures ?? {}, null, 2);
    jsonDirty = false;
    jsonLoadedRev = st.rev;
  }

  const paintLoadError = (): void => {
    loadError.hidden = !st.error;
    loadError.textContent = st.error ?? "";
  };

  const paintAll = (): void => {
    paintLoadError();
    for (const rt of runtimes.values()) paintForm(rt);
    paintJson(true);
  };

  async function load(): Promise<void> {
    const [s, m, sm] = await Promise.all([
      api.fixturesGet().catch(() => null),
      api.musicStatus().catch(() => null),
      api.simGet().catch(() => null),
    ]);
    if (disposed) return;
    if (s) st = s;
    if (m) music = m;
    sim = sm;
    // A refresh (tab shown again, sim toggled) repaints clean forms only; typed values stay.
    paintLoadError();
    for (const rt of runtimes.values()) if (!rt.dirty) paintForm(rt);
    paintJson();
  }

  unsubs.push(api.onFixturesChanged((s) => {
    if (disposed) return;
    st = s;
    paintLoadError();
    for (const rt of runtimes.values()) {
      if (!rt.dirty) { paintForm(rt); continue; }
      if (FORM_KEYS[rt.def.id].some((k) => s.watchChanged.includes(k))) showBanner(rt, false);
    }
    if (jsonDirty && s.watchChanged.length > 0) jsonShowBanner(false);
    paintJson();
    void api.simGet().then((c) => { if (!disposed) sim = c; }).catch(() => {});
  }));
  unsubs.push(api.onMusicStatus((m) => {
    if (disposed) return;
    music = m;
    liveMusic?.();
  }));

  // Real phone connected: show the banner and disable every save (main refuses them anyway).
  const applyPhone = (p: PhoneLinkStatus | null | undefined): void => {
    if (disposed || !p) return;
    phonePaused = p.state === "connected";
    phoneBanner.hidden = !phonePaused;
    for (const rt of runtimes.values()) { rt.saveBtn.el.disabled = phonePaused; rt.resetBtn.el.disabled = phonePaused; }
    jsonSave.el.disabled = phonePaused;
    for (const b of root.querySelectorAll<HTMLButtonElement>(".pd-paused-action")) paintPaused(b);
  };
  const unsubPhone = api.onPhoneStatus?.(applyPhone);
  if (unsubPhone) unsubs.push(unsubPhone);
  void api.phoneStatus?.().then(applyPhone).catch(() => {});

  void load();

  return {
    el: root,
    refresh: load,
    dispose() { disposed = true; for (const u of unsubs.splice(0)) u(); root.remove(); },
  };
}
