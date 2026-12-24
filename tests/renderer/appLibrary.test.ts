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
  it("each row has Settings, Reinstall, Remove by aria-label, Remove last", async () => {
    studio.libList.mockResolvedValue([EA, EB, EC]);
    const lib = mount();
    await lib.refresh();
    const rows = Array.from(lib.el.querySelectorAll(".lib-item"));
    expect(rows).toHaveLength(3);
    const labels = (r: Element) => Array.from(r.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"));
    const byPath = (p: string) => rows.find((r) => (r as HTMLElement).dataset.path === p)!;
    expect(labels(byPath(A))).toEqual(["Settings for a", "Reinstall a from disk", "Remove a"]);
    expect(labels(byPath(B))).toEqual(["Reinstall b from disk", "Remove b"]);
    expect(labels(byPath(C))).toEqual(["Settings for c.pbw", "Reinstall c.pbw from disk", "Remove c.pbw"]);
    // No glyph text left on any button.
    for (const b of lib.el.querySelectorAll(".lib-item button")) expect(b.textContent).toBe("");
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
    expect(errorText(lib)).toBe("Added a.pbw — it will install when the watch launches");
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
