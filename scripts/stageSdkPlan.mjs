// Pure helpers for scripts/stage-bundled-sdk.mjs (kept import-light so vitest can load them).

/** Release asset names for a board's NORMAL-shell qemu images. Never the locked `sdkshell_` ones. */
export function releaseAssetNames(board, tag) {
  return {
    micro: `qemu_${board}_${tag}_micro_flash.bin`,
    spi: `qemu_${board}_${tag}_spi_flash.bin`,
  };
}

/** Marker written to sdk-core/.fw-rev; a change makes provisioning refresh per-board firmware. */
export function fwRevTag() {
  return "full-4.48.3-1";
}

export const SDK_CORE_ARCHIVE = "sdk-core-4.44.tar.gz";

/** Pinned SHA-256 (hex) of every downloaded input. The SDK server publishes no hash, so the
 * sdk-core value was pinned from the first download (trust on first use); the firmware values
 * match the digests GitHub publishes for the v4.48.3 release assets. */
export const PINNED_SHA256 = {
  [SDK_CORE_ARCHIVE]: "f9ce98a335edb3a2b172a4432978bb03f7d434818ac87941486cb8e3b8003fd7",
  "qemu_emery_v4.48.3_micro_flash.bin": "4eb97303c3d2d4e88e81f55d2f94c535971c353dbaf6319f53d0416219c33588",
  "qemu_emery_v4.48.3_spi_flash.bin": "8f352319d3c54ba2f76bcdc120456dad8ae5da41e144798019eee88d6d7ba615",
  "qemu_gabbro_v4.48.3_micro_flash.bin": "af3c9ff2b52feb28df022dc59b79aec2b8e0e8b38c64e82bbe10f47154bc2b23",
  "qemu_gabbro_v4.48.3_spi_flash.bin": "8fb2431897ba36a9ffdaa03fef027e5174fce1a11bd2d1e7ce8e2daab5e8b292",
  "qemu_flint_v4.48.3_micro_flash.bin": "4cff0e8f457e0d758e94850a4c7b6eb4e0b28c75e81ee75b7c6289d6ead58556",
  "qemu_flint_v4.48.3_spi_flash.bin": "330fc4c64afcf890121482d8fa62008c72eae556a7a86bc27f49f7a834f161fb",
};

/** Throw unless the computed hash equals the pin. Fails closed when the pin is missing. */
export function verifyDigest(name, gotSha256Hex, pinnedSha256Hex) {
  if (!pinnedSha256Hex) throw new Error(`no pinned sha256 for ${name}`);
  if (gotSha256Hex !== pinnedSha256Hex) {
    throw new Error(`sha256 mismatch for ${name}: got ${gotSha256Hex}, pinned ${pinnedSha256Hex}`);
  }
}
