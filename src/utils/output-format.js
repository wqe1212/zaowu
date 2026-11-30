/**
 * 把一次运行后的上下文与媒体成片产出整理为展示数据与 Markdown 交付文档。
 */
import { normalizeShot } from '../../shared/shot-normalizer.cjs';

export function toMediaUrl(filePath) {
  if (!filePath) return '';
  return `zaowu-media://local?path=${encodeURIComponent(filePath)}`;
}

export function formatRunToMarkdown(sop, inputs = {}, nodeOutputs = {}) {
  const lines = [];
  lines.push(`# ${sop?.meta?.name || '造物创作成果'}`);
  lines.push('');
  lines.push(`> 所属分类：${sop?.meta?.category || '通用'} · 工作流版本：${sop?.meta?.version || '1.0.0'}`);
  lines.push('');
  lines.push('## 一、创作输入参数');
  (sop?.inputs || []).forEach((f) => {
    lines.push(`- **${f.label}**：${inputs[f.key] ?? f.defaultValue ?? '（未填）'}`);
  });
  lines.push('');

  lines.push('## 二、各环节产出明细');
  (sop?.nodes || []).forEach((node) => {
    const out = nodeOutputs[node.id];
    if (!out) return;
    lines.push(`### ${node.title}`);
    lines.push('');
    const labelMap = new Map((node.outputSchema || []).map((f) => [f.key, f.label || f.key]));
    Object.entries(out).forEach(([k, v]) => {
      const displayKey = labelMap.get(k) || k;
      if (k === 'shots' && Array.isArray(v)) {
        lines.push('**分镜故事板：**');
        lines.push('');
        v.forEach((rawS, idx) => {
          const s = normalizeShot(rawS, idx, v.length);
          lines.push(`${idx + 1}. **[${s.shotType || '镜头'} · ${s.durationSec || 5}s]** ${s.camera ? `运镜：${s.camera}` : ''}`);
          if (s.visualPrompt) lines.push(`   - 画面提示词：\`${s.visualPrompt}\``);
          if (s.narration) lines.push(`   - 旁白/台词：${s.narration}`);
          if (s.sfx) lines.push(`   - 声效氛围：${s.sfx}`);
        });
        lines.push('');
      } else if (k === 'vttText' && typeof v === 'string') {
        lines.push('**WebVTT 中文字幕：**');
        lines.push('```vtt');
        lines.push(v.trim());
        lines.push('```');
        lines.push('');
      } else if (Array.isArray(v)) {
        lines.push(`- **${displayKey}**：`);
        v.forEach((item) => {
          lines.push(`  - ${typeof item === 'string' ? item : JSON.stringify(item, null, 0)}`);
        });
      } else if (typeof v === 'object' && v !== null) {
        lines.push(`- **${displayKey}**：\`${JSON.stringify(v)}\``);
      } else {
        lines.push(`- **${displayKey}**：${v}`);
      }
    });
    lines.push('');
  });

  lines.push('---');
  lines.push('由开源桌面软件「造物 ZaoWu」生成');
  return lines.join('\n');
}

export function extractFinalHighlight(sop, nodeOutputs = {}) {
  let title = '';
  let shots = [];
  let vttText = '';
  let endingLine = '';
  let mp4Path = '';
  let callSheetPath = '';
  let totalDurationSec = 0;
  let visualFrames = [];
  let stylePreviewImages = [];
  let chosenStyle = '';

  const visitList = [];
  (sop?.nodes || []).forEach((node) => {
    if (nodeOutputs[node.id]) visitList.push(nodeOutputs[node.id]);
  });
  Object.entries(nodeOutputs || {}).forEach(([k, v]) => {
    if (v && !(sop?.nodes || []).some((n) => n.id === k)) visitList.push(v);
  });

  visitList.forEach((out) => {
    if (!out || typeof out !== 'object') return;
    if (!title && (out.title || out.episodeTitle)) title = out.title || out.episodeTitle;
    if (Array.isArray(out.shots) && out.shots.length > 0) {
      shots = out.shots.map((raw, i) => normalizeShot(raw, i, out.shots.length, out.voScript || ''));
    }
    if (typeof out.vttText === 'string' && out.vttText.trim()) vttText = out.vttText;
    if (out.endingLine || out.sloganLine) endingLine = out.endingLine || out.sloganLine;
    if (typeof out.mp4Path === 'string' && out.mp4Path.endsWith('.mp4')) mp4Path = out.mp4Path;
    if (typeof out.callSheetPath === 'string' && out.callSheetPath.endsWith('.html')) callSheetPath = out.callSheetPath;
    if (typeof out.totalDurationSec === 'number') totalDurationSec = out.totalDurationSec;
    if (Array.isArray(out.visualFrames) && out.visualFrames.length > 0) visualFrames = out.visualFrames;
    if (Array.isArray(out.stylePreviewImages) && out.stylePreviewImages.length > 0) {
      stylePreviewImages = out.stylePreviewImages;
    }
    if (typeof out.chosenStyle === 'string' && out.chosenStyle.trim()) {
      chosenStyle = out.chosenStyle.trim();
    }
  });

  return {
    title,
    shots,
    vttText,
    endingLine,
    mp4Path,
    callSheetPath,
    totalDurationSec,
    visualFrames,
    stylePreviewImages,
    chosenStyle,
  };
}
