// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SettingsPane } from "../../src/renderer/components/SettingsPane.js";
import { DEFAULT_SIM_ENV } from "../../src/shared/simEnv.js";

let studio: Record<string, unknown>;

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  const known: Record<string, unknown> = {
    simGet: vi.fn(async () => DEFAULT_SIM_ENV),
    sdkInfo: vi.fn(async () => ({ version: "4.9.169", source: "bundled", fullLauncher: true })),
    timeStatus: vi.fn(async () => ({ shim: true, checked: false })),
    setBattery: vi.fn(async () => {}),
    setTimeConfig: vi.fn(async () => {}),
  };
  studio = known;
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      return () => Promise.resolve(undefined);
    },
  });
});

function make(): SettingsPane {
  const pane = new SettingsPane("dark", "basalt", () => {}, {
    initialBootMode: "manual",
    onBootModeChange: () => {},
    onDiagnosticsChange: () => {},
    isEmuLive: () => true,
  });
  document.body.append(pane.el, pane.emulatorEl, pane.capturesEl);
  return pane;
}

const all = (p: SettingsPane): HTMLElement[] => [p.el, p.emulatorEl, p.capturesEl];
const q = <T extends Element>(root: Element, sel: string): T[] => [...root.querySelectorAll<T>(sel)];
const sw = (root: Element, label: string): HTMLButtonElement =>
  q<HTMLButtonElement>(root, "[role=switch]").find((b) => b.querySelector(".ui-switch__label")!.textContent === label)!;
const slider = (root: Element, label: string): HTMLElement =>
  root.querySelector<HTMLElement>(`[role=slider][aria-label="${label}"]`)!;
const group = (root: Element, label: string): HTMLElement =>
  root.querySelector<HTMLElement>(`[role=radiogroup][aria-label="${label}"]`)!;
const key = (el: HTMLElement, k: string): void => {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
};

describe("SettingsPane on the shared controls", () => {
  it("has no legacy fluent switches; every boolean row is a labelled switch with a word", () => {
    const p = make();
    for (const root of all(p)) expect(root.querySelector(".fluent-switch")).toBeNull();
    const dark = sw(p.el, "Dark theme");
    expect(dark.getAttribute("aria-checked")).toBe("true");
    expect(dark.querySelector(".ui-switch__word")!.textContent).toBe("On");
    expect(sw(p.el, "Auto-boot on switch").getAttribute("aria-checked")).toBe("false");
    for (const label of ["Charging", "Daytime", "24-hour clock", "Simulate location & weather"]) {
      expect(sw(p.emulatorEl, label)).toBeDefined();
    }
    for (const label of ["Backlight during capture", "Sunlight color correction"]) {
      expect(sw(p.capturesEl, label)).toBeDefined();
    }
  });

  it("a switch persists its value", () => {
    const p = make();
    sw(p.emulatorEl, "Charging").click();
    expect(localStorage.getItem("pebble-studio:battery-charging")).toBe("true");
    sw(p.el, "Auto-boot on switch").click();
    expect(sw(p.el, "Auto-boot on switch").getAttribute("aria-checked")).toBe("true");
  });

  it("Battery level is a scrub number: 0-100, step 10, percent", () => {
    const p = make();
    const s = slider(p.emulatorEl, "Battery level");
    expect(s.getAttribute("aria-valuemin")).toBe("0");
    expect(s.getAttribute("aria-valuemax")).toBe("100");
    expect(s.getAttribute("aria-valuetext")).toBe("80%");
    key(s, "ArrowUp");
    expect(s.getAttribute("aria-valuetext")).toBe("90%");
    expect(localStorage.getItem("pebble-studio:battery-percent")).toBe("90");
    expect(p.emulatorEl.querySelector('input[type="range"]')).toBeNull();
  });

  it("Set battery sends the scrubbed level", async () => {
    const p = make();
    key(slider(p.emulatorEl, "Battery level"), "ArrowDown");
    const btn = q<HTMLButtonElement>(p.emulatorEl, "button.ui-btn").find((b) => b.textContent === "Set battery")!;
    btn.click();
    await Promise.resolve();
    expect(studio.setBattery).toHaveBeenCalledWith(70, false);
  });

  it("Time rate is a scrub number with a × suffix, stepping through the existing rates", () => {
    const p = make();
    const s = slider(p.emulatorEl, "Rate");
    expect(s.getAttribute("aria-valuetext")).toBe("1×");
    key(s, "ArrowUp");
    expect(s.getAttribute("aria-valuetext")).toBe("2×");
    key(s, "ArrowUp");
    expect(s.getAttribute("aria-valuetext")).toBe("4×");
    key(s, "End");
    expect(s.getAttribute("aria-valuetext")).toBe("10×");
    expect(localStorage.getItem("pebble-studio:time-rate")).toBe("10x");
    key(s, "Home");
    expect(s.getAttribute("aria-valuetext")).toBe("Frozen");
    expect(localStorage.getItem("pebble-studio:time-rate")).toBe("frozen");
  });

  it("short choices are segmented controls", () => {
    const p = make();
    const src = group(p.emulatorEl, "Time source");
    expect(q(src, "[role=radio]").map((r) => r.textContent)).toEqual(["System", "Custom"]);
    const bl = group(p.capturesEl, "Backlight keepalive");
    expect(q(bl, "[role=radio]").map((r) => r.textContent)).toEqual(["Back-press", "Motion"]);
    // Nothing saved: Motion is selected.
    expect(q(bl, "[role=radio]").map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    q<HTMLButtonElement>(bl, "[role=radio]")[0].click();
    expect(localStorage.getItem("pebble-studio:backlight-method")).toBe("back");
    expect(group(p.emulatorEl, "Temperature unit")).not.toBeNull();
  });

  it("custom time shows a running status dot, not a glyph", () => {
    const p = make();
    const src = group(p.emulatorEl, "Time source");
    q<HTMLButtonElement>(src, "[role=radio]")[1].click();
    const run = q<HTMLButtonElement>(p.emulatorEl, "button").find((b) => b.textContent === "Run custom time")!;
    run.click();
    const status = p.emulatorEl.querySelector(".settings-time-status")!;
    expect(status.querySelector('.ui-status[data-status="running"]')).not.toBeNull();
    expect(status.textContent).not.toMatch(/[●·]/);
  });

  it("key names are words", () => {
    const p = make();
    const text = p.el.textContent!;
    for (const w of ["Left arrow", "Up arrow", "Right arrow", "Down arrow"]) expect(text).toContain(w);
  });

  it("renders no icon glyphs or middle dots", () => {
    const p = make();
    for (const root of all(p)) expect(root.textContent).not.toMatch(/[●✕▸▾←↑→↓·]/);
  });

  it("an unknown stored rate falls back to 1x, not Frozen", () => {
    localStorage.setItem("pebble-studio:time-rate", "7x");
    const p = make();
    expect(slider(p.emulatorEl, "Rate").getAttribute("aria-valuetext")).toBe("1×");
  });

  it("a help tip stays on the line with the label's last word", () => {
    const p = make();
    const tip = [...p.el.querySelectorAll(".help-tip")].find((t) =>
      t.parentElement?.textContent?.includes("start"))!;
    const tail = tip.parentElement!;
    expect(tail.classList.contains("settings-label-tail")).toBe(true);
    expect(tail.textContent).toBe("start" + tip.textContent);
    const bl = [...p.capturesEl.querySelectorAll(".settings-label-tail")].map((t) => t.firstChild!.textContent);
    expect(bl).toContain("keepalive");
  });

  it("mounts the SDK list in place of the old upload and reset buttons", () => {
    const p = make();
    const labels = all(p).flatMap((r) => q<HTMLButtonElement>(r, "button")).map((b) => b.textContent?.trim());
    expect(labels).toContain("Install from file");
    for (const old of ["Upload archive", "Upload folder", "Reset to bundled", "Make full-featured"]) {
      expect(labels).not.toContain(old);
    }
    expect(all(p).some((r) => r.querySelector(".sdk-list"))).toBe(true);
  });

  it("Use on an SDK while the emulator is still booting relaunches it on the new SDK", async () => {
    // Live check: a boot in flight is not "live", but sdk:use cancels and tears it
    // down all the same, so the list must still ask for a relaunch.
    const rows = [
      { version: "4.44", state: "active", bundled: true, fullLauncher: true },
      { version: "4.33.1", state: "downloaded", bundled: false, fullLauncher: false },
    ];
    Object.assign(studio, {
      sdkList: vi.fn(async () => ({ rows, offline: false })),
      sdkUse: vi.fn(async (v: string) => ({ version: v, source: "custom", fullLauncher: false })),
      onSdkDownloadProgress: () => () => {},
    });
    const onSdkRelaunch = vi.fn();
    const pane = new SettingsPane("dark", "emery", () => {}, {
      initialBootMode: "manual",
      onBootModeChange: () => {},
      onDiagnosticsChange: () => {},
      isEmuLive: () => false,
      isEmuActive: () => true,
      onSdkRelaunch,
    });
    document.body.append(pane.el, pane.emulatorEl, pane.capturesEl);
    let use: HTMLButtonElement | undefined;
    for (let i = 0; i < 50 && !use; i++) {
      await new Promise((r) => setTimeout(r, 0));
      use = q<HTMLButtonElement>(pane.el, '.sdk-row[data-sdk="4.33.1"] button').find((b) => b.textContent?.trim() === "Use");
    }
    use!.click();
    for (let i = 0; i < 50 && onSdkRelaunch.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 0));
    expect(studio.sdkUse).toHaveBeenCalledWith("4.33.1");
    expect(onSdkRelaunch).toHaveBeenCalledTimes(1);
  });

  it("Full-featured on/off while the emulator is still booting relaunches it, inside an SDK-change bracket", async () => {
    // Fix round 1, item 3: sdk:applyFullLauncher / sdk:revertFullLauncher cancel
    // an in-flight boot like sdk:use, so the toggle must relaunch an active
    // (booting) emulator, not only a live one, and block Launch meanwhile.
    let full = false;
    const order: string[] = [];
    const rows = () => [
      { version: "4.44", state: "downloaded", bundled: true, fullLauncher: true },
      { version: "4.33.1", state: "active", bundled: false, fullLauncher: full },
    ];
    const info = () => ({ version: "4.33.1", source: "custom", fullLauncher: full });
    Object.assign(studio, {
      sdkInfo: vi.fn(async () => info()),
      sdkList: vi.fn(async () => ({ rows: rows(), offline: false })),
      sdkPreviewFullLauncher: vi.fn(async () => ({ report: { applied: ["emery"], skippedNewer: [], skippedMissing: [] }, info: info() })),
      sdkApplyFullLauncher: vi.fn(async () => { order.push("apply"); full = true; return { report: { applied: ["emery"], skippedNewer: [], skippedMissing: [] }, info: info(), changed: true }; }),
      sdkRevertFullLauncher: vi.fn(async () => { order.push("revert"); full = false; return { reverted: ["emery"], info: info(), changed: true }; }),
      onSdkDownloadProgress: () => () => {},
    });
    const pane = new SettingsPane("dark", "emery", () => {}, {
      initialBootMode: "manual",
      onBootModeChange: () => {},
      onDiagnosticsChange: () => {},
      isEmuLive: () => false,
      isEmuActive: () => true,
      onSdkRelaunch: () => { order.push("relaunch"); },
      onSdkChangeBegin: () => order.push("begin"),
      onSdkChangeEnd: () => order.push("end"),
    });
    document.body.append(pane.el, pane.emulatorEl, pane.capturesEl);
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    const fullSwitch = (): HTMLButtonElement | undefined =>
      pane.el.querySelector<HTMLButtonElement>('.sdk-row[data-sdk="4.33.1"] [role=switch]') ?? undefined;
    for (let i = 0; i < 50 && !fullSwitch(); i++) await tick();
    fullSwitch()!.click();
    for (let i = 0; i < 100 && !order.includes("relaunch"); i++) await tick();
    expect(order).toEqual(["begin", "apply", "end", "relaunch"]);

    order.length = 0;
    for (let i = 0; i < 50 && fullSwitch()?.getAttribute("aria-checked") !== "true"; i++) await tick();
    fullSwitch()!.click();
    for (let i = 0; i < 100 && !order.includes("relaunch"); i++) await tick();
    expect(order).toEqual(["begin", "revert", "end", "relaunch"]);
  });

  it("passes the SDK-change bracket to the list's Use", async () => {
    const rows = [
      { version: "4.44", state: "active", bundled: true, fullLauncher: true },
      { version: "4.33.1", state: "downloaded", bundled: false, fullLauncher: false },
    ];
    const order: string[] = [];
    Object.assign(studio, {
      sdkList: vi.fn(async () => ({ rows, offline: false })),
      sdkUse: vi.fn(async (v: string) => { order.push("use"); return { version: v, source: "custom", fullLauncher: false }; }),
      onSdkDownloadProgress: () => () => {},
    });
    const pane = new SettingsPane("dark", "emery", () => {}, {
      initialBootMode: "manual",
      onBootModeChange: () => {},
      onDiagnosticsChange: () => {},
      isEmuActive: () => false,
      onSdkChangeBegin: () => order.push("begin"),
      onSdkChangeEnd: () => order.push("end"),
    });
    document.body.append(pane.el, pane.emulatorEl, pane.capturesEl);
    let use: HTMLButtonElement | undefined;
    for (let i = 0; i < 50 && !use; i++) {
      await new Promise((r) => setTimeout(r, 0));
      use = q<HTMLButtonElement>(pane.el, '.sdk-row[data-sdk="4.33.1"] button').find((b) => b.textContent?.trim() === "Use");
    }
    use!.click();
    for (let i = 0; i < 50 && !order.includes("end"); i++) await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["begin", "use", "end"]);
  });
});
