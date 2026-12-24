// Stage the bundled SDK 4.44 into vendor/pebble-sdk/SDKs/4.44 (gitignored) and overlay the
// PebbleOS v4.48.3 NORMAL-shell firmware on emery/gabbro/flint. Legacy boards keep the
// patched 4.9.169 blobs. The old 4.9.169 tree is moved (never deleted) to vendor/pebble-sdk-retired/.
//
// Requires `gh` (authenticated) on PATH. Idempotent; pass --force to rebuild a finished 4.44.
// Downloads are untrusted: each goes to its own new temp dir, Python runs with -I, nothing
// inside an extracted tree is executed.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync, rmSync, existsSync, mkdirSync, cpSync, copyFileSync, readFileSync,
  writeFileSync, readdirSync, statSync, renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { releaseAssetNames, fwRevTag, verifyDigest, PINNED_SHA256, SDK_CORE_ARCHIVE } from "./stageSdkPlan.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SDK_VERSION = "4.44";
const SDK_URL = `https://sdk.repebble.com/releases/${SDK_VERSION}/sdk-core.tar.gz`;
const FW_REPO = "coredevices/PebbleOS";
const FW_TAG = "v4.48.3";
const MODERN = ["emery", "gabbro", "flint"];
const LEGACY = ["basalt", "chalk", "diorite"];
const LEGACY_SRC_VERSION = "4.9.169";
const PY = join(repoRoot, "vendor", "pebble-py", "PebbleStudioEmu.exe");
const SDKS_DIR = join(repoRoot, "vendor", "pebble-sdk", "SDKs");
const RETIRED_DIR = join(repoRoot, "vendor", "pebble-sdk-retired");
const SIZE_CAP = 200 * 1024 * 1024;

// Same text as EXTRACT_PY in src/main/backend/sdkController.ts (copied, not imported).
const EXTRACT_OK = "PB_EXTRACT_OK";
const EXTRACT_PY = [
  "import sys,tarfile,zipfile,os",
  "src,dst=sys.argv[1],sys.argv[2]",
  `MAX=${4 * 1024 * 1024 * 1024}`,
  "os.makedirs(dst,exist_ok=True)",
  "if zipfile.is_zipfile(src):",
  "    with zipfile.ZipFile(src) as z:",
  "        if sum(i.file_size for i in z.infolist()) > MAX:",
  "            sys.exit('archive too large to extract safely (possible zip bomb)')",
  "        z.extractall(dst)",
  "else:",
  "    if not hasattr(tarfile,'data_filter'):",
  "        sys.exit('Python too old to extract this archive safely (need >=3.12 tarfile data filter)')",
  "    with tarfile.open(src) as t:",
  "        t.extractall(dst, filter='data')",
  `print('${EXTRACT_OK}')`,
].join("\n");

const BZ2_PY = [
  "import sys,bz2",
  "src,dst=sys.argv[1],sys.argv[2]",
  "with open(src,'rb') as f, open(dst,'wb') as o:",
  "    o.write(bz2.compress(f.read(), 9))",
].join("\n");

const py = (code, ...args) => execFileSync(PY, ["-I", "-c", code, ...args], { encoding: "utf8" });
const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const newTemp = (label) => mkdtempSync(join(tmpdir(), `${label}-`));

/** Breadth-first search for the dir holding manifest.json. */
function findSdkCore(root, depth = 4) {
  const q = [[root, 0]];
  while (q.length) {
    const [d, n] = q.shift();
    if (existsSync(join(d, "manifest.json"))) return d;
    if (n >= depth) continue;
    for (const name of readdirSync(d)) {
      const c = join(d, name);
      if (statSync(c).isDirectory()) q.push([c, n + 1]);
    }
  }
  return null;
}

async function downloadSdk(dir) {
  const res = await fetch(SDK_URL, { redirect: "error" });
  if (!res.ok) throw new Error(`SDK download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > SIZE_CAP) throw new Error(`SDK archive too large (${buf.length} bytes)`);
  const file = join(dir, "sdk-core.tar.gz");
  writeFileSync(file, buf);
  return file;
}

function releaseDigests() {
  const json = JSON.parse(gh(["release", "view", FW_TAG, "-R", FW_REPO, "--json", "assets"]));
  return new Map(json.assets.map((a) => [a.name, a.digest ?? null]));
}

async function main() {
  const force = process.argv.includes("--force");
  const dest = join(SDKS_DIR, SDK_VERSION);
  const finished = join(dest, "sdk-core", ".fw-rev");
  if (existsSync(finished) && !force) {
    console.log(`SDK ${SDK_VERSION} already staged (fw-rev ${readFileSync(finished, "utf8").trim()}); use --force to rebuild.`);
    return;
  }
  if (!existsSync(PY)) throw new Error(`bundled Python missing: ${PY}`);

  const legacyCandidates = [
    join(SDKS_DIR, LEGACY_SRC_VERSION, "sdk-core"),
    join(RETIRED_DIR, LEGACY_SRC_VERSION, "sdk-core"),
  ];
  const legacyCore = legacyCandidates.find((p) => existsSync(p));
  if (!legacyCore) throw new Error(`no ${LEGACY_SRC_VERSION} sdk-core found for the legacy-board blobs`);

  const tmps = [];
  const partial = join(SDKS_DIR, `.stage-${SDK_VERSION}.partial`);
  try {
    // 1-3. SDK archive.
    const dlDir = newTemp("pbsdk-dl"); tmps.push(dlDir);
    console.log(`downloading ${SDK_URL}`);
    const archive = await downloadSdk(dlDir);
    verifyDigest(SDK_CORE_ARCHIVE, sha256(archive), PINNED_SHA256[SDK_CORE_ARCHIVE]);
    const exDir = newTemp("pbsdk-ex"); tmps.push(exDir);
    const out = py(EXTRACT_PY, archive, exDir);
    if (!out.includes(EXTRACT_OK)) throw new Error("extraction did not report success");
    const core = findSdkCore(exDir);
    if (!core) throw new Error("no manifest.json in the extracted SDK");
    const manifest = JSON.parse(readFileSync(join(core, "manifest.json"), "utf8"));
    if (manifest.version !== SDK_VERSION) throw new Error(`manifest version ${manifest.version} != ${SDK_VERSION}`);

    // 4. Firmware assets (normal shell), verified against GitHub's published digests.
    const digests = releaseDigests();
    const fwDir = newTemp("pbsdk-fw"); tmps.push(fwDir);
    const summary = [];
    for (const board of MODERN) {
      const names = releaseAssetNames(board, FW_TAG);
      for (const name of [names.micro, names.spi]) {
        gh(["release", "download", FW_TAG, "-R", FW_REPO, "-p", name, "-D", fwDir]);
        const got = sha256(join(fwDir, name));
        verifyDigest(name, got, PINNED_SHA256[name]);
        const published = digests.get(name);
        if (published == null) {
          console.warn(`note: GitHub published no digest for ${name}; relying on the pinned sha256`);
        } else if (published !== `sha256:${got}`) {
          throw new Error(`published digest disagrees for ${name}: got sha256:${got}, GitHub ${published}`);
        }
        summary.push({ name, sha256: got, published });
      }
    }

    // Assemble into a partial dir.
    rmSync(partial, { recursive: true, force: true });
    const partialCore = join(partial, "sdk-core");
    mkdirSync(partial, { recursive: true });
    cpSync(core, partialCore, { recursive: true });

    // 5. Modern boards.
    for (const board of MODERN) {
      const names = releaseAssetNames(board, FW_TAG);
      const q = join(partialCore, "pebble", board, "qemu");
      mkdirSync(q, { recursive: true });
      copyFileSync(join(fwDir, names.micro), join(q, "qemu_micro_flash.bin"));
      py(BZ2_PY, join(fwDir, names.spi), join(q, "qemu_spi_flash.bin.bz2"));
    }
    // 6. Legacy boards keep the patched 4.9.169 blobs.
    for (const board of LEGACY) {
      const src = join(legacyCore, "pebble", board, "qemu");
      const q = join(partialCore, "pebble", board, "qemu");
      mkdirSync(q, { recursive: true });
      for (const blob of ["qemu_micro_flash.bin", "qemu_spi_flash.bin.bz2"]) {
        copyFileSync(join(src, blob), join(q, blob));
      }
    }
    // 7. fw-rev.
    writeFileSync(join(partialCore, ".fw-rev"), fwRevTag());

    // Pre-flight the retire target BEFORE any swap, so a refusal can't leave a half-staged state.
    const old = join(SDKS_DIR, LEGACY_SRC_VERSION);
    const retireTarget = join(RETIRED_DIR, LEGACY_SRC_VERSION);
    if (existsSync(old) && existsSync(retireTarget)) {
      throw new Error(`${retireTarget} already exists; refusing to overwrite`);
    }

    // Swap into place; 4.9.169 (and any forced old 4.44) is moved aside, never deleted.
    mkdirSync(RETIRED_DIR, { recursive: true });
    if (existsSync(dest)) renameSync(dest, join(RETIRED_DIR, `${SDK_VERSION}.${Date.now()}`));
    renameSync(partial, dest);
    // 8. Retire 4.9.169.
    if (existsSync(old)) renameSync(old, retireTarget);

    // 9. Summary.
    for (const b of [...MODERN, ...LEGACY]) {
      console.log(`${b}: ${MODERN.includes(b) ? `overlaid ${FW_TAG} normal shell` : `legacy ${LEGACY_SRC_VERSION} blobs`}`);
    }
    for (const s of summary) console.log(`  ${s.name} sha256:${s.sha256} (${s.published ? "verified" : "UNVERIFIED"})`);
    console.log(`${MODERN.length + LEGACY.length} overlaid boards, fw-rev ${fwRevTag()}`);
  } finally {
    for (const t of tmps) rmSync(t, { recursive: true, force: true });
    rmSync(partial, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(String(e)); process.exit(1); });
}
