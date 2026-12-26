import type { PlatformId } from "../../shared/types.js";

/** Slide direction of a watch switch: 1 = forward (the old watch leaves to the left). */
export type SwitchDir = 1 | -1;

/** Old frame out: 200 ms, accelerating, to ∓40 px / 0.94 / transparent. */
const OUT_MS = 200;
const OUT_EASE = "cubic-bezier(0.4, 0, 1, 1)";
/** New frame in: 360 ms, decelerating, from ±40 px / 0.94 / transparent, 2 % overshoot at 70 %. */
const IN_MS = 360;
const IN_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const SHIFT_PX = 40;
const SHRUNK = 0.94;
const OVERSHOOT = 1.02;
const OVERSHOOT_AT = 0.7;

/**
 * 1 when `to` comes later than `from` in the watch picker's `order` (the new watch
 * enters from the right), -1 when earlier. The same or an unknown platform gives 1.
 */
export function switchDirection(from: PlatformId, to: PlatformId, order: readonly PlatformId[]): SwitchDir {
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  return a >= 0 && b >= 0 && b < a ? -1 : 1;
}

const tf = (x: number, s: number): string => `translateX(${x}px) scale(${s})`;

/** The Web Animations keyframes + options for one switch in direction `dir`. */
export function switchKeyframes(dir: SwitchDir): {
  out: Keyframe[];
  in: Keyframe[];
  outOpts: KeyframeAnimationOptions;
  inOpts: KeyframeAnimationOptions;
} {
  return {
    out: [
      { opacity: 1, transform: tf(0, 1) },
      { opacity: 0, transform: tf(-SHIFT_PX * dir, SHRUNK) },
    ],
    in: [
      { opacity: 0, transform: tf(SHIFT_PX * dir, SHRUNK), offset: 0 },
      { opacity: 1, transform: tf(0, OVERSHOOT), offset: OVERSHOOT_AT },
      { opacity: 1, transform: tf(0, 1), offset: 1 },
    ],
    outOpts: { duration: OUT_MS, easing: OUT_EASE, fill: "forwards" },
    inOpts: { duration: IN_MS, easing: IN_EASE, fill: "backwards" },
  };
}
