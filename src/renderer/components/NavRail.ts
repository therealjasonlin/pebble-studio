import { icon, type IconName } from "../ui/icons.js";

/**
 * Left navigation rail. A vertical list of nav items (SVG icon over a label);
 * one 3 px accent indicator slides (transform, --t-enter) to the selected item.
 * Selecting an item invokes `onSelect` with the item's id so the shell can swap
 * the right inspector pane. Only an optional update dot (setDot). Settings is pinned to the bottom (CSS).
 *
 * Pure presentation + selection state; owns no app data. The shell (main.ts)
 * wires the panes.
 */
export interface NavItem {
  id: string;
  /** Short visible label, e.g. "Apps". */
  label: string;
  icon: IconName;
}

/** Indicator height (px); matches `.nav-indicator` in app.css. */
const INDICATOR_H = 24;

export class NavRail {
  readonly el: HTMLElement;
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly indicator: HTMLElement;
  private selectedId: string;
  /** False until the indicator has been placed on a laid-out item. */
  private placed = false;

  constructor(
    private readonly items: NavItem[],
    private readonly onSelect: (id: string) => void,
    initial?: string,
  ) {
    this.selectedId = initial ?? items[0]?.id ?? "";

    this.el = document.createElement("nav");
    this.el.className = "nav-rail";
    this.el.setAttribute("role", "tablist");
    this.el.setAttribute("aria-label", "Inspector sections");

    this.indicator = document.createElement("span");
    this.indicator.className = "nav-indicator";
    this.indicator.setAttribute("aria-hidden", "true");
    this.el.appendChild(this.indicator);

    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nav-rail-item";
      btn.dataset.nav = item.id;
      btn.setAttribute("role", "tab");
      // Labels go in via textContent (never markup).
      const label = document.createElement("span");
      label.className = "nav-rail-label";
      label.textContent = item.label;
      const dot = document.createElement("span");
      dot.className = "nav-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.hidden = true;
      btn.append(icon(item.icon, { size: 22 }), label, dot);
      btn.addEventListener("click", () => this.select(item.id));
      this.buttons.set(item.id, btn);
      this.el.appendChild(btn);
    }

    this.syncState();
    // Offsets are 0 while detached; re-place the indicator once laid out and
    // whenever the rail resizes (the pinned Settings item moves with its height).
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => this.placeIndicator()).observe(this.el);
    }
  }

  /** Show or hide the update dot on an item. */
  setDot(id: string, on: boolean): void {
    const btn = this.buttons.get(id);
    const dot = btn?.querySelector<HTMLElement>(".nav-dot");
    if (!btn || !dot) return;
    dot.hidden = !on;
    const base = this.items.find((i) => i.id === id)?.label ?? id;
    btn.setAttribute("aria-label", on ? `${base}, updates available` : base);
  }

  /** Currently selected nav item id. */
  get value(): string {
    return this.selectedId;
  }

  /** Programmatically select an item; fires onSelect when it changes. */
  select(id: string): void {
    if (!this.buttons.has(id)) return;
    const changed = id !== this.selectedId;
    this.selectedId = id;
    this.syncState();
    if (changed) this.onSelect(id);
  }

  private syncState(): void {
    for (const [id, btn] of this.buttons) {
      const active = id === this.selectedId;
      btn.classList.toggle("nav-rail-item--active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }
    this.placeIndicator();
  }

  private placeIndicator(): void {
    const btn = this.buttons.get(this.selectedId);
    if (!btn) return;
    const y = btn.offsetTop + (btn.offsetHeight - INDICATOR_H) / 2;
    const transform = `translateY(${Math.round(y * 100) / 100}px)`;
    const s = this.indicator.style;
    if (this.placed || btn.offsetHeight === 0) {
      s.transform = transform;
      return;
    }
    // First real placement: jump there (nothing moves on its own), then restore
    // the slide for later selections.
    this.placed = true;
    s.transition = "none";
    s.transform = transform;
    void this.indicator.offsetWidth; // commit the jump before the transition returns
    s.transition = "";
  }
}
