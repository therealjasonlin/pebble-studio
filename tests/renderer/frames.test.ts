import { describe, it, expect } from "vitest";
import type { PlatformId } from "../../src/shared/types";
import { getChrome } from "../../src/renderer/chrome/chromeRegistry";
import { FINISHES, frameModel, frameSvg, resolveFinish, type Box } from "../../src/renderer/chrome/frames";

const ALL: PlatformId[] = ["aplite", "basalt", "chalk", "diorite", "emery", "flint", "gabbro"];

describe("frames", () => {
  it.each(ALL)("%s: screen size matches chromeRegistry", (p) => {
    expect(frameModel(p).screen).toEqual({ w: getChrome(p).screen.width, h: getChrome(p).screen.height });
  });

  it.each(ALL)("%s: caseBox holds the screen and every button, and sits inside vb", (p) => {
    const m = frameModel(p); const c = m.caseBox;
    const inside = (b: Box, o: Box) => b.x >= o.x && b.y >= o.y && b.x + b.w <= o.x + o.w && b.y + b.h <= o.y + o.h;
    expect(inside({ x: 0, y: 0, ...m.screen }, c)).toBe(true);
    for (const b of Object.values(m.buttons)) expect(inside(b, c)).toBe(true);
    expect(inside(c, m.vb)).toBe(true);
    expect(c.h).toBeLessThan(m.vb.h - 100); // straps excluded
  });

  it.each(["aplite", "basalt", "emery", "diorite", "flint"] as PlatformId[])("%s: back is level with up", (p) => {
    const b = frameModel(p).buttons; expect(b.back.y).toBe(b.up.y);
  });

  it.each(["chalk", "gabbro"] as PlatformId[])("%s: back is level with select; up/down mirror about select", (p) => {
    const b = frameModel(p).buttons; const cy = (r: Box) => r.y + r.h / 2;
    expect(cy(b.back)).toBeCloseTo(cy(b.select), 5);
    expect(cy(b.select)).toBeCloseTo(frameModel(p).screen.h / 2, 5);
    expect(cy(b.up) + cy(b.down)).toBeCloseTo(2 * cy(b.select), 5);
    expect(b.select.x).toBeGreaterThan(frameModel(p).screen.w);
    expect(b.back.x + b.back.w).toBeLessThan(0);
  });

  it("square buttons equal the drawn rects", () => {
    expect(frameModel("emery").buttons).toEqual({
      back: { x: -33, y: 15, w: 12, h: 61 }, up: { x: 221, y: 15, w: 12, h: 61 },
      select: { x: 221, y: 85, w: 12, h: 60 }, down: { x: 221, y: 152, w: 12, h: 58 },
    });
    expect(frameModel("basalt").buttons.down).toEqual({ x: 200, y: 118, w: 12, h: 52 });
    expect(frameModel("aplite").buttons.select).toEqual({ x: 198, y: 64, w: 12, h: 70 });
    expect(frameModel("flint").buttons).toEqual(frameModel("diorite").buttons);
    expect(frameModel("diorite").buttons.back).toEqual({ x: -42, y: 14, w: 10, h: 50 });
  });

  it("round buttons are the bounding boxes of the drawn pushers", () => {
    const sel = frameModel("gabbro").buttons.select; // centre (299,130), 48 x 18 turned 90 degrees
    expect(sel.x).toBeCloseTo(294, 5); expect(sel.y).toBeCloseTo(106, 5);
    expect(sel.w).toBeCloseTo(18, 5); expect(sel.h).toBeCloseTo(48, 5);
    const back = frameModel("chalk").buttons.back; // centre (-51,90), 22 x 18 turned 270 degrees
    expect(back.x).toBeCloseTo(-61, 5); expect(back.w).toBeCloseTo(18, 5); expect(back.h).toBeCloseTo(22, 5);
  });

  it("chalk caseBox includes the 20 mm lugs and does not depend on the finish", () => {
    const c = frameModel("chalk").caseBox;
    expect(c.y).toBeCloseTo(-80, 5);
    expect(c.y + c.h).toBeCloseTo(260, 5);
  });

  it("chalk has the four Time Round finishes", () => {
    expect(FINISHES.chalk.map((f) => f.label)).toEqual(["Rose gold 14 mm", "Silver 14 mm", "Silver 20 mm", "Black 20 mm"]);
  });

  it("resolveFinish falls back to the first finish", () => {
    expect(resolveFinish("emery", "nope").key).toBe("black");
    expect(resolveFinish("emery", null).key).toBe("black");
    expect(resolveFinish("chalk", "silver20").key).toBe("silver20");
  });

  it("spec strings", () => {
    expect(ALL.map((p) => frameModel(p).spec)).toEqual([
      "144 × 168, black and white", "144 × 168, colour", "180 × 180, round, colour",
      "144 × 168, black and white", "200 × 228, colour, touch", "144 × 168, black and white",
      "260 × 260, round, colour, touch",
    ]);
  });

  it("frameSvg: viewBox is vb, gradient ids are prefixed, screen area black by default", () => {
    const s = frameSvg("emery", "silver-blue", { idPrefix: "t1" });
    expect(s).toContain('viewBox="-60 -150 320 524"');
    expect(s).toContain('id="t1-');
    expect(s).not.toMatch(/id="(?!t1-)/);
    expect(s).toContain('aria-label="Pebble Time 2, Silver/Blue"');
  });

  it.each(ALL)("%s: every id and url() reference is prefixed, with or without the face", (p) => {
    for (const face of [false, true]) {
      const s = frameSvg(p, FINISHES[p][0].key, { idPrefix: "t1", face });
      expect(s).not.toMatch(/id="(?!t1-)/);
      expect(s).not.toMatch(/url\(#(?!t1-)/);
    }
  });

  it("face: false fills the screen black; face: true draws the art", () => {
    const off = frameSvg("emery", "black", { idPrefix: "a" });
    expect(off).toContain('<rect width="200" height="228" fill="#000"/>');
    expect(off).not.toContain("10:27");
    expect(frameSvg("emery", "black", { idPrefix: "a", face: true })).toContain("10:27");
  });

  it("default id prefixes differ between calls", () => {
    const id = (s: string) => /id="([^"-]+)-/.exec(s)?.[1];
    expect(id(frameSvg("basalt", "grey"))).not.toBe(id(frameSvg("basalt", "grey")));
  });

  it("height is optional; class and role are set", () => {
    const s = frameSvg("gabbro", "gold", { height: 300 });
    expect(s).toMatch(/^<svg class="watch" viewBox="-110 -178 480 616" height="300" role="img"/);
    expect(frameSvg("gabbro", "gold")).not.toContain("height=\"300\"");
  });
});
