import { describe, it, expect } from "vitest";
import {
  parsePhonesimPort,
  extractCloseFragment,
  rewriteClayConfigUrl,
  clayScrollbarCss,
  clayThemeIsDark,
  configPageUrl,
  isAllowedConfigNav,
  shouldReuseConfigWindow,
  configUuidFromUrl,
} from "../../src/main/clayWindow.js";
import { readPypkjsPort } from "../../src/main/backend/winInputChannel.js";

describe("parsePhonesimPort", () => {
  const sample = JSON.stringify({
    basalt: { "4.9": { pypkjs: { port: 12345 }, qemu: { monitor: 63215 } } },
  });

  it("returns the pypkjs port for the given platform", () => {
    expect(parsePhonesimPort(sample, "basalt")).toBe(12345);
  });

  it("returns null when the platform is missing", () => {
    expect(parsePhonesimPort(sample, "aplite")).toBeNull();
  });

  it("returns null on malformed JSON", () => {
    expect(parsePhonesimPort("{not json", "basalt")).toBeNull();
    expect(parsePhonesimPort("", "basalt")).toBeNull();
  });

  it("returns null when no version entry has a pypkjs port", () => {
    const noPypkjs = JSON.stringify({
      basalt: { "4.9": { qemu: { monitor: 63215 } } },
    });
    expect(parsePhonesimPort(noPypkjs, "basalt")).toBeNull();
  });

  it("picks a version entry that has a port when multiple versions exist", () => {
    const multi = JSON.stringify({
      basalt: {
        "4.8": { qemu: { monitor: 1 } },
        "4.9": { pypkjs: { port: 54321 }, qemu: { monitor: 2 } },
      },
    });
    expect(parsePhonesimPort(multi, "basalt")).toBe(54321);
  });

  it("tolerates non-object shapes without throwing", () => {
    expect(parsePhonesimPort("null", "basalt")).toBeNull();
    expect(parsePhonesimPort('{"basalt": 7}', "basalt")).toBeNull();
    expect(parsePhonesimPort('{"basalt": {"4.9": null}}', "basalt")).toBeNull();
  });
});

describe("extractCloseFragment", () => {
  it("returns the RAW (still percent-encoded) fragment", () => {
    expect(extractCloseFragment("pebblejs://close#a%20b")).toBe("a%20b");
  });

  it("returns empty string when there is no fragment (cancel)", () => {
    expect(extractCloseFragment("pebblejs://close")).toBe("");
  });

  it("returns empty string for an empty fragment", () => {
    expect(extractCloseFragment("pebblejs://close#")).toBe("");
  });

  it("returns null for non-close URLs", () => {
    expect(extractCloseFragment("https://example.com#x")).toBeNull();
    expect(extractCloseFragment("pebblejs://other#x")).toBeNull();
    expect(extractCloseFragment("pebblejs://closer#x")).toBeNull();
    expect(extractCloseFragment("")).toBeNull();
  });

  it("handles query-string and case variants", () => {
    expect(extractCloseFragment("pebblejs://close?x=1#frag")).toBe("frag");
    expect(extractCloseFragment("PEBBLEJS://CLOSE#frag")).toBe("frag");
    expect(extractCloseFragment("pebblejs://close/#frag")).toBe("frag");
  });

  it("splits on the FIRST '#' only", () => {
    expect(extractCloseFragment("pebblejs://close#a%23b#c")).toBe("a%23b#c");
  });
});

describe("rewriteClayConfigUrl", () => {
  /** Decode the HTML out of a `data:text/html;charset=utf-8,<enc>` URL. */
  const htmlOf = (dataUrl: string): string => {
    const prefix = "data:text/html;charset=utf-8,";
    expect(dataUrl.startsWith(prefix)).toBe(true);
    return decodeURIComponent(dataUrl.slice(prefix.length));
  };

  const clayUrl = (fragment: string): string =>
    `http://clay.pebble.com.s3-website-us-west-2.amazonaws.com/#${fragment}`;

  it("self-hosts a clay.pebble.com bootstrap URL, substituting return_to", () => {
    const html = `<!DOCTYPE html><script>window.returnTo="$$RETURN_TO$$"</script>`;
    const out = rewriteClayConfigUrl(clayUrl(encodeURIComponent(html)));
    const decoded = htmlOf(out);
    expect(decoded).toContain(`window.returnTo="pebblejs://close#"`);
    expect(decoded).not.toContain("$$RETURN_TO$$");
    expect(decoded.startsWith("<")).toBe(true);
  });

  it("decodes a base64 fragment (HTML not starting with '<')", () => {
    const html = `<html><script>window.returnTo="$$RETURN_TO$$"</script></html>`;
    const b64 = Buffer.from(html, "utf-8").toString("base64");
    const out = rewriteClayConfigUrl(clayUrl(encodeURIComponent(b64)));
    expect(htmlOf(out)).toContain(`window.returnTo="pebblejs://close#"`);
  });

  it("substitutes only the FIRST $$RETURN_TO$$ (matches the bootstrap)", () => {
    const html = `<a>$$RETURN_TO$$</a><b>$$RETURN_TO$$</b>`;
    const decoded = htmlOf(rewriteClayConfigUrl(clayUrl(encodeURIComponent(html))));
    expect(decoded).toBe(`<a>pebblejs://close#</a><b>$$RETURN_TO$$</b>`);
  });

  it("matches the plain clay.pebble.com host too (no s3 suffix)", () => {
    const html = `<x>$$RETURN_TO$$</x>`;
    const out = rewriteClayConfigUrl(`https://clay.pebble.com/#${encodeURIComponent(html)}`);
    expect(htmlOf(out)).toBe(`<x>pebblejs://close#</x>`);
  });

  it("leaves a non-clay http(s) config page unchanged", () => {
    const u = "https://example.com/config?return_to=pebblejs://close%23";
    expect(rewriteClayConfigUrl(u)).toBe(u);
  });

  it("leaves a data: URL unchanged", () => {
    const u = "data:text/html,<html>hi</html>";
    expect(rewriteClayConfigUrl(u)).toBe(u);
  });

  it("falls back to the original URL on a malformed percent-encoded fragment", () => {
    // A third-party watchface can hand us an invalid escape; decodeURIComponent
    // throws URIError, which must NOT propagate (it would orphan a blank window).
    expect(rewriteClayConfigUrl(clayUrl("%"))).toBe(clayUrl("%"));
    expect(rewriteClayConfigUrl(clayUrl("%E0%A4"))).toBe(clayUrl("%E0%A4"));
  });

  it("leaves a clay URL with no fragment unchanged (defensive)", () => {
    const u = "http://clay.pebble.com.s3-website-us-west-2.amazonaws.com/";
    expect(rewriteClayConfigUrl(u)).toBe(u);
    const empty = "http://clay.pebble.com.s3-website-us-west-2.amazonaws.com/#";
    expect(rewriteClayConfigUrl(empty)).toBe(empty);
  });

  it("does not treat an unrelated host as a clay bootstrap", () => {
    expect(rewriteClayConfigUrl("https://notclay.example/#x")).toBe("https://notclay.example/#x");
    expect(rewriteClayConfigUrl("https://pebble.com/#x")).toBe("https://pebble.com/#x");
  });
});

describe("clayScrollbarCss", () => {
  it("styles 8 px scrollbars with the theme colours", () => {
    const dark = clayScrollbarCss(true);
    expect(dark).toContain("width: 8px");
    expect(dark).toContain("rgba(255,255,255,.13)");
    expect(clayScrollbarCss(false)).toContain("rgba(0,0,0,.14)");
  });
});

describe("clayThemeIsDark", () => {
  it("follows the app's chosen theme, not the OS theme", () => {
    expect(clayThemeIsDark("light", true)).toBe(false);
    expect(clayThemeIsDark("dark", false)).toBe(true);
  });
  it("falls back to the OS theme only when no valid theme is sent", () => {
    expect(clayThemeIsDark(undefined, true)).toBe(true);
    expect(clayThemeIsDark("purple", false)).toBe(false);
  });
});

describe("configPageUrl", () => {
  // Patch 22: each app's page gets its own origin (<uuid>.localhost resolves to
  // loopback), so one app's page can't read another's page, storage or bridge token.
  it("builds the pypkjs config page url on the app's own localhost origin", () => {
    const u = "0123abcd-0123-4abc-8def-0123456789AB";
    expect(configPageUrl(5000, u)).toBe("http://0123abcd-0123-4abc-8def-0123456789ab.localhost:5000/config/0123abcd-0123-4abc-8def-0123456789AB/");
  });
});

describe("isAllowedConfigNav", () => {
  it("allows only loopback on the pypkjs port", () => {
    expect(isAllowedConfigNav("http://localhost:5000/config/u/", 5000)).toBe(true);
    expect(isAllowedConfigNav("ws://127.0.0.1:5000/config/u/bridge", 5000)).toBe(true);
    expect(isAllowedConfigNav("https://localhost:5000/x", 5000)).toBe(true);
    expect(isAllowedConfigNav("http://localhost:5001/", 5000)).toBe(false);
    expect(isAllowedConfigNav("https://example.com/", 5000)).toBe(false);
    expect(isAllowedConfigNav("file:///c:/", 5000)).toBe(false);
    expect(isAllowedConfigNav("not a url", 5000)).toBe(false);
  });
});

describe("clay:phonesimPort uses the running board", () => {
  it("skips a stale entry from another board", () => {
    const file = JSON.stringify({
      basalt: { "4.9": { pypkjs: { port: 1111 } } },
      emery: { "4.9": { pypkjs: { port: 2222 } } },
    });
    expect(readPypkjsPort("x", () => file, "emery")).toBe(2222);
  });
});

describe("isAllowedConfigNav edge cases", () => {
  const P = 5000;
  it("allows plain loopback on the port", () => {
    expect(isAllowedConfigNav("http://localhost:5000/config/x/", P)).toBe(true);
    expect(isAllowedConfigNav("http://LOCALHOST:5000/x", P)).toBe(true);
  });
  it("allows an app's own <uuid>.localhost origin on the port, nothing looser", () => {
    expect(isAllowedConfigNav("http://0123abcd-0123-4abc-8def-0123456789ab.localhost:5000/config/x/", P)).toBe(true);
    expect(isAllowedConfigNav("ws://0123ABCD-0123-4abc-8def-0123456789ab.localhost:5000/config/x/bridge/t", P)).toBe(true);
    expect(isAllowedConfigNav("http://0123abcd-0123-4abc-8def-0123456789ab.localhost:5001/", P)).toBe(false);
    expect(isAllowedConfigNav("http://evil.localhost:5000/", P)).toBe(false);
    expect(isAllowedConfigNav("http://a.0123abcd-0123-4abc-8def-0123456789ab.localhost:5000/", P)).toBe(false);
  });
  it("rejects userinfo tricks", () => {
    expect(isAllowedConfigNav("http://localhost:5000@evil.com/", P)).toBe(false);
    expect(isAllowedConfigNav("http://user:pw@localhost:5000/", P)).toBe(false);
  });
  it("rejects [::1], lookalike hosts, data:, javascript:", () => {
    expect(isAllowedConfigNav("http://[::1]:5000/", P)).toBe(false);
    expect(isAllowedConfigNav("http://localhost.evil.com:5000/", P)).toBe(false);
    expect(isAllowedConfigNav("data:text/html,hi", P)).toBe(false);
    expect(isAllowedConfigNav("javascript:alert(1)", P)).toBe(false);
  });
  it("a missing port means the scheme default, never the pypkjs port", () => {
    expect(isAllowedConfigNav("http://localhost/", P)).toBe(false);
    expect(isAllowedConfigNav("http://localhost/", 80)).toBe(true);
  });
});

describe("openConfigPageWindow dedupes per uuid", () => {
  it("reuses a live window for the same uuid only", () => {
    const live = { isDestroyed: () => false } as never;
    const dead = { isDestroyed: () => true } as never;
    expect(shouldReuseConfigWindow(live)).toBe(true);
    expect(shouldReuseConfigWindow(dead)).toBe(false);
    expect(shouldReuseConfigWindow(undefined)).toBe(false);
  });
});

describe("configUuidFromUrl", () => {
  const U = "0123ABCD-0123-4abc-8def-0123456789ab";
  it("returns the lower-cased uuid of a config page", () => {
    expect(configUuidFromUrl(`http://localhost:5000/config/${U}/`)).toBe(U.toLowerCase());
    expect(configUuidFromUrl(`http://localhost:5000/config/${U}`)).toBe(U.toLowerCase());
    expect(configUuidFromUrl(`http://localhost:5000/config/${U}?x=1`)).toBe(U.toLowerCase());
    expect(configUuidFromUrl(`http://localhost:5000/config/${U}#a`)).toBe(U.toLowerCase());
  });
  it("a non-uuid config path is not a config page", () => {
    expect(configUuidFromUrl("http://localhost:5000/config/abc/")).toBeNull();
    expect(configUuidFromUrl("http://localhost:5000/config/__proto__/")).toBeNull();
    expect(configUuidFromUrl(`http://localhost:5000/config/${U}0/`)).toBeNull();
    expect(configUuidFromUrl(`http://localhost:5000/config/${U}x`)).toBeNull();
    expect(configUuidFromUrl("http://localhost:5000/other/")).toBeNull();
  });
});

// Security round A3: a Clay window must close on emulator teardown like a config page,
// so a Save can't be sent to a pypkjs that is gone or muted by a phone link.
describe("trackConfigWindow", () => {
  it("closeConfigPageWindows closes a tracked window; a closed window is forgotten", async () => {
    const { EventEmitter } = await import("node:events");
    const { trackConfigWindow, closeConfigPageWindows } = await import("../../src/main/clayWindow.js");
    const mk = () => {
      const w = Object.assign(new EventEmitter(), { destroyed: false, closes: 0,
        isDestroyed() { return this.destroyed; },
        close() { this.closes++; this.destroyed = true; this.emit("closed"); },
        destroy() { this.close(); } });
      return w;
    };
    const a = mk(); const b = mk();
    trackConfigWindow(a as never); trackConfigWindow(b as never);
    b.close(); // user closed it first
    closeConfigPageWindows();
    expect(a.closes).toBe(1);
    expect(b.closes).toBe(1);
  });
});

describe("closeConfigPageWindows can't be vetoed", () => {
  it("destroys a window whose page blocks close() with beforeunload", async () => {
    const { EventEmitter } = await import("node:events");
    const { trackConfigWindow, closeConfigPageWindows } = await import("../../src/main/clayWindow.js");
    const w = Object.assign(new EventEmitter(), { destroyed: false,
      isDestroyed() { return this.destroyed; },
      close() { /* page's beforeunload vetoes the close */ },
      destroy() { this.destroyed = true; this.emit("closed"); } });
    trackConfigWindow(w as never);
    closeConfigPageWindows();
    expect(w.destroyed).toBe(true);
  });
});
