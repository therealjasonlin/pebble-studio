import { fitScale } from "../components/EmulatorView.js";
import type { FrameModel } from "./frames.js";

interface Size { w: number; h: number }
interface PlacedBox { left: number; top: number; w: number; h: number }

const EDGE = 24;

/** Places the frame SVG layer in the stage. The case (not the straps) is centred on each axis; on an
 *  axis where the scaled case plus 24 px each side does not fit, the case edge sits at 24 px instead
 *  and the stage scrolls. Returns unrounded numbers. */
export function frameLayout(m: FrameModel, scale: number, stage: Size): { layer: PlacedBox; screen: PlacedBox } {
  const { vb, caseBox } = m;
  const axis = (stageLen: number, caseLen: number, caseOff: number): number =>
    caseLen * scale + 2 * EDGE <= stageLen
      ? (stageLen - caseLen * scale) / 2 - caseOff * scale
      : EDGE - caseOff * scale;
  const left = axis(stage.w, caseBox.w, caseBox.x - vb.x);
  const top = axis(stage.h, caseBox.h, caseBox.y - vb.y);
  return {
    layer: { left, top, w: vb.w * scale, h: vb.h * scale },
    screen: { left: left - vb.x * scale, top: top - vb.y * scale, w: m.screen.w * scale, h: m.screen.h * scale },
  };
}

/** The scale at which the case fits the stage with `margin` px on every side. */
export function fitCaseScale(m: FrameModel, stage: Size, margin = EDGE): number {
  return fitScale(stage.w - 2 * margin, stage.h - 2 * margin, m.caseBox.w, m.caseBox.h);
}
