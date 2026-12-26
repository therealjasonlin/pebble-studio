import { describe, it, expect, vi, afterEach } from "vitest";
import { makeReadyGate } from "../../src/main/readyGate.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MusicBridge, parseBridgeLine, makeMusicSetEnabled, MUSIC_STOPPED, MUSIC_NEEDS_NATIVE } from "../../src/main/backend/musicBridge.js";
import { musicTrack } from "../../src/main/backend/pluginFixtures.js";
import type { MusicStatus, MusicTrack } from "../../src/shared/phone.js";

const T: MusicTrack = { title: "a", artist: "b", album: "c", playing: true };

function mk(opts: { port?: number | null; pcMusic?: boolean; draft?: MusicTrack; kind?: "windows-native" | "other" } = {}) {
  let kind: "windows-native" | "other" = opts.kind ?? "windows-native";
  const calls: { args: string[]; onLine: (l: string) => void; onExit: (c: number | null) => void; kill: ReturnType<typeof vi.fn> }[] = [];
  const spawnHelper = vi.fn((args: string[], onLine: (l: string) => void, onExit: (c: number | null) => void) => {
    const kill = vi.fn();
    calls.push({ args, onLine, onExit, kill });
    return { kill };
  });
  let pc = opts.pcMusic ?? false;
  const prefs = { pcMusic: () => pc, setPcMusic: (on: boolean) => { pc = on; } };
  const fixtures = {
    path: "C:\\ud\\plugin-fixtures.json",
    setPcMusicMarker: vi.fn(),
    writeKeyRaw: vi.fn(),
    musicDraft: () => opts.draft,
  };
  const events: MusicStatus[] = [];
  let port: number | null = opts.port === undefined ? 9000 : opts.port;
  const b = new MusicBridge({ spawnHelper, port: () => port, fixtures, prefs, emit: (s) => events.push(s), backendKind: () => kind });
  return { b, calls, spawnHelper, fixtures, prefs, events, setPort: (p: number | null) => { port = p; }, setKind: (k: "windows-native" | "other") => { kind = k; } };
}

describe("parseBridgeLine", () => {
  it("parses TRACK lines only", () => {
    expect(parseBridgeLine('TRACK {"title":"a","artist":"b","album":"c","playing":true}')).toEqual({ track: T });
    expect(parseBridgeLine("TRACK null")).toEqual({ track: null });
    expect(parseBridgeLine("hello")).toBeNull();
    expect(parseBridgeLine("TRACK {nope")).toBeNull();
  });
});

describe("musicBridge", () => {
  it("enable while live spawns with port and fixtures args", () => {
    const { b, spawnHelper, calls, prefs } = mk();
    const s = b.setEnabled(true);
    expect(spawnHelper).toHaveBeenCalledTimes(1);
    expect(calls[0].args).toEqual(["--port", "9000", "--fixtures", "C:\\ud\\plugin-fixtures.json"]);
    expect(prefs.pcMusic()).toBe(true);
    expect(s).toMatchObject({ enabled: true, running: true });
  });
  it("enable with no live board waits for onLive", () => {
    const { b, spawnHelper, setPort } = mk({ port: null });
    expect(b.setEnabled(true)).toMatchObject({ enabled: true, running: false });
    expect(spawnHelper).not.toHaveBeenCalled();
    setPort(9001);
    b.onLive();
    expect(spawnHelper).toHaveBeenCalledTimes(1);
    b.onLive(); // already running: no second helper
    expect(spawnHelper).toHaveBeenCalledTimes(1);
  });
  it("enable sets the pcmusic marker; disable removes it and restores the form's track", () => {
    const withDraft = mk({ draft: T });
    withDraft.b.setEnabled(true);
    expect(withDraft.fixtures.setPcMusicMarker).toHaveBeenLastCalledWith(true);
    withDraft.b.setEnabled(false);
    expect(withDraft.fixtures.setPcMusicMarker).toHaveBeenLastCalledWith(false);
    expect(withDraft.calls[0].kill).toHaveBeenCalled();
    expect(withDraft.fixtures.writeKeyRaw).toHaveBeenLastCalledWith("music/track", [musicTrack(T)]);
    expect(withDraft.prefs.pcMusic()).toBe(false);

    const none = mk();
    none.b.setEnabled(true);
    none.b.setEnabled(false);
    expect(none.fixtures.writeKeyRaw).toHaveBeenLastCalledWith("music/track", null);
  });
  it("TRACK lines write the fixtures key and update status", () => {
    const { b, calls, fixtures } = mk();
    b.setEnabled(true);
    calls[0].onLine('TRACK {"title":"a","artist":"b","album":"c","playing":true}');
    expect(fixtures.writeKeyRaw).toHaveBeenLastCalledWith("music/track", [musicTrack(T)]);
    expect(b.status().track).toEqual(T);
    calls[0].onLine("TRACK null");
    expect(fixtures.writeKeyRaw).toHaveBeenLastCalledWith("music/track", []);
    expect(b.status().track).toBeNull();
  });
  it("stop on teardown", () => {
    const { b, calls, prefs } = mk();
    b.setEnabled(true);
    const s = b.stop();
    expect(calls[0].kill).toHaveBeenCalled();
    expect(prefs.pcMusic()).toBe(true);
    expect(s.running).toBe(false);
    expect(b.status()).toMatchObject({ enabled: true, running: false });
  });
  it("helper exit emits stopped with the retry copy", () => {
    const { b, calls, events } = mk();
    b.setEnabled(true);
    calls[0].onExit(1);
    expect(b.status()).toMatchObject({ enabled: true, running: false, error: MUSIC_STOPPED });
    expect(MUSIC_STOPPED).toBe("Music from this PC stopped. Turn it off and on to retry.");
    expect(events.at(-1)?.running).toBe(false);
  });
  it("a stopped helper's late exit is not news", () => {
    const { b, calls } = mk();
    b.setEnabled(true);
    b.stop();
    calls[0].onExit(0);
    expect(b.status().error).toBeUndefined();
  });
  it("status reflects the saved pref at construction", () => {
    expect(mk({ pcMusic: true }).b.status()).toMatchObject({ enabled: true, running: false });
  });
  it("logs non-TRACK lines as [music] <line>, consecutive duplicates once", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { b, calls } = mk();
      b.setEnabled(true);
      calls[0].onLine("ERR x");
      calls[0].onLine("ERR x");
      calls[0].onLine("ERR y");
      calls[0].onLine("ERR x");
      calls[0].onLine('TRACK null');
      expect(err.mock.calls.map((c) => c[0])).toEqual(["[music] ERR x", "[music] ERR y", "[music] ERR x"]);
    } finally { err.mockRestore(); }
  });
  it("on WSL refuses with copy and writes no marker", () => {
    const { b, fixtures, spawnHelper, prefs } = mk({ kind: "other" });
    const s = b.setEnabled(true);
    expect(s.error).toBe("Music from this PC needs the native Windows backend.");
    expect(s).toMatchObject({ enabled: false, running: false });
    expect(fixtures.setPcMusicMarker).not.toHaveBeenCalled();
    expect(spawnHelper).not.toHaveBeenCalled();
    expect(prefs.pcMusic()).toBe(false);
  });
  it("re-enable while running replaces the child", () => {
    const { b, calls } = mk();
    b.setEnabled(true);
    b.setEnabled(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].kill).toHaveBeenCalled();
    expect(calls[1].kill).not.toHaveBeenCalled();
    calls[0].onExit(1); // stale
    expect(b.status().running).toBe(true);
  });
  it("stop when idle does not emit", () => {
    const { b, events } = mk();
    b.stop();
    expect(events).toHaveLength(0);
  });
  it("spawn throws gives an error status", () => {
    const { b, spawnHelper } = mk();
    spawnHelper.mockImplementationOnce(() => { throw new Error("no python"); });
    expect(b.setEnabled(true)).toMatchObject({ running: false, error: "no python" });
  });
});

describe("musicBridge on a non-native backend", () => {
  it("WSL refusal clears pref and child", () => {
    const { b, calls, prefs, setKind } = mk({ pcMusic: true });
    b.setEnabled(true);
    expect(calls).toHaveLength(1);
    setKind("other");
    const s = b.setEnabled(true);
    expect(calls[0].kill).toHaveBeenCalled();
    expect(prefs.pcMusic()).toBe(false);
    expect(s).toMatchObject({ enabled: false, running: false, error: MUSIC_NEEDS_NATIVE });
  });
});

describe("music:setEnabled handler", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("music:setEnabled waits for the gate", async () => {
    const gate = makeReadyGate();
    const { b, spawnHelper, setKind } = mk({ kind: "other" });
    const handler = makeMusicSetEnabled({ music: b, gate, paused: () => null, timeoutMs: 15000 });
    const p = handler(true);
    await Promise.resolve();
    expect(spawnHelper).not.toHaveBeenCalled(); // still waiting: backend:init hasn't set the kind
    setKind("windows-native");
    gate.open();
    expect(await p).toMatchObject({ enabled: true, running: true });
    expect(spawnHelper).toHaveBeenCalledTimes(1);
  });
  it("music:setEnabled timeout keeps the pref", async () => {
    vi.useFakeTimers();
    const gate = makeReadyGate();
    const { b, prefs } = mk({ kind: "other", pcMusic: true });
    const setEnabled = vi.spyOn(b, "setEnabled");
    const handler = makeMusicSetEnabled({ music: b, gate, paused: () => null, timeoutMs: 15000 });
    const p = handler(true);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await p).toMatchObject({ error: "Still starting — try again in a moment" });
    expect(setEnabled).not.toHaveBeenCalled();
    expect(prefs.pcMusic()).toBe(true);
  });
  it("a paused phone refuses turning it on without waiting", async () => {
    const gate = makeReadyGate();
    const { b, spawnHelper } = mk();
    const handler = makeMusicSetEnabled({ music: b, gate, paused: () => "paused", timeoutMs: 15000 });
    expect(await handler(true)).toMatchObject({ error: "paused" });
    expect(spawnHelper).not.toHaveBeenCalled();
  });
  it("a failed init gives the waiter the real error", async () => {
    const gate = makeReadyGate();
    const { b } = mk({ kind: "other" });
    const handler = makeMusicSetEnabled({ music: b, gate, paused: () => null, timeoutMs: 15000 });
    const p = handler(true);
    gate.fail("createDriver failed: boom");
    expect(await p).toMatchObject({ enabled: false, running: false, error: "createDriver failed: boom" });
  });
});
