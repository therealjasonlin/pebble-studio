import { describe, it, expect, afterEach } from "vitest";
import { setWsToken, phoneSocketUrl, vncProtocols } from "../../src/renderer/wsAuth.js";

afterEach(() => setWsToken(null));

describe("renderer websocket auth (patch 22)", () => {
  it("the phone socket URL carries Studio's token as studio_token", () => {
    expect(phoneSocketUrl(9000)).toBe("ws://localhost:9000/");
    setWsToken("ab12");
    expect(phoneSocketUrl(9000)).toBe("ws://localhost:9000/?studio_token=ab12");
  });
  it("the watch screen offers binary plus studio.<token> as subprotocols", () => {
    expect(vncProtocols()).toEqual([]);
    setWsToken("ab12");
    expect(vncProtocols()).toEqual(["binary", "studio.ab12"]);
  });
});
