// Pointer drag for one App Library row, within its own list (group). Pointer events,
// not the HTML5 drag API: that one is reserved for .pbw files dropped from outside.
//
// While dragging, the source row stays in place at 40% opacity, a fixed-position clone
// follows the pointer, and a 2 px accent line (with an end ring) marks the gap the row
// would drop into. Dropping outside the list, Esc, pointercancel or the window losing
// focus cancels. The caller gets the gap only on a real drop.

/** Pixels the pointer must travel before a press on the handle becomes a drag. */
const DRAG_THRESHOLD = 4;

export interface RowDragOptions {
  row: HTMLElement;
  /** The group's list; only its rows are drop targets. */
  list: HTMLElement;
  start: PointerEvent;
  /** Called once the drag is over, before `onDrop`, whether it dropped or not. */
  onEnd(): void;
  /** `gap` is the slot in the list's current row order (0 = before the first row,
   * n = after the last), counting the source row. Not called for a gap that would
   * leave the row where it is. */
  onDrop(gap: number): void;
}

export function beginRowDrag(o: RowDragOptions): void {
  const { row, list, start } = o;
  const rows = (): HTMLElement[] => Array.from(list.querySelectorAll<HTMLElement>(":scope > .lib-item"));
  const from = rows().indexOf(row);
  const startY = start.clientY;
  const startTop = row.getBoundingClientRect().top;
  // The handle that took the press (begin is called from its pointerdown, so
  // currentTarget is still set) and the one pointer this drag follows.
  const captureEl = (start.currentTarget ?? start.target) as Element | null;
  const pointerId = start.pointerId;
  let active = false;
  let gap: number | null = null;
  let ghost: HTMLElement | null = null;
  let line: HTMLElement | null = null;

  const activate = (): void => {
    active = true;
    const r = row.getBoundingClientRect();
    ghost = row.cloneNode(true) as HTMLElement;
    ghost.classList.add("lib-drag-ghost");
    ghost.removeAttribute("data-path");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px` });
    line = document.createElement("div");
    line.className = "lib-drop-line";
    line.setAttribute("aria-hidden", "true");
    line.hidden = true;
    row.style.opacity = "0.4";
    document.body.classList.add("lib-dragging");
    document.body.append(ghost, line);
  };

  /** The gap under the pointer, or null when it is outside the list. */
  const gapAt = (x: number, y: number): { gap: number; y: number; left: number; width: number } | null => {
    const rs = rows().map((r) => r.getBoundingClientRect());
    if (rs.length === 0) return null;
    const left = Math.min(...rs.map((r) => r.left));
    const right = Math.max(...rs.map((r) => r.right));
    const slack = rs[0].height / 2;
    if (x < left || x > right || y < rs[0].top - slack || y > rs[rs.length - 1].bottom + slack) return null;
    const g = rs.filter((r) => r.top + r.height / 2 < y).length;
    const lineY =
      g === 0 ? rs[0].top : g === rs.length ? rs[rs.length - 1].bottom : (rs[g - 1].bottom + rs[g].top) / 2;
    return { gap: g, y: lineY, left, width: right - left };
  };

  const onMove = (e: PointerEvent): void => {
    if (e.pointerId !== pointerId) return;
    if (!active) {
      if (Math.abs(e.clientY - startY) < DRAG_THRESHOLD) return;
      activate();
    }
    e.preventDefault();
    if (ghost) ghost.style.top = `${startTop + (e.clientY - startY)}px`;
    const hit = gapAt(e.clientX, e.clientY);
    // A gap either side of the source row is no move at all: show no line for it.
    gap = hit && hit.gap !== from && hit.gap !== from + 1 ? hit.gap : null;
    if (!line) return;
    line.hidden = gap === null;
    if (hit && gap !== null) {
      Object.assign(line.style, { top: `${hit.y - 1}px`, left: `${hit.left}px`, width: `${hit.width}px` });
    }
  };

  const end = (drop: boolean): void => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onCancel);
    try {
      if (captureEl?.hasPointerCapture?.(pointerId)) captureEl.releasePointerCapture(pointerId);
    } catch { /* pointer already gone */ }
    ghost?.remove();
    line?.remove();
    row.style.opacity = "";
    document.body.classList.remove("lib-dragging");
    const target = gap;
    o.onEnd();
    if (drop && active && target !== null) o.onDrop(target);
  };
  const onUp = (e: PointerEvent): void => { if (e.pointerId === pointerId) end(true); };
  /** pointercancel for our pointer, or the window losing focus. */
  const onCancel = (e: Event): void => {
    if (e instanceof PointerEvent && e.pointerId !== pointerId) return;
    end(false);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    end(false);
  };

  // Keep the pointer stream even if it leaves the window mid-drag.
  try { captureEl?.setPointerCapture?.(pointerId); } catch { /* no active pointer */ }
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onCancel);
}
