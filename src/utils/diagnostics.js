/**
 * 一键脱敏诊断报告生成器（供种子用户提 GitHub Issue 秒级附带环境与错误摘要）。
 * 物理抹除所有 API Key、Bearer Token 与本机用户名绝对路径，杜绝隐私泄露。
 */

export function redactSensitiveText(raw = '') {
  return String(raw || '')
    .replace(/\b(sk-[a-zA-Z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|ghp_[0-9A-Za-z]{20,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',;}\n]+/gi, '$1[REDACTED]')
    .replace(/([A-Za-z]:\\Users\\)[^\\/\s]+/g, '$1<user>')
    .replace(/(\/(?:Users|home)\/)[^/\s]+/g, '$1<user>');
}

export function buildSanitizedDiagnosticsReport({
  appState = null,
  area = 'general',
  errorText = '',
  extra = {},
} = {}) {
  const slots = appState?.slotBindings || {};
  const slotSummary = ['llm', 'image', 'video', 'tts']
    .map((k) => {
      const b = slots[k];
      return `${k}=${b?.providerId ? `${b.providerId}/${b.modelId || b.model || 'unset'}` : 'unconfigured'}`;
    })
    .join(', ');

  const lines = [
    '### ZaoWu 脱敏诊断摘要',
    `- **应用版本**: ${appState?.version || '0.0.8'}`,
    `- **问题区域**: ${area}`,
    `- **运行平台**: ${typeof navigator !== 'undefined' ? navigator.platform : 'unknown'} (${typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'headless'})`,
    `- **FFmpeg 状态**: ${appState?.ffmpeg?.ok ? 'ready' : 'missing'}`,
    `- **模型槽位**: ${slotSummary}`,
  ];
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined || v === null || v === '') continue;
      lines.push(`- **${k}**: ${redactSensitiveText(String(v))}`);
    }
  }
  if (errorText) {
    lines.push('', '```text', redactSensitiveText(String(errorText)).slice(0, 1200), '```');
  }
  return lines.join('\n');
}
