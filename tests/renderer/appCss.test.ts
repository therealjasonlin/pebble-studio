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

describe("app.css final-review fixes", () => {
  it("[hidden] always wins over a component display rule", () => {
    expect(css).toMatch(/(^|\n)\[hidden\] \{ display: none !important; \}/);
  });

  it("monospace is scoped to the diagnostics log, never the chrome around it", () => {
    expect(rule(".emu-diag")).not.toMatch(/font-family/);
    expect(rule(".emu-diag-log")).toMatch(/font-family: [^;]*monospace/);
    expect(rule(".emu-diag-log")).not.toMatch(/font: inherit/);
    const mono = Array.from(css.matchAll(/([^{}]+)\{[^}]*monospace[^}]*\}/g), (m) => m[1].trim());
    expect(mono).toEqual([".emu-diag-log"]);
  });

  it("diagnostics buttons use the shared ui-btn primitive (UI font, radius tokens)", () => {
    expect(css).not.toMatch(/(^|\n)\.emu-diag-btn[ :{]/);
    const src = readFileSync(fileURLToPath(new URL("../../src/renderer/components/EmulatorView.ts", import.meta.url)), "utf8");
    const btns = src.match(/<button class="[^"]*emu-diag-btn[^"]*"/g)!;
    expect(btns.length).toBe(3);
    for (const b of btns) expect(b).toContain("ui-btn ui-btn--quiet");
  });

  it("first paint is one plain opacity fade under 200 ms: no translate, no stagger", () => {
    expect(css).not.toMatch(/\.app-enter \.(nav-rail-host|stage-col|inspector)/);
    const shell = rule(".app-shell.app-enter");
    const ms = Number(shell.match(/animation: app-enter (\d+)ms/)![1]);
    expect(ms).toBeLessThan(200);
    expect(shell).not.toMatch(/delay|\d+ms [^;]*\d+ms/);
    const kf = css.match(/@keyframes app-enter \{([\s\S]*?\})\s*\}/)![1];
    expect(kf).toMatch(/opacity: 0/);
    expect(kf).not.toMatch(/transform|translate/);
  });

  it("text never uses the fill-only --accent / --on tokens as its colour", () => {
    expect(css).not.toMatch(/(^|[\s;{])color: var\(--(accent|on)\)/);
    expect(rule(".toast__act")).toMatch(/color: var\(--accent-text\);/);
    const done = rule(".ui-hold.is-done");
    expect(done).toMatch(/background: var\(--on\);/);
    expect(done).toMatch(/color: var\(--on-ink\);/);
  });

  it("the status row collapses when it has nothing to show", () => {
    expect(rule(".emu-status-row")).not.toMatch(/min-height/);
    expect(rule(".emu-status")).not.toMatch(/min-height/);
    expect(css).toContain(".emu-status-row:has(> .emu-status:empty):not(:has(> .emu-time-badge:not([hidden]))) { display: none; }");
  });
});

describe("app.css hold button", () => {
  it("dims a disabled hold button like every other disabled button (it read as clickable during a download)", () => {
    const rule = css.match(/(^|\n)\.ui-hold:disabled[^{]*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![2]).toMatch(/opacity: \.45;/);
    expect(rule![2]).toMatch(/cursor: default;/);
  });
});

describe("app.css finish row", () => {
  const rule = (sel: string): string => {
    const m = css.match(new RegExp(`(^|\\n)${sel.replace(/[.]/g, "\\.")} \\{([^}]*)\\}`));
    expect(m, sel).not.toBeNull();
    return m![2];
  };
  it("centres the swatches on the watch's axis, with the name beside them not shifting it", () => {
    const row = rule(".emu-finish");
    expect(row).toMatch(/display: grid;/);
    expect(row).toMatch(/grid-template-columns: minmax\(0, 1fr\) auto minmax\(0, 1fr\);/);
    expect(row).toMatch(/align-self: stretch;/);
    // No column gap: in a narrow stage column the grid would overflow to the
    // right and pull the swatches off-centre. The name carries the 10 px gap.
    expect(row).not.toMatch(/(^|[^-])gap:/);
    expect(rule(".emu-finish__name")).toMatch(/margin-left: 10px;/);
    // ...and stays inside its column, margin included (ellipsis, never spill).
    expect(rule(".emu-finish__name")).toMatch(/max-width: calc\(100% - 10px\);/);
    expect(rule(".emu-finish__swatches")).toMatch(/grid-column: 2;/);
    const name = rule(".emu-finish__name");
    expect(name).toMatch(/grid-column: 3;/);
    expect(name).toMatch(/justify-self: start;/);
    expect(name).toMatch(/text-overflow: ellipsis;/);
  });
});
