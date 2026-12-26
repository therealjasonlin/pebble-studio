// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPluginsPanel } from "../../src/renderer/components/PluginsPanel.js";
import { NAV_ITEMS } from "../../src/renderer/navItems.js";
import type { PluginRow, PluginListResult } from "../../src/shared/phone.js";

const row = (o: Partial<PluginRow>): PluginRow => ({
  uuid: "u", name: "n", kind: "plugin", sources: [], actions: [], permissions: [],
  configurable: false, inLibrary: false, ...o,
});
const ROWS: PluginRow[] = [
  row({ uuid: "u1", name: "Transit Times", kind: "plugin", sources: ["transit/stop", "transit/line"], actions: ["refresh"], permissions: ["Internet"], configurable: true, inLibrary: true }),
  row({ uuid: "u2", name: "Weather Plus", kind: "app", bundledWith: "Weather Plus watchapp", sources: ["weather/now"], inLibrary: false }),
  row({ uuid: "u3", name: "Calendar", kind: "builtin", sources: ["calendar/event"] }),
];

let studio: Record<string, ReturnType<typeof vi.fn>>;
const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5; i++) await flush(); };

function mount(list: PluginListResult = { rows: ROWS, running: true }) {
  studio = {
    pluginsList: vi.fn(async () => list),
    pluginsInstall: vi.fn(async () => ({ ok: true, name: "X" })),
    pluginsRemove: vi.fn(async () => undefined),
    pluginsOpenSettings: vi.fn(async () => undefined),
    pickPbw: vi.fn(async () => [] as string[]),
    pathForFile: vi.fn((f: File) => `C:\\x\\${f.name}`),
    fixturesGet: vi.fn(async () => ({ fixtures: {}, drafts: {}, rev: 1, watchChanged: [] })),
    onFixturesChanged: vi.fn(() => () => {}),
    musicStatus: vi.fn(async () => ({ enabled: false, running: false, track: null })),
    onMusicStatus: vi.fn(() => () => {}),
    simGet: vi.fn(async () => ({ enabled: false })),
  };
  (window as unknown as { studio: unknown }).studio = studio;
  const openLog = vi.fn();
  const panel = createPluginsPanel(studio as never, { openLog });
  document.body.replaceChildren(panel.el);
  return { panel, openLog };
}

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => { document.body.innerHTML = ""; });

describe("plugins tab", () => {
  it("nav rail has Plugins between Apps and Capture", () => {
    const ids = NAV_ITEMS.map((i) => i.id);
    expect(ids.indexOf("plugins")).toBe(ids.indexOf("apps") + 1);
    expect(ids.indexOf("capture")).toBe(ids.indexOf("plugins") + 1);
    expect(NAV_ITEMS.find((i) => i.id === "plugins")).toEqual({ id: "plugins", label: "Plugins", icon: "plug" });
  });

  it("renders three groups from list rows", async () => {
    const { panel } = mount();
    await panel.refresh();
    const heads = [...panel.el.querySelectorAll(".plug-group__head")].map((h) => h.textContent);
    expect(heads).toEqual(["Your plugins 1", "Come with your apps 1", "Built in 1"]);
    const mine = panel.el.querySelector('[data-uuid="u1"]')!;
    expect(mine.textContent).toContain("Transit Times");
    expect(mine.querySelectorAll(".plug-chip")).toHaveLength(2);
    expect(mine.textContent).toContain("1 action");
    expect(mine.textContent).toContain("Internet");
    expect(mine.querySelector('[aria-label="Settings for Transit Times"]')).not.toBeNull();
    expect(mine.querySelector(".ui-hold")).not.toBeNull();
  });

  it("settings and open log call through", async () => {
    const { panel, openLog } = mount();
    await panel.refresh();
    panel.el.querySelector<HTMLElement>('[aria-label="Settings for Transit Times"]')!.click();
    expect(studio.pluginsOpenSettings).toHaveBeenCalledWith("u1");
    panel.el.querySelector<HTMLElement>('[data-uuid="u1"] .plug-log')!.click();
    expect(openLog).toHaveBeenCalledWith("u1", "Transit Times");
  });

  it("plugin settings button is disabled with the paused text while a real phone is connected", async () => {
    let phoneCb: (s: { state: string }) => void = () => {};
    const { panel } = mount();
    // mount() built the panel already; re-create it with a phone subscription.
    Object.assign(studio, { onPhoneStatus: vi.fn((cb: (s: { state: string }) => void) => { phoneCb = cb; return () => {}; }),
      phoneStatus: vi.fn(async () => ({ state: "connected" })) });
    panel.dispose();
    const p2 = createPluginsPanel(studio as never, { openLog: vi.fn() });
    document.body.replaceChildren(p2.el);
    await p2.refresh();
    await settle();
    const gear = () => p2.el.querySelector<HTMLButtonElement>('[aria-label="Settings for Transit Times"]')!;
    expect(gear().disabled).toBe(true);
    expect(gear().title).toBe("Your phone is connected, so Studio's built-in phone is paused. Disconnect it to use this.");
    phoneCb({ state: "idle" });
    expect(gear().disabled).toBe(false);
    expect(gear().title).toBe("");
  });

  it("a rejected settings open is shown as a toast, minus Electron's remote-method prefix", async () => {
    const { panel } = mount();
    await panel.refresh();
    studio.pluginsOpenSettings.mockRejectedValueOnce(
      new Error("Error invoking remote method 'plugins:openSettings': Error: Start the emulator to open settings."));
    panel.el.querySelector<HTMLElement>('[aria-label="Settings for Transit Times"]')!.click();
    await settle();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Start the emulator to open settings.");
  });

  it("app-bundled row has hint and no remove control", async () => {
    const { panel } = mount();
    await panel.refresh();
    const r = panel.el.querySelector('[data-uuid="u2"]')!;
    expect(r.textContent).toContain("Comes with Weather Plus watchapp");
    expect(r.textContent).toContain("Remove the app in Apps to remove its plugin");
    expect(r.querySelector(".ui-hold")).toBeNull();
    expect(panel.el.querySelector('[data-uuid="u3"] .ui-hold')).toBeNull();
  });

  it("install error shows toast with controller text", async () => {
    const { panel } = mount();
    await panel.refresh();
    studio.pickPbw.mockResolvedValue(["C:\\a.pbw"]);
    studio.pluginsInstall.mockResolvedValue({ ok: false, error: "That app has no plugin" });
    panel.el.querySelector<HTMLElement>(".plug-pick")!.click();
    await settle();
    expect(studio.pluginsInstall).toHaveBeenCalledWith("C:\\a.pbw");
    expect(document.querySelector(".toast")!.textContent).toContain("That app has no plugin");
  });

  // D4: a multi-file install shows progress, and a second pick waits for the first.
  it("shows install progress per file, then restores the zone", async () => {
    const { panel } = mount();
    await panel.refresh();
    const gates: Array<() => void> = [];
    studio.pluginsInstall.mockImplementation(() => new Promise((r) => gates.push(() => r({ ok: true, name: "X" }))));
    studio.pickPbw.mockResolvedValue(["C:\\a.pbw", "C:\\b.pbw"]);
    const pick = panel.el.querySelector<HTMLButtonElement>(".plug-pick")!;
    const label = panel.el.querySelector<HTMLElement>(".plug-drop__label")!;
    const idle = label.textContent;
    pick.click();
    await settle();
    expect(label.textContent).toBe("Installing 1 of 2…");
    expect(pick.disabled).toBe(true);
    gates.shift()!();
    await settle();
    expect(label.textContent).toBe("Installing 2 of 2…");
    gates.shift()!();
    await settle();
    expect(label.textContent).toBe(idle);
    expect(pick.disabled).toBe(false);
  });

  it("files dropped while an install runs are installed after it, one at a time", async () => {
    const { panel } = mount();
    await panel.refresh();
    const gates: Array<() => void> = [];
    let inFlight = 0, maxInFlight = 0;
    studio.pluginsInstall.mockImplementation(() => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((r) => gates.push(() => { inFlight--; r({ ok: true, name: "X" }); }));
    });
    studio.pickPbw.mockResolvedValueOnce(["C:\\a.pbw"]).mockResolvedValueOnce(["C:\\b.pbw"]);
    const pick = panel.el.querySelector<HTMLButtonElement>(".plug-pick")!;
    pick.click();
    await settle();
    pick.disabled = false; // a drop needs no button: simulate the second request arriving anyway
    pick.click();
    await settle();
    expect(studio.pluginsInstall).toHaveBeenCalledTimes(1);
    while (gates.length) { gates.shift()!(); await settle(); }
    expect(studio.pluginsInstall).toHaveBeenCalledTimes(2);
    expect(studio.pluginsInstall).toHaveBeenLastCalledWith("C:\\b.pbw");
    expect(maxInFlight).toBe(1);
  });

  it("not running shows the start hint", async () => {
    const { panel } = mount({ rows: [], running: false });
    await panel.refresh();
    expect(panel.el.textContent).toContain("Start the emulator to see its plugins.");
    expect(panel.el.querySelector(".plug-group")).toBeNull();
  });

  it("segment switches to the phone data mount", async () => {
    const { panel } = mount();
    await panel.refresh();
    expect(panel.phoneDataEl.hidden).toBe(true);
    panel.showPhoneData();
    expect(panel.phoneDataEl.hidden).toBe(false);
    expect(panel.el.querySelector<HTMLElement>(".plug-installed")!.hidden).toBe(true);
  });

  it("plugins refresh without fixture change skips phone refresh", async () => {
    const fxCbs: ((s: unknown) => void)[] = [];
    const fxCb = (s: unknown) => fxCbs.forEach((f) => f(s));
    const { panel } = mount();
    studio.onFixturesChanged = vi.fn((cb: (s: unknown) => void) => { fxCbs.push(cb); return () => {}; });
    const p2 = createPluginsPanel(studio as never, { openLog: vi.fn() });
    document.body.replaceChildren(p2.el);
    void panel;
    p2.showPhoneData();
    await settle();
    const base = studio.fixturesGet.mock.calls.length;
    await p2.refresh();
    await settle();
    expect(studio.fixturesGet.mock.calls.length).toBe(base);
    fxCb({ fixtures: {}, drafts: {}, rev: 2, watchChanged: [] });
    await p2.refresh();
    await settle();
    expect(studio.fixturesGet.mock.calls.length).toBe(base + 1);
    await p2.refresh();
    await settle();
    expect(studio.fixturesGet.mock.calls.length).toBe(base + 1);
  });

  it("plugins empty state", async () => {
    const { panel } = mount({ rows: [], running: true });
    await panel.refresh();
    expect(panel.el.textContent).toContain("No plugins yet. Drop a .pbw with a plugin to add one.");
  });

  it("pickPbw rejection shows an error", async () => {
    const { panel } = mount();
    await panel.refresh();
    studio.pickPbw.mockRejectedValue(new Error("Error invoking remote method 'plugins:pick': Error: Couldn't open the file picker."));
    panel.el.querySelector<HTMLElement>(".plug-pick")!.click();
    await settle();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Couldn't open the file picker.");
  });

  it("refresh also refreshes the Phone data view once it exists (after a fixture change)", async () => {
    const fxCbs: ((s: unknown) => void)[] = [];
    const fxCb = (s: unknown) => fxCbs.forEach((f) => f(s));
    mount();
    studio.onFixturesChanged = vi.fn((cb: (s: unknown) => void) => { fxCbs.push(cb); return () => {}; });
    const panel = createPluginsPanel(studio as never, { openLog: vi.fn() });
    document.body.replaceChildren(panel.el);
    panel.showPhoneData();
    await settle();
    fxCb({ fixtures: {}, drafts: {}, rev: 5, watchChanged: [] });
    const before = studio.fixturesGet.mock.calls.length;
    await panel.refresh();
    await settle();
    expect(studio.fixturesGet.mock.calls.length).toBeGreaterThan(before);
  });
});
