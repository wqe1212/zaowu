/**
 * 一键脱敏诊断报告生成器与 5 秒反馈直通车工具。
 * 物理抹除所有 API Key、Bearer Token 与本机用户名绝对路径，杜绝隐私泄露。
 */

export const FEEDBACK_REPO_URL = 'https://github.com/wqe1212/zaowu';
export const FEEDBACK_ISSUES_NEW_URL = `${FEEDBACK_REPO_URL}/issues/new`;

const AREA_LABELS = {
  general: '主界面',
  director: '创作台对话',
  workflow: '专家工作流',
  'design-studio': '设计工作室',
  canvas: '无限画布',
  settings: '系统设置',
};

export function redactSensitiveText(raw = '') {
  return String(raw || '')
    .replace(/\b(sk-[a-zA-Z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|ghp_[0-9A-Za-z]{20,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED_TOKEN]')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',;}\n]+/gi, '$1[REDACTED]')
    .replace(/([A-Za-z]:\\Users\\)[^\\/\s]+/g, '$1<user>')
    .replace(/(\/(?:Users|home)\/)[^/\s]+/g, '$1<user>');
}

export function resolveAppVersion(appState = null) {
  const raw = String(appState?.appVersion || appState?.version || '0.0.8').trim();
  const clean = raw.replace(/^v/i, '');
  return clean || '0.0.8';
}

export function detectFeedbackPlatform(navOverride = null) {
  const nav = navOverride || (typeof navigator !== 'undefined' ? navigator : null);
  const raw = [
    nav?.userAgentData?.platform || '',
    nav?.platform || '',
    nav?.userAgent || '',
  ].join(' ');
  if (/win/i.test(raw)) return 'Windows';
  if (/mac|darwin/i.test(raw)) return 'macOS';
  if (/linux|x11/i.test(raw)) return 'Linux';
  return 'Unknown';
}

export function buildSanitizedDiagnosticsReport({
  appState = null,
  area = 'general',
  errorText = '',
  extra = {},
} = {}) {
  const version = resolveAppVersion(appState);
  const platform = detectFeedbackPlatform();
  const viewport = typeof window !== 'undefined'
    ? `${window.innerWidth}x${window.innerHeight}`
    : 'headless';
  const slots = appState?.slotBindings || {};
  const slotSummary = ['llm', 'image', 'video', 'tts']
    .map((k) => {
      const b = slots[k];
      return `${k}=${b?.providerId ? `${b.providerId}/${b.modelId || b.model || 'unset'}` : 'unconfigured'}`;
    })
    .join(', ');

  const lines = [
    '### ZaoWu 脱敏诊断摘要',
    `- **应用版本**: ${version}`,
    `- **运行平台**: ${platform} (${viewport})`,
    `- **问题模块**: ${area}`,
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
    lines.push('', '```text', redactSensitiveText(String(errorText)).slice(0, 900), '```');
  }
  return lines.join('\n');
}

export function buildFeedbackIssueUrl({
  appState = null,
  area = 'general',
  errorText = '',
  kind = 'bug',
  title = '',
  extra = {},
} = {}) {
  const version = resolveAppVersion(appState);
  const platform = detectFeedbackPlatform();
  const areaKey = String(area || 'general').trim() || 'general';
  const areaLabel = AREA_LABELS[areaKey] || areaKey;
  const isFeature = kind === 'feature';
  const label = isFeature ? 'enhancement' : 'bug';

  const defaultTitle = isFeature
    ? `[建议][v${version}][${platform}][${areaLabel}] `
    : `[反馈][v${version}][${platform}][${areaLabel}] `;
  const issueTitle = redactSensitiveText(String(title || defaultTitle)).slice(0, 120);

  const diagBody = buildSanitizedDiagnosticsReport({
    appState,
    area: areaKey,
    errorText: errorText ? String(errorText).slice(0, 600) : '',
    extra,
  });

  const sections = isFeature
    ? [
        '### 我想要什么功能或改进',
        '（一句话描述你的场景与期望效果）',
        '',
        '### 补充背景（可选）',
        '',
        diagBody,
      ]
    : [
        '### 遇到了什么问题',
        '（简述你刚点了什么操作，以及发生了什么）',
        '',
        '### 期望结果',
        '',
        diagBody,
      ];

  const params = new URLSearchParams({
    labels: label,
    title: issueTitle,
    body: sections.join('\n'),
  });
  return `${FEEDBACK_ISSUES_NEW_URL}?${params.toString()}`;
}

export async function openFeedbackIssue(options = {}) {
  const url = buildFeedbackIssueUrl(options);
  try {
    if (typeof window !== 'undefined' && typeof window.zaowuAPI?.openExternal === 'function') {
      const ok = await window.zaowuAPI.openExternal(url);
      return { ok: ok !== false, url, via: 'electron' };
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
      return { ok: true, url, via: 'browser' };
    }
    return { ok: false, url, via: 'unavailable' };
  } catch (err) {
    return { ok: false, url, error: String(err?.message || err) };
  }
}

export async function copyDiagnosticsText(text = '') {
  const clean = String(text || '');
  if (!clean) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(clean);
      return true;
    }
  } catch {
    // 剪贴板权限或非安全上下文失败时走 execCommand 回退
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = clean;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(copied);
    }
  } catch {
    return false;
  }
  return false;
}
