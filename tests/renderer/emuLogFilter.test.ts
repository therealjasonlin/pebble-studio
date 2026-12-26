// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@novnc/novnc", () => ({ default: class { addEventListener(): void {} disconnect(): void {} } }));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";

class NoopResizeObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  localStorage.clear();
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
  const known: Record<string, unknown> = {
    getAppLogHistory: () => Promise.resolve(["Transit Times: fetched", "Calendar: sync", "uuid-9 started"]),
  };
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(t, name: string) {
      if (name in t) return t[name];
      if (name.startsWith("on")) return () => () => {};
      return () => Promise.resolve(undefined);
    },
  });
});
afterEach(() => { document.body.innerHTML = ""; });

describe("emulator log filter", () => {
  it("setLogFilter shows only matching lines (case-insensitive, any term) and Clear filter restores", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await flush();
    view.setLogFilter(["transit times", "uuid-9"]);
    const pre = view.el.querySelector("#emu-logs-log")!;
    expect(pre.textContent).toBe("Transit Times: fetched\nuuid-9 started");
    expect(view.el.querySelector<HTMLElement>("#emu-logs-body")!.hidden).toBe(false);
    const clear = view.el.querySelector<HTMLButtonElement>("#emu-logs-clear-filter")!;
    expect(clear.hidden).toBe(false);
    clear.click();
    expect(pre.textContent).toContain("Calendar: sync");
    expect(clear.hidden).toBe(true);
  });

  it("setLogFilter(null) clears", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await flush();
    view.setLogFilter("calendar");
    expect(view.el.querySelector("#emu-logs-log")!.textContent).toBe("Calendar: sync");
    view.setLogFilter(null);
    expect(view.el.querySelector("#emu-logs-log")!.textContent).toContain("uuid-9 started");
  });

  it("setLogFilter reports false when emulator logs are off, so the caller can say why", async () => {
    const view = new EmulatorView();
    document.body.append(view.el);
    await flush();
    expect(view.setLogFilter("calendar")).toBe(true);
    localStorage.setItem("pebble-studio:emu-logs", "false");
    window.dispatchEvent(new Event("pebble-studio:emu-logs-changed"));
    expect(view.setLogFilter("calendar")).toBe(false);
    expect(view.setLogFilter(null)).toBe(true);
  });
});
