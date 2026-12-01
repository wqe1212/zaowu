'use strict';
/**
 * 主舞台分栏拖拽比例计算与约束纯函数：
 * 保证左侧（或右侧）画布与对话区始终满足最小可读宽度 >= 320px，默认比例 0.46，允许范围 0.22..0.78。
 */

const DEFAULT_SPLIT_RATIO = 0.46;
const MIN_SPLIT_RATIO = 0.22;
const MAX_SPLIT_RATIO = 0.78;
const MIN_PANE_PX = 320;

function clampSplitRatio(rawRatio, stageWidth = 0) {
  const num = Number(rawRatio);
  if (!Number.isFinite(num)) return DEFAULT_SPLIT_RATIO;
  let lo = MIN_SPLIT_RATIO;
  let hi = MAX_SPLIT_RATIO;
  const sw = Number(stageWidth);
  if (Number.isFinite(sw) && sw >= MIN_PANE_PX * 2) {
    const pxMinRatio = MIN_PANE_PX / sw;
    const pxMaxRatio = (sw - MIN_PANE_PX) / sw;
    const candLo = Math.max(MIN_SPLIT_RATIO, pxMinRatio);
    const candHi = Math.min(MAX_SPLIT_RATIO, pxMaxRatio);
    if (candLo <= candHi) {
      lo = candLo;
      hi = candHi;
    }
  }
  return Math.max(lo, Math.min(hi, num));
}

function computePanelWidthPx(splitRatio, stageWidth = 0) {
  const sw = Number(stageWidth);
  const safeWidth = Number.isFinite(sw) && sw > 0 ? sw : 1000;
  const clampedRatio = clampSplitRatio(splitRatio, safeWidth);
  const rawPx = Math.round(safeWidth * clampedRatio);
  if (safeWidth >= MIN_PANE_PX * 2) {
    return Math.max(MIN_PANE_PX, Math.min(safeWidth - MIN_PANE_PX, rawPx));
  }
  return Math.max(MIN_PANE_PX, rawPx);
}

module.exports = {
  DEFAULT_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_PANE_PX,
  clampSplitRatio,
  computePanelWidthPx,
};
