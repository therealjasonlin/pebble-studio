// @vitest-environment jsdom
//
// App Library rows: Settings / Reinstall / Remove per row (by aria-label), grouped
// Watchfaces / Apps, the Running state, Remove with Undo, and the remembered filter.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AppLibrary } from "../../src/renderer/components/AppLibrary.js";
import { FILTER_KEY } from "../../src/renderer/components/libraryModel.js";
import type { LibraryEntry, PbwInfo } from "../../src/shared/types.js";

const A = "C:\\x\\a.pbw";
const B = "C:\\x\\b.pbw";
const C = "C:\\x\\c.pbw";

const INFO: PbwInfo = { uuid: "u-a", name: "a", version: "1.0", kind: "app", platforms: ["emery"], configurable: true };
const EA: LibraryEntry = { path: A, info: INFO };
const EB: LibraryEntry = { path: B, info: { ...INFO, uuid: "u-b", name: "b", configurable: false } };
const EC: LibraryEntry = { path: C, error: "Can't read this file" };

type Studio = {
  libList: ReturnType<typeof vi.fn>;
  loadedList: ReturnType<typeof vi.fn>;
  libAdd: ReturnType<typeof vi.fn>;
  install: ReturnType<typeof vi.fn>;
  libRemove: ReturnType<typeof vi.fn>;
  libMove: ReturnType<typeof vi.fn>;
  loadedClear: ReturnType<typeof vi.fn>;
};

let studio: Studio;
let live: boolean;

function mount(onForeground?: (e: LibraryEntry) => void): AppLibrary {
  const lib = new AppLibrary(() => "emery", undefined, () => live, onForeground);
  document.body.replaceChildren(lib.el);
  return lib;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
const reinstallButtons = (lib: AppLibrary) =>
  Array.from(lib.el.querySelectorAll<HTMLButtonElement>('[aria-label^="Reinstall"]'));
const btn = (lib: AppLibrary, label: string) =>
  lib.el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const errorText = (lib: AppLibrary) => lib.el.querySelector(".lib-error")!.textContent;
const row = (lib: AppLibrary, path: string) =>
  Array.from(lib.el.querySelectorAll<HTMLElement>(".lib-item")).find((r) => r.dataset.path === path) ?? null;
const meta = (lib: AppLibrary, path: string) => row(lib, path)!.querySelector(".lib-meta")!.textContent;

beforeEach(() => {
  live = true;
  localStorage.clear();
  studio = {
    libList: vi.fn().mockResolvedValue([EA, EB]),
    loadedList: vi.fn().mockResolvedValue([A]),
    libAdd: vi.fn().mockResolvedValue([A, B]),
    install: vi.fn().mockResolvedValue(undefined),
    libRemove: vi.fn().mockResolvedValue([B]),
    libMove: vi.fn().mockResolvedValue([]),
    loadedClear: vi.fn().mockResolvedValue(undefined),
  };
  (window as unknown as { studio: Studio }).studio = studio;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AppLibrary rows", () => {
  it("each row has Reorder, Settings, Reinstall, Remove by aria-label, Remove last", async () => {
    studio.libList.mockResolvedValue([EA, EB, EC]);
    const lib = mount();
    await lib.refresh();
    const rows = Array.from(lib.el.querySelectorAll(".lib-item"));
    expect(rows).toHaveLength(3);
    const labels = (r: Element) => Array.from(r.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"));
    const byPath = (p: string) => rows.find((r) => (r as HTMLElement).dataset.path === p)!;
    expect(labels(byPath(A))).toEqual(["Reorder a", "Settings for a", "Reinstall a from disk", "Remove a"]);
    expect(labels(byPath(B))).toEqual(["Reorder b", "Reinstall b from disk", "Remove b"]);
    expect(labels(byPath(C))).toEqual(["Reorder c.pbw", "Settings for c.pbw", "Reinstall c.pbw from disk", "Remove c.pbw"]);
    // No glyph text left on any button.
    for (const b of lib.el.querySelectorAll(".lib-item button")) expect(b.textContent).toBe("");
  });

  it("Settings gear opens the plugin config page when the entry has configPage", async () => {
    const P: LibraryEntry = { path: A, info: { ...INFO, configPage: "https://x.test/cfg" } };
    studio.libList.mockResolvedValue([P]);
    const open = vi.fn().mockResolvedValue(undefined);
    const port = vi.fn().mockResolvedValue(9000);
    (studio as unknown as Record<string, unknown>).clayOpenConfigPage = open;
    (studio as unknown as Record<string, unknown>).clayPhonesimPort = port;
    const lib = mount();
    await lib.refresh();
    btn(lib, "Settings for a").click();
    await settle();
    expect(open).toHaveBeenCalledWith("u-a");
    expect(port).not.toHaveBeenCalled();
  });

  it("Settings gear shows a rejected config-page open, minus Electron's remote-method prefix", async () => {
    const P: LibraryEntry = { path: A, info: { ...INFO, configPage: "https://x.test/cfg" } };
    studio.libList.mockResolvedValue([P]);
    (studio as unknown as Record<string, unknown>).clayOpenConfigPage = vi.fn().mockRejectedValue(
      new Error("Error invoking remote method 'clay:openConfigPage': Error: Start the emulator to open settings."));
    const lib = mount();
    await lib.refresh();
    btn(lib, "Settings for a").click();
    await settle();
    expect(lib.el.querySelector(".lib-error")!.textContent).toBe("Start the emulator to open settings.");
  });

  it("gear is disabled with the paused text while a real phone is connected", async () => {
    let phoneCb: (s: { state: string }) => void = () => {};
    Object.assign(studio, {
      phoneStatus: vi.fn().mockResolvedValue({ state: "idle" }),
      onPhoneStatus: vi.fn((cb: (s: { state: string }) => void) => { phoneCb = cb; return () => {}; }),
    });
    const lib = mount();
    await lib.refresh();
    expect(btn(lib, "Settings for a").disabled).toBe(false);
    phoneCb({ state: "connected" });
    expect(btn(lib, "Settings for a").disabled).toBe(true);
    expect(btn(lib, "Settings for a").title).toBe("Your phone is connected, so Studio's built-in phone is paused. Disconnect it to use this.");
    await lib.refresh(); // a repaint keeps the pause
    expect(btn(lib, "Settings for a").disabled).toBe(true);
    phoneCb({ state: "idle" });
    expect(btn(lib, "Settings for a").disabled).toBe(false);
    expect(btn(lib, "Settings for a").title).toBe("");
  });

  it("hides Settings while the watch is not live", async () => {
    live = false;
    const lib = mount();
    await lib.refresh();
    expect(lib.el.querySelector('[aria-label^="Settings"]')).toBeNull();
  });

  it("names come from textContent, never parsed as HTML", async () => {
    studio.libList.mockResolvedValue([{ path: A, info: { ...INFO, name: "<img src=x onerror=alert(1)>" } }]);
    const lib = mount();
    await lib.refresh();
    expect(lib.el.querySelector("img[src=x]")).toBeNull();
    expect(lib.el.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("groups rows under Watchfaces and Apps with counts", async () => {
    const F: LibraryEntry = { path: "C:\\x\\f.pbw", info: { ...INFO, uuid: "u-f", name: "f", kind: "face" } };
    studio.libList.mockResolvedValue([EA, F, EB]);
    const lib = mount();
    await lib.refresh();
    const heads = Array.from(lib.el.querySelectorAll(".lib-group__head")).map((h) => h.textContent);
    expect(heads).toEqual(["Watchfaces 1", "Apps 2"]);
    const faces = lib.el.querySelector('.lib-group[data-kind="face"]')!;
    expect(Array.from(faces.querySelectorAll<HTMLElement>(".lib-item")).map((r) => r.dataset.path)).toEqual([F.path]);
  });

  it("meta shows On watch and the version, never a middle dot", async () => {
    const lib = mount();
    await lib.refresh();
    expect(meta(lib, A)).toBe("On watch1.0");
    expect(lib.el.textContent).not.toContain("·");
    expect(lib.el.textContent).not.toContain("●");
  });

  it("uses the thumbnail, then the app icon, then the glyph tile", async () => {
    studio.libList.mockResolvedValue([
      { ...EA, thumb: "data:image/png;base64,AAAA" },
      { ...EB, info: { ...EB.info!, icon: "data:image/png;base64,BBBB" } },
      EC,
    ]);
    const lib = mount();
    await lib.refresh();
    const thumb = (p: string) => row(lib, p)!.querySelector(".lib-thumb")!;
    expect(thumb(A).querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(thumb(B).classList.contains("lib-thumb--icon")).toBe(true);
    expect(thumb(B).querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,BBBB");
    expect(thumb(C).querySelector("img")).toBeNull();
    expect(thumb(C).querySelector("svg")).not.toBeNull();
  });
});

describe("AppLibrary reinstall button", () => {
  it("re-installs the row's path when live, then refreshes", async () => {
    const lib = mount();
    await lib.refresh();
    studio.libList.mockClear();
    reinstallButtons(lib)[1].click();
    await flush();
    await flush();
    expect(studio.install).toHaveBeenCalledTimes(1);
    expect(studio.install).toHaveBeenCalledWith(B);
    expect(studio.libList).toHaveBeenCalled();
  });

  it("stays enabled when the emulator is not live, and queues instead of installing", async () => {
    live = false;
    const lib = mount();
    await lib.refresh();
    const b = reinstallButtons(lib)[0];
    expect(b.disabled).toBe(false);
    b.click();
    await flush();
    await flush();
    expect(studio.install).not.toHaveBeenCalled();
    expect(errorText(lib)).toBe("Added a.pbw — it will install when the watch starts");
  });

  it("shows the main process's reason without Electron's IPC prefix", async () => {
    studio.install.mockRejectedValue(new Error("Error invoking remote method 'emu:install': Error: Built with a newer Pebble SDK than 4.17. Switch to SDK 4.44 in Settings → Pebble SDK."));
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await flush();
    await flush();
    expect(errorText(lib)).toBe("Install failed: a.pbw — Built with a newer Pebble SDK than 4.17. Switch to SDK 4.44 in Settings → Pebble SDK.");
  });

  // Library apps installed at boot used to fail silently (console only), so an app
  // built for a newer SDK just never showed up on an older SDK's watch.
  it("shows library apps that failed to install at boot", async () => {
    const lib = mount();
    await lib.refresh();
    window.dispatchEvent(new CustomEvent("pebble-studio:lib-install-failed", { detail: [{ path: A, error: "Built with a newer Pebble SDK than 4.17." }] }));
    expect(errorText(lib)).toBe("Couldn't install a: Built with a newer Pebble SDK than 4.17.");
    window.dispatchEvent(new CustomEvent("pebble-studio:lib-install-failed", {
      detail: [{ path: A, error: "Built with a newer Pebble SDK than 4.17." }, { path: B, error: "x" }, { path: C, error: "y" }],
    }));
    expect(errorText(lib)).toBe("Couldn't install a: Built with a newer Pebble SDK than 4.17. 2 more apps didn't install either.");
  });

  it("shows file-not-found when the .pbw has moved", async () => {
    studio.install.mockRejectedValue(new Error(`file not found at ${A}`));
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await flush();
    await flush();
    expect(errorText(lib)).toBe(`Install failed: a.pbw — file not found at ${A}`);
  });

  it("ignores a second click while a reinstall is in flight, re-enables after", async () => {
    let finish!: () => void;
    studio.install.mockImplementation(() => new Promise<void>((r) => { finish = r; }));
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await flush();
    expect(reinstallButtons(lib).every((b) => b.disabled)).toBe(true);
    // The clicked button shows a spinner in place of its icon.
    expect(reinstallButtons(lib)[0].querySelector(".ui-btn__spinner")).not.toBeNull();
    reinstallButtons(lib)[0].click();
    await flush();
    expect(studio.install).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    expect(reinstallButtons(lib).every((b) => !b.disabled)).toBe(true);
  });

  it("shows Reinstalled in the meta line for 1.8 s, and marks the row Running", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fg = vi.fn();
    const lib = mount(fg);
    await lib.refresh();
    reinstallButtons(lib)[1].click();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(meta(lib, B)).toBe("Reinstalled");
    expect(row(lib, B)!.querySelector(".lib-meta svg")).not.toBeNull();
    expect(lib.runningPath).toBe(B);
    expect(fg).toHaveBeenCalledWith(EB);
    await vi.advanceTimersByTimeAsync(1800);
    expect(meta(lib, B)).toBe("Running1.0");
  });
});

describe("AppLibrary Running state", () => {
  it("apps-changed while live with nothing running picks the last loaded library path", async () => {
    studio.loadedList.mockResolvedValue([B, A]);
    const fg = vi.fn();
    const lib = mount(fg);
    window.dispatchEvent(new Event("pebble-studio:apps-changed"));
    await settle();
    expect(lib.runningPath).toBe(B); // library order [A, B]: B is the last one loaded
    expect(fg).toHaveBeenCalledWith(EB);
    // A later apps-changed while live keeps the current Running app.
    studio.loadedList.mockResolvedValue([A]);
    window.dispatchEvent(new Event("pebble-studio:apps-changed"));
    await settle();
    expect(lib.runningPath).toBe(B);
    expect(fg).toHaveBeenCalledTimes(1);
  });

  it("apps-changed while not live clears Running", async () => {
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await settle();
    expect(lib.runningPath).toBe(A);
    live = false;
    window.dispatchEvent(new Event("pebble-studio:apps-changed"));
    await settle();
    expect(lib.runningPath).toBeNull();
  });

  it("Clear clears Running", async () => {
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await settle();
    expect(lib.runningPath).toBe(A);
    await lib.clearEmulator();
    expect(lib.runningPath).toBeNull();
  });
});

describe("AppLibrary remove and Undo", () => {
  const toasts = () => Array.from(document.querySelectorAll(".toast"));
  const undo = () => document.querySelector<HTMLButtonElement>(".toast__act")!;

  it("remove shows Undo; Undo re-adds at the old index", async () => {
    const EC2: LibraryEntry = { path: C, info: { ...INFO, uuid: "u-c", name: "c" } };
    studio.libList.mockResolvedValue([EA, EB, EC2]);
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EA, EC2]);
    btn(lib, "Remove b").click();
    await settle();
    expect(studio.libRemove).toHaveBeenCalledWith(B);
    expect(toasts()).toHaveLength(1);
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Removed b");
    studio.libList.mockResolvedValue([EA, EB, EC2]);
    undo().click();
    await settle();
    expect(studio.libAdd).toHaveBeenCalledWith(B);
    expect(studio.libMove).toHaveBeenCalledWith(B, 1);
    expect(studio.libAdd.mock.invocationCallOrder[0]).toBeLessThan(studio.libMove.mock.invocationCallOrder[0]);
    expect(row(lib, B)).not.toBeNull();
  });

  // Review Focus 3: two removes in a row.
  it("a second remove replaces the toast; the first stays removed (Review Focus 3)", async () => {
    const EC2: LibraryEntry = { path: C, info: { ...INFO, uuid: "u-c", name: "c" } };
    studio.libList.mockResolvedValue([EA, EB, EC2]);
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EB, EC2]);
    btn(lib, "Remove a").click();
    await settle();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Removed a");
    studio.libList.mockResolvedValue([EB]);
    btn(lib, "Remove c").click();
    await settle();
    expect(toasts()).toHaveLength(1);
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Removed c");
    undo().click();
    await settle();
    expect(studio.libAdd).toHaveBeenCalledWith(C);
    expect(studio.libMove).toHaveBeenCalledWith(C, 1);
    expect(studio.libAdd).not.toHaveBeenCalledWith(A);
    expect(studio.libMove).not.toHaveBeenCalledWith(A, expect.anything());
  });
});

describe("AppLibrary remove robustness", () => {
  it("still offers Undo when the refresh after a remove fails", async () => {
    const lib = mount();
    await lib.refresh();
    studio.libList.mockRejectedValue(new Error("ipc down"));
    btn(lib, "Remove b").click();
    await settle();
    expect(studio.libRemove).toHaveBeenCalledWith(B);
    expect(document.querySelector(".toast__msg")!.textContent).toBe("Removed b");
    studio.libList.mockResolvedValue([EA, EB]);
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    expect(studio.libAdd).toHaveBeenCalledWith(B);
    expect(studio.libMove).toHaveBeenCalledWith(B, 1);
  });

  it("removing the Running app clears Running; Undo while live restores it", async () => {
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await settle();
    expect(lib.runningPath).toBe(A);
    studio.libList.mockResolvedValue([EB]);
    btn(lib, "Remove a").click();
    await settle();
    expect(lib.runningPath).toBeNull();
    studio.libList.mockResolvedValue([EA, EB]);
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    expect(studio.install).toHaveBeenLastCalledWith(A);
    expect(lib.runningPath).toBe(A);
  });

  it("removing another app keeps Running", async () => {
    const lib = mount();
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await settle();
    studio.libList.mockResolvedValue([EA]);
    btn(lib, "Remove b").click();
    await settle();
    expect(lib.runningPath).toBe(A);
  });
});

describe("AppLibrary filter", () => {
  it("filter is remembered", async () => {
    const F: LibraryEntry = { path: "C:\\x\\f.pbw", info: { ...INFO, uuid: "u-f", name: "f", kind: "face" } };
    studio.libList.mockResolvedValue([EA, F]);
    const lib = mount();
    await lib.refresh();
    const opt = (l: AppLibrary, label: string) =>
      Array.from(l.el.querySelectorAll<HTMLButtonElement>(".ui-seg__opt")).find((b) => b.textContent === label)!;
    opt(lib, "Apps").click();
    expect(localStorage.getItem(FILTER_KEY)).toBe("app");
    expect(lib.el.querySelector('.lib-group[data-kind="face"]')).toBeNull();
    const lib2 = mount();
    expect(opt(lib2, "Apps").getAttribute("aria-checked")).toBe("true");
    await lib2.refresh();
    expect(Array.from(lib2.el.querySelectorAll<HTMLElement>(".lib-item")).map((r) => r.dataset.path)).toEqual([A]);
  });
});

// ── Task 16: drag and keyboard reorder, drop zone, hold to clear ────────────────
const face = (id: string): LibraryEntry => ({ path: id, info: { ...INFO, uuid: `u-${id}`, name: id, kind: "face" } });
const app = (id: string): LibraryEntry => ({ path: id, info: { ...INFO, uuid: `u-${id}`, name: id, kind: "app" } });
const grip = (lib: AppLibrary, path: string) => row(lib, path)!.querySelector<HTMLButtonElement>(".lib-grip")!;
const altKey = (key: string) => new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true });
const pointer = (type: string, clientY: number, clientX = 10) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY });

/** Lay rows out 40 px apart, 300 px wide, in DOM order within each group. */
function stubRowRects(lib: AppLibrary): void {
  for (const list of lib.el.querySelectorAll(".lib-list")) {
    Array.from(list.querySelectorAll<HTMLElement>(".lib-item")).forEach((r, i) => {
      r.getBoundingClientRect = () =>
        ({ top: i * 40, bottom: i * 40 + 40, left: 0, right: 300, width: 300, height: 40, x: 0, y: i * 40, toJSON: () => ({}) }) as DOMRect;
    });
  }
}

describe("AppLibrary keyboard reorder", () => {
  it("Alt+Down on a handle moves the row one place within its group", async () => {
    const order = [face("f1"), app("a1"), face("f2")];
    studio.libList.mockResolvedValue(order);
    studio.libMove.mockResolvedValue([order[1], order[2], order[0]]);
    const lib = mount();
    await lib.refresh();
    grip(lib, "f1").focus();
    grip(lib, "f1").dispatchEvent(altKey("ArrowDown"));
    await settle();
    expect(studio.libMove).toHaveBeenCalledWith("f1", 2);
    expect(document.activeElement).toBe(grip(lib, "f1"));
    // The app between the faces did not move.
    const faces = lib.el.querySelector('.lib-group[data-kind="face"]')!;
    expect(Array.from(faces.querySelectorAll<HTMLElement>(".lib-item")).map((r) => r.dataset.path)).toEqual(["f2", "f1"]);
  });

  it("Alt+Up on the first row of a group does nothing", async () => {
    studio.libList.mockResolvedValue([app("a1"), face("f1"), face("f2")]);
    const lib = mount();
    await lib.refresh();
    grip(lib, "f1").dispatchEvent(altKey("ArrowUp"));
    await settle();
    expect(studio.libMove).not.toHaveBeenCalled();
  });

  it("the handle is labelled and only the handle starts a drag", async () => {
    studio.libList.mockResolvedValue([face("f1"), face("f2")]);
    const lib = mount();
    await lib.refresh();
    expect(grip(lib, "f1").getAttribute("aria-label")).toBe("Reorder f1");
    stubRowRects(lib);
    btn(lib, "Remove f2").dispatchEvent(pointer("pointerdown", 60));
    window.dispatchEvent(pointer("pointermove", 0));
    window.dispatchEvent(pointer("pointerup", 0));
    await settle();
    expect(studio.libMove).not.toHaveBeenCalled();
    expect(document.querySelector(".lib-drag-ghost")).toBeNull();
  });
});

describe("AppLibrary pointer drag", () => {
  it("a pointer drag drops between rows and persists", async () => {
    const order = [face("f1"), face("f2"), face("f3")];
    studio.libList.mockResolvedValue(order);
    studio.libMove.mockResolvedValue([order[2], order[0], order[1]]);
    const lib = mount();
    await lib.refresh();
    stubRowRects(lib);
    grip(lib, "f3").dispatchEvent(pointer("pointerdown", 100));
    window.dispatchEvent(pointer("pointermove", 0));
    expect(row(lib, "f3")!.style.opacity).toBe("0.4");
    expect(document.querySelector(".lib-drag-ghost")).not.toBeNull();
    expect(document.querySelector(".lib-drop-line")).not.toBeNull();
    window.dispatchEvent(pointer("pointerup", 0));
    await settle();
    expect(studio.libMove).toHaveBeenCalledWith("f3", 0);
    expect(document.querySelector(".lib-drag-ghost")).toBeNull();
    expect(document.querySelector(".lib-drop-line")).toBeNull();
    const paths = Array.from(lib.el.querySelectorAll<HTMLElement>(".lib-item")).map((r) => r.dataset.path);
    expect(paths).toEqual(["f3", "f1", "f2"]);
  });

  // Review Focus 4: a drop inside the Watchfaces group leaves interleaved apps in place.
  it("maps a drop inside the group to the library index past interleaved apps (Review Focus 4)", async () => {
    studio.libList.mockResolvedValue([face("f1"), app("a1"), face("f2"), app("a2"), face("f3")]);
    const lib = mount();
    await lib.refresh();
    stubRowRects(lib);
    // f1 to the end of the faces: after f3 (library index 4 once f1 is lifted out).
    grip(lib, "f1").dispatchEvent(pointer("pointerdown", 20));
    window.dispatchEvent(pointer("pointermove", 115));
    window.dispatchEvent(pointer("pointerup", 115));
    await settle();
    expect(studio.libMove).toHaveBeenCalledWith("f1", 4);
  });

  it("Esc cancels a drag with no IPC", async () => {
    studio.libList.mockResolvedValue([face("f1"), face("f2"), face("f3")]);
    const lib = mount();
    await lib.refresh();
    stubRowRects(lib);
    grip(lib, "f3").dispatchEvent(pointer("pointerdown", 100));
    window.dispatchEvent(pointer("pointermove", 0));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(pointer("pointerup", 0));
    await settle();
    expect(studio.libMove).not.toHaveBeenCalled();
    expect(row(lib, "f3")!.style.opacity).toBe("");
    expect(document.querySelector(".lib-drag-ghost")).toBeNull();
  });

  it("dropping outside the group cancels with no IPC", async () => {
    studio.libList.mockResolvedValue([face("f1"), face("f2")]);
    const lib = mount();
    await lib.refresh();
    stubRowRects(lib);
    grip(lib, "f2").dispatchEvent(pointer("pointerdown", 60));
    window.dispatchEvent(pointer("pointermove", 400));
    expect(document.querySelector<HTMLElement>(".lib-drop-line")?.hidden ?? true).toBe(true);
    window.dispatchEvent(pointer("pointerup", 400));
    await settle();
    expect(studio.libMove).not.toHaveBeenCalled();
  });

  it("a drop back in place makes no IPC", async () => {
    studio.libList.mockResolvedValue([face("f1"), face("f2")]);
    const lib = mount();
    await lib.refresh();
    stubRowRects(lib);
    grip(lib, "f2").dispatchEvent(pointer("pointerdown", 60));
    window.dispatchEvent(pointer("pointermove", 70));
    window.dispatchEvent(pointer("pointerup", 70));
    await settle();
    expect(studio.libMove).not.toHaveBeenCalled();
  });
});

describe("AppLibrary hold to clear", () => {
  it("the footer has a hold-to-clear button and no direct Clear button", async () => {
    const lib = mount();
    await lib.refresh();
    expect(lib.el.querySelector(".lib-clear-btn")).toBeNull();
    expect(lib.el.textContent).toContain("Hold to clear watch");
    expect(lib.el.textContent).toContain("Your library is kept");
    expect(lib.el.querySelector(".lib-footer .ui-hold")).not.toBeNull();
    expect(lib.el.querySelector(".lib-header .ui-hold")).toBeNull();
  });

  it("completing the hold clears the watch", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout"] });
    const lib = mount();
    await lib.refresh();
    const hold = lib.el.querySelector<HTMLButtonElement>(".lib-footer .ui-hold")!;
    hold.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    await vi.advanceTimersByTimeAsync(2100);
    expect(studio.loadedClear).toHaveBeenCalledWith("emery");
  });
});

describe("AppLibrary drop zone", () => {
  function dropFiles(target: Element, paths: string[]): void {
    const files = paths.map((p) => ({ name: p, path: p }) as unknown as File);
    const ev = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: { files, types: ["Files"] } });
    target.dispatchEvent(ev);
  }
  function dragOver(type: string, target: Element): Event {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: { files: [], types: ["Files"], dropEffect: "none" } });
    target.dispatchEvent(ev);
    return ev;
  }
  beforeEach(() => {
    (studio as unknown as { pathForFile: (f: { path: string }) => string }).pathForFile = (f) => f.path;
  });

  it("dropping a file while stopped toasts the queued wording", async () => {
    live = false;
    const lib = mount();
    await lib.refresh();
    dropFiles(lib.el.querySelector(".lib-drop-zone")!, [B]);
    await settle();
    expect(studio.libAdd).toHaveBeenCalledWith(B);
    expect(studio.install).not.toHaveBeenCalled();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("b added; it will install when the watch starts");
  });

  it("dropping a file while live installs and toasts the installed wording", async () => {
    const lib = mount();
    await lib.refresh();
    dropFiles(lib.el.querySelector(".lib-drop-zone")!, [B]);
    await settle();
    expect(studio.install).toHaveBeenCalledWith(B);
    expect(document.querySelector(".toast__msg")!.textContent).toBe("b installed");
  });

  it("accepts an upper-case .PBW extension", async () => {
    const lib = mount();
    await lib.refresh();
    const UP = "C:\\x\\Face.PBW";
    dropFiles(lib.el.querySelector(".lib-drop-zone")!, [UP]);
    await settle();
    expect(studio.install).toHaveBeenCalledWith(UP);
  });

  it("File → Install PBW shows a failed picker instead of rejecting", async () => {
    const lib = mount();
    await lib.refresh();
    (studio as unknown as { pickPbw: () => Promise<string[]> }).pickPbw = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'lib:pick': Error: dialog busy"));
    await expect(lib.pickAndInstall()).resolves.toBeUndefined();
    expect(errorText(lib)).toContain("dialog busy");
  });

  it("falls back to the file name when the refreshed entry has no info", async () => {
    live = false;
    studio.libList.mockResolvedValue([EA, EC]);
    const lib = mount();
    await lib.refresh();
    dropFiles(lib.el.querySelector(".lib-drop-zone")!, [C]);
    await settle();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("c.pbw added; it will install when the watch starts");
  });

  it("a file dragged anywhere over the inspector lights the zone, and dropping there installs", async () => {
    const lib = mount();
    const inspector = document.createElement("aside");
    inspector.className = "inspector";
    const other = document.createElement("div");
    inspector.append(other, lib.el);
    document.body.replaceChildren(inspector);
    await lib.refresh();
    const zone = lib.el.querySelector(".lib-drop-zone")!;
    const ev = dragOver("dragover", other);
    expect(ev.defaultPrevented).toBe(true);
    expect(zone.classList.contains("over")).toBe(true);
    dropFiles(other, [B]);
    await settle();
    expect(zone.classList.contains("over")).toBe(false);
    expect(studio.libAdd).toHaveBeenCalledWith(B);
  });
});

describe("AppLibrary remove and Undo failures", () => {
  it("a failed remove says Couldn't remove and keeps the row", async () => {
    const lib = mount();
    await lib.refresh();
    studio.libRemove.mockRejectedValue(new Error("disk"));
    btn(lib, "Remove b").click();
    await settle();
    expect(errorText(lib)).toBe("Couldn't remove b");
    expect(row(lib, B)).not.toBeNull();
    expect(row(lib, B)!.classList.contains("lib-item--gone")).toBe(false);
    expect(document.querySelector(".toast__msg")?.textContent ?? "").not.toBe("Removed b");
  });

  it("a failed Undo says Couldn't restore with the reason", async () => {
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EA]);
    btn(lib, "Remove b").click();
    await settle();
    studio.libAdd.mockRejectedValue(new Error("gone\nstack"));
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    expect(errorText(lib)).toBe("Couldn't restore b.pbw — gone");
    expect(studio.install).not.toHaveBeenCalled();
  });

  it("Undo while live installs the app again; while stopped it does not", async () => {
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EA]);
    btn(lib, "Remove b").click();
    await settle();
    studio.libList.mockResolvedValue([EA, EB]);
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    expect(studio.install).toHaveBeenCalledWith(B);

    studio.install.mockClear();
    live = false;
    studio.libList.mockResolvedValue([EA]);
    btn(lib, "Remove b").click();
    await settle();
    studio.libList.mockResolvedValue([EA, EB]);
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    expect(studio.libAdd).toHaveBeenLastCalledWith(B);
    expect(studio.install).not.toHaveBeenCalled();
  });
});

describe("AppLibrary motion", () => {
  let animate: ReturnType<typeof vi.fn>;
  let finish: () => void;
  const setReduced = (on: boolean) => {
    window.matchMedia = ((q: string) => ({ matches: on && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  };
  beforeEach(() => {
    animate = vi.fn(() => ({ finished: new Promise<void>((r) => { finish = r; }), cancel() {} }));
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    document.documentElement.style.setProperty("--accent-soft", "rgba(1,2,3,0.1)");
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
    document.documentElement.style.removeProperty("--accent-soft");
  });

  it("a repaint during the remove collapse keeps the row collapsed", async () => {
    setReduced(false);
    const lib = mount();
    await lib.refresh();
    btn(lib, "Remove b").click();
    await flush();
    expect(animate).toHaveBeenCalled(); // the collapse is running
    await lib.refresh(); // a repaint mid-collapse
    expect(row(lib, B)!.classList.contains("lib-item--gone")).toBe(true);
    studio.libList.mockResolvedValue([EA]);
    finish();
    await settle();
    expect(row(lib, B)).toBeNull();
  });

  it("collapse and flash are skipped under reduced motion", async () => {
    setReduced(true);
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EA]);
    btn(lib, "Remove b").click();
    await settle();
    expect(studio.libRemove).toHaveBeenCalledWith(B);
    studio.libList.mockResolvedValue([EA, EB]);
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    expect(row(lib, B)).not.toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it("Undo flashes the restored row from the accent-soft token", async () => {
    setReduced(false);
    animate.mockImplementation(() => ({ finished: Promise.resolve(), cancel() {} }));
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EA]);
    btn(lib, "Remove b").click();
    await settle();
    animate.mockClear();
    studio.libList.mockResolvedValue([EA, EB]);
    document.querySelector<HTMLButtonElement>(".toast__act")!.click();
    await settle();
    const frames = animate.mock.calls.map((c) => c[0] as Keyframe[]);
    expect(frames.some((f) => f[0].backgroundColor === "rgba(1,2,3,0.1)")).toBe(true);
  });
});

describe("AppLibrary flash token", () => {
  it("does not flash with a hard-coded colour when the token is missing", async () => {
    const animate = vi.fn(() => ({ finished: Promise.resolve(), cancel() {} }));
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    try {
      const lib = mount();
      await lib.refresh();
      studio.libList.mockResolvedValue([EA]);
      btn(lib, "Remove b").click();
      await settle();
      animate.mockClear();
      studio.libList.mockResolvedValue([EA, EB]);
      document.querySelector<HTMLButtonElement>(".toast__act")!.click();
      await settle();
      const colours = animate.mock.calls.map((c) => (c[0] as Keyframe[])[0].backgroundColor);
      expect(colours).not.toContain("rgba(0,170,255,0.14)");
    } finally {
      delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    }
  });
});

describe("AppLibrary onForeground after every install", () => {
  it("reinstalling the app that is already Running reports it again", async () => {
    const fg = vi.fn();
    const lib = mount(fg);
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await settle();
    expect(lib.runningPath).toBe(A);
    expect(fg).toHaveBeenCalledTimes(1);
    reinstallButtons(lib)[0].click();
    await settle();
    expect(fg).toHaveBeenCalledTimes(2);
    expect(fg).toHaveBeenLastCalledWith(EA);
    // A plain refresh afterwards doesn't report it again.
    await lib.refresh();
    expect(fg).toHaveBeenCalledTimes(2);
  });

  it("a multi-file drop while live reports once, for the last file", async () => {
    (studio as unknown as { pathForFile: (f: { path: string }) => string }).pathForFile = (f) => f.path;
    const fg = vi.fn();
    const lib = mount(fg);
    await lib.refresh();
    const ev = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: { files: [{ path: A }, { path: B }], types: ["Files"] } });
    lib.el.querySelector(".lib-drop-zone")!.dispatchEvent(ev);
    await settle();
    expect(studio.install).toHaveBeenCalledTimes(2);
    expect(fg).toHaveBeenCalledTimes(1);
    expect(fg).toHaveBeenCalledWith(EB);
  });

  it("an install that is only queued (watch stopped) does not report", async () => {
    live = false;
    const fg = vi.fn();
    const lib = mount(fg);
    await lib.refresh();
    reinstallButtons(lib)[0].click();
    await settle();
    expect(fg).not.toHaveBeenCalled();
  });
});


describe("AppLibrary drag pointer capture", () => {
  let captured: Set<number>;
  let release: ReturnType<typeof vi.fn>;
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  beforeEach(() => {
    captured = new Set();
    release = vi.fn((id: number) => captured.delete(id));
    proto.setPointerCapture = (id: number) => captured.add(id);
    proto.hasPointerCapture = (id: number) => captured.has(id);
    proto.releasePointerCapture = release;
  });
  afterEach(() => {
    delete proto.setPointerCapture;
    delete proto.hasPointerCapture;
    delete proto.releasePointerCapture;
  });
  async function dragF3(): Promise<AppLibrary> {
    studio.libList.mockResolvedValue([face("f1"), face("f2"), face("f3")]);
    const lib = mount();
    await lib.refresh();
    stubRowRects(lib);
    grip(lib, "f3").dispatchEvent(pointer("pointerdown", 100));
    window.dispatchEvent(pointer("pointermove", 0));
    expect(captured.has(1)).toBe(true);
    return lib;
  }

  it.each([
    ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))],
    ["window blur", () => window.dispatchEvent(new Event("blur"))],
    ["pointercancel", () => window.dispatchEvent(pointer("pointercancel", 0))],
  ])("%s releases the pointer capture and makes no IPC", async (_name, cancel) => {
    const lib = await dragF3();
    cancel();
    window.dispatchEvent(pointer("pointerup", 0));
    await settle();
    expect(release).toHaveBeenCalledWith(1);
    expect(studio.libMove).not.toHaveBeenCalled();
    expect(row(lib, "f3")!.style.opacity).toBe("");
  });

  it("a drop releases the pointer capture", async () => {
    await dragF3();
    window.dispatchEvent(pointer("pointerup", 0));
    await settle();
    expect(release).toHaveBeenCalledWith(1);
    expect(studio.libMove).toHaveBeenCalledWith("f3", 0);
  });

  it("a second pointer neither moves, drops nor cancels the drag", async () => {
    const lib = await dragF3();
    const other = (type: string, y: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 2, clientX: 10, clientY: y });
    window.dispatchEvent(other("pointerup", 0));
    window.dispatchEvent(other("pointercancel", 0));
    expect(document.querySelector(".lib-drag-ghost")).not.toBeNull();
    expect(row(lib, "f3")!.style.opacity).toBe("0.4");
    window.dispatchEvent(other("pointermove", 115)); // would be "after f3": ignored
    window.dispatchEvent(pointer("pointerup", 0));
    await settle();
    expect(studio.libMove).toHaveBeenCalledTimes(1);
    expect(studio.libMove).toHaveBeenCalledWith("f3", 0);
  });
});

describe("AppLibrary multi-file drop", () => {
  const drop = (lib: AppLibrary, paths: string[]) => {
    const ev = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: { files: paths.map((p) => ({ path: p })), types: ["Files"] } });
    lib.el.querySelector(".lib-drop-zone")!.dispatchEvent(ev);
  };
  let animate: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    (studio as unknown as { pathForFile: (f: { path: string }) => string }).pathForFile = (f) => f.path;
    animate = vi.fn(function (this: HTMLElement) { return { finished: Promise.resolve(), cancel() {} }; });
    (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
    document.documentElement.style.setProperty("--on", "#55FFAA");
  });
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    document.documentElement.style.removeProperty("--on");
  });

  it("shows one summary toast while live, and flashes only rows new to the library", async () => {
    const EC2: LibraryEntry = { path: C, info: { ...INFO, uuid: "u-c", name: "c" } };
    studio.libList.mockResolvedValue([EA]);
    const lib = mount();
    await lib.refresh();
    studio.libList.mockResolvedValue([EA, EB, EC2]);
    drop(lib, [A, B, C]);
    await settle();
    expect(studio.install).toHaveBeenCalledTimes(3);
    expect(document.querySelectorAll(".toast")).toHaveLength(1);
    expect(document.querySelector(".toast__msg")!.textContent).toBe("3 apps installed");
    const flashed = animate.mock.contexts.map((el) => (el as HTMLElement).dataset.path);
    expect(flashed.sort()).toEqual([B, C]);
  });

  it("uses the queued wording for a multi-file drop while stopped", async () => {
    live = false;
    const lib = mount();
    await lib.refresh();
    drop(lib, [A, B]);
    await settle();
    expect(document.querySelector(".toast__msg")!.textContent).toBe("2 apps added; they will install when the watch starts");
  });
});
