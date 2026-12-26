// Patch 22: the emulator's local websockets admit a browser page only with Studio's
// per-launch token (main mints it; the renderer fetches it once at startup). The phone
// socket takes it as a query parameter, websockify as a "studio.<token>" subprotocol.
let token: string | null = null;

export function setWsToken(t: string | null): void {
  token = t;
}

/** The pypkjs phone socket URL on `port`, with the token when known. */
export function phoneSocketUrl(port: number): string {
  return `ws://localhost:${port}/${token ? `?studio_token=${encodeURIComponent(token)}` : ""}`;
}

/** noVNC subprotocols for the watch screen: websockify answers "binary". */
export function vncProtocols(): string[] {
  return token ? ["binary", `studio.${token}`] : [];
}
