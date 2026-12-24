// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  loadBacklightAlways, loadBacklightMethod, setBacklightAlways, BACKLIGHT_ALWAYS_EVENT,
} from "../../src/renderer/backlightPref.js";

beforeEach(() => localStorage.clear());

describe("backlight keepalive preference", () => {
  it("defaults to off with the Motion method (Back-press would navigate the watch)", () => {
    expect(loadBacklightAlways()).toBe(false);
    expect(loadBacklightMethod()).toBe("motion");
  });
  it("migrates the old three-way method: Off means not always-on, with the Motion default", () => {
    localStorage.setItem("pebble-studio:backlight-method", "off");
    expect(loadBacklightAlways()).toBe(false);
    expect(loadBacklightMethod()).toBe("motion");
  });
  it("keeps an explicitly saved Back-press (old or new)", () => {
    localStorage.setItem("pebble-studio:backlight-method", "back");
    expect(loadBacklightMethod()).toBe("back");
    expect(loadBacklightAlways()).toBe(true);
  });
  it("migrates the old three-way method: Back-press or Motion means always-on", () => {
    localStorage.setItem("pebble-studio:backlight-method", "motion");
    expect(loadBacklightAlways()).toBe(true);
    expect(loadBacklightMethod()).toBe("motion");
  });
  it("an explicit on/off wins over the old method value", () => {
    localStorage.setItem("pebble-studio:backlight-method", "back");
    localStorage.setItem("pebble-studio:backlight-always", "false");
    expect(loadBacklightAlways()).toBe(false);
  });
  it("setBacklightAlways persists, calls the API and announces the change", () => {
    const api = vi.fn(() => Promise.resolve());
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(BACKLIGHT_ALWAYS_EVENT, on);
    setBacklightAlways(true, api);
    window.removeEventListener(BACKLIGHT_ALWAYS_EVENT, on);
    expect(localStorage.getItem("pebble-studio:backlight-always")).toBe("true");
    expect(api).toHaveBeenCalledWith(true);
    expect(seen).toEqual([{ on: true }]);
    expect(loadBacklightAlways()).toBe(true);
  });
});

describe("saveBacklightMethod", () => {
  it("keeps the migrated off state when the method changes", async () => {
    const { saveBacklightMethod } = await import("../../src/renderer/backlightPref.js");
    localStorage.setItem("pebble-studio:backlight-method", "off");
    saveBacklightMethod("motion");
    expect(loadBacklightAlways()).toBe(false);
    expect(loadBacklightMethod()).toBe("motion");
  });
});
