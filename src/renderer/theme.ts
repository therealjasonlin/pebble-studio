export type ThemeMode = "light" | "dark" | "system";
export type ThemeTokens = Record<string, string>;

/**
 * v3.2 design tokens. Surface layering: `--bg` (app canvas) < `--window`
 * (stage/window panel) < `--surface` (card) < `--surface-2` (inset/raised) <
 * `--control`. Accent, on (running/connected), danger and warn each have a
 * fill token and a `*-text` token tuned for legible text on the surface.
 * Legacy names (`--raised`, `--border`, `--elev-*`, `--device-shadow`,
 * menu tokens, ...) stay defined, mapped to the nearest new value, so CSS not
 * yet converted keeps working. Motion tokens are theme-independent and live
 * in app.css.
 */
const SHARED: ThemeTokens = {
  "--r-sm": "6px",
  "--r-md": "8px",
  "--r-lg": "12px",
  "--shadow-1": "0 1px 2px rgba(0,0,0,.35)",
  "--shadow-2": "0 10px 24px -8px rgba(0,0,0,.6)",
  // Legacy elevation names -> nearest new step.
  "--elev-1": "0 1px 2px rgba(0,0,0,.35)",
  "--elev-2": "0 1px 2px rgba(0,0,0,.35)",
  "--elev-3": "0 10px 24px -8px rgba(0,0,0,.6)",
  "--device-shadow": "0 10px 24px -8px rgba(0,0,0,.6)",
};

const DARK: ThemeTokens = {
  ...SHARED,
  "--bg": "#141618",
  "--window": "#1B1D20",
  "--bg-tint": "rgba(255,255,255,0.03)",
  "--surface": "#222529",
  "--surface-2": "#2A2E33",
  "--raised": "#2A2E33",
  "--control": "#32373D",
  "--control-hover": "#3A4047",
  "--control-press": "#2A2E33",
  "--control-bottom": "rgba(0,0,0,0.30)",
  "--hairline": "rgba(255,255,255,.075)",
  "--line-strong": "rgba(255,255,255,.13)",
  "--border": "rgba(255,255,255,.075)",
  "--border-strong": "rgba(255,255,255,.13)",
  "--text": "#ECEEF0",
  "--text-secondary": "#A4AAB1",
  "--text-tertiary": "#6F767E",
  "--accent": "#00AAFF",
  "--accent-text": "#00AAFF",
  "--accent-hover": "#33BBFF",
  "--accent-press": "#0099E6",
  "--accent-fg": "#04141F",
  "--accent-soft": "rgba(0,170,255,0.14)",
  "--accent-soft-hover": "rgba(0,170,255,0.22)",
  "--on": "#55FFAA",
  "--on-text": "#9DFFCE",
  "--on-ink": "#0B2A1A",
  "--danger": "#FF5500",
  "--danger-text": "#FF8A55",
  "--danger-soft": "rgba(255,85,0,0.18)",
  "--warn": "#FFAA00",
  "--warn-text": "#FFC24D",
  "--success": "#3fb950",
  "--acrylic": "rgba(34,37,41,0.92)",
  "--menu-bg": "#2A2E33",
  "--menu-text": "#ECEEF0",
  "--menu-text-secondary": "#A4AAB1",
  "--menu-hover": "rgba(255,255,255,0.08)",
  "--menu-selected": "rgba(0,170,255,0.20)",
  "--menu-selected-text": "#ECEEF0",
  "--menu-border": "rgba(255,255,255,.13)",
};

const LIGHT: ThemeTokens = {
  ...SHARED,
  "--bg": "#eef0f2",
  "--window": "#f7f8f9",
  "--bg-tint": "rgba(0,0,0,0.02)",
  "--surface": "#ffffff",
  "--surface-2": "#eef0f2",
  "--raised": "#ffffff",
  "--control": "#e4e7ea",
  "--control-hover": "#d9dde1",
  "--control-press": "#eef0f2",
  "--control-bottom": "rgba(0,0,0,0.16)",
  "--hairline": "rgba(0,0,0,.08)",
  "--line-strong": "rgba(0,0,0,.14)",
  "--border": "rgba(0,0,0,.08)",
  "--border-strong": "rgba(0,0,0,.14)",
  "--text": "#15171A",
  "--text-secondary": "#4A5058",
  "--text-tertiary": "#7A8188",
  "--accent": "#00AAFF",
  "--accent-text": "#0055AA",
  "--accent-hover": "#0099E6",
  "--accent-press": "#0088CC",
  "--accent-fg": "#04141F",
  "--accent-soft": "rgba(0,85,170,0.10)",
  "--accent-soft-hover": "rgba(0,85,170,0.16)",
  "--on": "#55FFAA",
  "--on-text": "#00AA55",
  "--on-ink": "#0B2A1A",
  "--danger": "#FF5500",
  "--danger-text": "#AA0000",
  "--danger-soft": "rgba(170,0,0,0.10)",
  "--warn": "#FFAA00",
  "--warn-text": "#AA5500",
  "--success": "#0f7b0f",
  "--acrylic": "rgba(255,255,255,0.92)",
  "--menu-bg": "#ffffff",
  "--menu-text": "#15171A",
  "--menu-text-secondary": "#4A5058",
  "--menu-hover": "rgba(0,0,0,0.05)",
  "--menu-selected": "rgba(0,85,170,0.12)",
  "--menu-selected-text": "#0055AA",
  "--menu-border": "rgba(0,0,0,.14)",
};

/** Where the light/dark choice is saved. */
export const THEME_STORAGE_KEY = "pebble-studio:theme";

/** The saved light/dark choice; dark unless light was saved. */
export function storedThemeChoice(storage: Pick<Storage, "getItem"> = localStorage): "light" | "dark" {
  return storage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
}

export function resolveTheme(mode: ThemeMode, prefersDark = false): ThemeTokens {
  if (mode === "dark") return DARK;
  if (mode === "light") return LIGHT;
  return prefersDark ? DARK : LIGHT;
}

export function applyTheme(tokens: ThemeTokens, root: HTMLElement = document.documentElement): void {
  for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v);
}
