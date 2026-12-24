/**
 * The real HttpGet for SDK downloads: Electron net.fetch with redirects disabled
 * (a 3xx is surfaced to downloadSdk, which refuses it). Body is exposed as an
 * AsyncIterable so downloadSdk stays electron-free and unit-testable.
 */
import { net } from "electron";
import type { HttpGet } from "./sdkDownload.js";

export const electronHttpGet: HttpGet = async (url, signal) => {
  const res = await net.fetch(url, { redirect: "manual", signal });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  async function* body(): AsyncGenerator<Uint8Array> {
    if (!res.body) return;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (value) yield value;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  return { status: res.status, headers, body: body() };
};
