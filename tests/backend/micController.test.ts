import { describe, it, expect, vi } from "vitest";
import { MicController } from "../../src/main/backend/micController.js";
import type { MicStatus } from "../../src/shared/phone.js";

function setup(board: string | null = "emery") {
  const children: { args: string[]; kill: ReturnType<typeof vi.fn>; line: (l: string) => void; exit: (c: number | null) => void }[] = [];
  const spawn = vi.fn((args: string[], onLine: (l: string) => void, onExit: (c: number | null) => void) => {
    const kill = vi.fn();
    children.push({ args, kill, line: onLine, exit: onExit });
    return { kill };
  });
  const emit = vi.fn<(s: MicStatus) => void>();
  const mic = new MicController({ spawn, board: () => board, emit, exists: () => true });
  return { children, spawn, emit, mic };
}

describe("micController", () => {
  it("start kills previous child", () => {
    const { mic, children } = setup();
    mic.start({ kind: "noise", volume: 30 });
    mic.start({ kind: "tone", hz: 440, volume: 50 });
    expect(children[0].kill).toHaveBeenCalled();
    expect(children[1].args).toEqual(["emu-mic", "--tone", "440", "--volume", "50"]);
    children[0].exit(null); // stale exit must not clobber the new child
    expect(mic.status().running).toBe(true);
  });
  it("refuses on basalt", () => {
    const { mic, spawn } = setup("basalt");
    const s = mic.start({ kind: "live" });
    expect(spawn).not.toHaveBeenCalled();
    expect(s.running).toBe(false);
    expect(s.error).toBe("The microphone is on Time 2, Round 2 and Pebble 2 Duo.");
  });
  it("child exit reported as stopped", () => {
    const { mic, children, emit } = setup();
    mic.start({ kind: "live" });
    children[0].exit(1);
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ running: false }));
    expect(mic.status().running).toBe(false);
  });
  it("stop on teardown", () => {
    const { mic, children } = setup();
    mic.start({ kind: "live" });
    const s = mic.stop();
    expect(children[0].kill).toHaveBeenCalled();
    expect(s.running).toBe(false);
    expect(mic.status().running).toBe(false);
  });
  it("PortAudio stderr becomes error", () => {
    const { mic, children } = setup();
    mic.start({ kind: "live" });
    children[0].line("sounddevice.PortAudioError: no device");
    expect(mic.status().error).toContain("PortAudio");
  });
  it("clamps hz and volume", () => {
    const { mic, children } = setup();
    mic.start({ kind: "tone", hz: 5, volume: 500 });
    expect(children[0].args).toEqual(["emu-mic", "--tone", "20", "--volume", "100"]);
  });
  it("rejects bad wav paths", () => {
    const { mic, spawn } = setup();
    expect(mic.start({ kind: "file", path: "rel.wav", loop: false }).error).toBeTruthy();
    expect(mic.start({ kind: "file", path: "C:\\a.mp3", loop: false }).error).toBeTruthy();
    expect(spawn).not.toHaveBeenCalled();
    expect(mic.start({ kind: "file", path: "C:\\a.WAV", loop: false }).running).toBe(true);
  });
  it("nonzero exit shows the last stderr line", () => {
    const { mic, children } = setup();
    mic.start({ kind: "live" });
    children[0].line("Traceback (most recent call last):");
    children[0].line("ToolError: bad wav");
    children[0].exit(1);
    expect(mic.status()).toMatchObject({ running: false, error: "ToolError: bad wav" });
  });
  it("noteError clears on the next successful permission apply", () => {
    const { mic } = setup();
    mic.noteError("emu-permission failed");
    expect(mic.status().error).toBe("emu-permission failed");
    mic.clearNote();
    expect(mic.status().error).toBeUndefined();
  });
  it("clearNote leaves a real mic error alone", () => {
    const { mic, children } = setup();
    mic.start({ kind: "live" });
    children[0].line("PortAudio error");
    mic.clearNote();
    expect(mic.status().error).toBe("PortAudio error");
  });
  it("exit line wins over a stale note", () => {
    const { mic, children } = setup();
    mic.start({ kind: "live" });
    mic.noteError("emu-permission failed");
    children[0].line("ToolError: bad wav");
    children[0].exit(1);
    expect(mic.status()).toMatchObject({ running: false, error: "ToolError: bad wav" });
    // the note shows only while running: a clean exit drops it
    mic.start({ kind: "live" });
    mic.noteError("emu-permission failed");
    children[1].exit(0);
    expect(mic.status().error).toBeUndefined();
  });
});
