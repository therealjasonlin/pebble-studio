import { icon } from "./icons";
import { reducedMotion } from "./motion";

export interface MenuItem {
  id: string;
  label: string;
  leading?: Node;
  checked?: boolean;
  danger?: boolean;
  onSelect(): void;
}

interface Rect { x: number; y: number; w: number; h: number }
interface Size { w: number; h: number }

const EDGE = 8;
const EXIT_MS = 140;
const ENTER_MS = 220;
const SCROLL_GRACE_MS = 250;

export function placeMenu(
  anchor: Rect,
  menu: Size,
  viewport: Size,
  gap = 6,
): { x: number; y: number; originX: "left" | "right"; originY: "top" | "bottom" } {
  let y = anchor.y + anchor.h + gap;
  let originY: "top" | "bottom" = "top";
  if (anchor.y + anchor.h + gap + menu.h > viewport.h - EDGE) {
    y = anchor.y - gap - menu.h;
    originY = "bottom";
  }
  let x = anchor.x;
  let originX: "left" | "right" = "left";
  if (anchor.x + menu.w > viewport.w - EDGE) {
    x = Math.max(EDGE, anchor.x + anchor.w - menu.w);
    originX = "right";
  }
  return { x, y, originX, originY };
}

interface OpenHandle { el: HTMLElement; close(): void; returnFocus: HTMLElement | null; anchor: unknown }
let openMenuHandle: OpenHandle | null = null;


export function openMenu(opts: {
  anchor: HTMLElement | { x: number; y: number };
  items: MenuItem[];
  label: string;
  onClose?(): void;
}): { el: HTMLElement; close(): void } {
  const prev = openMenuHandle;
  if (prev && opts.anchor instanceof HTMLElement && prev.anchor === opts.anchor) {
    prev.close();
    return { el: prev.el, close: prev.close };
  }
  const inherited = prev ? prev.returnFocus : undefined;
  prev?.close();

  const returnFocus = inherited !== undefined
    ? inherited
    : document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const el = document.createElement("div");
  el.className = "ui-menu";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", opts.label);

  const buttons: HTMLButtonElement[] = [];
  for (const item of opts.items) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ui-menu__item" + (item.danger ? " ui-menu__item--danger" : "");
    b.tabIndex = -1;
    b.dataset.id = item.id;
    if (item.checked !== undefined) {
      b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-checked", String(item.checked));
    } else {
      b.setAttribute("role", "menuitem");
    }
    if (item.leading) {
      const lead = document.createElement("span");
      lead.className = "ui-menu__lead";
      lead.append(item.leading);
      b.append(lead);
    }
    const text = document.createElement("span");
    text.className = "ui-menu__label";
    text.textContent = item.label;
    b.append(text);
    if (item.checked) {
      const c = icon("check");
      c.classList.add("ui-menu__check");
      b.append(c);
    }
    b.addEventListener("click", () => {
      item.onSelect();
      close();
    });
    buttons.push(b);
    el.append(b);
  }
  document.body.append(el);

  const isEl = opts.anchor instanceof HTMLElement;
  let anchorRect: Rect;
  if (opts.anchor instanceof HTMLElement) {
    const r = opts.anchor.getBoundingClientRect();
    anchorRect = { x: r.left, y: r.top, w: r.width, h: r.height };
  } else {
    anchorRect = { x: opts.anchor.x, y: opts.anchor.y, w: 0, h: 0 };
  }
  const mr = el.getBoundingClientRect();
  const pos = placeMenu(anchorRect, { w: mr.width, h: mr.height }, { w: window.innerWidth, h: window.innerHeight });
  el.style.left = `${pos.x}px`;
  el.style.top = `${pos.y}px`;
  el.style.transformOrigin = `${pos.originX} ${pos.originY}`;
  if (isEl) (opts.anchor as HTMLElement).setAttribute("aria-expanded", "true");

  const animate = typeof el.animate === "function" && !reducedMotion();
  if (animate) {
    el.animate(
      [{ opacity: 0, transform: "scale(0.96)" }, { opacity: 1, transform: "scale(1)" }],
      { duration: ENTER_MS, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    );
  }

  const openedAt = Date.now();
  let closed = false;

  const focusAt = (i: number): void => {
    if (!buttons.length) return;
    buttons[(i + buttons.length) % buttons.length].focus();
  };
  const current = (): number => buttons.indexOf(document.activeElement as HTMLButtonElement);

  function close(): void {
    if (closed) return;
    closed = true;
    if (openMenuHandle === handle) openMenuHandle = null;
    document.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("blur", onBlur);
    if (isEl) (opts.anchor as HTMLElement).setAttribute("aria-expanded", "false");
    const finish = (): void => {
      const a = document.activeElement;
      const restore = !a || a === document.body || el.contains(a);
      el.remove();
      opts.onClose?.();
      if (restore && returnFocus && returnFocus.isConnected) returnFocus.focus();
    };
    if (!reducedMotion() && typeof el.animate === "function") {
      el.style.pointerEvents = "none";
      el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: EXIT_MS, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" });
    }
    if (reducedMotion()) finish();
    else setTimeout(finish, EXIT_MS);
  }

  function onPointerDown(e: Event): void {
    const t = e.target as Node;
    if (el.contains(t) || (opts.anchor instanceof HTMLElement && opts.anchor.contains(t))) return;
    close();
  }
  function onBlur(): void { close(); }
  function onScroll(): void {
    if (Date.now() - openedAt > SCROLL_GRACE_MS) close();
  }

  el.addEventListener("keydown", (e) => {
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); focusAt(current() + 1); break;
      case "ArrowUp": e.preventDefault(); focusAt(current() < 0 ? -1 : current() - 1); break;
      case "Home": e.preventDefault(); focusAt(0); break;
      case "End": e.preventDefault(); focusAt(buttons.length - 1); break;
      case "Enter":
      case " ": {
        e.preventDefault();
        const i = current();
        if (i >= 0) { opts.items[i].onSelect(); close(); }
        break;
      }
      case "Escape": e.preventDefault(); close(); break;
      case "Tab": close(); break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const ch = e.key.toLowerCase();
          const n = buttons.length;
          for (let k = 1; k <= n; k++) {
            const i = (current() + k + n) % n;
            if (opts.items[i].label.toLowerCase().startsWith(ch)) { focusAt(i); break; }
          }
        }
    }
  });

  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("scroll", onScroll, true);
  // Alt-tab or a click into another app: don't leave the menu over an unfocused window.
  window.addEventListener("blur", onBlur);

  const handle: OpenHandle = { el, close, returnFocus, anchor: opts.anchor };
  openMenuHandle = handle;
  // Start on the checked item (e.g. the current model), else the first.
  const checked = opts.items.findIndex((i) => i.checked);
  focusAt(checked >= 0 ? checked : 0);
  return handle;
}
