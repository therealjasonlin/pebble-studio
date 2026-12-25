import { describe, it, expect, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MusicBridge, parseBridgeLine, MUSIC_STOPPED } from "../../src/main/backend/musicBridge.js";
import { musicTrack } from "../../src/main/backend/pluginFixtures.js";
import type { MusicStatus, MusicTrack } from "../../src/shared/phone.js";

const T: MusicTrack = { title: "a", artist: "b", album: "c", playing: true };

function mk(opts: { port?: number | null; pcMusic?: boolean; draft?: MusicTrack } = {}) {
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
  const b = new MusicBridge({ spawnHelper, port: () => port, fixtures, prefs, emit: (s) => events.push(s) });
  return { b, calls, spawnHelper, fixtures, prefs, events, setPort: (p: number | null) => { port = p; } };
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
});
