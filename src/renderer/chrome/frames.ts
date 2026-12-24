// Watch frame generator: typed port of the v3.2.0 mockup (watches.js). The frame geometry is
// frozen; change it only against the reference photos.
//
// Every model is described in its own native screen-pixel space: the display sits at
// (0,0)-(w,h) [or a circle of diameter w], and the case, buttons and straps are laid out
// around it from measurements of the reference art. frameSvg() returns SVG markup.
// Static trusted markup only: attribute values come from FINISHES and constants, never user input.

import type { ButtonId, PlatformId } from "../../shared/types";

export interface Box { x: number; y: number; w: number; h: number }

/** front (case top), side (mid-frame band seen at the case edge), button, strap.
 *  metal: brushed texture + specular band; gloss: glossy plastic; else matte plastic. */
export interface Finish {
  key: string; label: string; front: string; side: string; button: string; strap: string;
  metal?: boolean; gloss?: boolean; ring?: string; insert?: string; insertInk?: string; strapW?: number;
}

export interface FrameModel {
  name: string; spec: string; round: boolean;
  screen: { w: number; h: number };
  vb: Box; caseBox: Box;
  buttons: Record<ButtonId, Box>;
}

type FaceFn = (w: number, h: number) => string;

const FACE: Record<PlatformId, FaceFn> = {
  // Faces imitate how memory-LCD watchfaces actually look: muted palette, condensed numerals.
  emery: (w, h) => `
    <rect width="${w}" height="${h}" fill="#b9b8ae"/>
    <rect x="0" y="0" width="${w}" height="64" fill="#aa5555"/>
    <path d="M0 64 L${w} 64 L${w} 76 L0 96 Z" fill="#c8a45a"/>
    <text x="${w/2}" y="40" fill="#f3efe6" font-family="Bahnschrift, Segoe UI" font-weight="600" font-size="20" text-anchor="middle" letter-spacing="1">THU 24 DEC</text>
    <text x="${w/2}" y="168" fill="#1c1c1c" font-family="Bahnschrift, Segoe UI" font-weight="700" font-stretch="condensed" font-size="92" text-anchor="middle" letter-spacing="-2">10:27</text>
    <text x="16" y="212" fill="#3a3a3a" font-family="Bahnschrift, Segoe UI" font-size="17">6,812 steps</text>
    <text x="${w-16}" y="212" fill="#3a3a3a" font-family="Bahnschrift, Segoe UI" font-size="17" text-anchor="end">-2°</text>`,
  basalt: (w, h) => `
    <rect width="${w}" height="${h}" fill="#1a1a1a"/>
    <path d="M${w-30} 18 H${w-12} V120" fill="none" stroke="#55aaaa" stroke-width="5"/>
    <text x="${w/2-6}" y="96" fill="#d8d8d0" font-family="Bahnschrift, Segoe UI" font-weight="300" font-stretch="condensed" font-size="44" text-anchor="middle" letter-spacing="-1">10:53</text>
    <text x="${w/2-6}" y="124" fill="#55aaaa" font-family="Bahnschrift, Segoe UI" font-size="20" text-anchor="middle">3,626</text>`,
  diorite: (w, h) => faceDiorite(w, h),
  flint: (w, h) => faceDiorite(w, h),
  aplite: (w, h) => `
    <rect width="${w}" height="${h}" fill="#141414"/>
    <text x="10" y="60" fill="#e8e8e0" font-family="Segoe UI" font-weight="700" font-size="34">twelve</text>
    <text x="10" y="98" fill="#e8e8e0" font-family="Segoe UI" font-weight="300" font-size="34">thirty</text>
    <text x="10" y="136" fill="#e8e8e0" font-family="Segoe UI" font-weight="300" font-size="34">five</text>`,
  gabbro: (d) => `
    <circle cx="${d/2}" cy="${d/2}" r="${d/2}" fill="#111"/>
    <rect x="0" y="${d/2-30}" width="${d}" height="60" fill="#0055aa"/>
    ${["1 2 2 7", "0 0 1 3 7", "2 0 2 5"].map((t, i) => `<text x="${d/2}" y="${[82, 150, 218][i]}" fill="${i==1?"#e6f2ff":"#cfcfc8"}" font-family="Bahnschrift, Segoe UI" font-weight="700" font-size="46" text-anchor="middle" letter-spacing="6">${t.replace(/ /g,"")}</text>`).join("")}`,
  chalk: (d) => `
    <circle cx="${d/2}" cy="${d/2}" r="${d/2}" fill="#0b2a55"/>
    ${Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6; const r1 = d/2 - 6, r2 = d/2 - (i % 3 ? 14 : 22);
      return `<line x1="${d/2 + r1*Math.sin(a)}" y1="${d/2 - r1*Math.cos(a)}" x2="${d/2 + r2*Math.sin(a)}" y2="${d/2 - r2*Math.cos(a)}" stroke="#e2c27a" stroke-width="${i%3?2:4}"/>`; }).join("")}
    <line x1="${d/2}" y1="${d/2}" x2="${d/2 - 30}" y2="${d/2 - 40}" stroke="#e2c27a" stroke-width="5" stroke-linecap="round"/>
    <line x1="${d/2}" y1="${d/2}" x2="${d/2 + 8}" y2="${d/2 + 62}" stroke="#f2f2ea" stroke-width="3" stroke-linecap="round"/>
    <circle cx="${d/2}" cy="${d/2}" r="5" fill="#f2f2ea"/>`,
};

function faceDiorite(w: number, h: number): string {
  return `
    <rect width="${w}" height="${h}" fill="#c4c4bc"/>
    <text x="12" y="84" fill="#1c1c1c" font-family="Bahnschrift, Segoe UI" font-size="17">Tue 26 May</text>
    <rect x="12" y="92" width="${w-24}" height="2" fill="#1c1c1c"/>
    <text x="12" y="140" fill="#1c1c1c" font-family="Bahnschrift, Segoe UI" font-weight="600" font-size="48" letter-spacing="-1">16:05</text>`;
}

/** The screen area as EmulatorView shows it before the live framebuffer covers it. */
const BLACK_SCREEN: FaceFn = (w, h) => `<rect width="${w}" height="${h}" fill="#000"/>`;

export const FINISHES: Record<PlatformId, readonly Finish[]> = {
  emery: [
    { key: "black", label: "Black", front: "#2c2e31", side: "#2c2e31", button: "#222427", strap: "#2b2d30" },
    { key: "black-red", label: "Black/Red", front: "#2c2e31", side: "#e5482d", button: "#2c2e31", strap: "#f14a2c" },
    { key: "silver-blue", label: "Silver/Blue", front: "#b4b8bc", side: "#1ea7e4", button: "#b4b8bc", strap: "#27aeea", metal: true },
    { key: "silver-grey", label: "Silver/Grey", front: "#b4b8bc", side: "#6c7074", button: "#b4b8bc", strap: "#73777b", metal: true },
  ],
  gabbro: [
    { key: "silver", label: "Silver", front: "#c4c7cb", side: "#c4c7cb", button: "#c4c7cb", strap: "#2b2d30", metal: true, ring: "#eef0f2", insert: "#edece8", insertInk: "#8d8f93" },
    { key: "gold", label: "Gold", front: "#d4b06a", side: "#d4b06a", button: "#d4b06a", strap: "#c43a2c", metal: true, ring: "#f6e2b4" },
    { key: "black", label: "Black", front: "#2a2c2f", side: "#2a2c2f", button: "#2a2c2f", strap: "#2a2c2f", metal: true, ring: "#4a4e53", insert: "#1c1d1f", insertInk: "#6b6e73" },
    { key: "rose", label: "Rose gold", front: "#d8a58e", side: "#d8a58e", button: "#d8a58e", strap: "#1f2b52", metal: true, ring: "#f6d8c8" },
  ],
  basalt: [
    { key: "grey", label: "Grey", front: "#8f9397", side: "#2a2c2f", button: "#2a2c2f", strap: "#4b5a3a" },
    { key: "black", label: "Black", front: "#2c2e31", side: "#2c2e31", button: "#222427", strap: "#2b2d30" },
    { key: "white", label: "White", front: "#e9e8e3", side: "#d9d8d3", button: "#d9d8d3", strap: "#e9e8e3" },
    { key: "red", label: "Red", front: "#c8352d", side: "#b02d26", button: "#b02d26", strap: "#c8352d" },
  ],
  diorite: [
    { key: "black", label: "Black", front: "#2b2d30", side: "#2b2d30", button: "#2b2d30", strap: "#2b2d30" },
    { key: "black-flame", label: "Black/Flame", front: "#2b2d30", side: "#e8264f", button: "#e8264f", strap: "#2b2d30" },
    { key: "white-aqua", label: "White/Aqua", front: "#e4e3de", side: "#e4e3de", button: "#e4e3de", strap: "#2fa9e0" },
  ],
  flint: [
    { key: "black", label: "Black", front: "#2b2d30", side: "#2b2d30", button: "#2b2d30", strap: "#2b2d30" },
    { key: "white", label: "White", front: "#e4e3de", side: "#e4e3de", button: "#e4e3de", strap: "#e4e3de" },
  ],
  chalk: [
    { key: "rose", label: "Rose gold 14 mm", front: "#d6a38c", side: "#d6a38c", button: "#d6a38c", strap: "#e9e5df", metal: true, ring: "#f4d6c6", insert: "#efece6", insertInk: "#b9a59a", strapW: 100 },
    { key: "silver", label: "Silver 14 mm", front: "#c4c7cb", side: "#c4c7cb", button: "#c4c7cb", strap: "#2b2d30", metal: true, ring: "#eef0f2", insert: "#edece8", insertInk: "#8d8f93", strapW: 100 },
    { key: "silver20", label: "Silver 20 mm", front: "#c4c7cb", side: "#c4c7cb", button: "#c4c7cb", strap: "#5a3a26", metal: true, ring: "#eef0f2", insert: "#edece8", insertInk: "#8d8f93", strapW: 143 },
    { key: "black20", label: "Black 20 mm", front: "#2a2c2f", side: "#2a2c2f", button: "#2a2c2f", strap: "#2a2c2f", metal: true, ring: "#4a4e53", insert: "#1c1d1f", insertInk: "#6b6e73", strapW: 143 },
  ],
  aplite: [
    { key: "red", label: "Cherry red", front: "#c41e26", side: "#a8171e", button: "#1d1e20", strap: "#1d1e20", gloss: true },
    { key: "white", label: "Arctic white", front: "#ecebe7", side: "#d8d7d2", button: "#2a2b2d", strap: "#ecebe7", gloss: true },
    { key: "black", label: "Jet black", front: "#232426", side: "#1a1b1d", button: "#111214", strap: "#1d1e20", gloss: true },
    { key: "orange", label: "Orange", front: "#f26a1b", side: "#d55a12", button: "#1d1e20", strap: "#1d1e20", gloss: true },
  ],
};

/** amt -1..1: mix with black / white. */
const shade = (hex: string, amt: number): string => {
  const n = parseInt(hex.slice(1), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const t = amt < 0 ? 0 : 255, p = Math.abs(amt);
  r = Math.round(r + (t - r) * p); g = Math.round(g + (t - g) * p); b = Math.round(b + (t - b) * p);
  return "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
};

function defs(id: string, f: Finish): string {
  const fr = f.front;
  const caseGrad = f.metal
    ? `<linearGradient id="${id}-case" x1="0" y1="0" x2="1" y2="1">
         <stop offset="0" stop-color="${shade(fr, 0.32)}"/><stop offset="0.35" stop-color="${fr}"/>
         <stop offset="0.55" stop-color="${shade(fr, -0.18)}"/><stop offset="0.75" stop-color="${shade(fr, 0.12)}"/><stop offset="1" stop-color="${shade(fr, -0.22)}"/></linearGradient>`
    : f.gloss
    ? `<linearGradient id="${id}-case" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0" stop-color="${shade(fr, 0.22)}"/><stop offset="0.12" stop-color="${fr}"/><stop offset="0.88" stop-color="${shade(fr, -0.12)}"/><stop offset="1" stop-color="${shade(fr, -0.3)}"/></linearGradient>`
    : `<linearGradient id="${id}-case" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0" stop-color="${shade(fr, 0.08)}"/><stop offset="0.5" stop-color="${fr}"/><stop offset="1" stop-color="${shade(fr, -0.14)}"/></linearGradient>`;
  return `<defs>
    ${caseGrad}
    <linearGradient id="${id}-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${shade(f.side, -0.25)}"/><stop offset="0.5" stop-color="${f.side}"/><stop offset="1" stop-color="${shade(f.side, -0.25)}"/></linearGradient>
    <linearGradient id="${id}-btn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${shade(f.button, -0.3)}"/><stop offset="0.5" stop-color="${shade(f.button, 0.12)}"/><stop offset="1" stop-color="${shade(f.button, -0.3)}"/></linearGradient>
    <linearGradient id="${id}-strap" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${shade(f.strap, -0.16)}"/><stop offset="0.12" stop-color="${f.strap}"/><stop offset="0.88" stop-color="${f.strap}"/><stop offset="1" stop-color="${shade(f.strap, -0.16)}"/></linearGradient>
    <linearGradient id="${id}-strapfade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0.35"/><stop offset="0.35" stop-color="#000" stop-opacity="0"/><stop offset="0.65" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.35"/></linearGradient>
    <linearGradient id="${id}-ring" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${f.ring || shade(fr, 0.18)}"/><stop offset="0.5" stop-color="${shade(f.ring || fr, -0.1)}"/><stop offset="1" stop-color="${f.ring || shade(fr, 0.1)}"/></linearGradient>
    <linearGradient id="${id}-bevel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${f.metal ? 0.5 : 0.22}"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.35"/></linearGradient>
    <linearGradient id="${id}-glare" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.09"/><stop offset="0.42" stop-color="#fff" stop-opacity="0.025"/><stop offset="0.43" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <pattern id="${id}-knurl" width="3" height="3" patternUnits="userSpaceOnUse"><rect width="3" height="3" fill="${shade(f.button, -0.05)}"/><path d="M0 3 L3 0" stroke="${shade(f.button, -0.45)}" stroke-width="0.8"/></pattern>
    <filter id="${id}-brush" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency="0.9 0.012" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.09 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>
    <filter id="${id}-shadow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="14"/></filter>
  </defs>`;
}

export const roundRect = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;

// Each drawn button is wrapped in <g data-btn="..."> so EmulatorView can shift it on press.
const btnSvg = (id: string, which: ButtonId, b: Box, r: number, knurl?: boolean): string =>
  `<g data-btn="${which}"><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${r}" fill="url(#${id}-${knurl ? "knurl" : "btn"})"/><rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${r}" fill="none" stroke="#000" stroke-opacity="0.35" stroke-width="0.8"/></g>`;
const strap = (id: string, x: number, y: number, w: number, h: number, r: number): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="url(#${id}-strap)"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="url(#${id}-strapfade)"/>`;

type Pt = [number, number, number?];

/** Rounded polygon: each corner gets its own radius. */
function roundPoly(pts: Pt[]): string {
  const n = pts.length;
  const P = (i: number): Pt => pts[(i + n) % n];
  let d = "";
  for (let i = 0; i < n; i++) {
    const [x, y, r = 0] = P(i);
    const [px, py] = P(i - 1);
    const [nx, ny] = P(i + 1);
    const l1 = Math.hypot(px - x, py - y);
    const l2 = Math.hypot(nx - x, ny - y);
    const r1 = Math.min(r, l1 / 2);
    const r2 = Math.min(r, l2 / 2);
    const ax = x + ((px - x) / l1) * r1;
    const ay = y + ((py - y) / l1) * r1;
    const bx = x + ((nx - x) / l2) * r2;
    const by = y + ((ny - y) / l2) * r2;
    d += `${i ? "L" : "M"}${ax.toFixed(1)} ${ay.toFixed(1)}Q${x} ${y} ${bx.toFixed(1)} ${by.toFixed(1)}`;
  }
  return d + "Z";
}

/** o = outer box (L R T B), n = notch x-range, dt/db = notch depth top/bottom, r = outer radius,
 *  rh = horn tip, rn = notch floor, ch/cv = horizontal/vertical chamfer on each outer corner. */
export interface HCaseOpts {
  L: number; R: number; T: number; B: number; nL: number; nR: number;
  dt: number; db: number; r: number; rh?: number; rn?: number; ch?: number; cv?: number;
}

/** H-shaped case: corner horns rise past the top/bottom edge; the strap sits in the notch between them. */
export function hCase({ L, R, T, B, nL, nR, dt, db, r, rh = 3, rn = 4, ch = 0, cv = 0 }: HCaseOpts): string {
  const tl: Pt[] = ch ? [[L, T + cv, r], [L + ch, T, r]] : [[L, T, r]];
  const tr: Pt[] = ch ? [[R - ch, T, r], [R, T + cv, r]] : [[R, T, r]];
  const br: Pt[] = ch ? [[R, B - cv, r], [R - ch, B, r]] : [[R, B, r]];
  const bl: Pt[] = ch ? [[L + ch, B, r], [L, B - cv, r]] : [[L, B, r]];
  return roundPoly([
    ...tl, [nL, T, rh], [nL, T + dt, rn], [nR, T + dt, rn], [nR, T, rh], ...tr,
    ...br, [nR, B, rh], [nR, B - db, rn], [nL, B - db, rn], [nL, B, rh], ...bl,
  ]);
}

const brushed = (id: string, f: Finish, d: string): string => f.metal ? `<path d="${d}" fill="#fff" filter="url(#${id}-brush)"/>` : "";

/* ── Geometry ─────────────────────────────────────────────────────────────────────────────── */

const hCaseBox = (o: HCaseOpts): Box => ({ x: o.L, y: o.T, w: o.R - o.L, h: o.B - o.T });
const rrBox = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

function union(...boxes: Box[]): Box {
  const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const BUTTON_ORDER: readonly ButtonId[] = ["back", "up", "select", "down"];

// Square models: the drawn button rects, in frame coordinates.
const EMERY_CASE: HCaseOpts = { L: -25, R: 225, T: -52, B: 273, nL: 14, nR: 186, dt: 13, db: 14, r: 7, rh: 3, rn: 3, ch: 14, cv: 26 };
const EMERY_BTNS: Record<ButtonId, Box> = { back: box(-33, 15, 12, 61), up: box(221, 15, 12, 61), select: box(221, 85, 12, 60), down: box(221, 152, 12, 58) };
const BASALT_CASE: HCaseOpts = { L: -30, R: 174, T: -86, B: 255, nL: -5, nR: 149, dt: 26, db: 26, r: 5, rh: 3, rn: 2 };
const BASALT_TOP: Box = rrBox(-60, -66, 264, 301);
const BASALT_BTNS: Record<ButtonId, Box> = { back: box(-68, -3, 12, 59), up: box(200, -3, 12, 59), select: box(200, 59, 12, 56), down: box(200, 118, 12, 52) };
const APLITE_CASE: HCaseOpts = { L: -58, R: 202, T: -77, B: 297, nL: -25, nR: 169, dt: 30, db: 41, r: 16, rh: 6, rn: 3 };
const APLITE_BTNS: Record<ButtonId, Box> = { back: box(-66, -10, 12, 70), up: box(198, -10, 12, 70), select: box(198, 64, 12, 70), down: box(198, 138, 12, 70) };
const BOXY_OUTER: HCaseOpts = { L: -36, R: 180, T: -56, B: 224, nL: 2, nR: 142, dt: 16, db: 16, r: 10, rh: 3, rn: 3 };
const BOXY_TOP: HCaseOpts = { L: -33, R: 177, T: -56, B: 224, nL: 4, nR: 140, dt: 16, db: 16, r: 9, rh: 3, rn: 3 };
const BOXY_BTNS: Record<ButtonId, Box> = { back: box(-42, 14, 10, 50), up: box(176, 14, 10, 50), select: box(176, 70, 10, 50), down: box(176, 126, 10, 50) };

// Round models: pushers sit on a circle of radius R about the screen centre c, turned to face out.
type RoundId = "gabbro" | "chalk";
interface PusherSpec { c: number; R: number; rect: Box; rx: number; clock: Record<ButtonId, number> }
const PUSHERS: Record<RoundId, PusherSpec> = {
  gabbro: { c: 130, R: 168 + 1, rect: box(-24, -13, 48, 18), rx: 5, clock: { up: 66, select: 90, down: 114, back: 270 } },
  chalk: { c: 90, R: 138 + 3, rect: box(-11, -10, 22, 18), rx: 7, clock: { up: 60, select: 90, down: 120, back: 270 } },
};
// Pusher draw order, as in the reference art.
const PUSHER_ORDER: readonly ButtonId[] = ["up", "select", "down", "back"];

function pusherSpec(p: PlatformId): PusherSpec {
  if (p !== "gabbro" && p !== "chalk") throw new Error(`${p} has no round pushers`);
  return PUSHERS[p];
}

/** Where a round model's pusher at `clockDeg` (clockwise from 12 o'clock) is drawn. */
export function pusherPose(p: PlatformId, clockDeg: number): { cx: number; cy: number; rotDeg: number } {
  const { c, R } = pusherSpec(p);
  const a = (clockDeg - 90) * Math.PI / 180;
  return { cx: c + R * Math.cos(a), cy: c + R * Math.sin(a), rotDeg: clockDeg };
}

/** A round model's pusher for button `b`: its clock angle and its unrotated rect size and corner
 *  radius (frame units). The rect's centre is the centre of `buttons[b]`. null on square models. */
export function pusherRect(p: PlatformId, b: ButtonId): { clockDeg: number; w: number; h: number; rx: number } | null {
  if (p !== "gabbro" && p !== "chalk") return null;
  const { rect, rx, clock } = PUSHERS[p];
  return { clockDeg: clock[b], w: rect.w, h: rect.h, rx };
}

/** Axis-aligned bounding box of the pusher rect after its translate + rotate. */
function pusherBox(p: PlatformId, clockDeg: number): Box {
  const { rect } = pusherSpec(p);
  const { cx, cy, rotDeg } = pusherPose(p, clockDeg);
  const t = rotDeg * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t);
  const xs: number[] = [], ys: number[] = [];
  for (const [x, y] of [[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h]]) {
    xs.push(cx + x * cos - y * sin);
    ys.push(cy + x * sin + y * cos);
  }
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  return { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
}

function pusherSvg(id: string, p: PlatformId, which: ButtonId, clockDeg: number): string {
  const { rect: r, rx } = pusherSpec(p);
  const { cx, cy, rotDeg } = pusherPose(p, clockDeg);
  return `<g data-btn="${which}"><g transform="translate(${cx} ${cy}) rotate(${rotDeg})"><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${rx}" fill="url(#${id}-btn)"/><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${rx}" fill="none" stroke="#000" stroke-opacity="0.35" stroke-width="0.8"/></g></g>`;
}

const pushers = (id: string, p: RoundId): string => PUSHER_ORDER.map((b) => pusherSvg(id, p, b, PUSHERS[p].clock[b])).join("");

function roundButtons(p: RoundId): Record<ButtonId, Box> {
  const out = {} as Record<ButtonId, Box>;
  for (const b of BUTTON_ORDER) out[b] = pusherBox(p, PUSHERS[p].clock[b]);
  return out;
}

const circleBox = (c: number, r: number): Box => box(c - r, c - r, 2 * r, 2 * r);

// Gabbro: case circle and the four short straight lugs.
const GABBRO = { c: 130, rCase: 168, rRing: 147, rGlass: 139, lugDx: 80, lugY0: 140, lugY1: 184, lugW0: 15, lugW1: 10, lugTip: 5 };
// Chalk: strap width 14 mm = 100, 20 mm = 143 (case 38.5 mm = 276). Lugs sit at strapW / 2 + 3.
const CHALK = { c: 90, rCase: 138, rIns: 131, rGlass: 96, lugY0: 100, lugY1: 168 };
const CHALK_STRAP_DEFAULT = 100;
const chalkLugX = (strapW: number): number => strapW / 2 + 3;

function gabbroLugsBox(): Box {
  const g = GABBRO;
  // The lug tip is a quadratic whose control point is lugTip past y1, so the curve reaches lugTip / 2.
  const top = g.c - g.lugY1 - g.lugTip / 2, bottom = g.c + g.lugY1 + g.lugTip / 2;
  return box(g.c - g.lugDx - g.lugW0, top, 2 * (g.lugDx + g.lugW0), bottom - top);
}

function chalkLugsBox(): Box {
  // caseBox is per model, so use the widest finish strap: Fit must not jump when the finish changes.
  const widest = Math.max(...FINISHES.chalk.map((f) => f.strapW || CHALK_STRAP_DEFAULT));
  const lx = chalkLugX(widest), k = CHALK;
  const top = k.c - k.lugY1 - 2, bottom = k.c + k.lugY1 + 2;
  return box(k.c - lx - 6, top, 2 * (lx + 6), bottom - top);
}

/* ── Models ───────────────────────────────────────────────────────────────────────────────── */

interface ModelDef extends FrameModel {
  draw(id: string, f: Finish, face: FaceFn): string;
}

function boxy(id: string, f: Finish, face: FaceFn): string {
  const outer = hCase(BOXY_OUTER);
  const top = hCase(BOXY_TOP);
  const glass = roundRect(-20, -26, 184, 220, 8);
  const b = BOXY_BTNS;
  return `
    <ellipse cx="72" cy="250" rx="125" ry="20" fill="#000" opacity="0.45" filter="url(#${id}-shadow)"/>
    ${strap(id, 6, -150, 132, 112, 10)}${strap(id, 6, 186, 132, 132, 10)}
    ${btnSvg(id, "back", b.back, 3)}
    ${btnSvg(id, "up", b.up, 3)}${btnSvg(id, "select", b.select, 3)}${btnSvg(id, "down", b.down, 3)}
    <path d="${outer}" fill="url(#${id}-side)"/>
    <path d="${top}" fill="url(#${id}-case)"/>
    <path d="${top}" fill="none" stroke="url(#${id}-bevel)" stroke-width="1.5"/>
    <path d="${glass}" fill="#08090a"/>
    <clipPath id="${id}-scr"><rect width="144" height="168"/></clipPath>
    <g clip-path="url(#${id}-scr)">${face(144, 168)}</g>
    <path d="${glass}" fill="url(#${id}-glare)"/>`;
}

const BOXY_CASEBOX = union(hCaseBox(BOXY_OUTER), hCaseBox(BOXY_TOP), ...Object.values(BOXY_BTNS));

const MODELS: Record<PlatformId, ModelDef> = {
  /* Pebble Time 2: from Core Devices' official frame art. H-shaped case, chamfered corner horns with
     the strap in the notch between them; raised bezel lip; black glass surround; knurled buttons,
     one on the left, three on the right; two-tone mid-frame.                                        */
  emery: {
    name: "Pebble Time 2", spec: "200 × 228, colour, touch", round: false, screen: { w: 200, h: 228 }, vb: box(-60, -150, 320, 524),
    buttons: EMERY_BTNS, caseBox: union(hCaseBox(EMERY_CASE), ...Object.values(EMERY_BTNS)),
    draw(id, f, face) {
      const B = EMERY_CASE.B, T = EMERY_CASE.T, b = EMERY_BTNS;
      const body = hCase(EMERY_CASE);
      return `
        <ellipse cx="100" cy="${B+40}" rx="150" ry="26" fill="#000" opacity="0.45" filter="url(#${id}-shadow)"/>
        ${strap(id, 18, T-90, 164, 110, 14)}${strap(id, 18, B-20, 164, 110, 14)}
        ${btnSvg(id, "back", b.back, 4, true)}
        ${btnSvg(id, "up", b.up, 4, true)}${btnSvg(id, "select", b.select, 4, true)}${btnSvg(id, "down", b.down, 4, true)}
        <path d="${body}" fill="url(#${id}-side)"/>
        <g transform="translate(100 110) scale(0.972 0.985) translate(-100 -110)">
          <path d="${body}" fill="url(#${id}-case)"/>${brushed(id, f, body)}
          <path d="${body}" fill="none" stroke="url(#${id}-bevel)" stroke-width="2"/>
        </g>
        <path d="${roundRect(-10, -22, 220, 270, 30)}" fill="url(#${id}-ring)"/>
        <path d="${roundRect(-10, -22, 220, 270, 30)}" fill="none" stroke="#000" stroke-opacity="0.35" stroke-width="1"/>
        <path d="${roundRect(-5, -12, 210, 250, 22)}" fill="#08090a"/>
        <clipPath id="${id}-scr"><path d="${roundRect(0, 0, 200, 228, 16)}"/></clipPath>
        <g clip-path="url(#${id}-scr)">${face(200, 228)}</g>
        <path d="${roundRect(-5, -12, 210, 250, 22)}" fill="url(#${id}-glare)"/>`;
    },
  },

  /* Pebble Round 2: machined round case, polished bevel ring, nearly edge-to-edge glass, short straight
     lugs; three long flat pushers on the right at 2, 3 and 4 o'clock; Back at 9.                    */
  gabbro: {
    name: "Pebble Round 2", spec: "260 × 260, round, colour, touch", round: true, screen: { w: 260, h: 260 }, vb: box(-110, -178, 480, 616),
    buttons: roundButtons("gabbro"),
    caseBox: union(circleBox(GABBRO.c, GABBRO.rCase), gabbroLugsBox(), ...Object.values(roundButtons("gabbro"))),
    draw(id, f, face) {
      const { c, rCase, rRing, rGlass } = GABBRO;
      const lug = (sx: number, sy: number): string => { const x = c + sx * GABBRO.lugDx, y0 = c + sy * GABBRO.lugY0, y1 = c + sy * GABBRO.lugY1, w0 = GABBRO.lugW0, w1 = GABBRO.lugW1;
        const d = `M${x - w0} ${y0}L${x - w1} ${y1}Q${x} ${y1 + sy * GABBRO.lugTip} ${x + w1} ${y1}L${x + w0} ${y0}Z`;
        return `<path d="${d}" fill="url(#${id}-case)"/><path d="${d}" fill="none" stroke="url(#${id}-bevel)" stroke-width="1.5"/>`; };
      const caseD = `M${c - rCase} ${c}a${rCase} ${rCase} 0 1 0 ${rCase * 2} 0a${rCase} ${rCase} 0 1 0 ${-rCase * 2} 0`;
      return `
        <ellipse cx="${c}" cy="${c + rCase + 34}" rx="170" ry="26" fill="#000" opacity="0.45" filter="url(#${id}-shadow)"/>
        ${strap(id, c - 68, -168, 136, 200, 14)}${strap(id, c - 68, 228, 136, 200, 14)}
        ${lug(-1, -1)}${lug(1, -1)}${lug(-1, 1)}${lug(1, 1)}
        ${pushers(id, "gabbro")}
        <path d="${caseD}" fill="url(#${id}-case)"/>${brushed(id, f, caseD)}
        <circle cx="${c}" cy="${c}" r="${rCase}" fill="none" stroke="url(#${id}-bevel)" stroke-width="2"/>
        <circle cx="${c}" cy="${c}" r="${rRing}" fill="url(#${id}-ring)"/>
        <circle cx="${c}" cy="${c}" r="${rRing - 5}" fill="none" stroke="#000" stroke-opacity="0.3"/>
        <circle cx="${c}" cy="${c}" r="${rGlass}" fill="#08090a"/>
        <clipPath id="${id}-scr"><circle cx="${c}" cy="${c}" r="130"/></clipPath>
        <g clip-path="url(#${id}-scr)">${face(260, 260)}</g>
        <circle cx="${c}" cy="${c}" r="${rGlass}" fill="url(#${id}-glare)"/>`;
    },
  },

  /* Pebble Time: soft rounded-square bezel frame (plastic, or steel on Time Steel), large black glass
     with rounded corners, lug notches at the corners where the 22 mm strap shows; 1 left, 3 right.     */
  basalt: {
    name: "Pebble Time", spec: "144 × 168, colour", round: false, screen: { w: 144, h: 168 }, vb: box(-100, -180, 344, 530),
    buttons: BASALT_BTNS, caseBox: union(BASALT_TOP, hCaseBox(BASALT_CASE), ...Object.values(BASALT_BTNS)),
    draw(id, f, face) {
      const t = BASALT_TOP, b = BASALT_BTNS;
      const caseD = roundRect(t.x, t.y, t.w, t.h, 46);
      const base = hCase(BASALT_CASE);
      const glass = roundRect(-27, -33, 198, 235, 22);
      return `
        <ellipse cx="72" cy="280" rx="140" ry="22" fill="#000" opacity="0.45" filter="url(#${id}-shadow)"/>
        ${strap(id, -2, -172, 148, 112, 10)}${strap(id, -2, 218, 148, 123, 10)}
        <path d="${base}" fill="${shade(f.side, -0.05)}"/><path d="${base}" fill="none" stroke="#000" stroke-opacity="0.4"/>
        ${btnSvg(id, "back", b.back, 4)}
        ${btnSvg(id, "up", b.up, 4)}${btnSvg(id, "select", b.select, 4)}${btnSvg(id, "down", b.down, 4)}
        <path d="${caseD}" fill="url(#${id}-case)"/>${brushed(id, f, caseD)}
        <path d="${caseD}" fill="none" stroke="url(#${id}-bevel)" stroke-width="2"/>
        <path d="${roundRect(-31, -37, 206, 243, 25)}" fill="${shade(f.front, -0.3)}"/>
        <path d="${glass}" fill="#08090a"/>
        <path d="${glass}" fill="none" stroke="#fff" stroke-opacity="0.06"/>
        <clipPath id="${id}-scr"><path d="${roundRect(0, 0, 144, 168, 4)}"/></clipPath>
        <g clip-path="url(#${id}-scr)">${face(144, 168)}</g>
        <path d="${glass}" fill="url(#${id}-glare)"/>`;
    },
  },

  /* Pebble 2 / Pebble 2 Duo: boxy case with small corner radii; the strap end sits in a recess at the
     top and bottom; flat glass with a black surround; contrasting mid-frame on some colourways.       */
  diorite: {
    name: "Pebble 2", spec: "144 × 168, black and white", round: false, screen: { w: 144, h: 168 }, vb: box(-90, -160, 324, 488),
    buttons: BOXY_BTNS, caseBox: BOXY_CASEBOX, draw: boxy,
  },
  flint: {
    name: "Pebble 2 Duo", spec: "144 × 168, black and white", round: false, screen: { w: 144, h: 168 }, vb: box(-90, -160, 324, 488),
    buttons: BOXY_BTNS, caseBox: BOXY_CASEBOX, draw: boxy,
  },

  /* Pebble Time Round: thin polished steel ring around a wide flat bezel insert (white with 5-minute
     markers, or black with 3-hour markers); the display is only ~65% of the diameter; round pushers. */
  chalk: {
    name: "Pebble Time Round", spec: "180 × 180, round, colour", round: true, screen: { w: 180, h: 180 }, vb: box(-110, -180, 400, 540),
    buttons: roundButtons("chalk"),
    caseBox: union(circleBox(CHALK.c, CHALK.rCase), chalkLugsBox(), ...Object.values(roundButtons("chalk"))),
    draw(id, f, face) {
      const { c, rCase, rIns, rGlass } = CHALK;
      const sw = f.strapW || CHALK_STRAP_DEFAULT, lx = chalkLugX(sw);
      const lug = (sx: number, sy: number): string => { const x = c + sx * lx, y0 = c + sy * CHALK.lugY0, y1 = c + sy * CHALK.lugY1;
        const d = `M${x - 6} ${y0}L${x - 5} ${y1 - sy * 4}Q${x - 5} ${y1 + sy * 2} ${x} ${y1 + sy * 2}Q${x + 5} ${y1 + sy * 2} ${x + 5} ${y1 - sy * 4}L${x + 6} ${y0}Z`;
        return `<path d="${d}" fill="url(#${id}-case)"/><path d="${d}" fill="none" stroke="url(#${id}-bevel)" stroke-width="1"/>`; };
      const caseD = `M${c - rCase} ${c}a${rCase} ${rCase} 0 1 0 ${rCase * 2} 0a${rCase} ${rCase} 0 1 0 ${-rCase * 2} 0`;
      const ins = f.insert || "#ecebe6", ink = f.insertInk || "#8d8f93", step = f.insert && f.insertInk === "#6b6e73" ? 90 : 30;
      let ticks = "";
      for (let d = 0; d < 360; d += step) { const a = d * Math.PI / 180, r0 = rIns - 5, r1 = d % 90 ? rIns - 13 : rIns - 19;
        ticks += `<line x1="${c + r0 * Math.sin(a)}" y1="${c - r0 * Math.cos(a)}" x2="${c + r1 * Math.sin(a)}" y2="${c - r1 * Math.cos(a)}" stroke="${ink}" stroke-width="${d % 90 ? 2 : 3}" stroke-linecap="round"/>`; }
      return `
        <ellipse cx="${c}" cy="${c + rCase + 30}" rx="140" ry="22" fill="#000" opacity="0.45" filter="url(#${id}-shadow)"/>
        ${strap(id, c - sw / 2 + 1, -170, sw - 2, 150, 10)}${strap(id, c - sw / 2 + 1, 200, sw - 2, 150, 10)}
        ${lug(-1, -1)}${lug(1, -1)}${lug(-1, 1)}${lug(1, 1)}
        ${pushers(id, "chalk")}
        <path d="${caseD}" fill="url(#${id}-case)"/>${brushed(id, f, caseD)}
        <circle cx="${c}" cy="${c}" r="${rCase}" fill="none" stroke="url(#${id}-bevel)" stroke-width="1.5"/>
        <circle cx="${c}" cy="${c}" r="${rIns}" fill="${ins}"/>
        <circle cx="${c}" cy="${c}" r="${rIns}" fill="none" stroke="#000" stroke-opacity="0.25"/>
        ${ticks}
        <circle cx="${c}" cy="${c}" r="${rGlass}" fill="#08090a"/>
        <clipPath id="${id}-scr"><circle cx="${c}" cy="${c}" r="90"/></clipPath>
        <g clip-path="url(#${id}-scr)">${face(180, 180)}</g>
        <circle cx="${c}" cy="${c}" r="${rIns}" fill="url(#${id}-glare)"/>`;
    },
  },

  /* Pebble (Classic): glossy plastic H, tall corner horns, the strap sits in the channel between
     them top and bottom; flat window with a black mask; black rectangular buttons.                    */
  aplite: {
    name: "Pebble Classic", spec: "144 × 168, black and white", round: false, screen: { w: 144, h: 168 }, vb: box(-100, -190, 344, 600),
    buttons: APLITE_BTNS, caseBox: union(hCaseBox(APLITE_CASE), ...Object.values(APLITE_BTNS)),
    draw(id, f, face) {
      const caseD = hCase(APLITE_CASE), b = APLITE_BTNS;
      return `
        <ellipse cx="72" cy="${APLITE_CASE.B + 30}" rx="150" ry="24" fill="#000" opacity="0.45" filter="url(#${id}-shadow)"/>
        ${strap(id, -21, -175, 186, 135, 12)}${strap(id, -21, 244, 186, 151, 12)}
        ${btnSvg(id, "back", b.back, 2)}
        ${btnSvg(id, "up", b.up, 2)}${btnSvg(id, "select", b.select, 2)}${btnSvg(id, "down", b.down, 2)}
        <path d="${caseD}" fill="url(#${id}-case)"/>
        <path d="${caseD}" fill="none" stroke="url(#${id}-bevel)" stroke-width="2"/>
        <rect x="-25" y="-47" width="194" height="5" fill="#000" opacity="0.3"/>
        <rect x="-25" y="256" width="194" height="3" fill="#fff" opacity="0.06"/>
        <rect x="-12" y="-16" width="168" height="200" rx="3" fill="#08090a"/>
        <clipPath id="${id}-scr"><rect width="144" height="168"/></clipPath>
        <g clip-path="url(#${id}-scr)">${face(144, 168)}</g>
        <path d="${caseD}" fill="url(#${id}-glare)"/>`;
    },
  },
};

/* ── Public API ───────────────────────────────────────────────────────────────────────────── */

/** Every platform with a frame model, in registry order. */
export const FRAME_PLATFORMS: readonly PlatformId[] = Object.keys(MODELS) as PlatformId[];

export function frameModel(p: PlatformId): FrameModel {
  const { name, spec, round, screen, vb, caseBox, buttons } = MODELS[p];
  return {
    name, spec, round, screen: { ...screen }, vb: { ...vb }, caseBox: { ...caseBox },
    buttons: { back: { ...buttons.back }, up: { ...buttons.up }, select: { ...buttons.select }, down: { ...buttons.down } },
  };
}

/** The finish with `key`, or the model's first finish when the key is unknown or missing. */
export function resolveFinish(p: PlatformId, key: string | null | undefined): Finish {
  const list = FINISHES[p];
  return list.find((f) => f.key === key) ?? list[0];
}

let frameCount = 0;

/** The watch frame as trusted static SVG markup. `face: true` draws the sample watchface (thumbnails,
 *  the picker); the default leaves the screen area black for the live framebuffer. */
export function frameSvg(p: PlatformId, finishKey: string, opts: { height?: number; idPrefix?: string; face?: boolean } = {}): string {
  const m = MODELS[p], f = resolveFinish(p, finishKey);
  const id = opts.idPrefix ?? `wf${++frameCount}`;
  const { x, y, w, h } = m.vb;
  const height = opts.height;
  return `<svg class="watch" viewBox="${x} ${y} ${w} ${h}" ${height ? `height="${height}"` : ""} role="img" aria-label="${m.name}, ${f.label}">${defs(id, f)}${m.draw(id, f, opts.face ? FACE[p] : BLACK_SCREEN)}</svg>`;
}
