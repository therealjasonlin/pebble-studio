// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// EmulatorView transitively imports vncClient -> @novnc/novnc.
vi.mock("@novnc/novnc", () => ({
  default: class {
    addEventListener(): void {}
    disconnect(): void {}
  },
}));

import { NavRail } from "../../src/renderer/components/NavRail.js";
import { VersionSwitcher } from "../../src/renderer/components/VersionSwitcher.js";
import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";
import { FINISHES, frameModel } from "../../src/renderer/chrome/frames.js";

let backlightAlways: ReturnType<typeof vi.fn>;

function stubStudio(): void {
  backlightAlways = vi.fn(() => Promise.resolve());
  const known: Record<string, unknown> = {
    getAppLogHistory: () => Promise.resolve([]),
    backlightAlways,
    start: vi.fn(() => Promise.resolve({ host: "localhost", port: 6080, wsPath: "/" })),
    activateHealth: () => Promise.resolve({ ok: true, status: 0 }),
  };
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (name.startsWith("on")) return () => () => {};
      return () => Promise.resolve(undefined);
    },
  });
}

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  localStorage.clear();
  stubStudio();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
});
afterEach(() => {
  // Close any open menu (outside pointerdown) and let its exit finish.
  document.dispatchEvent(new Event("pointerdown"));
  document.body.innerHTML = "";
});

describe("shell", () => {
  it("rail renders svg icons, no glyph text, and slides one indicator", () => {
    const r = new NavRail([{ id: "apps", label: "Apps", icon: "apps" }, { id: "settings", label: "Settings", icon: "settings" }], vi.fn(), "apps");
    expect(r.el.querySelectorAll("svg")).toHaveLength(2);
    expect(r.el.querySelectorAll(".nav-indicator")).toHaveLength(1);
    expect(r.el.textContent).toBe("AppsSettings");
  });

  it("picker opens a menu of all seven models with the current one checked", () => {
    const v = new VersionSwitcher(vi.fn(), "emery"); document.body.append(v.el);
    (v.el.querySelector("button") as HTMLButtonElement).click();
    const items = document.querySelectorAll("[role=menuitemradio]");
    expect(items).toHaveLength(7);
    expect(document.querySelector("[role=menuitemradio][aria-checked=true]")!.textContent).toContain("Pebble Time 2");
    // Every mini watch has its own gradient ids (trigger + seven items).
    const ids = Array.from(document.querySelectorAll("svg.watch [id]")).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("picker trigger toggles the menu closed and choosing a model fires onChange", () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn();
      const v = new VersionSwitcher(onChange, "emery"); document.body.append(v.el);
      const trigger = v.el.querySelector("button") as HTMLButtonElement;
      trigger.click();
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      trigger.click();
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      vi.advanceTimersByTime(500);
      trigger.click();
      const chalk = document.querySelector<HTMLElement>("[role=menuitemradio][data-id=chalk]")!;
      expect(chalk.querySelector(".ui-menu__label")!.textContent).toBe("Pebble Time Round");
      chalk.click();
      expect(onChange).toHaveBeenCalledWith("chalk");
      expect(v.value).toBe("chalk");
      expect(trigger.textContent).toContain("Pebble Time Round");
    } finally {
      vi.useRealTimers();
    }
  });

  it("finish row marks the current finish and switches on click", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await view.show("emery", { boot: false });
    const [first, second] = FINISHES.emery;
    const row = view.el.querySelector<HTMLElement>(".emu-finish")!;
    const swatch = (label: string) => row.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    expect(row.querySelectorAll("button")).toHaveLength(FINISHES.emery.length);
    expect(swatch(first.label).getAttribute("aria-pressed")).toBe("true");
    expect(swatch(second.label).getAttribute("aria-pressed")).toBe("false");

    const seen: unknown[] = [];
    const onFinish = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("pebble-studio:finish-changed", onFinish);
    swatch(second.label).click();
    window.removeEventListener("pebble-studio:finish-changed", onFinish);

    expect(swatch(second.label).getAttribute("aria-pressed")).toBe("true");
    expect(swatch(first.label).getAttribute("aria-pressed")).toBe("false");
    expect(localStorage.getItem("pebble-studio:finish:emery")).toBe(second.key);
    expect(seen).toEqual([{ platform: "emery", key: second.key }]);
    expect(row.querySelector(".emu-finish__name")!.textContent).toBe(second.label);
  });

  it("stage caption shows the model name, a status word and the spec without a middle dot", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await view.show("emery", { boot: false });
    const cap = view.el.querySelector<HTMLElement>(".emu-caption")!;
    expect(cap.querySelector(".emu-caption__name")!.textContent).toBe("Pebble Time 2");
    expect(cap.querySelector(".ui-status")!.textContent).toBe("Stopped");
    expect(cap.querySelector(".emu-caption__spec")!.textContent).toBe(frameModel("emery").spec);
    expect(cap.textContent).not.toContain("·");
  });

  it("toolbar has icon buttons, a divider, Relaunch and Stop; zoom is one segmented control", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await view.show("emery", { boot: false });
    const bar = view.el.querySelector<HTMLElement>(".emu-toolbar")!;
    const labels = Array.from(bar.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).toEqual(["Tap", "Shake", "Timeline", "Backlight", "Launch", "Stop"]);
    expect(bar.querySelectorAll("button svg")).toHaveLength(6);
    expect(view.el.querySelector("#emu-timeline")!.getAttribute("aria-pressed")).toBe("false");
    const zoom = view.el.querySelectorAll(".emu-stage-wrap .ui-seg");
    expect(zoom).toHaveLength(1);
    expect(Array.from(zoom[0].querySelectorAll("[role=radio]")).map((b) => b.textContent))
      .toEqual(["1×", "1.5×", "2×", "3×", "Fit"]);
    expect(view.el.textContent).not.toMatch(/zoom/i);
  });

  it("Backlight toggles the always-on keepalive with aria-pressed", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await view.show("emery", { boot: false });
    const bl = view.el.querySelector<HTMLButtonElement>("#emu-backlight")!;
    expect(bl.getAttribute("aria-pressed")).toBe("false");
    bl.click();
    expect(bl.getAttribute("aria-pressed")).toBe("true");
    expect(backlightAlways).toHaveBeenLastCalledWith(true);
    bl.click();
    expect(bl.getAttribute("aria-pressed")).toBe("false");
    expect(backlightAlways).toHaveBeenLastCalledWith(false);
  });

  it("Backlight reflects a change made elsewhere and the saved value at start", async () => {
    localStorage.setItem("pebble-studio:backlight-always", "true");
    const view = new EmulatorView();
    const bl = view.el.querySelector<HTMLButtonElement>("#emu-backlight")!;
    expect(bl.getAttribute("aria-pressed")).toBe("true");
    window.dispatchEvent(new CustomEvent("pebble-studio:backlight-always-changed", { detail: { on: false } }));
    expect(bl.getAttribute("aria-pressed")).toBe("false");
  });

  it("the Backlight tooltip names the shake side effect", async () => {
    vi.useFakeTimers();
    try {
      const view = new EmulatorView();
      document.body.append(view.el);
      view.el.querySelector<HTMLButtonElement>("#emu-backlight")!.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(500);
      expect(document.querySelector(".ui-tooltip")!.textContent)
        .toBe("Keep the screen lit (shakes the watch every second; change in Capture)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the Relaunch tooltip follows its label", async () => {
    vi.useFakeTimers();
    try {
      const view = new EmulatorView();
      document.body.append(view.el);
      await view.show("emery", { boot: false });
      const btn = view.el.querySelector<HTMLButtonElement>("#emu-relaunch")!;
      expect(btn.textContent).toBe("Launch");
      btn.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(500);
      expect(document.querySelector(".ui-tooltip")!.textContent).toBe("Boot the watch");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rail places its indicator at first layout without a transition, then slides", async () => {
    let fire: () => void = () => {};
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: () => void) { fire = cb; }
      observe(): void {}
      disconnect(): void {}
    };
    const r = new NavRail([{ id: "apps", label: "Apps", icon: "apps" }, { id: "settings", label: "Settings", icon: "settings" }], vi.fn(), "apps");
    const ind = r.el.querySelector<HTMLElement>(".nav-indicator")!;
    const [apps, settings] = r.el.querySelectorAll<HTMLElement>(".nav-rail-item");
    Object.defineProperty(apps, "offsetTop", { value: 8 });
    Object.defineProperty(apps, "offsetHeight", { value: 52 });
    Object.defineProperty(settings, "offsetTop", { value: 400 });
    Object.defineProperty(settings, "offsetHeight", { value: 52 });
    // Each style write is recorded with the style it replaced.
    const mo = new MutationObserver(() => {});
    mo.observe(ind, { attributes: true, attributeFilter: ["style"], attributeOldValue: true });
    fire();
    const seen = mo.takeRecords().map((rec) => rec.oldValue ?? "");
    mo.disconnect();
    expect(ind.style.transform).toBe("translateY(22px)");
    expect(ind.style.transition).toBe("");
    // The transform was written while transitions were off.
    expect(seen.some((c) => c.includes("transition: none") && c.includes("translateY(22px)"))).toBe(true);
    // Later moves keep the transition.
    r.select("settings");
    expect(ind.style.transform).toBe("translateY(414px)");
    expect(ind.style.transition).toBe("");
  });

  it("re-sends the always-on backlight each time the watch goes live (main clears it on stop)", async () => {
    localStorage.setItem("pebble-studio:backlight-always", "true");
    const view = new EmulatorView();
    document.body.append(view.el);
    await view.show("emery", { boot: true });
    expect(view.isLive()).toBe(true);
    expect(backlightAlways).toHaveBeenCalledTimes(1);
    expect(backlightAlways).toHaveBeenLastCalledWith(true);
    await view.forceClose();
    await view.launch();
    expect(view.isLive()).toBe(true);
    expect(backlightAlways).toHaveBeenCalledTimes(2);
    expect(backlightAlways).toHaveBeenLastCalledWith(true);
  });

  it("does not send the always-on backlight on boot when it is off", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await view.show("emery", { boot: true });
    expect(view.isLive()).toBe(true);
    expect(backlightAlways).not.toHaveBeenCalled();
  });
});
