'use strict';
/**
 * 运行完成结果摘要（纯函数，Renderer / Node 均可使用）。
 * 目标：当最终合成被跳过或 FFmpeg 缺失导致没有 MP4 时，也必须有诚实、可操作的结果摘要，
 * 不再让界面留白或只显示一个空工作台。
 */

const { collectRunArtifacts } = require('./onboarding-plan.cjs');

function baseNameOf(filePath = '') {
  const parts = String(filePath || '').split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(filePath || '');
}

function pickMp4Path(nodeOutputs = {}) {
  const outputs = nodeOutputs && typeof nodeOutputs === 'object' ? nodeOutputs : {};
  for (const output of Object.values(outputs)) {
    if (!output || typeof output !== 'object') continue;
    if (typeof output.mp4Path === 'string' && output.mp4Path.trim()) {
      return output.mp4Path.trim();
    }
  }
  return '';
}

/** 从运行态与 SOP 生成统一的完成摘要，供结果卡、归档消息与测试共用。 */
function buildRunCompletionSummary({
  sop = null,
  nodeOutputs = {},
  skippedNodeIds = [],
  modeUsed = '',
  projectOutDir = '',
  sopPath = '',
} = {}) {
  const safeOutputs = nodeOutputs && typeof nodeOutputs === 'object' ? nodeOutputs : {};
  const nodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
  const mp4Path = pickMp4Path(safeOutputs);
  const artifacts = collectRunArtifacts({ nodeOutputs: safeOutputs });
  const skippedIds = Array.isArray(skippedNodeIds) ? skippedNodeIds.filter(Boolean) : [];
  const skippedTitles = skippedIds.map((id) => {
    const node = nodes.find((n) => n && n.id === id);
    return node?.title || id;
  });
  const hasComposeNode = nodes.some((n) => n && n.kind === 'compose');
  const hasFilm = Boolean(mp4Path);
  const isMissingFilm = hasComposeNode && !hasFilm;
  const reason = !isMissingFilm
    ? ''
    : skippedTitles.length > 0
      ? `已跳过「${skippedTitles.join('、')}」，因此本轮没有生成 MP4 成片。`
      : '本轮没有产出 MP4 成片（最终合成未完成）。';

  return {
    hasFilm,
    isMissingFilm,
    hasComposeNode,
    mp4Path,
    artifacts,
    skippedNodeIds: skippedIds,
    skippedTitles,
    reason,
    modeUsed: String(modeUsed || ''),
    projectOutDir: String(projectOutDir || ''),
    sopPath: String(sopPath || ''),
  };
}

/** 生成“完成但无成片”的归档正文；有成片时返回空字符串，交由原有成片文案处理。 */
function buildCompletionText({ summary = null, sopName = '', demoNote = '' } = {}) {
  if (!summary || summary.hasFilm || !summary.isMissingFilm) return '';
  const name = sopName || '成片工作流';
  const names = summary.artifacts.slice(0, 8).map((item) => baseNameOf(item.path));
  const artifactText = summary.artifacts.length > 0
    ? `已保留 ${summary.artifacts.length} 个可查看的中间产物：${names.join('、')}${summary.artifacts.length > 8 ? ' 等' : ''}。`
    : '本轮没有可导出的中间产物。';
  return `工作流**「${name}」**已执行完成，但**本次没有生成成片**。${summary.reason}${artifactText}你可以导出交付包留存，或补齐 FFmpeg、模型与配音配置后重跑。${demoNote || ''}`;
}

module.exports = {
  baseNameOf,
  pickMp4Path,
  buildRunCompletionSummary,
  buildCompletionText,
};
