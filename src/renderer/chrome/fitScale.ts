/**
 * Pure Fit-scale math (extracted so it's unit-testable and timing-independent):
 * the largest uniform scale that fits a natural-size frame into the available
 * box, clamped to [0.25, 6]. Returns 0 for non-positive inputs (caller bails).
 *
 * Kept side-effect-free and DOM-free on purpose — `applyFitScale` does the
 * measuring and feeds the numbers here. The clamp ceiling (6) matches the
 * historical Fit cap.
 */
export function fitScale(
  availW: number,
  availH: number,
  naturalW: number,
  naturalH: number,
): number {
  if (availW <= 0 || availH <= 0 || naturalW <= 0 || naturalH <= 0) return 0;
  return Math.max(0.25, Math.min(availW / naturalW, availH / naturalH, 6));
}
