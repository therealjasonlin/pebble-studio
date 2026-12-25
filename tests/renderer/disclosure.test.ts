// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { makeDisclosure, DISCLOSURE_KEY_PREFIX } from "../../src/renderer/ui/disclosure.js";

function section(title: string): HTMLElement {
  const s = document.createElement("section");
  s.className = "settings-section";
  const h = document.createElement("h3");
  h.className = "settings-section-title";
  h.textContent = title;
  const row = document.createElement("div");
  row.textContent = "row";
  s.append(h, row);
  return s;
}

beforeEach(() => { localStorage.clear(); document.body.replaceChildren(); });

describe("disclosure", () => {
  it("keyboard and sdk start collapsed on first run; appearance starts open", () => {
    expect(makeDisclosure(section("Keyboard"), "keyboard").isOpen()).toBe(false);
    expect(makeDisclosure(section("Pebble SDK"), "sdk").isOpen()).toBe(false);
    const a = section("Appearance");
    expect(makeDisclosure(a, "appearance").isOpen()).toBe(true);
    expect(a.querySelector<HTMLElement>(".settings-section-body")!.hidden).toBe(false);
  });

  it("toggling persists per id and survives rebuild", () => {
    makeDisclosure(section("Keyboard"), "keyboard").setOpen(true);
    makeDisclosure(section("Appearance"), "appearance").setOpen(false);
    expect(localStorage.getItem(DISCLOSURE_KEY_PREFIX + "keyboard")).toBe("true");
    expect(makeDisclosure(section("Keyboard"), "keyboard").isOpen()).toBe(true);
    expect(makeDisclosure(section("Appearance"), "appearance").isOpen()).toBe(false);
    expect(makeDisclosure(section("Time"), "time").isOpen()).toBe(true);
  });

  it("Enter toggles and aria-expanded follows", () => {
    const s = section("Keyboard");
    document.body.append(s);
    makeDisclosure(s, "keyboard");
    const btn = s.querySelector<HTMLButtonElement>("button.disclosure-toggle")!;
    expect(btn.tagName).toBe("BUTTON");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(btn.getAttribute("aria-controls")!)).toBe(s.querySelector(".settings-section-body"));
    // jsdom does not synthesize click from Enter; a button's activation is a click.
    btn.click();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(s.querySelector<HTMLElement>(".settings-section-body")!.hidden).toBe(false);
    btn.click();
    expect(btn.getAttribute("aria-expanded")).toBe("false");
  });

  it("chevron points right when closed and down when open; no inline transition", () => {
    const s = section("Keyboard");
    const d = makeDisclosure(s, "keyboard");
    const chev = s.querySelector<HTMLElement>(".disclosure-chevron")!;
    expect(chev.style.transform).toBe("rotate(-90deg)");
    d.setOpen(true);
    expect(chev.style.transform).toBe("rotate(0deg)");
    expect(chev.style.transition).toBe("");
  });
});
