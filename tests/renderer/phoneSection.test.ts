// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { createPhoneSection, type PhoneApi } from "../../src/renderer/components/PhoneSection.js";
import type { PhoneLinkStatus } from "../../src/shared/phone.js";

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const BLURB = "Connect your own phone to the emulator, so you can install watchfaces from the Pebble app.";
const LINK = "https://developer.android.com/tools/releases/platform-tools";

function mkApi(initial: PhoneLinkStatus = { state: "idle" }) {
  let cb: ((s: PhoneLinkStatus) => void) | null = null;
  const unsub = vi.fn();
  const api: PhoneApi = {
    phoneStatus: vi.fn(async () => initial),
    phoneConnectUsb: vi.fn(async () => ({ state: "waiting" }) as PhoneLinkStatus),
    phoneDisconnect: vi.fn(async () => ({ state: "idle" }) as PhoneLinkStatus),
    phonePickAdb: vi.fn(async () => ({ state: "idle" }) as PhoneLinkStatus),
    onPhoneStatus: vi.fn((f) => { cb = f; return unsub; }),
  };
  return { api, emit: (s: PhoneLinkStatus) => cb?.(s), unsub };
}
const btn = (root: HTMLElement, text: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const statusText = (root: HTMLElement): string => root.querySelector(".phone-status")?.textContent ?? "";

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

describe("PhoneSection", () => {
  it("idle shows the connect button and blurb", async () => {
    const { api } = mkApi();
    const s = createPhoneSection(api);
    await flush();
    expect(s.el.querySelector(".settings-section-title")!.textContent).toBe("Real phone");
    expect(s.el.textContent).toContain(BLURB);
    const b = btn(s.el, "Connect Android phone (USB)")!;
    expect(b).toBeDefined();
    expect(btn(s.el, "Disconnect")).toBeUndefined();
    expect(statusText(s.el)).toBe("");
    b.click();
    await flush();
    expect(api.phoneConnectUsb).toHaveBeenCalledWith();
    expect(statusText(s.el)).toBe("Waiting for the phone…");
    s.dispose();
  });

  it("waiting shows Disconnect and Waiting for the phone…", async () => {
    const { api } = mkApi({ state: "waiting" });
    const s = createPhoneSection(api);
    await flush();
    expect(btn(s.el, "Connect Android phone (USB)")).toBeUndefined();
    expect(statusText(s.el)).toBe("Waiting for the phone…");
    btn(s.el, "Disconnect")!.click();
    await flush();
    expect(api.phoneDisconnect).toHaveBeenCalled();
    expect(btn(s.el, "Connect Android phone (USB)")).toBeDefined();
    s.dispose();
  });

  it("connected shows label", async () => {
    const { api, emit } = mkApi();
    const s = createPhoneSection(api);
    await flush();
    emit({ state: "connected", label: "Pixel 8" });
    expect(statusText(s.el)).toBe("Connected: Pixel 8 (USB)");
    expect(btn(s.el, "Disconnect")).toBeDefined();
    emit({ state: "error", message: "Install the Pebble app on your phone first" });
    expect(statusText(s.el)).toBe("Install the Pebble app on your phone first");
    expect(btn(s.el, "Connect Android phone (USB)")).toBeDefined();
    s.dispose();
  });

  it("adb missing shows link and Choose adb…", async () => {
    const { api } = mkApi({ state: "error", message: "Install Android platform-tools to connect over USB", link: LINK });
    const s = createPhoneSection(api);
    await flush();
    expect(statusText(s.el)).toBe("Install Android platform-tools to connect over USB");
    const a = s.el.querySelector<HTMLAnchorElement>("a")!;
    expect(a.textContent).toBe("Get platform-tools");
    expect(a.getAttribute("href")).toBe(LINK);
    expect(a.target).toBe("_blank");
    expect(a.rel).toContain("noopener");
    btn(s.el, "Choose adb…")!.click();
    await flush();
    expect(api.phonePickAdb).toHaveBeenCalled();
    expect(s.el.querySelector("a")).toBeNull();
    s.dispose();
  });

  it("device list connects with that serial", async () => {
    const { api } = mkApi({
      state: "idle",
      devices: [
        { serial: "AAA", state: "device", model: "Pixel 8" },
        { serial: "BBB", state: "unauthorized" },
        { serial: "CCC", state: "device", model: "Galaxy S24" },
      ],
    });
    const s = createPhoneSection(api);
    await flush();
    expect(btn(s.el, "Pixel 8 (AAA)")).toBeDefined();
    expect(btn(s.el, "Galaxy S24 (CCC)")).toBeDefined();
    // The unauthorized phone is listed too, disabled, with what to do about it.
    const bbb = btn(s.el, "BBB")!;
    expect(bbb).toBeDefined();
    expect(bbb.disabled).toBe(true);
    expect(bbb.closest(".phone-device")!.textContent).toContain("Accept the USB debugging prompt on your phone");
    btn(s.el, "Galaxy S24 (CCC)")!.click();
    await flush();
    expect(api.phoneConnectUsb).toHaveBeenCalledWith("CCC");
    s.dispose();
  });

  it("double click sends one connect while the call is in flight", async () => {
    const { api } = mkApi({ state: "error", message: "m", devices: [{ serial: "AAA", state: "device", model: "Pixel 8" }] });
    let resolve!: (s: PhoneLinkStatus) => void;
    (api.phoneConnectUsb as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise((r) => { resolve = r; }));
    const s = createPhoneSection(api);
    await flush();
    const c = btn(s.el, "Connect Android phone (USB)")!;
    c.click(); c.click();
    btn(s.el, "Connect Android phone (USB)")!.click();
    expect(btn(s.el, "Connect Android phone (USB)")!.disabled).toBe(true);
    expect(btn(s.el, "Pixel 8 (AAA)")!.disabled).toBe(true);
    btn(s.el, "Pixel 8 (AAA)")!.click();
    expect(api.phoneConnectUsb).toHaveBeenCalledTimes(1);
    resolve({ state: "error", message: "m" });
    await flush();
    expect(btn(s.el, "Connect Android phone (USB)")!.disabled).toBe(false);
    s.dispose();
  });

  it("a failed call re-enables the buttons", async () => {
    const { api } = mkApi({ state: "waiting" });
    (api.phoneDisconnect as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom"));
    const s = createPhoneSection(api);
    await flush();
    btn(s.el, "Disconnect")!.click();
    await flush();
    expect(api.phoneDisconnect).toHaveBeenCalledTimes(1);
    expect(btn(s.el, "Disconnect")!.disabled).toBe(false);
    expect(s.el.textContent).toContain("boom");
    s.dispose();
  });

  it("leaving connected dispatches apps-changed", async () => {
    const { api, emit, unsub } = mkApi();
    const s = createPhoneSection(api);
    await flush();
    const seen = vi.fn();
    window.addEventListener("pebble-studio:apps-changed", seen);
    emit({ state: "waiting" });
    expect(seen).not.toHaveBeenCalled();
    emit({ state: "connected", label: "Pixel 8" });
    emit({ state: "connected", label: "Pixel 8" });
    expect(seen).not.toHaveBeenCalled();
    emit({ state: "idle" });
    expect(seen).toHaveBeenCalledTimes(1);
    window.removeEventListener("pebble-studio:apps-changed", seen);
    s.dispose();
    expect(unsub).toHaveBeenCalled();
  });

  it("several devices shows choose prompt", async () => {
    const { api } = mkApi({
      state: "idle",
      devices: [
        { serial: "AAA", state: "device", model: "Pixel 8" },
        { serial: "CCC", state: "device", model: "Galaxy S24" },
      ],
    });
    const s = createPhoneSection(api);
    await flush();
    expect(statusText(s.el)).toBe("Choose a phone:");
    // The prompt sits above the list.
    const st = s.el.querySelector(".phone-status")!;
    const list = s.el.querySelector(".phone-devices")!;
    expect(st.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    s.dispose();
  });
});
