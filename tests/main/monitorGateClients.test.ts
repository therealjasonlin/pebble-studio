import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server, type Socket } from "node:net";
import { monitorHello, WS_TOKEN_ENV } from "../../src/main/wsToken.js";
import { sendBackKey } from "../../src/main/backend/backlight.js";
import { realMonitorTransport } from "../../src/main/backend/snapshotManager.js";

// Patch 23: under Studio the QEMU monitor sits behind a gate whose clients must open
// with "studio-token <token>". Studio's own monitor clients send it first.
const TOKEN = "ab".repeat(24);

/** A fake gate: records every byte; greets once the token line has arrived. */
function fakeGate(): Promise<{ server: Server; port: number; received: () => string; done: Promise<void> }> {
  let data = "";
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((r) => { resolveDone = r; });
  const server = createServer((sock: Socket) => {
    let greeted = false;
    sock.on("data", (d) => {
      data += d.toString("utf8");
      if (!greeted && data.includes("\n")) {
        greeted = true;
        sock.write("QEMU monitor (Pebble Studio gate)\r\n(qemu) ");
      }
      if (data.endsWith("info status\n")) sock.write("info status\r\nVM status: running\r\n(qemu) ");
    });
    sock.on("close", () => resolveDone());
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, port, received: () => data, done });
    });
  });
}

const saved = process.env[WS_TOKEN_ENV];
let server: Server | null = null;
afterEach(() => {
  if (saved === undefined) delete process.env[WS_TOKEN_ENV];
  else process.env[WS_TOKEN_ENV] = saved;
  server?.close();
  server = null;
});

describe("monitor gate token line", () => {
  it("is 'studio-token <token>' plus a newline, and nothing without a token", () => {
    expect(monitorHello({ [WS_TOKEN_ENV]: TOKEN })).toBe(`studio-token ${TOKEN}\n`);
    expect(monitorHello({})).toBe("");
    expect(monitorHello({ [WS_TOKEN_ENV]: "" })).toBe("");
  });

  it("the backlight's Back press opens with it", async () => {
    process.env[WS_TOKEN_ENV] = TOKEN;
    const g = await fakeGate();
    server = g.server;
    await sendBackKey(g.port);
    await g.done;
    expect(g.received()).toBe(`studio-token ${TOKEN}\nsendkey left\n`);
  });

  it("the backlight's Back press is unchanged without a token", async () => {
    delete process.env[WS_TOKEN_ENV];
    const g = await fakeGate();
    server = g.server;
    await sendBackKey(g.port);
    await g.done;
    expect(g.received()).toBe("sendkey left\n");
  });

  it("the snapshot monitor transport opens with it, then talks HMP", async () => {
    process.env[WS_TOKEN_ENV] = TOKEN;
    const g = await fakeGate();
    server = g.server;
    const conn = await realMonitorTransport().connect(g.port, 2000);
    const out = await conn.send("info status", 2000);
    conn.close();
    expect(out).toContain("VM status: running");
    expect(g.received()).toBe(`studio-token ${TOKEN}\ninfo status\n`);
  });
});
