// @vitest-environment jsdom
//
// App Library reinstall button (#17): one ⟳ per row, between ⚙ and ×, that
// re-installs the stored .pbw path (picking up a fresh build from disk).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { AppLibrary } from "../../src/renderer/components/AppLibrary.js";

const A = "C:\\x\\a.pbw";
const B = "C:\\x\\b.pbw";

type Studio = {
  libList: ReturnType<typeof vi.fn>;
  loadedList: ReturnType<typeof vi.fn>;
  libAdd: ReturnType<typeof vi.fn>;
  install: ReturnType<typeof vi.fn>;
  libRemove: ReturnType<typeof vi.fn>;
};

let studio: Studio;
let live: boolean;

function mount(): AppLibrary {
  const lib = new AppLibrary(() => "emery", undefined, () => live);
  document.body.replaceChildren(lib.el);
  return lib;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const reinstallButtons = (lib: AppLibrary) =>
  Array.from(lib.el.querySelectorAll<HTMLButtonElement>(".lib-reinstall"));
const errorText = (lib: AppLibrary) => lib.el.querySelector(".lib-error")!.textContent;

beforeEach(() => {
  live = true;
  studio = {
    libList: vi.fn().mockResolvedValue([{ path: A }, { path: B }]),
    loadedList: vi.fn().mockResolvedValue([A]),
    libAdd: vi.fn().mockResolvedValue([A, B]),
    install: vi.fn().mockResolvedValue(undefined),
    libRemove: vi.fn().mockResolvedValue([B]),
  };
  (window as unknown as { studio: Studio }).studio = studio;
});

describe("AppLibrary reinstall button", () => {
  it("puts ⚙, ⟳, × on every row in that order", async () => {
    const lib = mount();
    await lib.refresh();
    const rows = lib.el.querySelectorAll(".lib-item");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const glyphs = Array.from(row.querySelectorAll("button")).map((b) => b.textContent);
      expect(glyphs).toEqual(["⚙", "⟳", "×"]);
    }
    expect(reinstallButtons(lib)[0].title).toBe("Reinstall a.pbw from disk");
  });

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
    const btn = reinstallButtons(lib)[0];
    expect(btn.disabled).toBe(false);
    btn.click();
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
    reinstallButtons(lib)[0].click();
    await flush();
    expect(studio.install).toHaveBeenCalledTimes(1);
    finish();
    await flush();
    await flush();
    await flush();
    expect(reinstallButtons(lib).every((b) => !b.disabled)).toBe(true);
  });
});
