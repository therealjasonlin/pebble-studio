/** True when the user asked the OS for reduced motion (animations become instant swaps). */
export function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
