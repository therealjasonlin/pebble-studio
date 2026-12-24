// Steel and sky logo: the Time 2 case on a graphite tile, hands on a sky screen.
// Static trusted markup only (no user data).

const roundRect = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;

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

interface HCaseOpts {
  L: number; R: number; T: number; B: number; nL: number; nR: number;
  dt: number; db: number; r: number; rh?: number; rn?: number; ch?: number; cv?: number;
}

/** H-shaped case: corner horns rise past the top/bottom edge; the strap sits between them. */
function hCase({ L, R, T, B, nL, nR, dt, db, r, rh = 3, rn = 4, ch = 0, cv = 0 }: HCaseOpts): string {
  const tl: Pt[] = ch ? [[L, T + cv, r], [L + ch, T, r]] : [[L, T, r]];
  const tr: Pt[] = ch ? [[R - ch, T, r], [R, T + cv, r]] : [[R, T, r]];
  const br: Pt[] = ch ? [[R, B - cv, r], [R - ch, B, r]] : [[R, B, r]];
  const bl: Pt[] = ch ? [[L + ch, B, r], [L, B - cv, r]] : [[L, B, r]];
  return roundPoly([
    ...tl, [nL, T, rh], [nL, T + dt, rn], [nR, T + dt, rn], [nR, T, rh], ...tr,
    ...br, [nR, B, rh], [nR, B - db, rn], [nL, B - db, rn], [nL, B, rh], ...bl,
  ]);
}

const TIME2 = hCase({ L: -25, R: 225, T: -52, B: 273, nL: 14, nR: 186, dt: 13, db: 14, r: 7, rh: 3, rn: 3, ch: 14, cv: 26 });

const TILE = ["#30353B", "#15171A"];
const STRAP = "#101214";
const SIDE = "#1EA7E4";
const FRONT = ["#EEF0F2", "#9AA0A6", "#D9DDE0"];
const BTN = "#C3C7CB";
const RING = "#E4E7EA";

export function logoSvg(size: number, idPrefix = "lg"): string {
  const id = idPrefix;
  const screen =
    `<rect width="200" height="228" fill="url(#${id}s)"/>` +
    `<path d="M100 122 L100 50" stroke="#FFFFFF" stroke-width="15" stroke-linecap="round"/>` +
    `<path d="M100 122 L152 152" stroke="#55FFAA" stroke-width="15" stroke-linecap="round"/>` +
    `<circle cx="100" cy="122" r="13" fill="#FFFFFF"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256" aria-hidden="true">
<defs>
<linearGradient id="${id}t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${TILE[0]}"/><stop offset="1" stop-color="${TILE[1]}"/></linearGradient>
<linearGradient id="${id}f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${FRONT[0]}"/><stop offset="0.55" stop-color="${FRONT[1]}"/><stop offset="1" stop-color="${FRONT[2]}"/></linearGradient>
<linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0055AA"/><stop offset="1" stop-color="#00AAFF"/></linearGradient>
<clipPath id="${id}c"><rect width="256" height="256" rx="56"/></clipPath>
<clipPath id="${id}sc"><path d="${roundRect(0, 0, 200, 228, 16)}"/></clipPath>
</defs>
<g clip-path="url(#${id}c)"><rect width="256" height="256" rx="56" fill="url(#${id}t)"/>
<g transform="translate(128 126) scale(0.54) translate(-100 -110.5)">
<rect x="18" y="-420" width="164" height="440" rx="14" fill="${STRAP}"/><rect x="18" y="253" width="164" height="440" rx="14" fill="${STRAP}"/>
<rect x="-35" y="15" width="14" height="61" rx="4" fill="${BTN}"/>
<rect x="221" y="15" width="14" height="61" rx="4" fill="${BTN}"/><rect x="221" y="85" width="14" height="60" rx="4" fill="${BTN}"/><rect x="221" y="152" width="14" height="58" rx="4" fill="${BTN}"/>
<path d="${TIME2}" fill="${SIDE}"/>
<g transform="translate(100 110) scale(0.965 0.98) translate(-100 -110)"><path d="${TIME2}" fill="url(#${id}f)"/></g>
<path d="${roundRect(-10, -22, 220, 270, 30)}" fill="${RING}"/>
<path d="${roundRect(-5, -12, 210, 250, 22)}" fill="#08090A"/>
<g clip-path="url(#${id}sc)">${screen}</g>
</g></g>
<rect x="0.75" y="0.75" width="254.5" height="254.5" rx="55.5" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="1.5"/>
</svg>`;
}

let markCount = 0;

/** A span.logo-mark wrapping the logo, with ids unique per instance. */
export function logoMark(size: number): HTMLElement {
  const span = document.createElement("span");
  span.className = "logo-mark";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = logoSvg(size, `lgm${++markCount}`);
  return span;
}
