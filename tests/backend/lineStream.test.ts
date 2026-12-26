import { describe, it, expect } from "vitest";
import { splitLines, spawnLineStream } from "../../src/main/backend/lineStream.js";

describe("splitLines", () => {
  it("returns complete lines and keeps the trailing partial as rest", () => {
    expect(splitLines("", "a\nb\nc")).toEqual({ lines: ["a", "b"], rest: "c" });
  });
  it("prepends previously-buffered text", () => {
    expect(splitLines("ab", "c\nd\n")).toEqual({ lines: ["abc", "d"], rest: "" });
  });
  it("handles CRLF", () => {
    expect(splitLines("", "a\r\nb\r\n")).toEqual({ lines: ["a", "b"], rest: "" });
  });
});

// Regression (security/bug round, B1): the phone relay exits on stdin EOF (orphan
// guard). Spawned with stdin "ignore" (= NUL on Windows) it saw EOF at once and quit
// before LISTENING. keepStdinOpen must hand the child a pipe that stays open until kill.
describe("spawnLineStream keepStdinOpen", () => {
  const child = [
    "-e",
    "process.stdin.on('end',()=>{console.log('EOF');process.exit(7)});process.stdin.resume();" +
      "setTimeout(()=>{console.log('ALIVE');process.exit(0)},400)",
  ];
  const run = (opts?: { keepStdinOpen?: boolean }) =>
    new Promise<{ lines: string[]; code: number | null }>((resolve) => {
      const lines: string[] = [];
      spawnLineStream(process.execPath, child, { ELECTRON_RUN_AS_NODE: "1" }, (l) => lines.push(l), (code) => resolve({ lines, code }), opts);
    });
  it("without it the child sees stdin EOF immediately", async () => {
    const r = await run();
    expect(r.lines).toContain("EOF");
  });
  it("with it the child's stdin stays open until it is killed", async () => {
    const r = await run({ keepStdinOpen: true });
    expect(r.lines).toEqual(["ALIVE"]);
    expect(r.code).toBe(0);
  });
});
