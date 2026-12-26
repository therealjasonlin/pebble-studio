// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPhoneDataView } from "../../src/renderer/components/PhoneDataView.js";
import { createPluginsPanel } from "../../src/renderer/components/PluginsPanel.js";
import type { FixturesState, MusicStatus, PhoneLinkStatus } from "../../src/shared/phone.js";

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };

const state = (o: Partial<FixturesState> = {}): FixturesState => ({
  fixtures: {}, drafts: {}, rev: 1, watchChanged: [], ...o,
});

let fixturesCb: (s: FixturesState) => void = () => {};
let musicCb: (s: MusicStatus) => void = () => {};
let phoneCb: (s: PhoneLinkStatus) => void = () => {};
let api: Record<string, ReturnType<typeof vi.fn>>;

async function mount(st: FixturesState = state(), music: MusicStatus = { enabled: false, running: false, track: null }, sim = { enabled: false }) {
  api = {
    fixturesGet: vi.fn(async () => st),
    fixturesSaveForm: vi.fn(async () => ({ ok: true, state: { ...st, rev: st.rev + 1 } })),
    fixturesSaveAll: vi.fn(async () => ({ ok: true, state: { ...st, rev: st.rev + 1 } })),
    onFixturesChanged: vi.fn((cb) => { fixturesCb = cb; return () => {}; }),
    musicSetEnabled: vi.fn(async (on: boolean) => ({ ...music, enabled: on })),
    musicStatus: vi.fn(async () => music),
    onMusicStatus: vi.fn((cb) => { musicCb = cb; return () => {}; }),
    simGet: vi.fn(async () => sim),
    phoneStatus: vi.fn(async () => ({ state: "idle" })),
    onPhoneStatus: vi.fn((cb) => { phoneCb = cb; return () => {}; }),
  };
  const view = createPhoneDataView(api as never);
  document.body.replaceChildren(view.el);
  await settle();
  return view;
}
const form = (id: string) => document.querySelector<HTMLElement>(`[data-form="${id}"]`)!;
const field = (id: string, name: string) => form(id).querySelector<HTMLInputElement>(`[data-field="${name}"]`)!;
const type = (el: HTMLInputElement, v: string) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
const btn = (root: HTMLElement, text: string) =>
  Array.from(root.querySelectorAll<HTMLElement>("button")).find((b) => b.textContent?.trim() === text)!;

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => { document.body.innerHTML = ""; });

describe("PhoneDataView", () => {
  it("phone data banner and disabled saves while connected", async () => {
    await mount();
    const banner = () => document.querySelector<HTMLElement>(".pd-phone-banner")!;
    const saves = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .filter((b) => b.textContent?.trim() === "Save" || b.textContent?.trim() === "Reset to defaults");
    expect(banner().hidden).toBe(true);
    expect(saves().length).toBeGreaterThan(6);
    expect(saves().every((b) => !b.disabled)).toBe(true);
    phoneCb({ state: "connected", label: "Pixel 8" });
    expect(banner().hidden).toBe(false);
    expect(banner().textContent).toBe("Your phone is connected, so this data is paused.");
    expect(saves().every((b) => b.disabled)).toBe(true);
    // A repaint (watch change) keeps them disabled.
    fixturesCb(state({ rev: 2, watchChanged: ["phone/phone_state"] }));
    await settle();
    expect(saves().every((b) => b.disabled)).toBe(true);
    phoneCb({ state: "idle" });
    expect(banner().hidden).toBe(true);
    expect(saves().every((b) => !b.disabled)).toBe(true);
  });

  it("conflict Save anyway and Reload are disabled while connected", async () => {
    await mount(state({ rev: 3 }));
    type(field("phone", "battery"), "55");
    api.fixturesSaveForm.mockResolvedValueOnce({ ok: false, conflict: ["phone/phone_state"] });
    btn(form("phone"), "Save").click();
    await settle();
    const ta = document.querySelector<HTMLTextAreaElement>(".pd-json textarea")!;
    ta.value = "{}"; ta.dispatchEvent(new Event("input", { bubbles: true }));
    api.fixturesSaveAll.mockResolvedValueOnce({ ok: false, conflict: ["x"] });
    btn(document.querySelector<HTMLElement>(".pd-json")!, "Save").click();
    await settle();
    const actions = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".pd-banner button"))
      .filter((b) => b.textContent === "Save anyway" || b.textContent === "Reload");
    expect(actions()).toHaveLength(4);
    expect(actions().every((b) => !b.disabled)).toBe(true);
    phoneCb({ state: "connected", label: "Pixel 8" });
    expect(actions().every((b) => b.disabled && b.title === "Your phone is connected, so Studio's built-in phone is paused. Disconnect it to use this.")).toBe(true);
    phoneCb({ state: "idle" });
    expect(actions().every((b) => !b.disabled && b.title === "")).toBe(true);
    // A banner built while connected starts disabled.
    phoneCb({ state: "connected" });
    type(field("music", "title"), "x");
    fixturesCb(state({ rev: 4, watchChanged: ["music/track"] }));
    await settle();
    const r = btn(form("music"), "Reload");
    expect(r.disabled).toBe(true);
  });

  it("bad JSON shows error and keeps text", async () => {
    await mount();
    api.fixturesSaveAll.mockResolvedValueOnce({ ok: false, error: "Unexpected token" });
    const ta = document.querySelector<HTMLTextAreaElement>(".pd-json textarea")!;
    ta.value = "{ nope";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    btn(document.querySelector<HTMLElement>(".pd-json")!, "Save").click();
    await settle();
    expect(api.fixturesSaveAll).toHaveBeenCalledWith("{ nope", 1, undefined);
    expect(document.querySelector(".pd-json .pd-error")!.textContent).toBe("Unexpected token");
    expect(ta.value).toBe("{ nope");
  });

  it("watch change while dirty shows banner", async () => {
    await mount();
    type(field("music", "title"), "My song");
    fixturesCb(state({ rev: 2, watchChanged: ["music/track"] }));
    await settle();
    expect(form("music").querySelector(".pd-banner")!.textContent).toContain("Changed since you opened this.");
    expect(field("music", "title").value).toBe("My song");
  });

  it("clean form refreshes on change", async () => {
    await mount();
    expect(field("phone", "battery").value).toBe("87");
    fixturesCb(state({ rev: 2, drafts: { phone: { battery: 42, wifi: true, cell: "LTE", mobileData: false } }, watchChanged: ["phone/phone_state"] }));
    await settle();
    expect(field("phone", "battery").value).toBe("42");
    expect(form("phone").querySelector(".pd-banner")).toBeNull();
  });

  it("reset sends saveForm(form, null)", async () => {
    await mount(state({ rev: 5 }));
    btn(form("phone"), "Reset to defaults").click();
    await settle();
    expect(api.fixturesSaveForm).toHaveBeenCalledWith("phone", null, 5, undefined);
  });

  it("save sends the draft and a conflict offers Save anyway", async () => {
    await mount(state({ rev: 3 }));
    type(field("phone", "battery"), "55");
    api.fixturesSaveForm.mockResolvedValueOnce({ ok: false, conflict: ["phone/phone_state"] });
    btn(form("phone"), "Save").click();
    await settle();
    expect(api.fixturesSaveForm).toHaveBeenCalledWith("phone", { battery: 55, wifi: true, cell: "5G", mobileData: false }, 3, undefined);
    expect(form("phone").querySelector(".pd-banner")!.textContent).toContain("Changed since you opened this.");
    btn(form("phone"), "Save anyway").click();
    await settle();
    expect(api.fixturesSaveForm).toHaveBeenLastCalledWith("phone", expect.objectContaining({ battery: 55 }), 3, true);
  });

  it("music form explains which watch app shows what", async () => {
    await mount();
    expect(form("music").textContent).toContain(
      "Watch apps that use the Music plugin show this track. The watch's Music app shows music only from \u201CUse music playing on this PC\u201D.");
  });

  it("pc music switch disables music fields and shows live track", async () => {
    await mount(state(), { enabled: true, running: true, track: { title: "Live", artist: "Band", album: "LP", playing: true } });
    expect(field("music", "title").disabled).toBe(true);
    expect(field("music", "title").value).toBe("Live");
    expect(form("music").textContent).toContain("Shows what's playing on this PC on the emulated watch.");
    musicCb({ enabled: true, running: true, track: null });
    await settle();
    expect(form("music").textContent).toContain("Nothing playing");
  });

  it("music form is read-only while PC music is on: Save and Reset are hidden and nothing is saved", async () => {
    await mount(state(), { enabled: true, running: true, track: { title: "Live", artist: "Band", album: "LP", playing: true } });
    expect(btn(form("music"), "Save").hidden).toBe(true);
    expect(btn(form("music"), "Reset to defaults").hidden).toBe(true);
    musicCb({ enabled: false, running: false, track: null });
    await settle();
    expect(btn(form("music"), "Save").hidden).toBe(false);
    musicCb({ enabled: true, running: true, track: null });
    await settle();
    expect(btn(form("music"), "Save").hidden).toBe(true);
    btn(form("music"), "Save").click();
    await settle();
    expect(api.fixturesSaveForm).not.toHaveBeenCalled();
  });

  it("music switch calls musicSetEnabled", async () => {
    await mount();
    form("music").querySelector<HTMLElement>(".ui-switch__btn")!.click();
    await settle();
    expect(api.musicSetEnabled).toHaveBeenCalledWith(true);
    expect(field("music", "title").disabled).toBe(true);
  });

  it("fixture load error shows inline", async () => {
    await mount(state({ error: "fixtures.json line 3: bad" }));
    expect(document.querySelector(".pd-load-error")!.textContent).toBe("fixtures.json line 3: bad");
  });

  it("uses emulator defaults from fixtures when no draft", async () => {
    await mount(state({ fixtures: { "phone/phone_state": [{ instanceId: "phone", properties: {
      battery_level: { numericValue: { value: 12 } }, cell: { shortText: { text: "3G" } },
      wifi: { boolean: { value: false } }, mobile_data: { boolean: { value: true } } } }] } }));
    expect(field("phone", "battery").value).toBe("12");
    expect(field("phone", "cell").value).toBe("3G");
  });

  it("weather follows the sim when it is on", async () => {
    const view = await mount(state(), undefined, { enabled: true });
    expect(form("weather").textContent).toContain("Follows Simulated location and weather in Emulator");
    expect(form("weather").querySelector("input")).toBeNull();
    view.dispose();
  });

  it("calendar rows add and delete, and save as drafts", async () => {
    await mount();
    btn(form("calendar"), "Add event").click();
    type(form("calendar").querySelector<HTMLInputElement>('[data-field="name"]')!, "Standup");
    btn(form("calendar"), "Save").click();
    await settle();
    const call = api.fixturesSaveForm.mock.calls.at(-1)!;
    expect(call[0]).toBe("calendar");
    expect(call[1][0]).toMatchObject({ name: "Standup", allDay: false });
    btn(form("calendar"), "Add event").click();
    expect(form("calendar").querySelectorAll('[data-field="name"]').length).toBe(1);
    btn(form("calendar"), "Add event").click();
    expect(form("calendar").querySelectorAll('[aria-label="Delete event"]').length).toBe(2);
    type(form("calendar").querySelectorAll<HTMLInputElement>('[data-field="name"]')[1], "Second");
    form("calendar").querySelector<HTMLElement>('[aria-label="Delete event"]')!.click();
    const left = form("calendar").querySelectorAll<HTMLInputElement>('[data-field="name"]');
    expect(left.length).toBe(1);
    expect(left[0].value).toBe("Second");
    expect(form("calendar").querySelectorAll('[aria-label="Delete event"]').length).toBe(1);
  });

  it("untrusted text goes through textContent", async () => {
    await mount(state({ drafts: { notifications: [{ app: "<img src=x onerror=1>", title: "t", body: "b", color: "#000000" }] } }));
    expect(form("notifications").querySelector("img")).toBeNull();
    expect(form("notifications").querySelector<HTMLInputElement>('[data-field="app"]')!.value).toBe("<img src=x onerror=1>");
  });

  it("is mounted lazily by the plugins panel", async () => {
    const studio = { pluginsList: vi.fn(async () => ({ rows: [], running: true })), pluginsInstall: vi.fn(), pluginsRemove: vi.fn(),
      pluginsOpenSettings: vi.fn(), pickPbw: vi.fn(), pathForFile: vi.fn(),
      fixturesGet: vi.fn(async () => state()), onFixturesChanged: vi.fn(() => () => {}), musicStatus: vi.fn(async () => ({ enabled: false, running: false, track: null })),
      onMusicStatus: vi.fn(() => () => {}), simGet: vi.fn(async () => ({ enabled: false })) };
    const panel = createPluginsPanel(studio as never, { openLog: vi.fn() });
    document.body.replaceChildren(panel.el);
    expect(studio.fixturesGet).not.toHaveBeenCalled();
    panel.showPhoneData();
    await settle();
    expect(studio.fixturesGet).toHaveBeenCalled();
    expect(panel.phoneDataEl.querySelector('[data-form="phone"]')).not.toBeNull();
  });
});

describe("PhoneDataView: base rev after watch changes", () => {
  it("dirty form saves with the load-time rev, conflict offers Save anyway", async () => {
    await mount(state({ rev: 3 }));
    type(field("music", "title"), "Mine");
    fixturesCb(state({ rev: 9, watchChanged: ["music/track"] }));
    await settle();
    api.fixturesSaveForm.mockResolvedValueOnce({ ok: false, conflict: ["music/track"] });
    btn(form("music"), "Save").click();
    await settle();
    expect(api.fixturesSaveForm).toHaveBeenLastCalledWith("music", expect.objectContaining({ title: "Mine" }), 3, undefined);
    btn(form("music"), "Save anyway").click();
    await settle();
    expect(api.fixturesSaveForm).toHaveBeenLastCalledWith("music", expect.objectContaining({ title: "Mine" }), 3, true);
  });

  it("dirty JSON gets the banner, keeps text, saves with load-time rev", async () => {
    await mount(state({ rev: 3 }));
    const ta = document.querySelector<HTMLTextAreaElement>(".pd-json textarea")!;
    ta.value = '{"a":[]}';
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    fixturesCb(state({ rev: 9, watchChanged: ["music/track"] }));
    await settle();
    expect(document.querySelector(".pd-json .pd-banner")!.textContent).toContain("Changed since you opened this.");
    expect(ta.value).toBe('{"a":[]}');
    btn(document.querySelector<HTMLElement>(".pd-json")!, "Save").click();
    await settle();
    expect(api.fixturesSaveAll).toHaveBeenLastCalledWith('{"a":[]}', 3, undefined);
  });

  it("a failed forced JSON save shows the error inline", async () => {
    await mount(state({ rev: 3 }));
    const json = document.querySelector<HTMLElement>(".pd-json")!;
    api.fixturesSaveAll.mockResolvedValueOnce({ ok: false, conflict: ["music/track"] });
    btn(json, "Save").click();
    await settle();
    api.fixturesSaveAll.mockResolvedValueOnce({ ok: false, error: "Disk full" });
    btn(json, "Save anyway").click();
    await settle();
    expect(api.fixturesSaveAll).toHaveBeenLastCalledWith(expect.any(String), 3, true);
    expect(json.querySelector(".pd-error")!.textContent).toBe("Disk full");
  });
});

describe("PhoneDataView: polish", () => {
  it("JSON save repaints only clean forms", async () => {
    await mount(state({ rev: 3 }));
    type(field("phone", "cell"), "LTE-typed");
    const ta = document.querySelector<HTMLTextAreaElement>(".pd-json textarea")!;
    ta.value = "{}";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    btn(document.querySelector<HTMLElement>(".pd-json")!, "Save").click();
    await settle();
    expect(api.fixturesSaveAll).toHaveBeenCalled();
    expect(field("phone", "cell").value).toBe("LTE-typed");
    // a clean form still repaints
    expect(field("weather", "name").value).toBe("Palo Alto");
  });

  it("turning PC music on with dirty Music fields keeps them until confirmed", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    await mount();
    type(field("music", "title"), "Typed title");
    const sw = form("music").querySelector<HTMLElement>(".ui-switch__btn")!;
    sw.click();
    await settle();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(api.musicSetEnabled).not.toHaveBeenCalled();
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(field("music", "title").value).toBe("Typed title");
    expect(field("music", "title").disabled).toBe(false);
    // confirming goes ahead
    confirmSpy.mockReturnValue(true);
    sw.click();
    await settle();
    expect(api.musicSetEnabled).toHaveBeenCalledWith(true);
    confirmSpy.mockRestore();
  });

  it("after confirming PC music on, switching it off repaints the form and the next enable does not prompt", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    await mount(state(), { enabled: false, running: false, track: { title: "PC Song", artist: "PC Band", album: "PC LP", playing: true } });
    type(field("music", "title"), "Typed title");
    const sw = form("music").querySelector<HTMLElement>(".ui-switch__btn")!;
    sw.click(); await settle();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(field("music", "title").value).toBe("PC Song");
    sw.click(); await settle(); // off again
    expect(api.musicSetEnabled).toHaveBeenLastCalledWith(false);
    fixturesCb(state({ rev: 2 })); // a later broadcast must repaint: the form is no longer dirty
    expect(field("music", "title").value).not.toBe("PC Song");
    sw.click(); await settle(); // on again with nothing typed
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();
  });

  it("PC music on a clean Music form needs no confirm", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    await mount();
    form("music").querySelector<HTMLElement>(".ui-switch__btn")!.click();
    await settle();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(api.musicSetEnabled).toHaveBeenCalledWith(true);
    confirmSpy.mockRestore();
  });

  it("the PC-music switch shows the WSL refusal and stays off", async () => {
    await mount();
    api.musicSetEnabled.mockResolvedValueOnce({ enabled: false, running: false, track: null, error: "Music from this PC needs the native Windows backend." });
    const sw = form("music").querySelector<HTMLElement>(".ui-switch__btn")!;
    sw.click();
    await settle();
    expect(form("music").textContent).toContain("Music from this PC needs the native Windows backend.");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(field("music", "title").disabled).toBe(false);
  });

  it("sim toggle refreshes the Weather form", async () => {
    const view = await mount();
    expect(field("weather", "name")).not.toBeNull();
    api.simGet.mockResolvedValue({ enabled: true });
    await view.refresh();
    expect(form("weather").textContent).toContain("Follows Simulated location and weather in Emulator");
    expect(field("weather", "name")).toBeNull();
    api.simGet.mockResolvedValue({ enabled: false });
    await view.refresh();
    expect(field("weather", "name")).not.toBeNull();
  });

  it("refresh keeps a dirty form's typed value", async () => {
    const view = await mount();
    type(field("phone", "cell"), "Typed");
    await view.refresh();
    expect(field("phone", "cell").value).toBe("Typed");
  });

  it("fixtures state.error shows inline and clears when it goes away", async () => {
    await mount();
    fixturesCb(state({ rev: 2, error: "fixtures.json line 3: bad" }));
    await settle();
    const le = document.querySelector<HTMLElement>(".pd-load-error")!;
    expect(le.hidden).toBe(false);
    expect(le.textContent).toBe("fixtures.json line 3: bad");
    fixturesCb(state({ rev: 3 }));
    await settle();
    expect(le.hidden).toBe(true);
  });

  it("a save the main process rejects for its shape shows the error inline", async () => {
    await mount();
    type(field("phone", "cell"), "x");
    api.fixturesSaveForm.mockResolvedValueOnce({ ok: false, error: "Phone data has the wrong shape." });
    btn(form("phone"), "Save").click();
    await settle();
    expect(form("phone").querySelector(".pd-error:not([hidden])")!.textContent).toBe("Phone data has the wrong shape.");
  });
});
