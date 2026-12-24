import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { SessionLog } from "../../src/renderer/sessionLog.js";
import { fmtProbe } from "../../src/main/backend/bootEmulator.js";

const ROOT = join(__dirname, "..", "..");

/** Unicode blocks that hold icon-like glyphs: arrows, technical, shapes, symbols, dingbats, misc arrows. */
const RANGES: [number, number][] = [
  [0x2190, 0x21ff], [0x2300, 0x23ff], [0x25a0, 0x25ff], [0x2600, 0x27bf], [0x2b00, 0x2bff],
  [0x27f0, 0x27ff], [0x2900, 0x297f], // supplemental arrows (long and curved arrows)
];
const MIDDLE_DOT = 0x00b7;

function isBannedCodePoint(cp: number): boolean {
  return cp === MIDDLE_DOT || RANGES.some(([a, b]) => cp >= a && cp <= b);
}

/** True when the text holds an emoji, a glyph from the banned ranges, or a middle dot. */
export function hasGlyph(text: string): boolean {
  if (/\p{Extended_Pictographic}/u.test(text)) return true;
  for (const ch of text) if (isBannedCodePoint(ch.codePointAt(0)!)) return true;
  return false;
}

/** CSS `content:` escapes such as \25B8 or \2022 that decode to a banned glyph. */
export function cssEscapeGlyph(value: string): boolean {
  for (const m of value.matchAll(/\\([0-9a-fA-F]{1,6})\s?/g)) {
    const text = String.fromCodePoint(parseInt(m[1], 16));
    if (hasGlyph(text)) return true;
  }
  return hasGlyph(value);
}

/** A bare "×" is an icon; "×" ending a template after an interpolated number is a unit. */
function badLiteral(text: string, kind: "plain" | "head" | "middle" | "tail"): boolean {
  if (hasGlyph(text)) return true;
  if (kind === "tail") return false;
  return text.trim() === "×";
}

function literalKind(n: ts.Node): "plain" | "head" | "middle" | "tail" | null {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return "plain";
  if (ts.isTemplateHead(n)) return "head";
  if (ts.isTemplateMiddle(n)) return "middle";
  if (ts.isTemplateTail(n)) return "tail";
  return null;
}

/** Version of the enclosing changelog entry ({ version: "x.y.z", ... }), if any. */
function entryVersion(n: ts.Node): string | null {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isObjectLiteralExpression(p)) {
      for (const prop of p.properties) {
        if (
          ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === "version" &&
          ts.isStringLiteral(prop.initializer)
        ) return prop.initializer.text;
      }
    }
  }
  return null;
}

function olderThan320(v: string): boolean {
  const [a, b] = v.split(".").map(Number);
  return a < 3 || (a === 3 && b < 2);
}

/** Returns "line: text" for each offending literal in the given TypeScript source. */
export function scanText(source: string, exemptOldChangelog = false): string[] {
  const sf = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    const kind = literalKind(n);
    if (kind) {
      const text = (n as ts.LiteralLikeNode).text;
      const lines = text.split("\n");
      const k = lines.findIndex((l) => badLiteral(l, kind));
      if (k >= 0) {
        const v = exemptOldChangelog ? entryVersion(n) : null;
        if (!(v && olderThan320(v))) {
          out.push(`${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1 + k}: ${lines[k].trim()}`);
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Offending `content:` values (escapes included, multi-line values included). */
export function scanCss(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/content\s*:\s*([^;}]*)/g)) {
    if (cssEscapeGlyph(m[1])) {
      const line = source.slice(0, m.index).split("\n").length;
      out.push(`${line}: ${m[1].trim()}`);
    }
  }
  return out;
}

function scanHtml(source: string): string[] {
  const out: string[] = [];
  source.split("\n").forEach((l, i) => { if (hasGlyph(l)) out.push(`${i + 1}: ${l.trim()}`); });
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
  const files = [...walk(join(ROOT, "src", "renderer")), ...walk(join(ROOT, "src", "shared"))];
  for (const f of files) {
    const rel = relative(ROOT, f).replace(/\\/g, "/");
    const found =
      /\.d\.ts$/.test(f) ? [] :
      /\.(ts|tsx|mts)$/.test(f) ? scanText(readFileSync(f, "utf8"), rel === "src/shared/changelog.ts") :
      f.endsWith(".css") ? scanCss(readFileSync(f, "utf8")) :
      f.endsWith(".html") ? scanHtml(readFileSync(f, "utf8")) : [];
    for (const h of found) hits.push(`${rel}:${h}`);
  }
  return hits;
}

describe("glyph ban", () => {
  it("no emoji or glyph icons in renderer or shared strings, CSS or HTML", () => {
    expect(findGlyphs()).toEqual([]);
  });
  it("allows numeric × and dashes", () => {
    expect(scanText('"1.5×"')).toEqual([]);
    expect(scanText('"200 × 228"')).toEqual([]);
    expect(scanText("`${v}×`")).toEqual([]);
    expect(scanText('"a – b — c"')).toEqual([]);
  });
  it("rejects glyphs, bare ×, and template heads or middles", () => {
    expect(scanText('"×"')).not.toEqual([]);
    expect(scanText('"A · B"')).not.toEqual([]);
    expect(scanText("`${v} ▸`")).not.toEqual([]);
    expect(scanText("`×${v}`")).not.toEqual([]);
    expect(scanText("`${a}×${b}`")).not.toEqual([]);
    expect(scanText('"\\u2192"')).not.toEqual([]);
    expect(scanText('"⚙"')).not.toEqual([]);
    expect(scanText('"\\u{1F552}"')).not.toEqual([]);
  });
  it("catches CSS escapes, including across lines", () => {
    expect(scanCss('a::before { content: "\\25B8"; }')).not.toEqual([]);
    expect(scanCss('a::before { content: "\\2022"; }')).toEqual([]); // bullet is U+2022, outside the ranges
    expect(scanCss('a::before {\n  content:\n    "\\2192";\n}')).not.toEqual([]);
    expect(scanCss('a::after { content: ""; }')).toEqual([]);
  });
  it("exempts only changelog entries older than 3.2.0", () => {
    expect(scanText('const C = [{ version: "3.1.0", changes: ["⟳ a"] }];', true)).toEqual([]);
    expect(scanText('const C = [{ version: "3.2.0", changes: ["⟳ a"] }];', true)).not.toEqual([]);
    expect(scanText('const C = [{ version: "3.1.0", changes: ["⟳ a"] }];', false)).not.toEqual([]);
  });
  it("boot notes from the backend reach the log and the rendered text glyph-free", () => {
    const log = new SessionLog({ now: () => 0 });
    const p = { qemuAlive: true, stateFile: false, rfbOpen: true, wsOpen: false };
    log.appendBootStep(`Waiting for emulator state file…, 4s, ${fmtProbe(p)}`);
    log.appendBootStep(`Stale stack cleared, ${fmtProbe(p)}`);
    expect(hasGlyph(log.toText())).toBe(false);
    expect(hasGlyph(fmtProbe(p))).toBe(false);
  });
});
