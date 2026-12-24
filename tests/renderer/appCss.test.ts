import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Comments stripped, so only real selectors and declarations are matched.
const css = readFileSync(fileURLToPath(new URL("../../src/renderer/styles/app.css", import.meta.url)), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
/** Every rule whose selector list mentions a scrollbar pseudo-element. */
const scrollbarSelectors = Array.from(css.matchAll(/([^{}]*::-webkit-scrollbar[^{]*)\{/g), (m) => m[1].trim());

describe("app.css scrollbars", () => {
  it("styles scrollbars once, globally: 8 px, no arrow buttons, transparent track and corner", () => {
    expect(css).toMatch(/(^|\n)::-webkit-scrollbar \{[^}]*width: 8px;[^}]*height: 8px;/);
    expect(css).toMatch(/(^|\n)::-webkit-scrollbar-button \{[^}]*display: none;/);
    expect(css).toMatch(/::-webkit-scrollbar-track,\s*::-webkit-scrollbar-corner \{[^}]*background: transparent;/);
    expect(css).toMatch(/(^|\n)::-webkit-scrollbar-thumb:hover \{/);
    expect(css).toMatch(/(^|\n)::-webkit-scrollbar-thumb:active \{/);
  });
  it("has no per-element scrollbar rules and never sets scrollbar-color/width (Chromium would drop ours)", () => {
    for (const sel of scrollbarSelectors) {
      for (const part of sel.split(",")) expect(part.trim()).toMatch(/^::-webkit-scrollbar/);
    }
    expect(css).not.toMatch(/scrollbar-(color|width)\s*:/);
  });
  it("thumb colours come from theme tokens", () => {
    const thumb = css.match(/(^|\n)::-webkit-scrollbar-thumb \{([^}]*)\}/)![2];
    expect(thumb).toMatch(/background-color: var\(--[a-z-]+\);/);
    expect(thumb).toMatch(/border-radius: 999px;/);
  });
});

describe("app.css strap fade", () => {
  it("fades the straps over a 20 px band at each stage edge", () => {
    const clip = css.match(/\.emu-frame-clip \{([^}]*)\}/)![1];
    expect(clip).toContain("linear-gradient(to bottom, transparent 0, #000 20px, #000 calc(100% - 20px), transparent 100%)");
    expect(clip).toContain("var(--fade-h, 100%)");
    expect(clip).toContain("var(--fade-y, 0px)");
  });
});

/** The declarations of the first rule whose selector is exactly `sel`. */
const rule = (sel: string): string => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(^|\\n)${esc} \\{([^}]*)\\}`))![2];
};

describe("app.css shell fixes", () => {
  it("card titles are sentence case, 13 px / 600", () => {
    const t = rule(".card-title");
    expect(t).not.toMatch(/text-transform|letter-spacing/);
    expect(t).toMatch(/font-size: 13px;/);
    expect(t).toMatch(/font-weight: 600;/);
  });
  it("zoom sits clear of the 8 px stage scrollbar", () => {
    const z = rule(".emu-zoom");
    expect(parseFloat(z.match(/top: (\d+)px/)![1])).toBeGreaterThanOrEqual(8);
    expect(parseFloat(z.match(/right: (\d+)px/)![1])).toBeGreaterThanOrEqual(8 + 8);
  });
  it("uses no undefined --line token", () => {
    expect(css).not.toMatch(/var\(--line\)/);
  });
});

describe("app.css help tips", () => {
  it("the bubble wraps even inside a no-wrap label tail", () => {
    expect(rule(".help-tip__bubble")).toMatch(/white-space: normal;/);
  });
});
