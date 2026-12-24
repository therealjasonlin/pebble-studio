import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const RENDERER = join(ROOT, "src", "renderer");
const BANNED = "▦◉◷⚙⟳✕✖▾▸▶⚠↻●❄⏩·←↑→↓⟵⟶✓✔";

function bad(text: string, standalone = true): boolean {
  if (/\p{Extended_Pictographic}/u.test(text)) return true;
  if ([...BANNED].some((g) => text.includes(g))) return true;
  // A bare "×" is an icon; a template tail after an interpolated number ("${n}×") is a unit.
  return standalone && text.trim() === "×";
}

/** Returns "line: text" for each offending literal in the given TypeScript source. */
export function scanText(source: string): string[] {
  const sf = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)
    ) {
      const standalone = ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
      const isBad = (t: string): boolean => bad(t, standalone);
      if (isBad(n.text)) {
        const offset = n.getStart();
        const lines = n.text.split("\n");
        const k = lines.findIndex(isBad);
        const rel = k < 0 ? 0 : k;
        const line = sf.getLineAndCharacterOfPosition(offset).line + 1 + rel;
        out.push(`${line}: ${(lines[rel] ?? n.text).trim()}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function scanCss(source: string): string[] {
  const out: string[] = [];
  source.split("\n").forEach((line, i) => {
    const m = /content\s*:\s*([^;}]*)/.exec(line);
    if (m && bad(m[1])) out.push(`${i + 1}: ${m[1]}`);
  });
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function findGlyphs(): string[] {
  const hits: string[] = [];
  for (const f of walk(RENDERER)) {
    const rel = relative(ROOT, f).replace(/\\/g, "/");
    if (f.endsWith(".ts") && !f.endsWith(".d.ts")) {
      for (const h of scanText(readFileSync(f, "utf8"))) hits.push(`${rel}:${h}`);
    } else if (f.endsWith(".css")) {
      for (const h of scanCss(readFileSync(f, "utf8"))) hits.push(`${rel}:${h}`);
    }
  }
  return hits;
}

describe("glyph ban", () => {
  it("no emoji or glyph icons in renderer string literals", () => {
    expect(findGlyphs()).toEqual([]);
  });
  it("allows numeric × (zoom labels, screen sizes)", () => {
    expect(scanText('"1.5×"')).toEqual([]);
    expect(scanText('"200 × 228"')).toEqual([]);
    expect(scanText('"×"')).not.toEqual([]);
    expect(scanText('"A · B"')).not.toEqual([]);
    expect(scanText("`${v}×`")).toEqual([]);
    expect(scanText("`${v} ▸`")).not.toEqual([]);
  });
  it("splash.html shows the logo, not a letter mark with a shadow", () => {
    const html = readFileSync(join(ROOT, "src", "main", "splash.html"), "utf8");
    expect(html).not.toContain("brand-mark");
    expect(html).not.toMatch(/box-shadow/);
    expect(html).toMatch(/<svg[^>]*class="logo"/);
  });
});
