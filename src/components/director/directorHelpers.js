import React from 'react';
import { ZwIcon } from '../Icons.jsx';

export function formatShortModelName(modelId) {
  const s = String(modelId || '').trim();
  if (!s) return '';
  if (s.includes('/')) {
    const parts = s.split('/').filter(Boolean);
    return parts[parts.length - 1] || s;
  }
  return s;
}

export function stripIpcErrorText(raw) {
  return String(raw || '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

export function formatCleanModeTag(rawTag) {
  let s = String(rawTag || '').trim();
  if (!s) return '';
  s = s.replace(/\s*\(ACP[^)]*\)/gi, '');
  s = s.replace(/\s*·\s*SSE\b/gi, '');
  s = s.replace(/^大模型全能驱动\s*·\s*/i, '');
  s = s.replace(/^内置离线专家引擎\s*·\s*免密钥响应$/i, '离线基础模式');
  s = s.trim();
  return formatShortModelName(s);
}

export function inferPathKind(filePath) {
  const p = String(filePath || '');
  if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) return 'image';
  if (/\.(mp4|mov|webm|mkv|avi)$/i.test(p)) return 'video';
  return 'file';
}

export function inferArtifactIcon(art) {
  const t = String(art?.type || '').toLowerCase();
  const k = inferPathKind(art?.filePath);
  if (k === 'image' || t.includes('image') || t.includes('img')) return 'image';
  if (k === 'video' || t.includes('video') || t.includes('mp4')) return 'video';
  return 'file-text';
}

export function matchesAtQuery(query, ...fields) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => String(f || '').toLowerCase().includes(q));
}

export function AttachmentKindIcon({ kind, size = 12 }) {
  const name = kind === 'folder'
    ? 'folder'
    : kind === 'image'
      ? 'image'
      : kind === 'video'
        ? 'video'
        : kind === 'url'
          ? 'link'
          : 'file-text';
  return React.createElement(ZwIcon, { name, size });
}

// 按消息对象引用缓存产物映射，确保历史消息 React.memo 不被新建 {} 击穿
const messageArtifactsCache = new WeakMap();

export function buildMessageArtifacts(m, language = 'zh-CN') {
  if (!m || typeof m !== 'object') {
    return { images: [], files: [], byName: {} };
  }
  const cached = messageArtifactsCache.get(m);
  if (cached && cached.language === language) return cached.result;

  const isEn = language === 'en-US';
  const rawImages = Array.isArray(m.mediaArtifact?.images) && m.mediaArtifact.images.length > 0
    ? m.mediaArtifact.images
    : (m.mediaArtifact?.pngPath
      ? [{ path: m.mediaArtifact.pngPath, fileName: m.mediaArtifact.pngPath.split(/[\\/]/).pop(), label: isEn ? 'Rendered visual' : '渲染视觉稿' }]
      : []);
  const images = rawImages.filter((im) => im && im.path && im.purpose !== 'probe');
  const files = Array.isArray(m.mediaArtifact?.files) ? m.mediaArtifact.files : [];
  const byName = {};
  images.forEach((im) => {
    const item = {
      kind: 'image',
      path: im.path,
      fileName: im.fileName || im.path?.split(/[\\/]/).pop(),
      label: im.label || (isEn ? 'Rendered visual' : '渲染视觉稿'),
    };
    if (item.fileName) byName[item.fileName] = item;
  });
  files.forEach((f) => {
    const item = { kind: 'file', filePath: f.filePath, fileName: f.fileName, relPath: f.relPath, label: f.fileName };
    if (f.fileName) byName[f.fileName] = item;
    if (f.relPath) byName[f.relPath] = item;
  });
  const result = { images, files, byName };
  messageArtifactsCache.set(m, { language, result });
  return result;
}

export function extractModelIdString(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw === 'object') {
    return String(raw.modelId || raw.model || raw.id || raw.name || '').trim();
  }
  return String(raw).trim();
}
