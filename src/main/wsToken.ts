// Patch 22 (see scripts/apply-pebble-tool-patches.py): browsers let any web page open
// a websocket to 127.0.0.1. The emulator's pypkjs phone socket and websockify (the
// watch screen) admit a browser page only with Studio's origin AND this per-launch
// secret. It reaches them through the environment every emulator child inherits, and
// Studio's renderer through emu:wsToken; no web page can learn it.
import { randomBytes } from "node:crypto";

export const WS_TOKEN_ENV = "PEBBLE_STUDIO_WS_TOKEN";

/** Mint this launch's token and export it to `env` (process.env by default). */
export function initWsToken(env: Record<string, string | undefined> = process.env): string {
  const token = randomBytes(24).toString("hex");
  env[WS_TOKEN_ENV] = token;
  return token;
}

/**
 * Patch 23: under Studio the QEMU monitor sits behind a gate whose clients must open
 * with this line. "" when no token is set (a monitor without the gate).
 */
export function monitorHello(env: Record<string, string | undefined> = process.env): string {
  const token = env[WS_TOKEN_ENV];
  return token ? `studio-token ${token}\n` : "";
}
