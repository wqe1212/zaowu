'use strict';
const MEDIA_EXT_SOURCE = 'mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|aac|ogg|flac|png|jpg|jpeg|webp|gif|avif';
const MEDIA_EXT_RE = new RegExp(`\\.(?:${MEDIA_EXT_SOURCE})$`, 'i');
const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;

// 只解析媒体引用；真正的目录授权、真实路径和文件校验始终留在主进程。
function normalizeLocalMediaReference(raw) {
  let value = String(raw || '').trim();
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1);
  value = value.replace(/\\([()[\]])/g, '$1');
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'file:' || url.host || url.search || url.hash) return '';
      value = decodeURIComponent(url.pathname);
      if (/%(?:2f|5c|3a|00|25)/i.test(value)) return '';
      if (/^\/[a-z]:\//i.test(value)) value = value.slice(1);
    } catch { return ''; }
  }
  if (/[\x00-\x1f\x7f<>"|?*]/.test(value) || /^[/\\]{2}/.test(value)) return '';
  if (/^[a-z]:[/\\]/i.test(value)) {
    if (value.slice(2).includes(':')) return '';
    value = value.replace(/\\+/g, '/');
  } else if (!value.startsWith('/') || value.includes(':')) return '';
  if (!MEDIA_EXT_RE.test(value)) return '';
  return value;
}

function findLocalMediaSpans(raw) {
  const text = String(raw || '');
  const spans = [];
  const occupied = [];
  const inline = /`([^`\n]+)`|\[([^\]\n]+)\]\(/g;
  let match;
  while ((match = inline.exec(text))) {
    let end = inline.lastIndex;
    let dest = match[1];
    if (!dest) {
      let depth = 1;
      for (; end < text.length && text[end] !== '\n'; end += 1) {
        if (text[end] === '\\' && /[()]/.test(text[end + 1] || '')) { end += 1; continue; }
        if (text[end] === '(') depth += 1;
        if (text[end] === ')' && --depth === 0) break;
      }
      if (depth !== 0) { occupied.push([match.index, text.length]); break; }
      dest = text.slice(inline.lastIndex, end);
      end += 1;
      inline.lastIndex = end;
    }
    occupied.push([match.index, end]);
    const filePath = normalizeLocalMediaReference(dest);
    if (filePath) spans.push({ start: match.index, end, path: filePath, label: match[2] || match[1] });
  }
  const rawPath = new RegExp(`(?:file:\\/\\/\\/|[a-z]:[/\\\\])[^\\r\\n<>"|\x60]*?\\.(?:${MEDIA_EXT_SOURCE})(?=$|[\\s)\\]，。；！？、"'\x60])`, 'gi');
  while ((match = rawPath.exec(text))) {
    if (occupied.some(([start, end]) => match.index >= start && match.index < end)) continue;
    if (match.index > 0 && /[\w/:\\%=]/.test(text[match.index - 1])) continue;
    const filePath = normalizeLocalMediaReference(match[0]);
    if (filePath) spans.push({ start: match.index, end: rawPath.lastIndex, path: filePath, label: match[0] });
  }
  return spans.sort((a, b) => a.start - b.start);
}

module.exports = { MEDIA_EXT_RE, VIDEO_EXT_RE, normalizeLocalMediaReference, findLocalMediaSpans };
