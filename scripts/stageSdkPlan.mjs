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
