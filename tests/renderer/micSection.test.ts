// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMicSection, type MicApi } from "../../src/renderer/components/MicSection.js";
import type { MicStatus, MicPermissionRow } from "../../src/shared/phone.js";

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function mkApi(over: Partial<MicApi> = {}, rows: MicPermissionRow[] = []) {
  let cb: ((s: MicStatus) => void) | null = null;
  const unsub = vi.fn();
  const api: MicApi = {
    micStart: vi.fn(async (source) => ({ running: true, source }) as MicStatus),
    micStop: vi.fn(async () => ({ running: false, source: null }) as MicStatus),
    micStatus: vi.fn(async () => ({ running: false, source: null }) as MicStatus),
    onMicStatus: vi.fn((f) => { cb = f; return unsub; }),
    micPickWav: vi.fn(async () => "C:/a.wav"),
    micPermissions: vi.fn(async () => rows),
    micSetPermission: vi.fn(async () => undefined),
    ...over,
  };
  return { api, emit: (s: MicStatus) => cb?.(s), unsub };
}

const btn = (root: HTMLElement, text: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const pick = (root: HTMLElement, label: string): void => {
  const r = [...root.querySelectorAll<HTMLElement>('[role="radio"]')].find((e) => e.textContent?.trim() === label);
  r!.click();
};

let stopTrack: ReturnType<typeof vi.fn>;
beforeEach(() => {
  stopTrack = vi.fn();
  const stream = { getTracks: () => [{ stop: stopTrack }] };
  (navigator as unknown as { mediaDevices: unknown }).mediaDevices = { getUserMedia: vi.fn(async () => stream) };
  class FakeCtx {
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 0, getByteTimeDomainData(a: Uint8Array) { a.fill(128); }, disconnect() {} }; }
    close() { return Promise.resolve(); }
  }
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeCtx;
});
afterEach(() => { vi.restoreAllMocks(); });

describe("MicSection", () => {
  it("basalt shows the mic-boards note only", async () => {
    const { api } = mkApi();
    const s = createMicSection(api, () => "basalt");
    await flush();
    expect(s.el.textContent).toContain("The microphone is on Time 2, Round 2 and Pebble 2 Duo.");
    expect(s.el.querySelector('[role="radiogroup"]')).toBeNull();
    expect(btn(s.el, "Start")).toBeUndefined();
    s.dispose();
  });

  it("onBoardChange swaps between note and controls", async () => {
    const { api } = mkApi();
    let board: string | null = "basalt";
    const s = createMicSection(api, () => board);
    board = "emery"; s.onBoardChange(board);
    expect(s.el.querySelector('[role="radiogroup"]')).not.toBeNull();
    s.dispose();
  });

  it("volume shown for tone and noise, hidden for pc mic and wav", async () => {
    const { api } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    const vol = (): boolean => s.el.textContent!.includes("Volume");
    expect(vol()).toBe(false); // default PC mic
    pick(s.el, "Tone"); expect(vol()).toBe(true);
    expect(s.el.textContent).toContain("Pitch");
    pick(s.el, "WAV file"); expect(vol()).toBe(false);
    expect(btn(s.el, "Choose file")).toBeDefined();
    expect(s.el.textContent).toContain("Loop");
    pick(s.el, "Noise"); expect(vol()).toBe(true);
    expect(s.el.textContent).not.toContain("Pitch");
    s.dispose();
  });

  it("PC mic Start needs a confirm click", async () => {
    const { api } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    btn(s.el, "Start")!.click();
    expect(api.micStart).not.toHaveBeenCalled();
    btn(s.el, "Confirm start")!.click();
    await flush();
    expect(api.micStart).toHaveBeenCalledWith({ kind: "live" });
    s.dispose();
  });

  it("tone Start sends hz and volume without a confirm", async () => {
    const { api } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    pick(s.el, "Tone");
    btn(s.el, "Start")!.click();
    await flush();
    expect(api.micStart).toHaveBeenCalledWith({ kind: "tone", hz: 440, volume: 50 });
    s.dispose();
  });

  it("banner appears only when status says live running, and disappears on stopped status", async () => {
    const { api, emit } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    const banner = (): boolean => s.el.textContent!.includes("Listening to your microphone");
    expect(banner()).toBe(false);
    emit({ running: true, source: { kind: "tone", hz: 440, volume: 50 } });
    expect(banner()).toBe(false);
    emit({ running: true, source: { kind: "live" } });
    expect(banner()).toBe(true);
    expect(btn(s.el, "Stop")).toBeDefined();
    emit({ running: false, source: null });
    expect(banner()).toBe(false);
    s.dispose();
  });

  it("clicking Start does not show the banner until the status says so", async () => {
    const { api } = mkApi({ micStart: vi.fn(async () => ({ running: false, source: null, error: "No device" }) as MicStatus) });
    const s = createMicSection(api, () => "emery");
    await flush();
    btn(s.el, "Start")!.click(); btn(s.el, "Confirm start")!.click();
    await flush();
    expect(s.el.textContent).not.toContain("Listening to your microphone");
    expect(s.el.textContent).toContain("No device");
    s.dispose();
  });

  it("meter tracks are stopped when status goes not running", async () => {
    const { api, emit } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    emit({ running: true, source: { kind: "live" } });
    await flush();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stopTrack).not.toHaveBeenCalled();
    emit({ running: false, source: null });
    expect(stopTrack).toHaveBeenCalled();
    s.dispose();
  });

  it("tracks stop on board change and dispose", async () => {
    const { api, emit, unsub } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    emit({ running: true, source: { kind: "live" } }); await flush();
    s.onBoardChange("basalt");
    expect(stopTrack).toHaveBeenCalledTimes(1);
    s.onBoardChange("gabbro");
    emit({ running: true, source: { kind: "live" } }); await flush();
    s.dispose();
    expect(stopTrack).toHaveBeenCalledTimes(2);
    expect(unsub).toHaveBeenCalled();
  });

  it("stream granted after the status already stopped is released", async () => {
    const { api, emit } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    emit({ running: true, source: { kind: "live" } });
    emit({ running: false, source: null });
    await flush();
    expect(stopTrack).toHaveBeenCalled();
    s.dispose();
  });

  it("renders error text via textContent", async () => {
    const { api, emit } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    emit({ running: false, source: null, error: "<img src=x>" });
    expect(s.el.querySelector("img")).toBeNull();
    expect(s.el.textContent).toContain("<img src=x>");
    s.dispose();
  });

  it("permission switch calls micSetPermission grant/deny; reset calls default", async () => {
    const rows: MicPermissionRow[] = [{ uuid: "u1", name: "<b>Voice</b>", permission: "grant" }];
    const { api } = mkApi({
      micSetPermission: vi.fn(async (_u, p) => { rows[0] = { ...rows[0], permission: p }; }),
    }, rows);
    const s = createMicSection(api, () => "emery");
    await flush();
    expect(s.el.querySelector("b")).toBeNull();
    const sw = s.el.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    sw.click(); await flush();
    expect(api.micSetPermission).toHaveBeenCalledWith("u1", "deny");
    s.el.querySelector<HTMLButtonElement>('[role="switch"]')!.click(); await flush();
    expect(api.micSetPermission).toHaveBeenLastCalledWith("u1", "grant");
    btn(s.el, "Reset to default")!.click(); await flush();
    expect(api.micSetPermission).toHaveBeenLastCalledWith("u1", "default");
    s.dispose();
  });

  it("shows the empty state for app access", async () => {
    const { api } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    expect(s.el.textContent).toContain("App access");
    expect(s.el.textContent).toContain("No installed apps ask for the microphone.");
    s.dispose();
  });

  it("mic section shows the privacy note", async () => {
    const { api } = mkApi();
    const s = createMicSection(api, () => "emery");
    await flush();
    expect(s.el.textContent).toContain("Sound goes to the emulator only, never anywhere else.");
    s.dispose();
  });

  it("mic access switch shows Allowed / Denied", async () => {
    const rows: MicPermissionRow[] = [{ uuid: "u1", name: "Voice", permission: "grant" }];
    const { api } = mkApi({
      micSetPermission: vi.fn(async (_u, p) => { rows[0] = { ...rows[0], permission: p }; }),
    }, rows);
    const s = createMicSection(api, () => "emery");
    await flush();
    const word = () => s.el.querySelector(".mic-perm-row .ui-switch__word")!.textContent;
    expect(word()).toBe("Allowed");
    s.el.querySelector<HTMLButtonElement>('[role="switch"]')!.click(); await flush();
    expect(word()).toBe("Denied");
    s.dispose();
  });
});
