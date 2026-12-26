// @vitest-environment jsdom
// v3.6.0 Task 3: Launch clicked while the old watch is still stopping is queued
// (label "Launching…") and boots once the stop finishes; the latest pick wins and
// Stop clears it. Also: boot() lists the library while start() is in flight.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@novnc/novnc", () => ({
  default: class {
    addEventListener(): void {}
    disconnect(): void {}
  },
}));

import { EmulatorView } from "../../src/renderer/components/EmulatorView.js";

const EP = { host: "localhost", port: 6080, wsPath: "/" };
let start: ReturnType<typeof vi.fn>;
let stop: ReturnType<typeof vi.fn>;
let libList: ReturnType<typeof vi.fn>;
/** Resolvers for stop() calls that are being held open. */
let heldStops: Array<() => void>;
let holdStops: boolean;

beforeEach(() => {
  localStorage.clear();
  heldStops = [];
  holdStops = false;
  start = vi.fn(() => Promise.resolve(EP));
  stop = vi.fn(() => (holdStops ? new Promise<void>((r) => { heldStops.push(r); }) : Promise.resolve()));
  libList = vi.fn(() => Promise.resolve([]));
  const known: Record<string, unknown> = {
    start,
    stop,
    libList,
    getAppLogHistory: () => Promise.resolve([]),
    activateHealth: () => Promise.resolve({ ok: true, status: 0 }),
  };
  (window as unknown as { studio: unknown }).studio = new Proxy(known, {
    get(target, name: string) {
      if (name in target) return target[name];
      if (name.startsWith("on")) return () => () => {};
      return () => Promise.resolve(undefined);
    },
  });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});
afterEach(() => { document.body.innerHTML = ""; });

function makeView(): EmulatorView {
  const view = new EmulatorView();
  document.body.appendChild(view.el);
  return view;
}
const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const launchBtn = (view: EmulatorView): HTMLButtonElement => view.el.querySelector<HTMLButtonElement>("#emu-relaunch")!;
/** The button's label text node (exact copy, without the icon). */
const launchLabel = (view: EmulatorView): string => launchBtn(view).lastElementChild?.textContent ?? "";
const releaseStops = async (): Promise<void> => {
  while (heldStops.length) { heldStops.shift()!(); await flush(); }
};

/** A live emery, then a stop that is held open (state "stopping"). */
async function liveThenStopping(view: EmulatorView, how: () => void): Promise<void> {
  await view.show("emery", { boot: true });
  expect(view.isLive()).toBe(true);
  start.mockClear();
  holdStops = true;
  how();
  await flush();
}

describe("Launch while the old watch is stopping", () => {
  it("launch during stop is queued", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.forceClose(); });
    expect(launchBtn(view).disabled).toBe(false); // clickable while stopping
    await view.launch();
    expect(launchLabel(view)).toBe("Launching…");
    expect(start).not.toHaveBeenCalled();
    holdStops = false;
    await releaseStops();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("emery");
    expect(view.isLive()).toBe(true);
    expect(launchBtn(view).textContent).not.toContain("Launching…");
  });

  it("queued launch boots the latest pick", async () => {
    const view = makeView();
    // Manual-mode model switch: the old emery is stopping on the way to basalt.
    await liveThenStopping(view, () => { void view.show("basalt", { boot: false }); });
    await view.launch(); // queued
    expect(launchLabel(view)).toBe("Launching…");
    void view.show("chalk", { boot: false }); // a newer pick before the stop finishes
    await flush();
    expect(start).not.toHaveBeenCalled();
    holdStops = false;
    await releaseStops();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("chalk");
  });

  it("a queued launch during a model switch boots the newly picked watch", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.show("basalt", { boot: false }); });
    await view.launch();
    holdStops = false;
    await releaseStops();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("basalt");
  });

  it("stop clears a queued launch", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.forceClose(); });
    await view.launch(); // queued
    expect(view.el.querySelector<HTMLButtonElement>("#emu-force-close")!.disabled).toBe(false);
    void view.forceClose(); // Stop again
    await flush();
    expect(launchBtn(view).textContent).not.toContain("Launching…");
    holdStops = false;
    await releaseStops();
    expect(start).not.toHaveBeenCalled();
    expect(view.isLive()).toBe(false);
  });
});

describe("Stop while stops overlap (fix round 1)", () => {
  it("stop clears a queued launch after an older overlapping stop settled", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.show("basalt", { boot: false }); });
    void view.show("chalk", { boot: false }); // second stop overlaps the first
    await flush();
    await view.launch(); // queued for chalk
    expect(launchLabel(view)).toBe("Launching…");
    heldStops.shift()!(); // the older stop settles first
    await flush();
    void view.forceClose(); // Stop: must cancel the queue whatever `state` reads
    await flush();
    expect(launchLabel(view)).not.toBe("Launching…");
    holdStops = false;
    await releaseStops();
    expect(start).not.toHaveBeenCalled();
    expect(view.isLive()).toBe(false);
  });

  it("stop clears a queued launch even when the view already reads stopped", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.forceClose(); }); // stop #1 held
    void view.show("basalt", { boot: false }); // manual switch: stop #2 held
    await flush();
    heldStops.splice(1, 1)[0](); // stop #2 settles first -> basalt chrome, state "stopped"
    await flush();
    await view.launch(); // stop #1 still in flight -> queued
    expect(launchLabel(view)).toBe("Launching…");
    await view.forceClose(); // state reads "stopped": must still clear the queue
    expect(launchLabel(view)).toBe("Launch");
    holdStops = false;
    await releaseStops();
    expect(start).not.toHaveBeenCalled();
  });

  it("stop during an auto-mode switch cancels the switch's boot", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.show("basalt", { boot: true }); });
    await view.launch(); // queued behind the switch's stop
    const stopBtn = view.el.querySelector<HTMLButtonElement>("#emu-force-close")!;
    expect(stopBtn.disabled).toBe(false);
    void view.forceClose();
    await flush();
    holdStops = false;
    await releaseStops();
    expect(start).not.toHaveBeenCalled();
    expect(view.isLive()).toBe(false);
  });

  it("a stale teardown finishing late does not clobber a newer boot", async () => {
    const view = makeView();
    await liveThenStopping(view, () => { void view.forceClose(); }); // stop #1 held
    void view.show("basalt", { boot: true }); // auto switch: stop #2 held
    await flush();
    holdStops = false;
    heldStops.splice(1, 1)[0](); // stop #2 settles first -> basalt boots
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("basalt");
    expect(view.isLive()).toBe(true);
    await releaseStops(); // stop #1 settles late
    expect(view.isLive()).toBe(true);
  });
});

describe("boot()", () => {
  it("boot lists apps while starting", async () => {
    let resolveList!: (v: unknown[]) => void;
    let resolveStart!: (v: typeof EP) => void;
    libList.mockImplementation(() => new Promise((r) => { resolveList = r; }));
    start.mockImplementation(() => new Promise((r) => { resolveStart = r; }));
    const view = makeView();
    void view.show("emery", { boot: true });
    await flush();
    expect(libList).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1); // both in flight, neither resolved
    resolveStart(EP);
    resolveList([]);
    await flush();
    expect(view.isLive()).toBe(true);
  });
});
