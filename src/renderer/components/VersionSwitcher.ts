import type { PlatformId } from "../../shared/types.js";
import { PLATFORMS } from "../../main/backend/emulatorRegistry.js"; // pure module, bundled by Vite
import { frameSvg } from "../chrome/frames.js";
import { loadFinish } from "../chrome/finishStore.js";
import { icon } from "../ui/icons.js";
import { openMenu } from "../ui/menu.js";

/**
 * First-letter type-ahead: index of the next option (cyclically, AFTER `current`)
 * whose label begins with `ch`, case-insensitively. Returns `current` when nothing
 * else matches. Pure + unit-tested. The model menu (ui/menu.ts) applies the same rule.
 */
export function nextTypeAheadIndex(labels: readonly string[], current: number, ch: string): number {
  const c = ch.toLowerCase();
  const n = labels.length;
  for (let off = 1; off <= n; off++) {
    const i = (current + off) % n;
    if (labels[i].toLowerCase().startsWith(c)) return i;
  }
  return current;
}

const FINISH_EVENT = "pebble-studio:finish-changed";

/** A mini watch in the model's saved finish. frameSvg output is trusted static markup
 *  built only from constants; every copy in the DOM gets its own id prefix. */
function miniWatch(p: PlatformId, height: number, idPrefix: string): HTMLElement {
  const span = document.createElement("span");
  span.className = "picker-mini";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = frameSvg(p, loadFinish(p), { face: true, height, idPrefix });
  return span;
}

/**
 * The command-bar model picker: a trigger (26 px mini watch in the current finish,
 * the model name, a chevron) that opens the model menu (ui/menu.ts) from itself.
 * Each menu item has a 22 px mini watch; the current model is checked.
 *
 * Public API (consumed by main.ts):
 *  - constructor(onChange, initial)
 *  - `.el` is the root element
 *  - `.value` getter/setter (the setter does not fire onChange)
 */
export class VersionSwitcher {
  readonly el: HTMLElement;

  private readonly onChange: (id: PlatformId) => void;
  private readonly button: HTMLButtonElement;
  private readonly mini: HTMLElement;
  private readonly name: HTMLSpanElement;
  private selected: PlatformId;

  constructor(onChange: (id: PlatformId) => void, initial: PlatformId = "basalt") {
    this.onChange = onChange;
    this.selected = PLATFORMS.some((p) => p.id === initial) ? initial : PLATFORMS[0].id;

    const root = document.createElement("div");
    root.className = "picker";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "picker-btn";
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");

    this.mini = document.createElement("span");
    this.mini.className = "picker-btn__mini";
    this.name = document.createElement("span");
    this.name.className = "picker-btn__name";
    const chev = icon("chev", { size: 16 });
    chev.classList.add("picker-btn__chev");
    button.append(this.mini, this.name, chev);

    // Toggle contract (ui/menu.ts): always call openMenu with this anchor; when the
    // menu is already open for it, the call closes it.
    button.addEventListener("click", () => this.openModelMenu());
    button.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (button.getAttribute("aria-expanded") !== "true") this.openModelMenu();
      }
    });
    // The trigger's mini watch follows the current model's finish.
    window.addEventListener(FINISH_EVENT, (e) => {
      const d = (e as CustomEvent<{ platform: PlatformId }>).detail;
      if (d?.platform === this.selected) this.render();
    });

    root.append(button);
    this.el = root;
    this.button = button;
    this.render();
  }

  get value(): PlatformId {
    return this.selected;
  }

  /**
   * Programmatically set the selection WITHOUT firing onChange: the caller drives
   * the preview itself, so this only keeps the shown value in sync.
   */
  set value(id: PlatformId) {
    if (!PLATFORMS.some((p) => p.id === id) || id === this.selected) return;
    this.selected = id;
    this.render();
  }

  private render(): void {
    const p = PLATFORMS.find((x) => x.id === this.selected)!;
    this.name.textContent = p.label;
    this.mini.replaceChildren(miniWatch(p.id, 26, "picker"));
  }

  private openModelMenu(): void {
    openMenu({
      anchor: this.button,
      label: "Watch model",
      items: PLATFORMS.map((p) => ({
        id: p.id,
        label: p.label,
        leading: miniWatch(p.id, 22, `picker-menu-${p.id}`),
        checked: p.id === this.selected,
        onSelect: () => this.choose(p.id),
      })),
    });
  }

  private choose(id: PlatformId): void {
    const changed = id !== this.selected;
    this.selected = id;
    this.render();
    if (changed) this.onChange(id);
  }
}
