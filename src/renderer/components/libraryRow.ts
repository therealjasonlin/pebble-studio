// One App Library row and its pieces (thumbnail, pixel glyph, spinner, the remove
// collapse). Pure DOM factories: every bit of state they need is passed in, and the
// actions call back into AppLibrary.
import type { LibraryEntry, PlatformId } from "../../shared/types.js";
import { iconButton } from "../ui/iconButton.js";
import { icon } from "../ui/icons.js";
import { reducedMotion } from "../ui/motion.js";
import { displayName, isRoundOnly, rowMeta, showsGear } from "./libraryModel.js";

export const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
export const COLLAPSE_MS = 280;
const SVG_NS = "http://www.w3.org/2000/svg";

// 12 x 12 pixel glyphs for a row with neither a thumbnail nor an icon: a watch for
// faces, a generic app shape for apps. No letters, no colours (currentColor only).
const GLYPHS: Record<"face" | "app", readonly string[]> = {
  face: [
    "....XXXX....",
    "....XXXX....",
    "...XXXXXX...",
    "..XXXXXXXX..",
    "..X......X..",
    "..X......XX.",
    "..X......X..",
    "..X......X..",
    "..XXXXXXXX..",
    "...XXXXXX...",
    "....XXXX....",
    "....XXXX....",
  ],
  app: [
    "............",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    "............",
    "............",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    ".XXXX..XXXX.",
    "............",
  ],
};

export function glyph(kind: "face" | "app"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("shape-rendering", "crispEdges");
  GLYPHS[kind].forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== "X") continue;
      const r = document.createElementNS(SVG_NS, "rect");
      r.setAttribute("x", String(x));
      r.setAttribute("y", String(y));
      r.setAttribute("width", "1");
      r.setAttribute("height", "1");
      r.setAttribute("fill", "currentColor");
      svg.appendChild(r);
    }
  });
  return svg;
}

export function spinner(): HTMLElement {
  const s = document.createElement("span");
  s.className = "ui-btn__spinner";
  s.setAttribute("aria-hidden", "true");
  return s;
}

/** 40 px tile: the saved thumbnail, else the app icon on the dark tile, else a glyph. */
export function buildThumb(e: LibraryEntry): HTMLElement {
  const tile = document.createElement("div");
  tile.className = "lib-thumb";
  if (isRoundOnly(e)) tile.classList.add("lib-thumb--round");
  const src = e.thumb ?? e.info?.icon;
  if (src) {
    if (!e.thumb) tile.classList.add("lib-thumb--icon");
    const img = document.createElement("img");
    img.alt = "";
    img.src = src;
    img.draggable = false;
    tile.appendChild(img);
  } else {
    tile.classList.add("lib-thumb--glyph");
    tile.appendChild(glyph(e.info?.kind === "face" ? "face" : "app"));
  }
  return tile;
}

/** Fold a row's height to 0 over 280 ms (instant under reduced motion). */
export async function collapse(row: HTMLElement): Promise<void> {
  if (reducedMotion() || typeof row.animate !== "function") return;
  const h = row.offsetHeight;
  row.style.overflow = "hidden";
  const anim = row.animate(
    [
      { height: `${h}px`, opacity: 1 },
      { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px" },
    ],
    { duration: COLLAPSE_MS, easing: EASE, fill: "forwards" },
  );
  await anim.finished.catch(() => undefined);
}

/** What a row shows, as of the paint that builds it. */
export interface RowState {
  live: boolean;
  runningPath: string | null;
  loaded: ReadonlySet<string>;
  platform: PlatformId;
  reinstalledPath: string | null;
  reinstallingPath: string | null;
  clayInFlight: boolean;
  reinstallInFlight: boolean;
  /** Rows being removed: built already folded, so a repaint mid-collapse can't regrow them. */
  removing: ReadonlySet<string>;
}

export interface RowActions {
  /** A primary-button press on the row's grip handle (the only place a drag starts). */
  dragStart(path: string, row: HTMLLIElement, ev: PointerEvent): void;
  /** Alt+ArrowUp (-1) or Alt+ArrowDown (+1) on the grip handle. */
  keyMove(path: string, delta: -1 | 1): void;
  settings(path: string): void;
  reinstall(path: string, btn: HTMLButtonElement): void;
  remove(e: LibraryEntry, row: HTMLLIElement): void;
}

export function buildRow(e: LibraryEntry, s: RowState, act: RowActions): HTMLLIElement {
  const name = displayName(e);

  const li = document.createElement("li");
  li.className = "lib-item";
  li.dataset.path = e.path;
  if (s.removing.has(e.path)) li.classList.add("lib-item--gone");

  // Reorder handle: shown on row hover or focus. Pointer drag, or Alt+Up / Alt+Down.
  const gripBtn = iconButton({ icon: "grip", label: `Reorder ${name}` });
  gripBtn.classList.add("lib-grip");
  gripBtn.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
  gripBtn.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    act.dragStart(e.path, li, ev);
  });
  gripBtn.addEventListener("keydown", (ev) => {
    if (!ev.altKey || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
    ev.preventDefault();
    act.keyMove(e.path, ev.key === "ArrowUp" ? -1 : 1);
  });
  li.append(gripBtn, buildThumb(e));

  const body = document.createElement("div");
  body.className = "lib-body";
  const nameEl = document.createElement("span");
  nameEl.className = "lib-name";
  nameEl.textContent = name;
  const metaEl = document.createElement("div");
  metaEl.className = "lib-meta";
  if (s.reinstalledPath === e.path) {
    metaEl.classList.add("lib-meta--done");
    const done = document.createElement("span");
    done.className = "lib-meta__item";
    done.textContent = "Reinstalled";
    metaEl.append(icon("check", { size: 14 }), done);
  } else {
    const items = rowMeta(e, { live: s.live, runningPath: s.runningPath, loaded: s.loaded, platform: s.platform });
    for (const m of items) {
      const el = document.createElement("span");
      el.className = m.tone === "warn" ? "lib-meta__item lib-meta__item--warn" : "lib-meta__item";
      el.textContent = m.text;
      metaEl.appendChild(el);
    }
  }
  body.append(nameEl, metaEl);
  li.appendChild(body);

  const actions = document.createElement("div");
  actions.className = "lib-actions";
  const reveal = document.createElement("div");
  reveal.className = "lib-actions__reveal";

  // Per-app config (Clay). The bridge configures whichever app is in the
  // foreground on the watch, so the gear only shows while live.
  if (showsGear(e, s.live)) {
    const gearBtn = iconButton({ icon: "gear", label: `Settings for ${name}`, onClick: () => act.settings(e.path) });
    gearBtn.classList.add("lib-gear");
    gearBtn.disabled = s.clayInFlight;
    reveal.appendChild(gearBtn);
  }

  // Reinstall (#17): re-install from the stored path so a fresh build is
  // picked up. It stays enabled while not live — installPath then queues it
  // for the next Launch, same as a drop.
  const reinstallBtn = iconButton({ icon: "reinstall", label: `Reinstall ${name} from disk` });
  reinstallBtn.classList.add("lib-reinstall");
  reinstallBtn.disabled = s.reinstallInFlight;
  if (s.reinstallingPath === e.path) {
    reinstallBtn.replaceChildren(spinner());
    reinstallBtn.setAttribute("aria-busy", "true");
  }
  reinstallBtn.addEventListener("click", () => act.reinstall(e.path, reinstallBtn));
  reveal.appendChild(reinstallBtn);

  const removeBtn = iconButton({ icon: "trash", label: `Remove ${name}`, tone: "danger", onClick: () => act.remove(e, li) });
  removeBtn.classList.add("lib-remove");

  actions.append(reveal, removeBtn);
  li.appendChild(actions);
  return li;
}
