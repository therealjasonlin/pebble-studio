export type Status = "running" | "starting" | "stopped" | "error";

const WORDS: Record<Status, string> = {
  running: "Running",
  starting: "Starting",
  stopped: "Stopped",
  error: "Error",
};

export function statusDot(s: Status): { el: HTMLElement; set(s: Status): void } {
  const el = document.createElement("span");
  el.className = "ui-status";
  const dot = document.createElement("span");
  dot.className = "ui-status__dot";
  dot.setAttribute("aria-hidden", "true");
  const word = document.createElement("span");
  el.append(dot, word);
  const set = (next: Status): void => {
    el.dataset.status = next;
    word.textContent = WORDS[next];
  };
  set(s);
  return { el, set };
}
