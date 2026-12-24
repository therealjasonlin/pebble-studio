// Writes the Steel and sky logo to build/icon.svg and the renderer favicon.
// Bundles src/renderer/ui/logo.ts with esbuild (no tsx needed), then calls logoSvg(256).
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(tmpdir(), `pebble-logo-${process.pid}.mjs`);
await build({
  entryPoints: [path.join(root, "src/renderer/ui/logo.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: out,
  logLevel: "silent",
});
const { logoSvg } = await import(pathToFileURL(out).href);
const svg = logoSvg(256) + "\n";
mkdirSync(path.join(root, "src/renderer/public"), { recursive: true });
writeFileSync(path.join(root, "build/icon.svg"), svg);
writeFileSync(path.join(root, "src/renderer/public/favicon.svg"), svg);
console.log("wrote build/icon.svg + src/renderer/public/favicon.svg");
