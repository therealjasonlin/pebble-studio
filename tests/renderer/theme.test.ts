import { describe, it, expect } from "vitest";
import { resolveTheme, storedThemeChoice, type ThemeMode } from "../../src/renderer/theme.js";

describe("resolveTheme", () => {
  it("returns dark tokens for dark mode", () => {
    const t = resolveTheme("dark");
    expect(t["--bg"]).toBe("#141618");
    expect(t["--window"]).toBe("#1B1D20");
    expect(t["--surface"]).toBe("#222529");
    expect(t["--surface-2"]).toBe("#2A2E33");
    expect(t["--control"]).toBe("#32373D");
    expect(t["--hairline"]).toBe("rgba(255,255,255,.075)");
    expect(t["--line-strong"]).toBe("rgba(255,255,255,.13)");
    expect(t["--text"]).toBe("#ECEEF0");
    expect(t["--text-secondary"]).toBe("#A4AAB1");
    expect(t["--text-tertiary"]).toBe("#6F767E");
    expect(t["--accent"]).toBe("#00AAFF");
    expect(t["--accent-text"]).toBe("#00AAFF");
    expect(t["--on"]).toBe("#55FFAA");
    expect(t["--on-text"]).toBe("#9DFFCE");
    expect(t["--danger"]).toBe("#FF5500");
    expect(t["--warn"]).toBe("#FFAA00");
  });
  it("returns light tokens for light mode", () => {
    const t = resolveTheme("light");
    expect(t["--bg"]).toBe("#eef0f2");
    expect(t["--window"]).toBe("#f7f8f9");
    expect(t["--surface"]).toBe("#ffffff");
    expect(t["--surface-2"]).toBe("#eef0f2");
    expect(t["--control"]).toBe("#e4e7ea");
    expect(t["--hairline"]).toBe("rgba(0,0,0,.08)");
    expect(t["--line-strong"]).toBe("rgba(0,0,0,.14)");
    expect(t["--text"]).toBe("#15171A");
    expect(t["--text-secondary"]).toBe("#4A5058");
    expect(t["--text-tertiary"]).toBe("#7A8188");
    expect(t["--accent"]).toBe("#00AAFF");
    expect(t["--accent-text"]).toBe("#0055AA");
    expect(t["--on-text"]).toBe("#00AA55");
    expect(t["--on-ink"]).toBe("#0B2A1A");
    expect(t["--danger-text"]).toBe("#AA0000");
    expect(t["--warn-text"]).toBe("#AA5500");
  });
  it("defines both elevation steps and the radii in both themes", () => {
    for (const m of ["light", "dark"] as ThemeMode[]) {
      const t = resolveTheme(m);
      expect(t["--shadow-1"]).toBe("0 1px 2px rgba(0,0,0,.35)");
      expect(t["--shadow-2"]).toBe("0 10px 24px -8px rgba(0,0,0,.6)");
      expect(t["--r-sm"]).toBe("6px");
      expect(t["--r-md"]).toBe("8px");
      expect(t["--r-lg"]).toBe("12px");
    }
  });
  it("resolves 'system' using the provided prefersDark flag", () => {
    expect(resolveTheme("system", true)["--bg"]).toBe("#141618");
    expect(resolveTheme("system", false)["--bg"]).toBe("#eef0f2");
  });
  it("provides the extended Fluent token set (surface layering + elevation)", () => {
    for (const mode of ["light", "dark"] as ThemeMode[]) {
      const t = resolveTheme(mode);
      for (const key of [
        "--surface", "--surface-2", "--raised", "--text-secondary",
        "--text-tertiary", "--accent-hover", "--border", "--hairline", "--control",
        "--elev-1", "--elev-2", "--elev-3", "--device-shadow",
      ]) {
        expect(t[key], `${mode} ${key}`).toBeTruthy();
      }
    }
  });

  it("provides legible menu/popup tokens for the custom combobox in both themes", () => {
    for (const mode of ["light", "dark"] as ThemeMode[]) {
      const t = resolveTheme(mode);
      for (const key of [
        "--menu-bg", "--menu-text", "--menu-text-secondary",
        "--menu-hover", "--menu-selected", "--menu-selected-text", "--menu-border",
      ]) {
        expect(t[key], `${mode} ${key}`).toBeTruthy();
      }
      // Menu surface and its text must never be the same colour (no white-on-white).
      expect(t["--menu-bg"]).not.toBe(t["--menu-text"]);
    }
  });

  it("defines a green --success and a --danger token that differ between themes", () => {
    expect(resolveTheme("light")["--success"]).toBe("#0f7b0f");
    expect(resolveTheme("dark")["--success"]).toBe("#3fb950");
    expect(resolveTheme("light")["--success"]).not.toBe(resolveTheme("dark")["--success"]);
    expect(resolveTheme("light")["--danger"]).toBeTruthy();
    expect(resolveTheme("dark")["--danger"]).toBeTruthy();
  });
});

describe("storedThemeChoice", () => {
  const store = (v: string | null) => ({ getItem: () => v });
  it("is light only when light was saved; dark otherwise", () => {
    expect(storedThemeChoice(store("light"))).toBe("light");
    expect(storedThemeChoice(store("dark"))).toBe("dark");
    expect(storedThemeChoice(store(null))).toBe("dark");
  });
});
