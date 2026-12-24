import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInsideDir, revealCapture } from "../../src/main/capturePath.js";

/**
 * `capture:reveal` lets the renderer ask main to show a saved capture in the
 * file manager. The path is renderer-supplied, so main must only reveal a file
 * that really sits inside the current capture directory: traversal, siblings
 * that share a prefix, other drives and the directory itself are all refused.
 */
describe("isInsideDir", () => {
  it("isInsideDir accepts children and rejects traversal and siblings", () => {
    expect(isInsideDir("C:\\caps\\a.png", "C:\\caps")).toBe(true);
    expect(isInsideDir("C:\\caps\\..\\x.png", "C:\\caps")).toBe(false);
    expect(isInsideDir("C:\\caps2\\a.png", "C:\\caps")).toBe(false);
  });

  it("rejects other drives, the directory itself and relative input", () => {
    expect(isInsideDir("D:\\caps\\a.png", "C:\\caps")).toBe(false);
    expect(isInsideDir("C:\\caps", "C:\\caps")).toBe(false);
    expect(isInsideDir("C:\\caps\\", "C:\\caps")).toBe(false);
    expect(isInsideDir("a.png", "C:\\caps")).toBe(false);
    expect(isInsideDir("", "C:\\caps")).toBe(false);
  });

  it("accepts nested children and a drive-root capture dir", () => {
    expect(isInsideDir("C:\\caps\\sub\\a.png", "C:\\caps")).toBe(true);
    expect(isInsideDir("D:\\a.png", "D:\\")).toBe(true);
  });

  it("accepts a child whose name starts with two dots", () => {
    expect(isInsideDir("C:\\caps\\..foo.png", "C:\\caps")).toBe(true);
    expect(isInsideDir("C:\\caps\\..", "C:\\caps")).toBe(false);
  });

  it("refuses non-string input", () => {
    expect(isInsideDir(undefined as unknown as string, "C:\\caps")).toBe(false);
    expect(isInsideDir(42 as unknown as string, "C:\\caps")).toBe(false);
  });
});

describe("revealCapture", () => {
  let dir: string;
  let outside: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ps-caps-"));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "ps-other-"));
    fs.writeFileSync(path.join(dir, "shot-1.png"), "x");
    fs.writeFileSync(path.join(outside, "secret.png"), "x");
    fs.writeFileSync(path.join(dir, "..dots.png"), "x");
    // A junction inside the capture dir that points outside it.
    fs.symlinkSync(outside, path.join(dir, "link"), "junction");
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("shows a file that exists inside the capture dir", async () => {
    const show = vi.fn();
    const file = path.join(dir, "shot-1.png");
    expect(await revealCapture(file, dir, show)).toBe(true);
    expect(show).toHaveBeenCalledWith(fs.realpathSync.native(file));
  });

  it("does nothing for a missing file inside the dir", async () => {
    const show = vi.fn();
    expect(await revealCapture(path.join(dir, "nope.png"), dir, show)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  it("does nothing for a file outside the dir, even via traversal", async () => {
    const show = vi.fn();
    const sneaky = path.join(dir, "..", path.basename(outside), "secret.png");
    expect(await revealCapture(sneaky, dir, show)).toBe(false);
    expect(await revealCapture(path.join(outside, "secret.png"), dir, show)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  it("refuses a file reached through a junction that points outside the dir", async () => {
    const show = vi.fn();
    expect(await revealCapture(path.join(dir, "link", "secret.png"), dir, show)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });

  it("shows a real child named with two leading dots", async () => {
    const show = vi.fn();
    expect(await revealCapture(path.join(dir, "..dots.png"), dir, show)).toBe(true);
  });

  it("does nothing for the capture dir itself or a non-string", async () => {
    const show = vi.fn();
    expect(await revealCapture(dir, dir, show)).toBe(false);
    expect(await revealCapture(null as unknown as string, dir, show)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
