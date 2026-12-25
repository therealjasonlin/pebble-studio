// One icon family: 24 px grid, 1.6 stroke, round caps and joins.
// Stroke/fill attributes live on the root <svg>; children override only where needed.

export type IconName =
  | "apps" | "capture" | "watch" | "settings" | "plugin" | "plug" | "tap" | "shake"
  | "timeline" | "light" | "play" | "stop" | "gear" | "reinstall" | "trash"
  | "check" | "down" | "chev" | "add" | "grip" | "close" | "warn" | "info";

type Attrs = Record<string, string>;
type Shape = [tag: "path" | "circle" | "rect", attrs: Attrs];

const FILLED: Attrs = { fill: "currentColor", stroke: "none" };

const SHAPES: Record<IconName, Shape[]> = {
  apps: [
    ["rect", { x: "3.5", y: "3.5", width: "7", height: "7", rx: "2" }],
    ["rect", { x: "13.5", y: "3.5", width: "7", height: "7", rx: "2" }],
    ["rect", { x: "3.5", y: "13.5", width: "7", height: "7", rx: "2" }],
    ["rect", { x: "13.5", y: "13.5", width: "7", height: "7", rx: "3.5" }],
  ],
  capture: [
    ["path", { d: "M4 8.5A2.5 2.5 0 0 1 6.5 6h1.8l1.4-2h4.6l1.4 2h1.8A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" }],
    ["circle", { cx: "12", cy: "12.5", r: "3.4" }],
  ],
  watch: [
    ["path", { d: "M8 6V2.5M16 6V2.5M8 18v3.5M16 18v3.5" }],
    ["rect", { x: "6", y: "6", width: "12", height: "12", rx: "2" }],
    ["path", { d: "M18.5 9.5h1" }],
    ["path", { d: "M5.5 9.5h-1" }],
    ["path", { d: "M9 10.5h6M9 13.5h4" }],
  ],
  settings: [
    ["path", { d: "M4 7h9M17 7h3M4 17h3M11 17h9" }],
    ["circle", { cx: "15", cy: "7", r: "2" }],
    ["circle", { cx: "9", cy: "17", r: "2" }],
  ],
  plug: [
    ["path", { d: "M9 3.5v4.5M15 3.5v4.5" }],
    ["path", { d: "M6 8h12v3a6 6 0 0 1-12 0z" }],
    ["path", { d: "M12 17v3.5" }],
  ],
  plugin: [
    ["path", { d: "M9 3.5v4M15 3.5v4" }],
    ["path", { d: "M6.5 7.5h11v3.5a5.5 5.5 0 0 1-11 0z" }],
    ["path", { d: "M12 16.5v4" }],
  ],
  tap: [
    ["path", { d: "M9.5 11V5.5a1.5 1.5 0 0 1 3 0V11l4.2.8a2 2 0 0 1 1.6 2.3l-.7 4A2.5 2.5 0 0 1 15.1 20h-3.6a3 3 0 0 1-2.4-1.2L6 14.6a1.4 1.4 0 0 1 2-2l1.5 1.4" }],
  ],
  shake: [
    ["rect", { x: "8", y: "5", width: "8", height: "14", rx: "2" }],
    ["path", { d: "M4.5 9v6M19.5 9v6M2 11v2M22 11v2" }],
  ],
  timeline: [
    ["path", { d: "M6 4v16" }],
    ["circle", { cx: "6", cy: "8", r: "1.6", fill: "currentColor" }],
    ["path", { d: "M10 8h9M10 13h6M10 18h8" }],
  ],
  light: [
    ["circle", { cx: "12", cy: "12", r: "3.6" }],
    ["path", { d: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" }],
  ],
  play: [["path", { d: "M8 5.5v13l10.5-6.5z", ...FILLED }]],
  stop: [["rect", { x: "6.5", y: "6.5", width: "11", height: "11", rx: "2.5" }]],
  gear: [
    ["path", { d: "M10.3 3.5h3.4l.5 2.3 1.6.9 2.2-.8 1.7 2.9-1.7 1.6v1.9l1.7 1.6-1.7 2.9-2.2-.8-1.6.9-.5 2.3h-3.4l-.5-2.3-1.6-.9-2.2.8-1.7-2.9 1.7-1.6v-1.9L4.3 8.8 6 5.9l2.2.8 1.6-.9z" }],
    ["circle", { cx: "12", cy: "12", r: "2.6" }],
  ],
  reinstall: [
    ["path", { d: "M19 12a7 7 0 1 1-2.1-5" }],
    ["path", { d: "M19.5 4.5V8H16" }],
  ],
  trash: [["path", { d: "M4.5 7h15M10 4h4M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7" }]],
  check: [["path", { d: "M6 12.5l4 4 8-9", "stroke-width": "2.2" }]],
  down: [["path", { d: "M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" }]],
  chev: [["path", { d: "M8 10l4 4 4-4" }]],
  add: [["path", { d: "M12 5v14M5 12h14" }]],
  grip: [
    ["circle", { cx: "9", cy: "6.5", r: "1.5", ...FILLED }],
    ["circle", { cx: "15", cy: "6.5", r: "1.5", ...FILLED }],
    ["circle", { cx: "9", cy: "12", r: "1.5", ...FILLED }],
    ["circle", { cx: "15", cy: "12", r: "1.5", ...FILLED }],
    ["circle", { cx: "9", cy: "17.5", r: "1.5", ...FILLED }],
    ["circle", { cx: "15", cy: "17.5", r: "1.5", ...FILLED }],
  ],
  close: [["path", { d: "M7 7l10 10M17 7L7 17" }]],
  warn: [
    ["path", { d: "M10.6 4.9a1.6 1.6 0 0 1 2.8 0l7 12.2a1.6 1.6 0 0 1-1.4 2.4H5a1.6 1.6 0 0 1-1.4-2.4z" }],
    ["path", { d: "M12 9.5v4" }],
    ["circle", { cx: "12", cy: "16.4", r: "0.9", ...FILLED }],
  ],
  info: [
    ["circle", { cx: "12", cy: "12", r: "8.5" }],
    ["path", { d: "M12 11v5" }],
    ["circle", { cx: "12", cy: "7.9", r: "0.9", ...FILLED }],
  ],
};

export const ICON_NAMES = Object.keys(SHAPES) as readonly IconName[];

const NS = "http://www.w3.org/2000/svg";

export function icon(name: IconName, opts: { size?: number; label?: string } = {}): SVGSVGElement {
  const size = String(opts.size ?? 16);
  const svg = document.createElementNS(NS, "svg");
  const root: Attrs = {
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  };
  for (const [k, v] of Object.entries(root)) svg.setAttribute(k, v);
  if (opts.label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", opts.label);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }
  for (const [tag, attrs] of SHAPES[name]) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}
