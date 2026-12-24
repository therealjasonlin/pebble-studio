const EXIT_MS = 140;
const PLAIN_MS = 2600;
const ACTION_MS = 5000;

let slotEl: HTMLElement | null = null;
let current: { el: HTMLElement; dismiss(): void; kill(): void } | null = null;

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getSlot(): HTMLElement {
  if (!slotEl || !slotEl.isConnected) {
    slotEl = document.createElement("div");
    slotEl.className = "toast-slot";
    slotEl.setAttribute("role", "status");
    slotEl.setAttribute("aria-live", "polite");
    document.body.append(slotEl);
  }
  return slotEl;
}

export function showToast(opts: {
  message: string;
  action?: { label: string; run(): void };
}): { dismiss(): void } {
  const slot = getSlot();
  current?.kill(); // a replaced toast goes at once, no exit wait

  const el = document.createElement("div");
  el.className = "toast";
  const msg = document.createElement("span");
  msg.className = "toast__msg";
  msg.textContent = opts.message;
  el.append(msg);

  const duration = opts.action ? ACTION_MS : PLAIN_MS;
  let life: ReturnType<typeof setTimeout> | undefined;
  let exit: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const kill = (): void => {
    closed = true;
    if (life !== undefined) clearTimeout(life);
    if (exit !== undefined) clearTimeout(exit);
    el.remove();
    if (current === handle) current = null;
  };
  const dismiss = (): void => {
    if (closed) return;
    closed = true;
    if (life !== undefined) clearTimeout(life);
    if (reducedMotion()) { kill(); return; }
    el.classList.add("is-leaving");
    exit = setTimeout(kill, EXIT_MS);
  };
  const handle = { el, dismiss, kill };

  if (opts.action) {
    const { label, run } = opts.action;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast__act";
    btn.textContent = label;
    let ran = false;
    btn.addEventListener("click", () => {
      if (ran || closed) return;
      ran = true;
      run();
      dismiss();
    });
    el.append(btn);
  }

  const bar = document.createElement("span");
  bar.className = "toast__timer";
  bar.setAttribute("aria-hidden", "true");
  bar.style.animationDuration = `${duration}ms`;
  el.append(bar);

  slot.replaceChildren(el);
  current = handle;
  life = setTimeout(dismiss, duration);
  return { dismiss };
}
