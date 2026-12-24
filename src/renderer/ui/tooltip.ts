const SHOW_DELAY = 400;
const WARM_MS = 500;

let warmUntil = 0;
let current: { tip: HTMLElement; owner: HTMLElement } | null = null;
let nextId = 0;

function hideCurrent(): void {
  if (!current) return;
  current.tip.remove();
  current.owner.removeAttribute("data-tip-open");
  current = null;
  warmUntil = Date.now() + WARM_MS;
}

// Guarded so DOM-free (node) tests can import modules that use tooltips.
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideCurrent();
  });
}

export function attachTooltip(target: HTMLElement, text: string, shortcut?: string): () => void {
  const id = `ui-tip-${++nextId}`;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const show = (): void => {
    timer = undefined;
    hideCurrent();
    const tip = document.createElement("div");
    tip.id = id;
    tip.className = "ui-tooltip";
    tip.setAttribute("role", "tooltip");
    const span = document.createElement("span");
    span.textContent = text;
    tip.append(span);
    if (shortcut) {
      const k = document.createElement("kbd");
      k.textContent = shortcut;
      tip.append(k);
    }
    document.body.append(tip);
    const r = target.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const left = Math.max(4, Math.min(r.left + r.width / 2 - tw / 2, window.innerWidth - tw - 4));
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(4, r.top - tip.offsetHeight - 8)}px`;
    target.setAttribute("data-tip-open", "");
    current = { tip, owner: target };
  };

  const enter = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    if (Date.now() < warmUntil) show();
    else timer = setTimeout(show, SHOW_DELAY);
  };
  const leave = (): void => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (current?.owner === target) hideCurrent();
  };

  target.setAttribute("aria-describedby", id);
  target.addEventListener("pointerenter", enter);
  target.addEventListener("focus", enter);
  target.addEventListener("pointerleave", leave);
  target.addEventListener("blur", leave);

  return () => {
    leave();
    target.removeEventListener("pointerenter", enter);
    target.removeEventListener("focus", enter);
    target.removeEventListener("pointerleave", leave);
    target.removeEventListener("blur", leave);
    target.removeAttribute("aria-describedby");
  };
}
