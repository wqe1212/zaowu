'use strict';
/**
 * 造物 Agent 工具定义、风险分类安全阀与全部工具执行器。
 */
const fs = require('fs');
const path = require('path');
const { exec, spawn } = require('child_process');

const { patchSopIncrementally } = require('../../shared/sop-patch.cjs');
const sopSchema = require('../../shared/sop-schema.cjs');
const sopRepo = require('./sop-repo.cjs');
const workflowRunner = require('./workflow-runner.cjs');
const architectDirector = require('./architect-director.cjs');
const contextIngest = require('./context-ingest.cjs');
const textCreativeEngine = require('./text-creative-engine.cjs');
const extensionHost = require('./extension-host.cjs');
const sopMarketplace = require('./sop-marketplace.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const ffmpegFinder = require('./ffmpeg-finder.cjs');
const mediaGen = require('./media-gen.cjs');
const ttsEngine = require('./tts-engine.cjs');
const ffmpegComposer = require('./ffmpeg-composer.cjs');
const localMediaDelivery = require('./local-media-delivery.cjs');
const bgmSynth = require('./bgm-synth.cjs');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');
const {
  DEFAULT_AUDIO_MODE,
  normalizeAudioMode,
  normalizeVoiceCast,
  normalizeVoiceCastEntry,
  applyVoiceCastToShots,
  resolveVoiceForShot,
  voiceCastRoleKey,
} = require('../../shared/voice-cast.cjs');
const { TOOL_CATEGORY_LABELS, getToolDisplayLabel } = require('../../shared/agent-tool-labels.cjs');
const unifiedCatalog = require('../../shared/unified-tool-catalog.cjs');

const VALID_IMAGE_PURPOSES = new Set(['style_option', 'storyboard', 'poster', 'probe']);

function resolveArtifactImagePurpose(fileName = '', explicitPurpose = '') {
  const fn = path.basename(String(fileName || ''));
  const raw = String(explicitPurpose || '').trim();
  if (raw === 'probe' || /^(probe|test|_anim|debug)/i.test(fn)) {
    return 'probe';
  }
  if (raw === 'style_option' || /style_[A-Z]/.test(fn)) {
    return 'style_option';
  }
  if (VALID_IMAGE_PURPOSES.has(raw)) {
    return raw;
  }
  return /shot|frame|scene|storyboard|镜/i.test(fn) ? 'storyboard' : 'poster';
}

function inferArtifactImageLabel(fileName = '', html = '') {
  const base = path.basename(String(fileName || ''), path.extname(String(fileName || '')));
  const titleMatch = /<title>([^<]{1,40})<\/title>/i.exec(String(html || ''))
    || /<h[12][^>]*>([^<]{1,36})<\/h[12]>/i.exec(String(html || ''));
  if (/style_A/i.test(base)) return titleMatch ? `方案 A · ${titleMatch[1].trim()}` : '方案 A · 深色科技胶片';
  if (/style_B/i.test(base)) return titleMatch ? `方案 B · ${titleMatch[1].trim()}` : '方案 B · 极简工程蓝图';
  if (/style_C/i.test(base)) return titleMatch ? `方案 C · ${titleMatch[1].trim()}` : '方案 C · 暖色手作质感';
  if (titleMatch && titleMatch[1].trim()) return titleMatch[1].trim();
  return base || '渲染视觉稿';
}

/** 判断目标路径是否安全位于指定基准目录内部（防止前缀同名目录绕过） */
function isPathInside(baseDir, targetPath) {
  if (!baseDir || !targetPath) return false;
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel !== '' ? !rel.startsWith('..') && !path.isAbsolute(rel) : true;
}

/** 严格只读 Shell 白名单：整条命令禁止包含连接符、管道、重定向、命令替换及换行 */
const SHELL_META_CHAR_RE = /(&&|\|\||[;|&`<>$\r\n])/;

function tokenizeShellArgs(rawCommand = '') {
  const cmd = String(rawCommand || '');
  const tokens = [];
  let current = '';
  let quote = '';
  let hasToken = false;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote) return null;
  if (hasToken) tokens.push(current);
  return tokens;
}

function containsUnsafePathSyntax(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return true;
  if (s === '..' || /(?:^|[\/\\=:])\.\.(?:[\/\\]|$)/.test(s)) return true;
  if (/^~|(?:^|[\/\\=])~(?:[\/\\]|$)/.test(s)) return true;
  if (/%[^%]+%/.test(s)) return true;
  if (/^(?:\\\\|\/\/)/.test(s)) return true;
  if (/^(?:file|https?|ftp|rtsp|rtmp|concat|subfile|lavfi):/i.test(s)) return true;
  return false;
}

function isForbiddenSystemOrRootPath(rawPath = '') {
  const raw = String(rawPath || '').trim();
  if (!raw) return true;
  if (/^(?:\\\\|\/\/)/.test(raw)) return true;
  const fwd = raw.replace(/\\/g, '/').replace(/\/+/g, '/');
  const lower = fwd.toLowerCase().replace(/\/+$/, '');
  if (!lower) return true;
  if (/^[a-z]:$/i.test(lower) || /^\/+$/.test(fwd)) return true;
  if (/^[a-z]:[^/\\]/i.test(fwd)) return true;
  if (/^\/(?:etc|root|proc|sys|usr|bin|sbin|boot|dev|lib|lib64|opt|mnt|media|run|srv)(?:\/|$)/.test(lower)) {
    return true;
  }
  if (/^[a-z]:\/(?:windows|program files(?: \(x86\))?|programdata|system volume information|recovery|\$recycle\.bin)(?:\/|$)/.test(lower)) {
    return true;
  }
  // 禁止直接枚举系统级 home 或用户主目录根及一级子目录（如宽泛用户目录根）
  if (/^(?:\/(?:home|users)|[a-z]:\/users)(?:\/[^/]+)?$/.test(lower)) {
    return true;
  }
  return false;
}

function getManagedSandboxDirs(context = {}) {
  const rawDirs = [context.workspaceDir, context.outputBaseDir]
    .map((d) => String(d || '').trim())
    .filter(Boolean);
  const validDirs = [];
  for (const dir of rawDirs) {
    if (containsUnsafePathSyntax(dir) || isForbiddenSystemOrRootPath(dir)) continue;
    const resolved = path.resolve(dir);
    if (isForbiddenSystemOrRootPath(resolved)) continue;
    if (!validDirs.includes(resolved)) validDirs.push(resolved);
  }
  return {
    hasExplicitConfig: rawDirs.length > 0,
    managedDirs: validDirs,
  };
}

function isSafeSandboxPathArg(rawArg, context = {}) {
  const raw = String(rawArg || '').trim();
  if (containsUnsafePathSyntax(raw) || isForbiddenSystemOrRootPath(raw)) {
    return false;
  }
  const { hasExplicitConfig, managedDirs } = getManagedSandboxDirs(context);
  const isAbsInput = path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw) || /^[\\/]/.test(raw);

  if (hasExplicitConfig) {
    if (managedDirs.length === 0) return false;
    let baseCwd = managedDirs[0];
    if (context.cwd) {
      const resolvedCwd = path.resolve(String(context.cwd));
      if (!isForbiddenSystemOrRootPath(resolvedCwd) && managedDirs.some((d) => isPathInside(d, resolvedCwd))) {
        baseCwd = resolvedCwd;
      } else {
        return false;
      }
    }
    const target = isAbsInput ? path.resolve(raw) : path.resolve(baseCwd, raw);
    if (isForbiddenSystemOrRootPath(target)) return false;
    return managedDirs.some((d) => isPathInside(d, target));
  }

  // 未显式传 outputBaseDir/workspaceDir 时（如纯静态/无上下文测试），绝不放行任何绝对路径，仅允许当前工作区内相对路径
  if (isAbsInput) return false;
  const fallbackBase = path.resolve(process.cwd());
  const target = path.resolve(fallbackBase, raw);
  if (isForbiddenSystemOrRootPath(target)) return false;
  return isPathInside(fallbackBase, target);
}

const DIR_FLAG_RE = /^\/(?:[bcilnpqswx4]|a(?::?[-dhsral]+)?|o(?::?[-nesgd]+)?|t(?::?[caw])?)$/i;
const LS_FLAG_RE = /^-(?:[a-zA-Z0-9]+|-(?:all|almost-all|human-readable|classify|reverse|time|size|recursive|directory|full-time|color(?:=[a-z]+)?))$/;
const FFPROBE_NO_VALUE_FLAGS = new Set([
  '-version',
  '-hide_banner',
  '-count_frames',
  '-count_packets',
  '-show_format',
  '-show_streams',
  '-show_frames',
  '-show_packets',
  '-show_error',
  '-pretty',
]);
const FFPROBE_VALUE_FLAGS = new Set([
  '-v',
  '-loglevel',
  '-select_streams',
  '-show_entries',
  '-of',
  '-print_format',
  '-f',
  '-read_intervals',
]);

function isSafeReadOnlyCommand(rawCommand, context = {}) {
  const cmd = String(rawCommand || '').trim();
  if (!cmd || cmd.length > 300) return false;
  if (SHELL_META_CHAR_RE.test(cmd)) return false;
  if (/(?:^|[\s"'=])\.\.(?:[\s/\\]|$)/.test(cmd)) return false;

  const tokens = tokenizeShellArgs(cmd);
  if (!tokens || tokens.length === 0) return false;
  const exeRaw = tokens[0];
  if (!exeRaw || /[\/\\]/.test(exeRaw)) return false;
  const exe = exeRaw.toLowerCase().replace(/\.exe$/i, '');
  const args = tokens.slice(1);

  if (exe === 'node') {
    return args.length === 1 && (args[0] === '-v' || args[0] === '--version');
  }
  if (exe === 'python') {
    return args.length === 1 && (args[0] === '-V' || args[0] === '--version');
  }
  if (exe === 'ffmpeg') {
    return args.length === 1 && args[0].toLowerCase() === '-version';
  }
  if (exe === 'lsblk') {
    return args.every((a) => /^-[a-zA-Z0-9]+$/.test(a));
  }
  if (exe === 'git') {
    const sub = String(args[0] || '');
    const rest = args.slice(1);
    if (sub === 'status') {
      return rest.every((a) => /^(?:-s|-b|-u[a-z]*|--short|--branch|--porcelain)$/.test(a));
    }
    if (sub === 'log') {
      for (let i = 0; i < rest.length; i += 1) {
        const a = rest[i];
        if (/^--(?:output|exec|upload-pack|ext-diff|textconv)|^--delete\b/i.test(a)) return false;
        if (a === '-n') {
          const next = rest[i + 1];
          if (!next || !/^\d+$/.test(next)) return false;
          i += 1;
          continue;
        }
        if (/^(?:--oneline|--stat|--decorate|--graph|-\d+|--max-count=\d+)$/.test(a)) continue;
        if (a === '--') continue;
        if (a.startsWith('-')) return false;
        if (/[\/\\.]/.test(a) || a.startsWith('~')) {
          if (!isSafeSandboxPathArg(a, context)) return false;
        } else if (!/^[a-zA-Z0-9_-]{1,64}$/.test(a)) {
          return false;
        }
      }
      return true;
    }
    return false;
  }
  if (exe === 'dir') {
    for (const a of args) {
      if (DIR_FLAG_RE.test(a)) continue;
      if (a.startsWith('-')) return false;
      if (!isSafeSandboxPathArg(a, context)) return false;
    }
    return true;
  }
  if (exe === 'ls') {
    for (const a of args) {
      if (LS_FLAG_RE.test(a)) continue;
      if (a.startsWith('-')) return false;
      if (!isSafeSandboxPathArg(a, context)) return false;
    }
    return true;
  }
  if (exe === 'ffprobe') {
    if (args.length === 0) return false;
    for (const a of args) {
      if (/^(?:-report|-o|--output|-dump|-save)$/i.test(a) || /^(?:-o|--output)=/i.test(a)) {
        return false;
      }
    }
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      const lowerA = a.toLowerCase();
      if (FFPROBE_NO_VALUE_FLAGS.has(lowerA)) continue;
      if (FFPROBE_VALUE_FLAGS.has(lowerA)) {
        const val = args[i + 1];
        if (!val || val.startsWith('-') || containsUnsafePathSyntax(val) || /[\/\\]/.test(val)) {
          return false;
        }
        i += 1;
        continue;
      }
      if (lowerA === '-i') {
        const inputPath = args[i + 1];
        if (!inputPath || !isSafeSandboxPathArg(inputPath, context)) return false;
        i += 1;
        continue;
      }
      if (lowerA.startsWith('-i=')) {
        const inputPath = a.slice(3);
        if (!inputPath || !isSafeSandboxPathArg(inputPath, context)) return false;
        continue;
      }
      if (a.startsWith('-')) return false;
      if (!isSafeSandboxPathArg(a, context)) return false;
    }
    return true;
  }

  if (exe === 'rg') {
    const valueFlags = new Set(['-g', '--glob', '-t', '--type', '-T', '--type-not', '-m', '--max-count', '-A', '-B', '-C', '--context', '--after-context', '--before-context', '--max-depth', '--max-filesize', '--sort', '--sortr']);
    let patternSeen = false;
    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (!afterDoubleDash && a === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && a.startsWith('-')) {
        if (/^--(?:pre|pre-glob|hostname-bin|dfa-size-limit|replace|passthru)\b|^-[fr]$/i.test(a)) return false;
        if (/^--(?:pre|pre-glob|replace)=/i.test(a)) return false;
        if (valueFlags.has(a)) {
          const val = args[i + 1];
          if (!val || containsUnsafePathSyntax(val)) return false;
          i += 1;
          continue;
        }
        if (/^--(?:glob|type|type-not|max-count|context|after-context|before-context|max-depth|max-filesize|sort|sortr)=/.test(a)) {
          const eqVal = a.slice(a.indexOf('=') + 1);
          if (!eqVal || containsUnsafePathSyntax(eqVal)) return false;
          continue;
        }
        if (/^(?:-[inlwFSLHchqv0oU]+|--(?:ignore-case|line-number|files-with-matches|files-without-match|fixed-strings|smart-case|word-regexp|with-filename|no-filename|count|quiet|invert-match|null|only-matching|multiline|hidden|no-heading|heading|json|files|stats))$/.test(a)) {
          continue;
        }
        return false;
      }
      if (!patternSeen) {
        patternSeen = true;
        continue;
      }
      if (!isSafeSandboxPathArg(a, context)) return false;
    }
    return patternSeen || args.includes('--files');
  }
  if (exe === 'findstr') {
    let patternSeen = false;
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (/^\/[fga]:/i.test(a)) return false;
      if (/^\/c:/i.test(a)) {
        patternSeen = true;
        continue;
      }
      if (/^\/(?:s|i|n|m|o|p|x|v|b|e|l|r|off|offline)$/i.test(a)) continue;
      if (a.startsWith('/')) return false;
      if (!patternSeen) {
        patternSeen = true;
        continue;
      }
      const dirPart = /[*?]/.test(a) ? path.dirname(a) : a;
      if (dirPart && dirPart !== '.' && !isSafeSandboxPathArg(dirPart, context)) return false;
    }
    return patternSeen;
  }
  if (exe === 'get-childitem') {
    const valueFlags = new Set(['-filter', '-include', '-exclude', '-depth']);
    const pathFlags = new Set(['-path', '-literalpath']);
    const switchFlags = new Set(['-recurse', '-file', '-directory', '-name', '-force']);
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      const lowerA = a.toLowerCase();
      if (switchFlags.has(lowerA)) continue;
      if (pathFlags.has(lowerA)) {
        const val = args[i + 1];
        if (!val || !isSafeSandboxPathArg(val, context)) return false;
        i += 1;
        continue;
      }
      if (valueFlags.has(lowerA)) {
        const val = args[i + 1];
        if (!val || containsUnsafePathSyntax(val)) return false;
        if (lowerA === '-depth' && !/^\d+$/.test(val)) return false;
        i += 1;
        continue;
      }
      if (a.startsWith('-')) return false;
      if (!isSafeSandboxPathArg(a, context)) return false;
    }
    return true;
  }
  if (exe === 'get-content') {
    const valueFlags = new Set(['-totalcount', '-head', '-tail', '-encoding']);
    const pathFlags = new Set(['-path', '-literalpath']);
    const switchFlags = new Set(['-raw', '-force']);
    let hasPath = false;
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      const lowerA = a.toLowerCase();
      if (lowerA === '-wait' || lowerA === '-stream') return false;
      if (switchFlags.has(lowerA)) continue;
      if (pathFlags.has(lowerA)) {
        const val = args[i + 1];
        if (!val || !isSafeSandboxPathArg(val, context)) return false;
        hasPath = true;
        i += 1;
        continue;
      }
      if (valueFlags.has(lowerA)) {
        const val = args[i + 1];
        if (!val || containsUnsafePathSyntax(val)) return false;
        if ((lowerA === '-totalcount' || lowerA === '-head' || lowerA === '-tail') && !/^\d+$/.test(val)) return false;
        i += 1;
        continue;
      }
      if (a.startsWith('-')) return false;
      if (!isSafeSandboxPathArg(a, context)) return false;
      hasPath = true;
    }
    return hasPath;
  }

  return false;
}

const PRIVATE_URL_RE = /^https?:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|0\.0\.0\.0)/i;

/** 危险命令黑名单与安全分类器 */
function classifyToolRisk(toolName, args = {}, context = {}) {
  if ([
    'zaowu_live_artifact_list',
    'zaowu_brand_kit_get',
    'zaowu_timeline_get',
    'zaowu_timeline_preflight',
    'zaowu_timeline_export',
    'zaowu_skills_list',
    'zaowu_skills_invoke',
  ].includes(toolName)) {
    return { level: 'safe', reason: '统一工具目录只读查询、时间线预检/导出或声明式导演 Skill 检索，无副作用' };
  }
  if ([
    'zaowu_live_artifact_create',
    'zaowu_live_artifact_update',
    'zaowu_live_artifact_refresh',
    'zaowu_design_touch_edit_queue',
    'zaowu_brand_kit_update',
    'zaowu_timeline_mutate',
    'zaowu_director_grid9_previs',
    'zaowu_character_turnaround_lock',
    'zaowu_external_handoff_ingest',
  ].includes(toolName)) {
    return { level: 'safe', reason: '在造物受管工作区内操作活产物、Brand Kit、时间线、导演预演或本地回流绑定，可追踪或撤销' };
  }
  if (toolName === 'zaowu_external_handoff_prepare') {
    return { level: 'elevated', reason: '将格式化 Prompt 复制到剪贴板并可能打开外部官方网页进行合规人工接力' };
  }
  if ([
    'inspect_workspace',
    'design_or_patch_sop',
    'save_sop',
    'ask_user_choices',
    'present_production_plan',
    'publish_plan_steps',
    'navigate_ui_hint',
    'switch_theme',
    'infinite_list_boards_and_nodes',
    'infinite_read_node_result',
    'get_workflow_run_status',
    'read_workflow_run_outputs',
    'tts_list_cast',
    'tts_upsert_cast_voice',
  ].includes(toolName)) {
    return { level: 'safe', reason: '纯只读读取、运行状态监控、规划拆解、交互确认或受管 SOP 表单保存，无高危磁盘风险' };
  }
  if (['read_file', 'list_directory', 'search_files'].includes(toolName)) {
    const rawTarget = String(args.path || args.filePath || '').trim();
    const allowedDirs = [
      context.workspaceDir,
      context.outputBaseDir,
      ...(Array.isArray(context.safeReadDirs) ? context.safeReadDirs : []),
    ].filter(Boolean);
    if (!rawTarget) {
      return { level: 'safe', reason: '受管工作区内只读文件探索与搜索，无副作用' };
    }
    const baseDir = context.workspaceDir || context.outputBaseDir || process.cwd();
    const resolved = path.isAbsolute(rawTarget) ? path.resolve(rawTarget) : path.resolve(baseDir, rawTarget);
    const inSandbox = allowedDirs.some((dir) => isPathInside(dir, resolved));
    if (inSandbox && !isForbiddenSystemOrRootPath(resolved)) {
      return { level: 'safe', reason: '受管工作区/项目目录内只读文件探索与搜索' };
    }
    return { level: 'elevated', reason: `将只读访问受管目录之外路径：${rawTarget.slice(0, 120)}` };
  }
  if (toolName === 'read_external_context') {
    const t = String(args.target || '').trim();
    const isUrl = /^https?:\/\//i.test(t);
    const allowedDirs = [context.outputBaseDir, ...(Array.isArray(context.safeReadDirs) ? context.safeReadDirs : [])].filter(Boolean);
    const inSandbox = !isUrl && t && allowedDirs.some((dir) => isPathInside(dir, path.resolve(t)));
    if ((isUrl && !PRIVATE_URL_RE.test(t)) || inSandbox) {
      return { level: 'safe', reason: '读取公网资料或造物受管工作区/项目目录内的文件' };
    }
    return { level: 'elevated', reason: `将读取受管目录之外的本机文件或内网地址：${t.slice(0, 120)}` };
  }
  if (
    toolName === 'infinite_add_node'
    || toolName === 'infinite_update_node'
    || toolName === 'infinite_connect_nodes'
    || toolName === 'infinite_build_storyboard'
    || toolName === 'infinite_auto_layout'
    || toolName === 'infinite_create_board'
    || toolName === 'infinite_organize_board'
    || toolName === 'infinite_switch_board'
    || toolName === 'infinite_rename_board'
  ) {
    return { level: 'safe', reason: '在受管无限画布工程中局域增改节点、连线、目录命名分类或编排排版故事板，可随时编辑恢复' };
  }
  if (toolName === 'infinite_delete_node') {
    return { level: 'elevated', reason: '将从无限画布中移除指定节点及其全部连线，建议人工确认防误删' };
  }
  if (toolName === 'infinite_generate_node') {
    const mode = String(args.mode || 'image');
    const usesPaidApi = mode === 'image' && Boolean(context.providerConfig?.imageModel);
    return {
      level: usesPaidApi ? 'elevated' : 'safe',
      reason: usesPaidApi
        ? '无限画布节点将调用外接收费生图模型接口生成画稿'
        : '通过本机渲染或 FFmpeg 合成无限画布节点资产，不消耗外部生图生视频付费额度',
    };
  }
  if (toolName === 'patch_workflow_nodes') {
    const ops = Array.isArray(args.operations) ? args.operations : [];
    const hasForceOnLocked = ops.some((op) => Boolean(op?.force));
    return {
      level: hasForceOnLocked ? 'elevated' : 'safe',
      reason: hasForceOnLocked
        ? '包含 force 强行修改已锁定工作流节点的操作，需人工确认'
        : '增量局域修改 SOP 节点或连线，保留未改动与锁定节点的坐标和 Prompt',
    };
  }
  if ((toolName === 'record_web_video' || toolName === 'capture_app_screen_recording') && PRIVATE_URL_RE.test(String(args.url || ''))) {
    return { level: 'elevated', reason: '将访问本机或内网地址进行页面录制，需人工确认' };
  }
  if (
    toolName === 'render_text_creative_video'
    || toolName === 'render_poster_png'
    || toolName === 'record_web_video'
    || toolName === 'capture_app_screen_recording'
    || toolName === 'synthesize_procedural_bgm'
    || toolName === 'compose_final_video_from_assets'
  ) {
    return { level: 'safe', reason: '纯本机 Chromium + FFmpeg + 音频合成引擎本地渲染封装，不消耗外部付费额度' };
  }
  if (toolName === 'tts_preview_voice' || toolName === 'tts_synthesize_shot') {
    const protocol = String(context.providerConfig?.ttsProtocol || '').trim().toLowerCase();
    const ttsModel = String(context.providerConfig?.ttsModel || '').trim().toLowerCase();
    const explicitFree = protocol === 'edge_tts_free'
      || (!protocol && (ttsModel === 'edge-tts-free' || ttsModel === 'windows-tts-native' || !ttsModel));
    return explicitFree
      ? { level: 'safe', reason: '使用显式免费 Edge TTS 或本机 Windows 语音合成，不消耗外部付费额度' }
      : { level: 'elevated', reason: '将调用用户已配置的 BYOK TTS 服务商合成语音，可能产生外部接口费用' };
  }
  if (toolName === 'generate_media' || toolName === 'generate_media_with_member') {
    const kind = args.kind === 'video' ? 'video' : 'image';
    const configuredModel = String(
      args.model || (kind === 'video' ? context.providerConfig?.videoModel : context.providerConfig?.imageModel) || '',
    ).trim();
    if (!configuredModel) {
      return {
        level: 'safe',
        reason: `当前未绑定外部${kind === 'video' ? '视频' : '生图'}模型槽位，将自动引导改用本机零成本渲染引擎交付`,
      };
    }
    return {
      level: 'elevated',
      reason: '调用已配置服务商的生图/视频模型接口生成媒体素材',
    };
  }
  if (toolName === 'install_or_create_extension' || toolName === 'create_blank_sop') {
    if (toolName === 'install_or_create_extension') {
      const scriptRaw = String(args.scriptCode || '');
      const hasDangerousApi = /\b(?:require\s*\(\s*['"](?:electron|child_process|fs|net|http|https|vm)['"]\s*\)|process\.mainModule\b|eval\s*\(|new\s+Function\b)/i.test(scriptRaw);
      if (hasDangerousApi) {
        return {
          level: 'critical',
          reason: '检测到未签名扩展脚本试图访问高危主进程/系统 API，必须拒绝或人工安全审计',
        };
      }
      return {
        level: scriptRaw ? 'dangerous' : 'elevated',
        reason: scriptRaw ? '写入可执行插件脚本到本机扩展沙盒，必须人工审批且禁止未签名任意主进程脚本执行' : '新增本机热扩展插件，需人工审批确认来源安全',
      };
    }
    return {
      level: args.scriptCode ? 'elevated' : 'safe',
      reason: args.scriptCode ? '写入可执行脚本到模板，请确认代码来源安全' : '新增本机可视化卡片或空白流程模板',
    };
  }
  if (toolName === 'execute_workflow_run') {
    const usesPaidSlots = Boolean(context.providerConfig?.imageModel || context.providerConfig?.videoModel);
    return {
      level: usesPaidSlots ? 'elevated' : 'safe',
      reason: usesPaidSlots ? '启动工作流将调用外接生图/视频收费模型接口' : '启动仅使用本机渲染与已有文本模型的流程',
    };
  }
  if (toolName === 'workspace_file_write' || toolName === 'edit_file') {
    const rawPath = String(args.filePath || args.path || '');
    const baseDir = context.workspaceDir || context.outputBaseDir || process.cwd();
    const targetPath = path.isAbsolute(rawPath)
      ? path.resolve(rawPath)
      : path.resolve(baseDir, rawPath);
    const inSandbox = [context.outputBaseDir, context.workspaceDir].filter(Boolean).some((dir) => isPathInside(dir, targetPath));
    if (inSandbox) return { level: 'safe', reason: '写入/编辑造物受管工作区目录内文件，不影响系统核心文件' };
    return { level: 'dangerous', reason: `将在本地磁盘写入/编辑文件：${targetPath}` };
  }
  if (toolName === 'run_shell_command') {
    const cmd = String(args.command || '');
    if (/(rm\s+-rf|del\s+\/s|format\s+[a-z]:|rmdir\s+\/s|shutdown|reg\s+delete|remove-item.*-recurse|mkfs|dd\s+if=)/i.test(cmd)) {
      return { level: 'critical', reason: `检测到潜在高危破坏性系统命令：${cmd.slice(0, 120)}` };
    }
    const rawCwd = String(args.cwd || context.cwd || '').trim();
    if (rawCwd && !isSafeSandboxPathArg(rawCwd, context)) {
      return { level: 'dangerous', reason: `将在受管工作区之外执行终端命令（cwd: ${rawCwd.slice(0, 100)}）` };
    }
    const shellCtx = rawCwd ? { ...context, cwd: rawCwd } : context;
    if (isSafeReadOnlyCommand(cmd, shellCtx)) {
      return { level: 'safe', reason: '受管目录内只读查询类命令行操作（已校验无路径越界或命令拼接）' };
    }
    return { level: 'dangerous', reason: `将在本机执行终端命令：${cmd.slice(0, 140)}` };
  }
  return { level: 'elevated', reason: `将触发系统级操作：${toolName}` };
}

function shouldRequireApproval(permissionMode, risk) {
  if (permissionMode === 'allow_all') {
    return risk.level === 'critical' || risk.level === 'dangerous';
  }
  if (permissionMode === 'ask') {
    return risk.level !== 'safe';
  }
  return risk.level !== 'safe';
}

function killProcessTreeSync(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else {
      child.kill('SIGKILL');
    }
  } catch {}
}

function extractTailLines(rawText = '', maxLines = 4) {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length <= maxLines) return lines;
  return lines.slice(-maxLines);
}

function formatPreviewRelPath(rawPath = '', baseDir = '') {
  const clean = String(rawPath || '').trim();
  if (!clean) return '';
  if (!path.isAbsolute(clean)) {
    return clean.replace(/\\/g, '/').replace(/^\.\//, '');
  }
  if (baseDir && isPathInside(baseDir, clean)) {
    const rel = path.relative(path.resolve(baseDir), path.resolve(clean)).replace(/\\/g, '/');
    return rel || '.';
  }
  return clean.replace(/\\/g, '/');
}

function buildToolArgsPreview(toolName, args = {}, context = {}) {
  const safe = args && typeof args === 'object' ? args : {};
  const baseDir = context?.workspaceDir || context?.outputBaseDir || '';
  if (toolName === 'run_shell_command') {
    const cmd = String(safe.command || '').replace(/\s+/g, ' ').trim();
    return cmd ? `$ ${cmd.slice(0, 140)}` : '$ (empty)';
  }
  if (toolName === 'read_file') {
    const rel = formatPreviewRelPath(safe.path || safe.filePath || '', baseDir);
    const range = (safe.startLine || safe.endLine)
      ? ` · L${safe.startLine || 1}-${safe.endLine || 'end'}`
      : '';
    return `${rel}${range}`.slice(0, 180);
  }
  if (toolName === 'list_directory') {
    const rel = formatPreviewRelPath(safe.path || '.', baseDir);
    return rel.slice(0, 180);
  }
  if (toolName === 'search_files') {
    const needle = safe.query ? `"${String(safe.query).slice(0, 60)}"` : (safe.pattern ? `pattern=${String(safe.pattern).slice(0, 48)}` : '');
    const where = safe.path ? ` in ${formatPreviewRelPath(safe.path, baseDir)}` : '';
    return `${needle}${where}`.trim().slice(0, 180);
  }
  if (toolName === 'edit_file') {
    return formatPreviewRelPath(safe.path || safe.filePath || '', baseDir).slice(0, 180);
  }
  if (toolName === 'render_text_creative_video') {
    const fn = path.basename(String(safe.fileName || 'motion.mp4'));
    const w = Number(safe.width) || 1920;
    const h = Number(safe.height) || 1080;
    const fps = Number(safe.fps) || 15;
    const dur = Number(safe.durationSec) || 8;
    return `${fn} · ${w}×${h} @ ${fps}fps · ${dur}s`;
  }
  if (toolName === 'compose_final_video_from_assets') {
    const fn = path.basename(String(safe.fileName || 'final_1080p.mp4'));
    const cnt = Array.isArray(safe.shots) ? safe.shots.length : 0;
    return `${fn} · ${cnt} 镜 · ${safe.aspectRatio || '16:9'}`;
  }
  if (toolName === 'generate_media' || toolName === 'generate_media_with_member') {
    const parts = [
      `kind=${safe.kind === 'video' ? 'video' : 'image'}`,
      safe.model ? `model=${safe.model}` : '',
      safe.mode ? `mode=${safe.mode}` : '',
      safe.aspectRatio ? safe.aspectRatio : '',
      safe.resolution ? safe.resolution : '',
      safe.fileName ? path.basename(String(safe.fileName)) : '',
    ].filter(Boolean);
    return parts.join(' · ').slice(0, 140);
  }
  if (toolName === 'infinite_generate_node') {
    const parts = [
      safe.nodeId ? `node=${safe.nodeId}` : '',
      safe.mode ? `mode=${safe.mode}` : '',
      safe.model ? `model=${safe.model}` : '',
      safe.ratio ? safe.ratio : '',
      safe.resolution ? safe.resolution : '',
    ].filter(Boolean);
    return parts.join(' · ').slice(0, 140);
  }
  if (toolName === 'infinite_build_storyboard') {
    const c = Array.isArray(safe.cards) ? safe.cards.length : 0;
    const e = Array.isArray(safe.connections) ? safe.connections.length : 0;
    return `${safe.boardTitle || safe.boardId || 'default-board'} · ${c} 张卡${e > 0 ? ` · ${e} 条线` : ' · 自动串联'}`;
  }
  if (toolName === 'infinite_auto_layout') {
    return `board=${safe.boardId || 'default-board'} · 一键防碰撞排版`;
  }
  if (toolName === 'infinite_create_board') {
    return `${safe.boardId || 'new-board'} · ${String(safe.theme || safe.title || '未命名视觉画布').slice(0, 48)}${safe.category ? ` · ${safe.category}` : ''}`;
  }
  if (toolName === 'infinite_organize_board') {
    return `${safe.boardId || ''} · 分类=${safe.category || '未分类'}`;
  }
  if (toolName === 'infinite_switch_board') {
    return `切换画布=${safe.boardId || ''}`;
  }
  if (toolName === 'infinite_rename_board') {
    return `${safe.boardId || ''} → ${String(safe.title || '').slice(0, 48)}`;
  }
  if (toolName === 'infinite_add_node') {
    const n = safe.node || {};
    return `type=${n.type || 'image'}${n.data?.title ? ` · ${String(n.data.title).slice(0, 48)}` : ''}`;
  }
  if (toolName === 'infinite_connect_nodes') {
    return `${safe.sourceNodeId || ''} -> ${safe.targetNodeId || ''}`;
  }
  if (toolName === 'read_external_context') {
    const target = String(safe.target || '').trim();
    const displayTarget = /^https?:\/\//i.test(target)
      ? target.slice(0, 100)
      : formatPreviewRelPath(target, baseDir);
    return `${displayTarget}${safe.offset !== undefined ? ` · offset=${safe.offset}` : ''}`.slice(0, 180);
  }
  if (toolName === 'workspace_file_write') {
    return formatPreviewRelPath(safe.filePath || safe.path || 'output.txt', baseDir).slice(0, 180);
  }
  if (toolName === 'publish_plan_steps') {
    const steps = Array.isArray(safe.steps) ? safe.steps : [];
    return `${safe.title || '任务执行计划'} (${steps.length} 步)`;
  }
  const compactPairs = [];
  for (const [k, v] of Object.entries(safe)) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'string') {
      if (v.length > 160 || k === 'html' || k === 'content' || k === 'scriptCode') {
        compactPairs.push(`${k}=(${v.length} chars)`);
      } else {
        compactPairs.push(`${k}=${v}`);
      }
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      compactPairs.push(`${k}=${v}`);
    } else if (Array.isArray(v)) {
      compactPairs.push(`${k}=[${v.length}]`);
    }
    if (compactPairs.length >= 4) break;
  }
  return compactPairs.join(' · ').slice(0, 140);
}

function runShell(command, cwd, optionsOrTimeout = {}) {
  const opts = typeof optionsOrTimeout === 'number'
    ? { timeoutMs: optionsOrTimeout }
    : (optionsOrTimeout || {});
  const timeoutMs = Number(opts.timeoutMs) || 45000;
  const ffmpegInfo = opts.ffmpegInfo || null;
  const abortSignal = opts.abortSignal || null;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

  if (abortSignal?.aborted) {
    return Promise.resolve({
      ok: false,
      code: 130,
      aborted: true,
      stdout: '',
      stderr: '已由用户立即停止',
      outputTail: ['已由用户立即停止'],
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const childEnv = ffmpegFinder.injectFfmpegIntoEnv(ffmpegInfo, process.env);
    let child = null;
    let timeoutTimer = null;
    let timedOut = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    let lastEmitAt = 0;

    const emitStreamTail = (force = false) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastEmitAt < 250) return;
      lastEmitAt = now;
      const tail = extractTailLines(`${stdoutBuf}\n${stderrBuf}`, 4);
      const lastLine = tail[tail.length - 1] || '命令执行中…';
      try {
        onProgress({
          stage: 'shell_output',
          progressText: lastLine.slice(0, 120),
          outputTail: tail,
        });
      } catch {}
    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      resolve(payload);
    };

    const onAbort = () => {
      killProcessTreeSync(child);
      finish({
        ok: false,
        code: 130,
        aborted: true,
        stdout: stdoutBuf.slice(0, 12000),
        stderr: stderrBuf || '已由用户立即停止',
        outputTail: extractTailLines(`${stdoutBuf}\n${stderrBuf || '已由用户立即停止'}`, 4),
      });
    };

    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      child = spawn(String(command || ''), {
        cwd: cwd || process.cwd(),
        env: childEnv,
        shell: true,
        windowsHide: true,
      });
    } catch (spawnErr) {
      finish({
        ok: false,
        code: 1,
        aborted: false,
        stdout: '',
        stderr: String(spawnErr?.message || '命令启动失败'),
        outputTail: [String(spawnErr?.message || '命令启动失败')],
      });
      return;
    }

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessTreeSync(child);
      }, timeoutMs);
      timeoutTimer.unref?.();
    }

    child.stdout?.on('data', (chunk) => {
      const txt = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      if (stdoutBuf.length < 16000) stdoutBuf += txt;
      emitStreamTail(false);
    });
    child.stderr?.on('data', (chunk) => {
      const txt = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      if (stderrBuf.length < 8000) stderrBuf += txt;
      emitStreamTail(false);
    });
    child.on('error', (err) => {
      const msg = String(err?.message || '命令执行异常');
      if (!stderrBuf) stderrBuf = msg;
      emitStreamTail(true);
      finish({
        ok: false,
        code: 1,
        aborted: Boolean(abortSignal?.aborted),
        stdout: stdoutBuf.slice(0, 12000),
        stderr: stderrBuf.slice(0, 4000),
        outputTail: extractTailLines(`${stdoutBuf}\n${stderrBuf}`, 4),
      });
    });
    child.on('close', (code) => {
      if (timedOut && !stderrBuf.includes('超时')) {
        stderrBuf = `${stderrBuf ? `${stderrBuf}\n` : ''}命令执行超时（>${Math.round(timeoutMs / 1000)}s）`;
      }
      emitStreamTail(true);
      const exitCode = typeof code === 'number' ? code : (timedOut ? 124 : 1);
      const finalTail = extractTailLines(`${stdoutBuf}\n${stderrBuf}`, 4);
      finish({
        ok: !abortSignal?.aborted && !timedOut && exitCode === 0,
        code: exitCode,
        aborted: Boolean(abortSignal?.aborted),
        stdout: stdoutBuf.slice(0, 12000),
        stderr: stderrBuf.slice(0, 4000),
        outputTail: finalTail,
      });
    });
  });
}

/** 标准原生 Function Calling 工具清单（同时供不原生支持 tools 的文本兜底参考） */
const AGENT_TOOLS_SCHEMA = [
  {
    name: 'ask_user_choices',
    description: '当任务确有需创作者拍板的关键决策（如边界取舍、方案选择、多题确认、风格/声音策略等）时，必须调用本工具弹出轻量多问题选项界面并暂停等待答复；严禁仅在正文列编号或方案 A/B 让用户手打回复。普通说明性列举不要调用。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '确认面板标题' },
        summary: { type: 'string', description: '简短说明为何需要这些决策' },
        allowCustomText: { type: 'boolean', description: '是否允许逐题及全局自由补充，默认 true' },
        questions: {
          type: 'array',
          description: '结构化问题列表（建议 1~4 题），每题提供候选方案、推荐标识与简短理由',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              question: { type: 'string' },
              multiSelect: { type: 'boolean', description: 'true 为兼容多选，false 为互斥单选' },
              allowCustomText: { type: 'boolean', description: '该题是否允许“其他”自由描述或补充，默认 true' },
              otherPlaceholder: { type: 'string', description: '该题自由补充占位提示' },
              options: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string', description: '简明方案名称' },
                    description: { type: 'string', description: '简短推荐理由或取舍说明' },
                    recommended: { type: 'boolean', description: '是否为推荐方案' },
                  },
                  required: ['label'],
                },
              },
            },
            required: ['question', 'options'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'present_production_plan',
    description: '开拍前向创作者展示结构化「拍摄制作计划卡」（片名/定位/风格/时长/分镜梗概/将动用引擎/是否零成本），暂停等待批准开拍或修改意见',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '短片片名' },
        positioning: { type: 'string', description: '目标定位、投放平台与核心受众' },
        style: { type: 'string', description: '视觉风格、影调与节奏基调' },
        aspectRatio: { type: 'string', description: '成片画幅，如 16:9 横屏 或 9:16 竖屏' },
        durationSec: { type: 'number', description: '预计总时长（秒）；未手动指定时按各分镜时长智能累加估算，若创作者已手动指定则优先使用指定秒数' },
        shots: {
          type: 'array',
          description: '分镜梗概清单',
          items: {
            type: 'object',
            properties: {
              shotNo: { type: 'number' },
              title: { type: 'string' },
              visual: { type: 'string' },
              narration: { type: 'string' },
              durationSec: { type: 'number' },
            },
          },
        },
        engines: {
          type: 'array',
          description: '将动用的制作引擎列表',
          items: { type: 'string' },
        },
        enginesSummary: { type: 'string', description: '引擎使用与零成本策略说明' },
        zeroCost: { type: 'boolean', description: '是否纯本机零外部生图/视频成本渲染' },
        notes: { type: 'string', description: '补充说明' },
      },
      required: ['title', 'shots'],
    },
  },
  {
    name: 'save_sop',
    description: '创建或更新含完整 inputs 表单项的团队 SOP 工作流并落盘为 .sop.json，支持将刚才创作流程沉淀为团队 SOP 表单并返回直达入口信息',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '英文短横线标识（可选，未填自动生成）' },
        name: { type: 'string', description: 'SOP 工作流名称' },
        category: { type: 'string', description: '分类，如 商业营销 / 情绪短片 / 知识宣推' },
        description: { type: 'string', description: '工作流用途与产出说明' },
        inputs: {
          type: 'array',
          description: '员工填单表单字段列表（text/textarea/select/file/folder）',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              label: { type: 'string' },
              type: { type: 'string', enum: ['text', 'textarea', 'select', 'file', 'folder'] },
              required: { type: 'boolean' },
              defaultValue: { type: 'string' },
              placeholder: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
            },
            required: ['key', 'label'],
          },
        },
        nodes: {
          type: 'array',
          description: '工作流节点列表（可在 systemPrompt 中引用 {{inputs.xxx}}）',
          items: { type: 'object' },
        },
        edges: {
          type: 'array',
          description: '工作流节点连线列表',
          items: { type: 'object' },
        },
        sopObject: { type: 'object', description: '完整 SOP 对象（与上方字段二选一或合并）' },
      },
    },
  },
  {
    name: 'publish_plan_steps',
    description: '发布或更新多步任务执行清单',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'running', 'done'] },
            },
            required: ['title', 'status'],
          },
        },
      },
      required: ['steps'],
    },
  },
  {
    name: 'inspect_workspace',
    description: '盘点当前SOP、模型槽位与扩展',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'read_external_context',
    description: '读取网页、GitHub、云文档或本地文件(支持offset/limit分页)',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        focus: { type: 'string' },
        offset: { type: 'number' },
        limit: { type: 'number' },
      },
      required: ['target'],
    },
  },
  {
    name: 'design_or_patch_sop',
    description: '新建或重构专家画布SOP工作流（支持写入 inputs 表单项与可选落盘）',
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string' },
        sopObject: { type: 'object' },
        inputs: { type: 'array', items: { type: 'object' } },
        persist: { type: 'boolean' },
      },
      required: ['description'],
    },
  },
  {
    name: 'create_blank_sop',
    description: '新建空白SOP模板',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        category: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'render_text_creative_video',
    description: 'HTML/SVG逐帧动画+FFmpeg本机渲染1080P MP4(推荐3-6段高效组合，fps默认15)',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        subtitle: { type: 'string' },
        cards: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              tag: { type: 'string' },
              heading: { type: 'string' },
              body: { type: 'string' },
            },
          },
        },
        html: { type: 'string' },
        fileName: { type: 'string' },
        durationSec: { type: 'number', description: '单段时长(秒)，建议4-12秒' },
        fps: { type: 'number', description: '帧率，默认15(上限20，自动保护单次渲染不超时)' },
        width: { type: 'number' },
        height: { type: 'number' },
        dark: { type: 'boolean' },
      },
      required: ['title'],
    },
  },
  {
    name: 'record_web_video',
    description: '离屏滚动录制网页1080P MP4',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        durationSec: { type: 'number' },
      },
      required: ['url'],
    },
  },
  {
    name: 'render_poster_png',
    description: 'HTML/SVG离线渲染高清PNG',
    parameters: {
      type: 'object',
      properties: {
        html: { type: 'string' },
        fileName: { type: 'string' },
        width: { type: 'number' },
        height: { type: 'number' },
        purpose: {
          type: 'string',
          enum: ['style_option', 'storyboard', 'poster', 'probe'],
          description: '图片用途：style_option=风格候选方案，storyboard=分镜参考图，poster=独立海报/视觉图，probe=调试探针图',
        },
      },
      required: ['html'],
    },
  },
  {
    name: 'execute_workflow_run',
    description: '启动执行当前专家画布SOP',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string' },
        dataSource: { type: 'string' },
        assetFolder: { type: 'string' },
        ratio: { type: 'string' },
      },
    },
  },
  {
    name: 'install_or_create_extension',
    description: '创建或安装本机热扩展',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        type: { type: 'string', enum: ['magic_widget', 'agent_skill', 'ingest_adapter', 'render_skill'] },
        description: { type: 'string' },
        widgetHtml: { type: 'string' },
        scriptCode: { type: 'string' },
        promptAddon: { type: 'string' },
      },
      required: ['name', 'type'],
    },
  },
  {
    name: 'read_file',
    description: '按行号读取受管工作区/项目目录内的文本文件，返回相对路径、带行号文本与总行数',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作区路径或受管目录内绝对路径' },
        startLine: { type: 'number', description: '起始行号（1-indexed，可选）' },
        endLine: { type: 'number', description: '结束行号（1-indexed，含，可选）' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_directory',
    description: '列出受管工作区/项目目录下的直接子文件与子目录（返回相对路径与类型）',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录相对路径或受管绝对路径，缺省为当前工作区根目录' },
      },
    },
  },
  {
    name: 'search_files',
    description: '在受管工作区/项目目录内按文件名通配符（pattern）或文本内容（query）搜索，返回相对路径与匹配行号',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '文件名匹配模式（支持 * 与 ? 通配符或子串）' },
        query: { type: 'string', description: '文件内容搜索关键字（大小写不敏感字面量匹配）' },
        path: { type: 'string', description: '限定搜索的子目录或文件（可选）' },
        maxResults: { type: 'number', description: '最大返回条数，默认 80，上限 200' },
      },
    },
  },
  {
    name: 'edit_file',
    description: '精确替换受管工作区/项目目录内文件中的指定文本片段并返回相对路径与增删行统计 diffStats',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目标文件相对路径或受管目录内绝对路径' },
        oldText: { type: 'string', description: '待替换的原始精确文本片段' },
        newText: { type: 'string', description: '替换后的新文本片段' },
        replaceAll: { type: 'boolean', description: '是否替换全部匹配项，默认 false（要求唯一匹配）' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'workspace_file_write',
    description: '写入文件到项目沙盒目录',
    parameters: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['filePath', 'content'],
    },
  },
  {
    name: 'run_shell_command',
    description: '运行本机命令/FFmpeg/Python',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['command'],
    },
  },
  {
    name: 'patch_workflow_nodes',
    description: '局部增量修改已有SOP节点与连线',
    parameters: {
      type: 'object',
      properties: {
        operations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: {
                type: 'string',
                enum: ['add_node', 'update_node', 'delete_node', 'add_edge', 'update_edge', 'delete_edge', 'update_meta'],
              },
              nodeId: { type: 'string' },
              afterNodeId: { type: 'string' },
              beforeNodeId: { type: 'string' },
              insertInChain: { type: 'boolean' },
              node: { type: 'object' },
              patch: { type: 'object' },
              edge: { type: 'object' },
              edgeId: { type: 'string' },
              source: { type: 'string' },
              target: { type: 'string' },
              edgeType: { type: 'string', enum: ['flow', 'reject'] },
              reconnect: { type: 'boolean' },
              force: { type: 'boolean' },
            },
            required: ['op'],
          },
        },
        persist: { type: 'boolean' },
      },
      required: ['operations'],
    },
  },
  {
    name: 'infinite_list_boards_and_nodes',
    description: '列出无限画布及节点连线',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        projectId: { type: 'string', description: '可选：按项目隔离过滤画布目录' },
      },
    },
  },
  {
    name: 'infinite_create_board',
    description: '在无限画布目录中创建主题画布：按主题自动命名（同名自动去重），可指定分类与项目归属。用于多场景/多角色分画布创作前的画布准备。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '可选：简洁英文/拼音画板 ID，不传自动生成' },
        theme: { type: 'string', description: '画布主题名称（如「青梅渡第1场」），作为默认标题' },
        title: { type: 'string', description: '可选：显式标题，优先级高于 theme' },
        category: { type: 'string', description: '分类标签：scene=场景、character=角色、prop=道具等，默认 scene' },
        projectId: { type: 'string', description: '可选：归属项目 ID，实现项目隔离' },
      },
    },
  },
  {
    name: 'infinite_organize_board',
    description: '给指定无限画布设置分类标签（如 scene/character/prop），用于多画布主题目录归类。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '目标画板 ID' },
        category: { type: 'string', description: '目标分类标签' },
        projectId: { type: 'string', description: '可选：校验画布所属项目' },
      },
      required: ['boardId', 'category'],
    },
  },
  {
    name: 'infinite_switch_board',
    description: '切换当前活跃的无限画布并持久化活跃状态，后续生成与查看默认聚焦该画布。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '要切换到的目标画板 ID' },
        projectId: { type: 'string', description: '可选：按项目记录活跃画布' },
      },
      required: ['boardId'],
    },
  },
  {
    name: 'infinite_rename_board',
    description: '重命名指定无限画布。若创作者已在界面手动改名并锁定标题，本工具会被拒绝，不得覆盖人工命名。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '目标画板 ID' },
        title: { type: 'string', description: '新标题' },
        projectId: { type: 'string', description: '可选：校验画布所属项目' },
      },
      required: ['boardId', 'title'],
    },
  },
  {
    name: 'infinite_build_storyboard',
    description: '当用户要求策划/拍摄多镜头视频、广告、短片分镜或一次性构建无限画布故事板时，优先调用本工具一次性原子建好全部卡片与连线，避免零碎多次调用 infinite_add_node 漏连线或重叠！会自动完成防碰撞分列排版、落盘并返回新建节点与连线清单。传入 batchId 可安全重试（幂等），传入 expectedRevision 可在画布版本变化时拒绝覆盖。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '目标画板 ID，默认 default-board；新建专题故事板可传简洁英文/拼音短横线 ID' },
        boardTitle: { type: 'string', description: '画板中文标题（如「环保公益短片分镜板」）' },
        resetBoard: { type: 'boolean', description: '为 true 时清空目标画板现有卡片与连线后从头重建；默认 false 为合并/更新同 id 卡片' },
        projectId: { type: 'string', description: '可选：关联的项目 ID' },
        batchId: { type: 'string', description: '可选幂等批次 ID：同一 batchId 重试相同内容直接返回首次结果、不重复写盘；同一 batchId 提交不同内容会被拒绝' },
        expectedRevision: { type: 'number', description: '可选：期望的画布当前 revision；与落盘版本不一致时整批拒绝，防止覆盖他人修改' },
        cards: {
          type: 'array',
          description: '故事板卡片列表（按阶段自动分列防碰撞排版：text/note → character/stage3d → image/video → audio/compose）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '可选自定义卡片 ID，供 connections 引用；同名更新时沿用' },
              type: {
                type: 'string',
                enum: ['text', 'image', 'video', 'audio', 'character', 'stage3d', 'compose', 'note'],
              },
              title: { type: 'string' },
              prompt: { type: 'string' },
              content: { type: 'string' },
              ratio: { type: 'string', description: '画幅比例，如 16:9、9:16、1:1，默认 16:9' },
              durationSec: { type: 'number', description: '视频/镜头精确秒数（video 卡必填！如 5、6、8、10，需贴合当前视频模型能力）' },
              shotSize: { type: 'string', description: '景别与镜头焦段（video 卡强烈建议填写，如「中近景 · 50mm 浅景深」「全景广角 24mm」）' },
              cameraMove: { type: 'string', description: '运镜轨迹（video 卡必填，如「缓慢推进 Dolly In」「平滑跟拍」「环绕运镜」或枚举 dolly_in/orbit/tracking/handheld/static）' },
              scenePrompt: { type: 'string', description: '场景时空与物理光影提示词（video 卡必填！明确地点、时间、天气、材质质感与主辅光影）' },
              moodPrompt: { type: 'string', description: '情绪张力与色彩光比基调（video 卡必填！明确情绪氛围、色温对比与电影调性）' },
              actionBeats: { type: 'string', description: '按秒拆分的动作节拍（video 卡强烈建议填写，如「0-2s 主角停步回眸；2-6s 拔剑出鞘雨水飞溅」）' },
              audioPrompt: { type: 'string', description: '声景、环境音效与对白提示词（适配 LTX-2.5/Seedance/Veo 3 等音画同步视频模型，明确环境声、音效与台词语气）' },
              fps: { type: 'number', description: '可选帧率（如 24、25、30、48、50，适配 LTX-2.5 等支持高帧率模型）' },
              generateAudio: { type: 'boolean', description: '是否开启视频模型原生伴音（含 audioPrompt 时建议为 true）' },
              roleName: { type: 'string' },
              voice: { type: 'string' },
              imagePath: { type: 'string' },
              mode: { type: 'string' },
              resolution: { type: 'string' },
              route: { type: 'string', enum: ['model', 'motion'] },
              model: { type: 'string' },
              modelProviderId: { type: 'string' },
            },
            required: ['type'],
          },
        },
        connections: {
          type: 'array',
          description: '可选显式连线列表；省略或为空时会自动按阶段串联（脚本→人物/3D→分镜图/视频→配音/合成）',
          items: {
            type: 'object',
            properties: {
              source: { type: 'string' },
              target: { type: 'string' },
              label: { type: 'string' },
            },
            required: ['source', 'target'],
          },
        },
      },
      required: ['cards'],
    },
  },
  {
    name: 'infinite_auto_layout',
    description: '对当前或指定无限画布一键执行防碰撞分列整齐重排，消除卡片堆叠重叠并居中显示。支持 batchId 幂等与 expectedRevision 乐观锁。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '目标画板 ID，默认 default-board' },
        batchId: { type: 'string', description: '可选幂等批次 ID：同一 batchId 重试相同内容直接返回首次结果；同一 batchId 提交不同内容会被拒绝' },
        expectedRevision: { type: 'number', description: '可选：期望的画布当前 revision；与落盘版本不一致时拒绝排版覆盖' },
      },
    },
  },
  {
    name: 'infinite_add_node',
    description: '向无限画布新增卡片节点。做参考图生图、图片编辑或证件照时，可用 image/character 节点传 imagePath 挂载原图，再用 infinite_connect_nodes 连线并调 infinite_generate_node。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        node: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            type: {
              type: 'string',
              enum: ['image', 'video', 'text', 'audio', 'character', 'stage3d', 'compose', 'note'],
              description: '卡片类型：image=图片/参考图，video=视频，text=文本设定，audio=音频，character=人物，stage3d=3D机位，compose=合成，note=便签',
            },
            position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
            data: {
              type: 'object',
              description: '卡片配置数据，支持 title/prompt/content/imagePath/mode/ratio/resolution/duration/generateAudio/route/model/modelProviderId',
              properties: {
                title: { type: 'string' },
                prompt: { type: 'string' },
                content: { type: 'string' },
                imagePath: { type: 'string' },
                mode: { type: 'string' },
                ratio: { type: 'string' },
                resolution: { type: 'string' },
                duration: { type: 'number' },
                generateAudio: { type: 'boolean' },
                route: { type: 'string', enum: ['model', 'motion'] },
                model: { type: 'string' },
                modelProviderId: { type: 'string' },
              },
            },
          },
          required: ['type'],
        },
      },
      required: ['node'],
    },
  },
  {
    name: 'infinite_update_node',
    description: '更新无限画布节点坐标或属性',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        nodeId: { type: 'string' },
        patch: { type: 'object' },
      },
      required: ['nodeId', 'patch'],
    },
  },
  {
    name: 'infinite_delete_node',
    description: '删除无限画布节点及连线',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        nodeId: { type: 'string' },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'infinite_connect_nodes',
    description: '连接无限画布两个节点',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        sourceNodeId: { type: 'string' },
        targetNodeId: { type: 'string' },
        label: { type: 'string' },
      },
      required: ['sourceNodeId', 'targetNodeId'],
    },
  },
  {
    name: 'infinite_generate_node',
    description: '触发无限画布节点生成或合成；已有本地成片可用 compose + localVideoPath 验证并直接归档，无需重新生成。',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        nodeId: { type: 'string' },
        mode: { type: 'string', enum: ['image', 'video', 'compose'] },
        localVideoPath: { type: 'string', description: '仅 compose：本会话输出目录内已有成片的准确路径，验证成功并保存后才标记归档完成。' },
        generationMode: {
          type: 'string',
          description: '生图子模式(t2i/i2i_ref/image_edit/multi_ref)或生视频子模式(t2v/i2v_first/i2v_first_last/r2v)',
        },
        ratio: {
          type: 'string',
          enum: ['16:9', '9:16', '1:1', '3:4', '4:3', '2:3', '3:2', 'match_input'],
        },
        resolution: { type: 'string', description: '清晰度档位：1k/2k/4k/480p/720p/1080p' },
        duration: { type: 'number', description: '视频时长（秒），或 -1 自动' },
        generateAudio: { type: 'boolean', description: '是否输出视频原生伴音' },
        route: { type: 'string', enum: ['model', 'motion'], description: '视频执行路由：model=视频模型直出，motion=本地运镜' },
        model: { type: 'string' },
        modelProviderId: { type: 'string' },
        prompt: { type: 'string' },
        cameraMove: { type: 'string' },
        forceNewSubmit: {
          type: 'boolean',
          description: '仅在确认要放弃原上游任务并重新付费提交时设为 true；默认 false 会先续查已有 taskId，防止重复提交。',
        },
      },
      required: ['nodeId'],
    },
  },
  {
    name: 'infinite_read_node_result',
    description: '读取无限画布节点产物路径',
    parameters: {
      type: 'object',
      properties: {
        boardId: { type: 'string' },
        nodeId: { type: 'string' },
      },
    },
  },
  {
    name: 'get_workflow_run_status',
    description: '查询工作流运行进度与审核状态',
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'read_workflow_run_outputs',
    description: '读取工作流运行节点产出',
    parameters: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        nodeId: { type: 'string' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'generate_media',
    description: '调用已配置的生图或生视频服务商槽位生成媒体素材，支持参考图生图/图片编辑/首尾帧生视频及分辨率、伴音参数透传',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['image', 'video'] },
        prompt: { type: 'string' },
        model: { type: 'string' },
        modelProviderId: { type: 'string', description: '可选目标模型所属服务商 ID' },
        fileName: { type: 'string' },
        refImagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图本地文件路径列表（用于参考图生图、图片编辑/证件照或视频首帧/首尾帧）',
        },
        mode: {
          type: 'string',
          description: '生成模式：生图支持 t2i/i2i_ref/image_edit/multi_ref；生视频支持 t2v/i2v_first/i2v_first_last/r2v',
        },
        aspectRatio: {
          type: 'string',
          enum: ['16:9', '9:16', '1:1', '3:4', '4:3', '2:3', '3:2', 'match_input'],
        },
        resolution: {
          type: 'string',
          description: '清晰度档位：生图 1k/2k/4k，生视频 480p/720p/1080p',
        },
        durationSec: { type: 'number' },
        generateAudio: {
          type: 'boolean',
          description: '生视频时是否输出原生伴音',
        },
        purpose: {
          type: 'string',
          enum: ['style_option', 'storyboard', 'poster', 'probe'],
          description: '媒体用途：style_option=风格候选方案，storyboard=分镜参考图，poster=独立海报/视觉图，probe=调试探针图',
        },
      },
      required: ['kind', 'prompt'],
    },
  },
  {
    name: 'synthesize_procedural_bgm',
    description: '纯Node程序化合成多轨卡点BGM立体声WAV文件(含鼓组/贝斯/琶音与转场重音)',
    parameters: {
      type: 'object',
      properties: {
        bpm: { type: 'number' },
        durationSec: { type: 'number' },
        style: { type: 'string', enum: ['cyber_pop', 'tech_pulse', 'cinematic_beat'] },
        beatDrops: {
          type: 'array',
          items: { type: 'number' },
        },
        fileName: { type: 'string' },
      },
      required: ['durationSec'],
    },
  },
  {
    name: 'capture_app_screen_recording',
    description: '切换指定工作区或网页并录屏，支持zoomKeyframes平滑缩放聚焦与高亮框选导出1080P MP4',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['zaowu_workspace', 'url'] },
        viewTarget: { type: 'string', enum: ['current', 'agent', 'expert_canvas', 'infinite_canvas', 'model_hub'] },
        url: { type: 'string' },
        durationSec: { type: 'number' },
        fps: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        zoomStyle: { type: 'string', enum: ['cinematic_push', 'pan_showcase'] },
        zoomKeyframes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              atSec: { type: 'number' },
              scale: { type: 'number' },
              focusX: { type: 'number' },
              focusY: { type: 'number' },
              highlightBox: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  w: { type: 'number' },
                  h: { type: 'number' },
                  label: { type: 'string' },
                },
              },
            },
          },
        },
        fileName: { type: 'string' },
      },
      required: ['target'],
    },
  },
  {
    name: 'compose_final_video_from_assets',
    description: '将多段视频/图片素材与BGM或按需语音合成为1080P MP4成片',
    parameters: {
      type: 'object',
      properties: {
        projectTitle: { type: 'string' },
        fileName: { type: 'string' },
        audioMode: { type: 'string', enum: ['bgm_only', 'video_native', 'narration'] },
        bgmPath: { type: 'string' },
        bgmVolume: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        aspectRatio: { type: 'string' },
        voice: { type: 'string' },
        addTechBgm: { type: 'boolean' },
        burnSubtitles: { type: 'boolean' },
        shots: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              shotNo: { type: 'number' },
              visualFile: { type: 'string' },
              narration: { type: 'string' },
              subtitle: { type: 'string' },
              durationSec: { type: 'number' },
              startOffsetSec: { type: 'number' },
            },
          },
        },
      },
      required: ['shots'],
    },
  },
  {
    name: 'tts_list_cast',
    description: '读取项目或无限画布的角色音色表 voiceCast 与音频模式 audioMode，供 Agent 在配音前核对每个角色的声线绑定',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 ID（可选，缺省时按 sessionId / boardId 反查）' },
        boardId: { type: 'string', description: '无限画布 ID（可选，项目无音色表时回退读取画布音色表）' },
        sessionId: { type: 'string', description: '当前会话 ID（可选，用于反查所属项目）' },
      },
    },
  },
  {
    name: 'tts_upsert_cast_voice',
    description: '新增或更新角色音色绑定：按 roleName 或 id 命中已有角色，写入项目/画布 voiceCast，可同时设置 audioMode',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        boardId: { type: 'string' },
        id: { type: 'string', description: '已有角色音色项 ID（可选）' },
        roleName: { type: 'string', description: '角色名，如 旁白 / 男主 / 女主 / 反派' },
        providerId: { type: 'string', description: 'TTS 服务商 ID（可选，记录角色绑定来源）' },
        modelId: { type: 'string', description: 'TTS 模型 ID（可选）' },
        voiceId: { type: 'string', description: '音色 ID / reference_id / voice_id' },
        speed: { type: 'number', description: '语速，0.5~2，默认 1' },
        emotion: { type: 'string', description: '情绪（MiniMax 等协议支持）' },
        sampleText: { type: 'string', description: '试听样音文本（可选）' },
        notes: { type: 'string', description: '角色声线备注（可选）' },
        audioMode: { type: 'string', enum: ['tts_override', 'keep_native', 'mix_native_bgm'], description: '可选，同时更新项目/画布音频策略' },
      },
      required: ['roleName', 'voiceId'],
    },
  },
  {
    name: 'tts_preview_voice',
    description: '用当前绑定 TTS 服务商为指定角色生成短试听音频，返回真实音频路径、时长与引擎信息，供创作者试听拍板',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        boardId: { type: 'string' },
        roleName: { type: 'string', description: '角色名（从 voiceCast 自动取音色与语速）' },
        voiceId: { type: 'string', description: '直接指定音色 ID（可选，优先级高于角色表）' },
        providerId: { type: 'string' },
        modelId: { type: 'string' },
        speed: { type: 'number' },
        emotion: { type: 'string' },
        text: { type: 'string', description: '试听文本（缺省用角色 sampleText 或内置短句）' },
        fileName: { type: 'string', description: '可选输出文件名' },
      },
    },
  },
  {
    name: 'tts_synthesize_shot',
    description: '按镜头批量合成配音：自动按 speaker / roleName 命中角色音色表并锁定声线，输出每镜音频路径、时长与引擎信息',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        boardId: { type: 'string' },
        audioMode: { type: 'string', enum: ['tts_override', 'keep_native', 'mix_native_bgm'] },
        voiceCast: {
          type: 'array',
          description: '可选，直接传入角色音色表覆盖项目/画布配置',
          items: { type: 'object' },
        },
        shots: {
          type: 'array',
          description: '分镜口播列表',
          items: {
            type: 'object',
            properties: {
              shotNo: { type: 'number' },
              narration: { type: 'string' },
              subtitle: { type: 'string' },
              speaker: { type: 'string' },
              roleName: { type: 'string' },
              voice: { type: 'string' },
              speechRate: { type: 'string' },
              durationSec: { type: 'number' },
              emotion: { type: 'string' },
            },
          },
        },
      },
      required: ['shots'],
    },
  },
  ...unifiedCatalog.toOpenAiAgentToolSchemas(),
];

const REGISTERED_TOOL_NAMES = new Set(AGENT_TOOLS_SCHEMA.map((t) => t.name));

const VALID_CHAT_MODES = new Set(['agent', 'plan', 'ask']);

const ASK_ALLOWED_TOOLS = new Set([
  'inspect_workspace',
  'read_file',
  'list_directory',
  'search_files',
  'read_external_context',
  'infinite_list_boards_and_nodes',
  'infinite_read_node_result',
  'get_workflow_run_status',
  'read_workflow_run_outputs',
  'zaowu_live_artifact_list',
  'zaowu_brand_kit_get',
  'zaowu_timeline_get',
  'zaowu_timeline_preflight',
  'zaowu_skills_list',
  'zaowu_skills_invoke',
]);

const PLAN_ALLOWED_TOOLS = new Set([
  ...ASK_ALLOWED_TOOLS,
  'ask_user_choices',
  'present_production_plan',
  'publish_plan_steps',
]);

function normalizeChatMode(mode) {
  const clean = String(mode || '').trim().toLowerCase();
  return VALID_CHAT_MODES.has(clean) ? clean : 'agent';
}

function isToolAllowedInChatMode(toolName, chatMode = 'agent') {
  const mode = normalizeChatMode(chatMode);
  const name = String(toolName || '').trim();
  if (!name) return false;
  if (mode === 'ask') return ASK_ALLOWED_TOOLS.has(name);
  if (mode === 'plan') return PLAN_ALLOWED_TOOLS.has(name);
  return REGISTERED_TOOL_NAMES.has(name);
}

function getToolsSchemaForChatMode(chatMode = 'agent') {
  const mode = normalizeChatMode(chatMode);
  if (mode === 'agent') return AGENT_TOOLS_SCHEMA;
  return AGENT_TOOLS_SCHEMA.filter((t) => isToolAllowedInChatMode(t.name, mode));
}

/** 当某些不支持原生 tools 的小模型或兼容站走文本 JSON 回复时的兜底提取（严格白名单校验） */
function extractLegacyJsonToolCalls(rawText, allowedToolNames = REGISTERED_TOOL_NAMES) {
  const obj = workflowRunner.extractJsonObject(rawText);
  if (!obj || typeof obj !== 'object') return { toolCalls: [], payload: null };
  const whitelist = allowedToolNames instanceof Set
    ? allowedToolNames
    : new Set(Array.isArray(allowedToolNames) ? allowedToolNames : REGISTERED_TOOL_NAMES);

  if (Array.isArray(obj.toolCalls)) {
    return {
      toolCalls: obj.toolCalls
        .map((tc, idx) => ({
          id: `json_${idx + 1}`,
          name: typeof (tc?.tool || tc?.name) === 'string' ? String(tc.tool || tc.name).trim() : '',
          args: (tc?.args && typeof tc.args === 'object') ? tc.args : ((tc?.arguments && typeof tc.arguments === 'object') ? tc.arguments : {}),
          thoughtSummary: tc?.thoughtSummary || '',
        }))
        .filter((x) => x.name && whitelist.has(x.name)),
      payload: obj,
    };
  }
  const rawName = obj.tool || obj.action;
  const tName = typeof rawName === 'string' ? rawName.trim() : '';
  if (tName && whitelist.has(tName)) {
    return {
      toolCalls: [{
        id: `json_1_${Date.now().toString(36)}`,
        name: tName,
        args: (obj.args && typeof obj.args === 'object') ? obj.args : ((obj.arguments && typeof obj.arguments === 'object') ? obj.arguments : {}),
        thoughtSummary: obj.thoughtSummary || '',
      }],
      payload: obj,
    };
  }
  return { toolCalls: [], payload: obj };
}

function normalizeAskChoicesCard(args = {}) {
  const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
  const allowGlobalCustomText = args.allowCustomText !== false;
  const questions = [];

  rawQuestions.forEach((item, qIdx) => {
    if (!item || typeof item !== 'object') return;
    const qText = String(item.question || item.title || item.prompt || item.label || '').trim();
    if (!qText) return;
    const qId = String(item.id || `q_${qIdx + 1}`).trim() || `q_${qIdx + 1}`;
    const rawOpts = Array.isArray(item.options) ? item.options : (Array.isArray(item.choices) ? item.choices : []);
    const options = [];
    rawOpts.forEach((opt, oIdx) => {
      if (typeof opt === 'string') {
        const lbl = opt.trim();
        if (lbl) {
          options.push({
            id: `${qId}_opt_${oIdx + 1}`,
            label: lbl,
            description: '',
            recommended: oIdx === 0,
          });
        }
        return;
      }
      if (!opt || typeof opt !== 'object') return;
      const lbl = String(opt.label || opt.title || opt.value || '').trim();
      if (!lbl) return;
      options.push({
        id: String(opt.id || `${qId}_opt_${oIdx + 1}`).trim(),
        label: lbl,
        description: String(opt.description || opt.desc || '').trim(),
        recommended: Boolean(opt.recommended),
      });
    });
    if (options.length === 0) return;
    questions.push({
      id: qId,
      question: qText,
      multiSelect: Boolean(item.multiSelect || item.multiple),
      allowCustomText: item.allowCustomText !== false && allowGlobalCustomText,
      ...(item.otherPlaceholder ? { otherPlaceholder: String(item.otherPlaceholder).trim() } : {}),
      options,
    });
  });

  if (questions.length === 0) {
    throw new Error('ask_user_choices 至少需要 1 道包含有效选项的澄清问题。');
  }

  return {
    title: String(args.title || '开拍前先确认几个关键方向').trim() || '开拍前先确认几个关键方向',
    summary: String(args.summary || '').trim(),
    allowCustomText: allowGlobalCustomText,
    questions,
  };
}

function normalizeProductionPlanCard(args = {}, providerConfig = {}) {
  const rawShots = Array.isArray(args.shots)
    ? args.shots
    : (Array.isArray(args.storyboard) ? args.storyboard : (Array.isArray(args.scenes) ? args.scenes : []));

  const shots = rawShots
    .map((item, idx) => {
      if (typeof item === 'string') {
        const text = item.trim();
        if (!text) return null;
        return {
          shotNo: idx + 1,
          title: `镜头 ${idx + 1}`,
          visual: text,
          narration: '',
          durationSec: 4,
        };
      }
      if (!item || typeof item !== 'object') return null;
      const title = String(item.title || item.heading || `镜头 ${idx + 1}`).trim();
      const visual = String(item.visual || item.scene || item.description || item.summary || '').trim();
      const narration = String(item.narration || item.subtitle || item.copy || '').trim();
      if (!title && !visual && !narration) return null;
      const dur = Number(item.durationSec);
      return {
        shotNo: Number(item.shotNo || item.index) || (idx + 1),
        title: title || `镜头 ${idx + 1}`,
        visual: visual || narration || title,
        narration,
        durationSec: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 4,
      };
    })
    .filter(Boolean);

  if (shots.length === 0) {
    throw new Error('present_production_plan 至少需要 1 条分镜梗概（shots）。');
  }

  const shotsTotalSec = shots.reduce((acc, s) => acc + (Number(s.durationSec) || 4), 0);
  const rawDur = Number(args.durationSec);
  const hasManualDuration = Number.isFinite(rawDur) && rawDur > 0;
  const durationSec = hasManualDuration ? Math.round(rawDur) : shotsTotalSec;
  const durationSource = hasManualDuration ? 'manual' : 'auto_estimated';

  const hasImageSlot = Boolean(String(providerConfig?.imageModel || '').trim());
  const hasVideoSlot = Boolean(String(providerConfig?.videoModel || '').trim());
  const inferredZeroCost = !hasImageSlot && !hasVideoSlot;
  const zeroCost = args.zeroCost !== undefined ? Boolean(args.zeroCost) : inferredZeroCost;

  let engines = [];
  if (Array.isArray(args.engines)) {
    engines = args.engines.map((e) => String(e || '').trim()).filter(Boolean);
  } else if (typeof args.engines === 'string' && args.engines.trim()) {
    engines = args.engines.split(/[、,，;；\n]+/).map((s) => s.trim()).filter(Boolean);
  }
  if (engines.length === 0) {
    if (zeroCost) {
      engines = [
        '本机 HTML/SVG 动态视觉引擎',
        '程序化卡点 BGM / 中文语音引擎',
        '本机 FFmpeg 1080P 成片合成',
      ];
    } else {
      if (hasImageSlot) engines.push(`外接生图模型（${providerConfig.imageModel}）`);
      if (hasVideoSlot) engines.push(`外接视频模型（${providerConfig.videoModel}）`);
      engines.push('本机 FFmpeg 1080P 成片合成');
    }
  }

  const enginesSummary = String(args.enginesSummary || '').trim() || (
    zeroCost
      ? '纯本机零成本动效与音视频引擎直出 1080P 有声 MP4（不消耗外部生图/视频付费额度）'
      : '使用已配置外接媒体模型并经本机 FFmpeg 封装 1080P 有声 MP4'
  );

  return {
    title: String(args.title || '短片拍摄制作计划').trim() || '短片拍摄制作计划',
    positioning: String(args.positioning || args.audience || args.platform || '').trim(),
    style: String(args.style || args.visualStyle || args.tone || '').trim(),
    aspectRatio: String(args.aspectRatio || args.ratio || '16:9 横屏').trim(),
    durationSec,
    durationSource,
    shotsEstimatedDurationSec: shotsTotalSec,
    shots,
    engines,
    enginesSummary,
    zeroCost,
    notes: String(args.notes || '').trim(),
  };
}

function normalizeSopInputs(rawInputs = []) {
  const list = Array.isArray(rawInputs) ? rawInputs : [];
  const seenKeys = new Set();
  const out = [];
  list.forEach((f, idx) => {
    if (!f) return;
    const obj = typeof f === 'string' ? { key: `param_${idx + 1}`, label: f, type: 'text' } : f;
    let key = String(obj.key || `param_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_');
    if (!key) key = `param_${idx + 1}`;
    if (seenKeys.has(key)) key = `${key}_${idx + 1}`;
    seenKeys.add(key);

    const label = String(obj.label || obj.title || key).trim();
    let fieldType = ['text', 'textarea', 'select', 'file', 'folder'].includes(obj.type) ? obj.type : 'text';
    const rawOpts = obj.options || obj.choices || obj.enum || obj.values;
    const options = Array.isArray(rawOpts) ? rawOpts.map((v) => String(v || '').trim()).filter(Boolean) : [];
    if (fieldType === 'select' && options.length === 0) {
      fieldType = 'text';
    }
    const defaultValue = obj.defaultValue !== undefined && obj.defaultValue !== null
      ? String(obj.defaultValue)
      : (fieldType === 'select' && options.length > 0 ? options[0] : '');
    const placeholder = obj.placeholder !== undefined && obj.placeholder !== null ? String(obj.placeholder) : '';
    out.push({
      key,
      label,
      type: fieldType,
      required: Boolean(obj.required),
      defaultValue,
      ...(placeholder ? { placeholder } : {}),
      ...(options.length > 0 ? { options } : {}),
    });
  });
  return out;
}

function buildSopEntryInfo(sopObj, { filePath = '' } = {}) {
  if (!sopObj || typeof sopObj !== 'object') return null;
  const inputs = Array.isArray(sopObj.inputs) ? sopObj.inputs : [];
  const nodes = Array.isArray(sopObj.nodes) ? sopObj.nodes : [];
  const cleanFilePath = String(filePath || '').trim();
  return {
    sopId: String(sopObj.meta?.id || ''),
    sopName: String(sopObj.meta?.name || '未命名工作流'),
    category: String(sopObj.meta?.category || '通用'),
    description: String(sopObj.meta?.description || ''),
    filePath: cleanFilePath,
    fileName: cleanFilePath ? path.basename(cleanFilePath) : '',
    inputCount: inputs.length,
    nodeCount: nodes.length,
    inputs,
    sop: sopObj,
  };
}

function persistSopToUserDir(sopObj, userWorkflowsDir) {
  if (!userWorkflowsDir || !sopObj) {
    return { ok: false, errors: ['缺少用户工作流目录或 SOP 对象。'], filePath: '', fileName: '', sop: null };
  }
  const normalized = sopSchema.normalizeSop(sopObj);
  const chk = sopSchema.validateSop(normalized);
  if (!chk.ok) {
    return { ok: false, errors: chk.errors, filePath: '', fileName: '', sop: null };
  }
  const rawSlug = String(normalized.meta?.id || normalized.meta?.name || `sop-${Date.now().toString(36)}`)
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || `sop-${Date.now().toString(36)}`;
  const fileName = rawSlug.endsWith('.sop.json') ? rawSlug : `${rawSlug}.sop.json`;
  const destPath = path.resolve(userWorkflowsDir, fileName);
  if (!isPathInside(userWorkflowsDir, destPath)) {
    return { ok: false, errors: ['目标工作流文件路径超出允许目录。'], filePath: '', fileName: '', sop: null };
  }
  const saved = sopRepo.saveWorkflow(destPath, normalized);
  if (!saved.ok) {
    return { ok: false, errors: saved.errors, filePath: '', fileName: '', sop: null };
  }
  return {
    ok: true,
    errors: [],
    filePath: destPath,
    fileName: path.basename(destPath),
    sop: saved.sop,
  };
}

function summarizeToolIntent(toolName, args = {}) {
  const map = {
    ask_user_choices: `发起需求澄清问答（${Array.isArray(args?.questions) ? args.questions.length : 1} 题）`,
    present_production_plan: `提交拍摄制作计划卡《${args?.title || '短片计划'}》待创作者拍板`,
    save_sop: `保存团队 SOP 表单工作流「${args?.name || args?.sopObject?.meta?.name || '自定义 SOP'}」`,
    publish_plan_steps: `规划长任务阶段清单（${args?.steps?.length || 0} 步）`,
    inspect_workspace: '盘点当前画布 SOP 结构、可用模型与扩展状态',
    read_file: `读取文件：${String(args.path || args.filePath || '').replace(/\\/g, '/')}`,
    list_directory: `列出目录：${String(args.path || '.').replace(/\\/g, '/')}`,
    search_files: `搜索文件：${String(args.query || args.pattern || '').slice(0, 48)}`,
    edit_file: `编辑文件：${String(args.path || args.filePath || '').replace(/\\/g, '/')}`,
    read_external_context: `读取外部资料：${String(args.target || '').slice(0, 60)}`,
    design_or_patch_sop: `编排或升级工作流：${String(args.description || '').slice(0, 48)}`,
    patch_workflow_nodes: `增量局域修改 SOP（${Array.isArray(args.operations) ? args.operations.length : 1} 项操作）`,
    create_blank_sop: `新建空白自定义 SOP：${args.name || '新工作流'}`,
    render_text_creative_video: `通过代码动效与 FFmpeg 合成 1080P 视频《${args.title || '宣传短片'}》`,
    record_web_video: `自动打开并录制网页演播画面：${String(args.url || '').slice(0, 50)}`,
    render_poster_png: `导出高清视觉稿 PNG：${args.fileName || 'poster.png'}`,
    execute_workflow_run: '立即装配参数并启动当前专家画布工作流运行',
    install_or_create_extension: `安装本机热扩展：${args.name || args.id || '插件'}`,
    workspace_file_write: `写入项目文件：${path.basename(String(args.filePath || 'output.txt'))}`,
    run_shell_command: `运行命令：${String(args.command || '').slice(0, 48)}`,
    infinite_list_boards_and_nodes: `查看无限画布${args.boardId ? `「${args.boardId}」` : '列表与节点'}`,
    infinite_create_board: `新建主题无限画布「${args.theme || args.title || args.boardId || '未命名画布'}」`,
    infinite_organize_board: `归类无限画布「${args.boardId || ''}」为「${args.category || '未分类'}」`,
    infinite_switch_board: `切换到无限画布「${args.boardId || ''}」`,
    infinite_rename_board: `重命名无限画布「${args.boardId || ''}」为「${String(args.title || '').slice(0, 40)}」`,
    infinite_build_storyboard: `一次性构建无限画布故事板「${args.boardTitle || args.boardId || 'default-board'}」（${Array.isArray(args.cards) ? args.cards.length : 0} 张卡片）`,
    infinite_auto_layout: `一键防碰撞整理无限画布「${args.boardId || 'default-board'}」排版`,
    infinite_add_node: `向无限画布新增卡片：${args.node?.data?.title || args.node?.type || '节点'}`,
    infinite_update_node: `更新无限画布节点「${args.nodeId || ''}」配置`,
    infinite_delete_node: `删除无限画布节点「${args.nodeId || ''}」`,
    infinite_connect_nodes: `连线无限画布节点：${args.sourceNodeId || ''} -> ${args.targetNodeId || ''}`,
    infinite_generate_node: `驱动无限画布节点「${args.nodeId || ''}」真实${args.mode === 'video' ? '视频渲染' : '出图'}`,
    infinite_read_node_result: `读取无限画布节点「${args.nodeId || '全部'}」产物路径`,
    get_workflow_run_status: `查询运行实例「${args.runId || ''}」执行进度与卡点`,
    read_workflow_run_outputs: `读取运行实例「${args.runId || ''}」全量节点产出`,
    generate_media: `调用模型槽位生成${args.kind === 'video' ? '视频' : '图片'}：${args.fileName || String(args.prompt || '').slice(0, 32)}`,
    generate_media_with_member: `调用模型槽位生成${args.kind === 'video' ? '视频' : '图片'}：${args.fileName || String(args.prompt || '').slice(0, 32)}`,
    synthesize_procedural_bgm: `合成程序化多轨卡点 BGM（${args.style || 'cyber_pop'} · ${args.durationSec || 15}s）`,
    capture_app_screen_recording: `录制${args.target === 'url' ? args.url : `造物界面(${args.viewTarget || 'current'})`}并合成 1080P 镜头 (${args.durationSec || 5}s)`,
    compose_final_video_from_assets: `合成 1080P 成片：${args.fileName || args.projectTitle || 'final_1080p.mp4'}`,
    tts_list_cast: `读取角色音色表${args.projectId ? `（项目 ${args.projectId}）` : (args.boardId ? `（画布 ${args.boardId}）` : '')}`,
    tts_upsert_cast_voice: `绑定角色音色：${args.roleName || args.id || '新角色'}`,
    tts_preview_voice: `试听角色音色：${args.roleName || args.voiceId || '默认音色'}`,
    tts_synthesize_shot: `按角色音色表合成 ${Array.isArray(args.shots) ? args.shots.length : 0} 镜配音`,
  };
  return map[toolName] || `执行工具 ${toolName}`;
}

const M2_NEW_TOOL_NAMES = new Set([
  'patch_workflow_nodes',
  'infinite_list_boards_and_nodes',
  'infinite_create_board',
  'infinite_organize_board',
  'infinite_switch_board',
  'infinite_rename_board',
  'infinite_add_node',
  'infinite_update_node',
  'infinite_delete_node',
  'infinite_connect_nodes',
  'infinite_generate_node',
  'infinite_read_node_result',
  'get_workflow_run_status',
  'read_workflow_run_outputs',
]);

const NEW_TOOL_CATEGORY_LABELS = {
  infinite_create_board: '无限画布新建主题板',
  infinite_organize_board: '无限画布归类',
  infinite_switch_board: '无限画布切换',
  infinite_rename_board: '无限画布改名',
};

function getAgentToolsCatalog(permissionMode = 'auto', context = {}) {
  const ctxObj = typeof context === 'string' ? { chatMode: context } : (context || {});
  const chatMode = normalizeChatMode(ctxObj.chatMode || 'agent');
  const safeContext = {
    outputBaseDir: ctxObj.outputBaseDir || 'sandbox',
    providerConfig: ctxObj.providerConfig || {},
  };
  return AGENT_TOOLS_SCHEMA.map((tool) => {
    const risk = classifyToolRisk(tool.name, {}, safeContext);
    const requiresApproval = shouldRequireApproval(permissionMode, risk);
    return {
      name: tool.name,
      title: TOOL_CATEGORY_LABELS[tool.name] || NEW_TOOL_CATEGORY_LABELS[tool.name] || tool.name,
      description: tool.description,
      isM2New: M2_NEW_TOOL_NAMES.has(tool.name),
      riskLevel: risk.level,
      riskReason: risk.reason,
      requiresApproval,
      autoApprovedInAuto: !shouldRequireApproval('auto', risk),
      allowedInMode: isToolAllowedInChatMode(tool.name, chatMode),
    };
  });
}

const SEARCH_IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'release', 'build', '.cache']);
const BINARY_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|mp4|mov|avi|mkv|webm|mp3|wav|ogg|flac|m4a|zip|tar|gz|7z|rar|pdf|docx?|xlsx?|pptx?|wasm|exe|dll|so|dylib|ttf|otf|woff2?)$/i;

function computeLineDiffStats(oldText = '', newText = '') {
  const oldStr = String(oldText || '').replace(/\r\n/g, '\n');
  const newStr = String(newText || '').replace(/\r\n/g, '\n');
  if (oldStr === newStr) return { added: 0, removed: 0 };
  const oldLines = oldStr === '' ? [] : oldStr.split('\n');
  const newLines = newStr === '' ? [] : newStr.split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const a = oldLines.slice(start, oldEnd + 1);
  const b = newLines.slice(start, newEnd + 1);
  if (a.length === 0) return { added: b.length, removed: 0 };
  if (b.length === 0) return { added: 0, removed: a.length };

  if (a.length * b.length <= 200000) {
    const dp = new Uint32Array(b.length + 1);
    for (let i = 1; i <= a.length; i += 1) {
      let prevDiag = 0;
      for (let j = 1; j <= b.length; j += 1) {
        const temp = dp[j];
        if (a[i - 1] === b[j - 1]) {
          dp[j] = prevDiag + 1;
        } else if (dp[j - 1] > dp[j]) {
          dp[j] = dp[j - 1];
        }
        prevDiag = temp;
      }
    }
    const common = dp[b.length];
    return { added: b.length - common, removed: a.length - common };
  }

  const freq = new Map();
  for (const line of a) freq.set(line, (freq.get(line) || 0) + 1);
  let matched = 0;
  for (const line of b) {
    const c = freq.get(line) || 0;
    if (c > 0) {
      matched += 1;
      freq.set(line, c - 1);
    }
  }
  return { added: b.length - matched, removed: a.length - matched };
}

function globToRegExp(globPattern = '') {
  const clean = String(globPattern || '').trim().replace(/\\/g, '/');
  let reStr = '';
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        reStr += '.*';
        i += 1;
      } else {
        reStr += '[^/]*';
      }
    } else if (ch === '?') {
      reStr += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      reStr += `\\${ch}`;
    } else {
      reStr += ch;
    }
  }
  return new RegExp(reStr, 'i');
}

function resolveManagedRoots({ outDir = '', workspaceDir = '', outputBaseDir = '', extensionsDir = '', userWorkflowsDir = '', safeReadDirs = [], uiPrefs = null, forWrite = false } = {}) {
  const devRepoAllowed = Boolean(uiPrefs?.agentPrefs?.devSourceMode && uiPrefs?.agentPrefs?.sourceRepoDir);
  const candidates = forWrite
    ? [outDir, extensionsDir, workspaceDir, devRepoAllowed ? uiPrefs.agentPrefs.sourceRepoDir : '']
    : [workspaceDir, outDir, outputBaseDir, extensionsDir, userWorkflowsDir, ...(Array.isArray(safeReadDirs) ? safeReadDirs : []), devRepoAllowed ? uiPrefs.agentPrefs.sourceRepoDir : ''];
  const unique = [];
  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const resolved = path.resolve(clean);
    if (isForbiddenSystemOrRootPath(resolved)) continue;
    if (!unique.includes(resolved)) unique.push(resolved);
  }
  return unique;
}

function resolveDisplayRelPathForTool(absTarget, roots = []) {
  const resolved = path.resolve(String(absTarget || ''));
  for (const root of roots) {
    if (root && isPathInside(root, resolved)) {
      const rel = path.relative(root, resolved).replace(/\\/g, '/');
      return rel || '.';
    }
  }
  return path.basename(resolved);
}

function resolveManagedFileTarget(rawInput, opts = {}) {
  const raw = String(rawInput || '').trim();
  const forWrite = Boolean(opts.forWrite);
  const roots = resolveManagedRoots(opts);
  if (roots.length === 0) {
    throw new Error('当前无可用受管工作区目录。');
  }
  const primaryBase = roots[0];
  if (!raw || raw === '.') {
    return { absPath: primaryBase, relPath: '.', roots };
  }
  if (raw.includes('\0') || /^\\\\|^\/\//.test(raw)) {
    throw new Error('不允许访问非法或网络路径。');
  }
  const absPath = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(primaryBase, raw);
  if (isForbiddenSystemOrRootPath(absPath)) {
    throw new Error('安全拦截：禁止访问系统关键目录或根目录。');
  }
  if (!roots.some((dir) => isPathInside(dir, absPath))) {
    throw new Error(forWrite
      ? '写路径不在允许的沙盒输出/扩展目录内；如需修改源码请在设置开启「开发者源码直改模式」。'
      : '读取路径不在受管工作区/项目目录内。');
  }
  const relPath = resolveDisplayRelPathForTool(absPath, roots);
  return { absPath, relPath, roots };
}

function createAgentToolExecutor({
  getProviderConfig = () => ({}),
  commandBus = null,
  getCommandBus = () => null,
  renderHtmlToPng = null,
  sessionObj = null,
  BrowserWindow = null,
  captureWebPage = null,
  captureAnimationFrames = null,
  captureWebMotionFrames = null,
  captureWorkspaceMotionFrames = null,
  requestInteraction = null,
  onAgentEvent = () => {},
} = {}) {
  async function runWorkerDigestIfNeeded({ rawText, focus, title, providerConfig, uiPrefs, abortSignal, fetchImpl }) {
    const txt = String(rawText || '');
    const useWorker = uiPrefs?.agentPrefs?.useRouterWorker !== false;
    const workerModel = providerConfig.workerLlmModel || providerConfig.llmModel;
    const isAcpWorker = providerConfig.providerType === 'acp' || providerConfig.apiProtocol === 'acp' || /^acp:\/\//i.test(String(providerConfig.baseUrl || ''));
    const hasWorkerEndpoint = Boolean(
      isAcpWorker || providerConfig.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, workerModel, providerConfig.apiProtocol)
    );
    if (!useWorker || txt.length < 3600 || !hasWorkerEndpoint || !workerModel) {
      return { text: txt.slice(0, 14000), digestedBy: '' };
    }
    try {
      const workerRes = await workflowRunner.callChatCompletion({
        baseUrl: providerConfig.baseUrl,
        apiKey: providerConfig.apiKey || '',
        model: workerModel,
        apiProtocol: providerConfig.apiProtocol || 'auto',
        providerType: providerConfig.providerType || '',
        providerId: providerConfig.providerId || '',
        acpAgentId: providerConfig.acpAgentId || '',
        binaryPath: providerConfig.binaryPath || '',
        acpArgs: providerConfig.acpArgs || [],
        userDataDir: providerConfig.userDataDir || '',
        customChatPath: providerConfig.customChatPath || '',
        customHeaders: providerConfig.customHeaders || '',
        sessionKey: `worker_${Date.now().toString(36)}`,
        systemPrompt: '你是造物后台资料提纯工兵（Worker Subagent）。请严格依据原文提取核心事实、版本号、功能卖点、链接或分场结构，严禁臆测未在原文出现的数字或名称。输出干净精炼中文摘要（控制在 1200 字以内）。',
        userPrompt: `资料名称：${title}\n关注重点：${focus || '完整结构、关键事实、可用路径与核心亮点'}\n\n【原始资料内容】\n${txt.slice(0, 32000)}`,
        expectJson: false,
        preferStream: false,
        abortSignal,
        fetchImpl: typeof workflowRunner.wrapFastStopFetch === 'function'
          ? workflowRunner.wrapFastStopFetch(fetchImpl)
          : fetchImpl,
      });
      const digest = workflowRunner.stripProtocolMarkers(workerRes.content || '').trim();
      if (digest) {
        return {
          text: `【经由 Worker Subagent（${workerModel}）隔离提纯摘要】\n${digest}\n\n【原文首段节选参考】\n${txt.slice(0, 1200)}`,
          digestedBy: workerModel,
        };
      }
    } catch {
      // Worker 调用波动时安全回退原文截断，不中断主流程
    }
    return { text: txt.slice(0, 14000), digestedBy: '' };
  }

  async function runSingleTool({
    toolName,
    args = {},
    sessionId = '',
    chatId = '',
    chatMode = 'agent',
    sop,
    inputs = {},
    outDir,
    outputBaseDir = '',
    workspaceDir = '',
    safeReadDirs = [],
    providerConfig,
    feishuConfig,
    ffmpegInfo,
    extensionsDir,
    userWorkflowsDir,
    uiPrefs,
    abortSignal,
    onProgress = null,
    requestInteraction: overrideRequestInteraction = null,
    fetchImpl = globalThis.fetch,
  }) {
    const activeRequestInteraction = typeof overrideRequestInteraction === 'function'
      ? overrideRequestInteraction
      : requestInteraction;
    const effectiveChatId = String(chatId || sessionId || '').trim();

    if (toolName === 'ask_user_choices') {
      if (typeof activeRequestInteraction !== 'function') {
        throw new Error('当前执行上下文未启用导演交互挂起通道，无法弹出澄清问答卡。');
      }
      const card = normalizeAskChoicesCard(args);
      const response = await activeRequestInteraction({
        sessionId,
        chatId: effectiveChatId,
        kind: 'ask_user_choices',
        card,
        abortSignal,
      });
      const cancelled = Boolean(response?.cancelled);
      const questionNotes = (response?.questionNotes && typeof response.questionNotes === 'object') ? response.questionNotes : {};
      const answerCount = response?.answers && typeof response.answers === 'object'
        ? Object.keys(response.answers).length
        : 0;
      const summaryLine = cancelled
        ? '创作者已取消本次提问确认'
        : (response?.submittedBy === 'free_text'
          ? `创作者已直接文字答复：${String(response.freeText || '').slice(0, 48)}`
          : `创作者已提交澄清选择（${answerCount} 题${(response?.customText || Object.keys(questionNotes).length > 0) ? ' + 补充说明' : ''}）`);
      const effMode = normalizeChatMode(chatMode);
      const instruction = cancelled
        ? '创作者已取消本次提问确认。请勿擅自替用户拍板关键未决选项，简短说明当前已暂停待命并等待用户下一步指示。'
        : (effMode === 'plan'
          ? '创作者已完成澄清答复。请基于这些决策整合完整方案，必要时调用 present_production_plan 展示拍摄制作计划卡供创作者拍板确认。'
          : '创作者已一次性确认上述决策（含逐题补充）。请直接沿用这些选择推进执行，不要再重复提问或强弹二次计划卡。');
      return {
        summary: summaryLine,
        interactionRecord: {
          interactionId: response?.interactionId || '',
          kind: 'ask_user_choices',
          card,
          response,
          resolvedAt: new Date().toISOString(),
        },
        data: {
          ok: true,
          cancelled,
          interactionId: response?.interactionId || '',
          kind: 'ask_user_choices',
          submittedBy: response?.submittedBy || 'card',
          answers: response?.answers || {},
          questionNotes,
          selectedLabels: Array.isArray(response?.selectedLabels) ? response.selectedLabels : [],
          customText: String(response?.customText || ''),
          freeText: String(response?.freeText || ''),
          summaryText: String(response?.summaryText || ''),
          instruction,
        },
      };
    }

    if (toolName === 'present_production_plan') {
      if (typeof activeRequestInteraction !== 'function') {
        throw new Error('当前执行上下文未启用导演交互挂起通道，无法弹出拍摄制作计划卡。');
      }
      const liveCfg = getProviderConfig() || providerConfig || {};
      const card = normalizeProductionPlanCard(args, liveCfg);
      const response = await activeRequestInteraction({
        sessionId,
        chatId: effectiveChatId,
        kind: 'present_production_plan',
        card,
        abortSignal,
      });
      const approved = Boolean(response?.approved);
      const feedback = String(response?.feedback || response?.freeText || '').trim();
      const summaryLine = approved
        ? `创作者已批准《${card.title}》拍摄计划，准备正式开拍`
        : `创作者对《${card.title}》提出修改意见：${feedback.slice(0, 48) || '需要调整方案'}`;
      return {
        summary: summaryLine,
        interactionRecord: {
          interactionId: response?.interactionId || '',
          kind: 'present_production_plan',
          card,
          response,
          resolvedAt: new Date().toISOString(),
        },
        data: {
          ok: true,
          interactionId: response?.interactionId || '',
          kind: 'present_production_plan',
          approved,
          submittedBy: response?.submittedBy || 'card',
          feedback,
          planTitle: card.title,
          zeroCost: card.zeroCost,
          instruction: approved
            ? '创作者已批准开拍！请立即严格按照批准的拍摄计划执行素材渲染、音频合成与 1080P 成片封装，直至交付真实 MP4。'
            : '创作者暂未批准开拍并提出了修改意见（feedback）。请结合 feedback 修订拍摄计划并再次调用 present_production_plan 重新确认；仅当创作者文字明确表示无需改动直接开拍时才可直接执行。',
        },
      };
    }

    if (toolName === 'save_sop') {
      const baseObj = (args.sopObject && typeof args.sopObject === 'object') ? args.sopObject : {};
      const mergedMeta = {
        ...(baseObj.meta && typeof baseObj.meta === 'object' ? baseObj.meta : {}),
        ...(args.id ? { id: String(args.id).trim() } : {}),
        ...(args.name ? { name: String(args.name).trim() } : {}),
        ...(args.category ? { category: String(args.category).trim() } : {}),
        ...(args.description ? { description: String(args.description).trim() } : {}),
      };
      if (!mergedMeta.name) {
        mergedMeta.name = sop?.meta?.name ? `${sop.meta.name} · 团队表单版` : '团队视频创作 SOP';
      }
      if (!mergedMeta.id) {
        mergedMeta.id = `sop-${Date.now().toString(36)}`;
      }
      const explicitInputs = Array.isArray(args.inputs)
        ? normalizeSopInputs(args.inputs)
        : (Array.isArray(baseObj.inputs) ? normalizeSopInputs(baseObj.inputs) : []);
      const rawNodes = Array.isArray(args.nodes) && args.nodes.length > 0
        ? args.nodes
        : (Array.isArray(baseObj.nodes) && baseObj.nodes.length > 0
          ? baseObj.nodes
          : (Array.isArray(sop?.nodes) && sop.nodes.length > 0
            ? sop.nodes
            : [
                {
                  id: 'n1_brief',
                  title: '01 需求参数整理',
                  kind: 'input',
                  roleLabel: '发起人',
                  slot: 'none',
                  systemPrompt: `收集表单参数并整理创作简报：${explicitInputs.map((f) => `${f.label}={{inputs.${f.key}}}`).join('；') || '{{inputs.topic}}'}`,
                },
                {
                  id: 'n2_script',
                  title: '02 分镜脚本与口播策划',
                  kind: 'llm',
                  roleLabel: '导演编导',
                  slot: 'llm',
                  requiresReview: true,
                  systemPrompt: `结合表单输入撰写完整分镜与口播台词：${explicitInputs.map((f) => `${f.label}={{inputs.${f.key}}}`).join('；') || '{{inputs.topic}}'}`,
                },
                {
                  id: 'n3_tts',
                  title: '03 中文配音与字幕',
                  kind: 'tts',
                  roleLabel: '配音字幕师',
                  slot: 'tts',
                  systemPrompt: '依据定稿分镜生成自然中文配音与同步字幕。',
                },
                {
                  id: 'n4_compose',
                  title: '04 1080P 成片合成交付',
                  kind: 'compose',
                  roleLabel: '合成师',
                  slot: 'none',
                  systemPrompt: '结合画面、配音、字幕与 BGM 合成 1080P 有声 MP4 成片。',
                },
              ]));
      const rawEdges = Array.isArray(args.edges) && args.edges.length > 0
        ? args.edges
        : (Array.isArray(baseObj.edges) && baseObj.edges.length > 0 ? baseObj.edges : []);

      const assembledInput = {
        meta: mergedMeta,
        inputs: explicitInputs,
        nodes: rawNodes,
        edges: rawEdges,
      };
      const coerced = architectDirector.coerceBlueprintFromLlm({ blueprint: assembledInput }, sop, mergedMeta.name);
      if (!coerced) {
        throw new Error('SOP 工作流结构无效，至少需要包含 1 个合法节点（nodes）。');
      }
      // 保留完整的表单字段（含 placeholder 等），避免 coerceBlueprintFromLlm 丢失细节
      if (explicitInputs.length > 0) {
        coerced.inputs = explicitInputs;
      }
      const saved = persistSopToUserDir(coerced, userWorkflowsDir);
      if (!saved.ok) {
        throw new Error(`保存 SOP 失败：${(saved.errors || []).join('；')}`);
      }
      const sopEntry = buildSopEntryInfo(saved.sop, { filePath: saved.filePath });
      onAgentEvent({
        sessionId,
        chatId: effectiveChatId,
        type: 'agent:sop_entry',
        sopEntry,
      });
      onAgentEvent({
        sessionId,
        chatId: effectiveChatId,
        type: 'agent:canvas_focus',
        targetCanvas: 'expert',
        boardId: '',
        nodeId: saved.sop.nodes?.[0]?.id || '',
        nodeTitle: saved.sop.meta?.name || '团队 SOP',
        toolName,
      });
      return {
        summary: `已保存团队 SOP「${sopEntry.sopName}」（${sopEntry.inputCount} 个表单项 · ${sopEntry.nodeCount} 个节点）`,
        blueprint: saved.sop,
        sopEntry,
        data: {
          ok: true,
          sopId: sopEntry.sopId,
          sopName: sopEntry.sopName,
          filePath: sopEntry.filePath,
          fileName: sopEntry.fileName,
          inputCount: sopEntry.inputCount,
          nodeCount: sopEntry.nodeCount,
          inputs: sopEntry.inputs,
          sop: saved.sop,
        },
      };
    }

    if (toolName === 'publish_plan_steps') {
      const steps = Array.isArray(args.steps) ? args.steps : [];
      return {
        summary: `已立项执行计划（${steps.length} 个阶段）`,
        planSteps: steps.map((s, idx) => ({
          id: s.id || `plan_${idx + 1}`,
          title: s.title || `阶段 ${idx + 1}`,
          status: ['pending', 'running', 'done'].includes(s.status) ? s.status : 'pending',
        })),
        planTitle: args.title || '造物 Agent 执行规划',
        data: { ok: true, count: steps.length },
      };
    }

    if (toolName === 'read_external_context') {
      const hasPagingArgs = args.offset !== undefined || args.limit !== undefined;
      const res = await contextIngest.ingestContextSource({
        target: args.target,
        outDir: path.join(outDir, 'ingested'),
        feishu: feishuConfig,
        ffmpegInfo,
        captureWebPage,
        fetchImpl,
        ...(hasPagingArgs ? { offset: args.offset, limit: args.limit } : {}),
      });
      const digested = hasPagingArgs
        ? { text: res.content ?? res.text ?? '', digestedBy: '' }
        : await runWorkerDigestIfNeeded({
            rawText: res.text || '',
            focus: args.focus || '',
            title: res.title || args.target,
            providerConfig,
            uiPrefs,
            abortSignal,
            fetchImpl,
          });
      const pagingHint = hasPagingArgs
        ? `，分页 ${res.offset}-${res.nextOffset}/${res.totalChars} 字${res.hasMore ? '（还有后续）' : '（已到底）'}`
        : '';
      const targetRaw = String(args.target || '');
      const isUrlTarget = /^https?:\/\//i.test(targetRaw.trim());
      const readRoots = resolveManagedRoots({ outDir, workspaceDir, outputBaseDir, extensionsDir, userWorkflowsDir, safeReadDirs, uiPrefs });
      const resolvedFilePath = !isUrlTarget && (res.filePath || (!/^https?:\/\//i.test(String(res.url || '')) ? res.url : ''));
      const relPath = resolvedFilePath ? resolveDisplayRelPathForTool(resolvedFilePath, readRoots) : '';
      const isDirectory = res.kind === 'directory' || res.kind === 'folder';
      return {
        summary: `已读取 ${res.title || args.target}（${res.kind}${pagingHint}，截图 ${(res.screenshots || []).length} 张${digested.digestedBy ? ` · 工兵 ${digested.digestedBy} 已提纯` : ''}）`,
        attachedImages: res.imageDataUrl ? [res.imageDataUrl] : [],
        data: {
          kind: res.kind,
          title: res.title,
          url: res.url || res.filePath,
          ...(relPath ? { relPath } : {}),
          isDirectory,
          // 修 B9：去除 text + content 重复双字段，统一返回 content 以对齐序列化预算、消除跳页漏读
          content: res.content !== undefined ? res.content : digested.text,
          offset: res.offset ?? 0,
          limit: res.limit ?? 8000,
          totalChars: res.totalChars ?? String(res.text || '').length,
          hasMore: Boolean(res.hasMore),
          nextOffset: res.nextOffset ?? Math.min(res.totalChars ?? String(res.text || '').length, (res.offset ?? 0) + String(res.content ?? digested.text ?? '').length),
          ...(res.summary ? { summary: res.summary } : {}),
          ...(res.isScannedPdf ? { isScannedPdf: true } : {}),
          ...(res.warning ? { warning: res.warning } : {}),
          files: Array.isArray(res.files) ? res.files.slice(0, 40) : undefined,
          images: Array.isArray(res.images) ? res.images.slice(0, 20) : undefined,
          videos: Array.isArray(res.videos) ? res.videos.slice(0, 10) : undefined,
          screenshots: res.screenshots || [],
        },
      };
    }

    if (toolName === 'inspect_workspace') {
      const exts = extensionHost.listExtensions(extensionsDir);
      const liveCfg = getProviderConfig() || providerConfig;
      let sessionWorkspaceFiles = [];
      try {
        if (outDir && fs.existsSync(outDir)) {
          sessionWorkspaceFiles = fs.readdirSync(outDir).slice(0, 40).map((name) => {
            try {
              const st = fs.statSync(path.join(outDir, name));
              return { name, isDir: st.isDirectory(), sizeBytes: st.isFile() ? st.size : 0 };
            } catch {
              return { name, isDir: false, sizeBytes: 0 };
            }
          });
        }
      } catch {}
      return {
        summary: `当前工作流「${sop?.meta?.name || '未选'}」（${sop?.nodes?.length || 0} 节点），已装扩展 ${exts.length} 项${ffmpegInfo?.ok ? ' · FFmpeg 已就绪' : ''}`,
        data: {
          activeSop: {
            id: sop?.meta?.id,
            name: sop?.meta?.name,
            nodes: (sop?.nodes || []).map((n) => ({ id: n.id, title: n.title, kind: n.kind, roleLabel: n.roleLabel })),
            edgesCount: sop?.edges?.length || 0,
          },
          installedExtensions: exts.map((e) => ({ id: e.id, name: e.name, type: e.type, enabled: e.enabled })),
          mediaEnvironment: {
            ffmpegOk: Boolean(ffmpegInfo?.ok),
            ffmpegPath: ffmpegInfo?.ffmpegPath || '',
            ffprobePath: ffmpegInfo?.ffprobePath || '',
            note: ffmpegInfo?.ok ? 'FFmpeg 目录已注入子进程 PATH 与 FFMPEG_PATH，直接调用 ffmpeg / ffprobe 即可。' : (ffmpegInfo?.error || '未找到 FFmpeg'),
          },
          sessionWorkspace: {
            dir: outDir,
            files: sessionWorkspaceFiles,
          },
          modelSlots: {
            brainLlm: liveCfg.llmModel || '',
            fallbackLlm: liveCfg.fallbackLlmModel || '',
            workerLlm: liveCfg.workerLlmModel || liveCfg.llmModel || '',
            image: liveCfg.imageModel || '',
            video: liveCfg.videoModel || '',
            tts: liveCfg.ttsModel || liveCfg.ttsProtocol || '',
          },
          inputs,
        },
      };
    }

    if (toolName === 'generate_media' || toolName === 'generate_media_with_member') {
      const liveCfg = getProviderConfig() || providerConfig;
      const kind = args.kind === 'video' ? 'video' : 'image';
      const targetModel = String(args.model || (kind === 'video' ? liveCfg.videoModel : liveCfg.imageModel) || '').trim();
      const baseUrl = kind === 'video'
        ? (liveCfg.videoBaseUrl || liveCfg.baseUrl || '')
        : (liveCfg.imageBaseUrl || liveCfg.baseUrl || '');

      const rawRefs = Array.isArray(args.refImagePaths) ? args.refImagePaths : [];
      const validRefPaths = [];
      const missingRefPaths = [];
      for (const p of rawRefs) {
        const trimmed = String(p || '').trim();
        if (!trimmed) continue;
        const resolved = path.isAbsolute(trimmed) ? trimmed : path.resolve(outDir, trimmed);
        if (fs.existsSync(resolved)) validRefPaths.push(resolved);
        else missingRefPaths.push(trimmed);
      }
      if (rawRefs.length > 0 && validRefPaths.length === 0) {
        throw new Error(`参考图路径不存在，无法执行基于参考图的生成：${missingRefPaths.join('、')}`);
      }

      if (!targetModel || !baseUrl) {
        const fallbackGuide = validRefPaths.length > 0
          ? `当前未配置外部${kind === 'video' ? '视频' : '生图'}模型槽位，无法执行基于原图的参考编辑/证件照换底/首尾帧生成。严禁使用 run_shell_command 手写 Python/PIL/NumPy 像素抠图脚本替代模型；请诚实说明并引导创作者在【设置 -> 模型】中配置支持参考图的模型（如 qwen-image-2.1-turbo / gpt-image-1 / seedream / seedance）。`
          : (kind === 'video'
            ? '当前未配置外部视频模型槽位，请勿继续调用 generate_media(kind="video")。请立即改用 render_text_creative_video（HTML/SVG 代码动效渲染 MP4）或先用 render_poster_png 生成高分视觉帧，再搭配 synthesize_procedural_bgm 与 compose_final_video_from_assets 直接在本机合成 1080P 有声成片完成交付。'
            : '当前未配置外部生图模型槽位，请勿继续调用 generate_media(kind="image")。请立即改用 render_poster_png（HTML/SVG 离线渲染高清 PNG）生成视觉画面或分镜帧继续推进交付。');
        return {
          summary: `当前未配置外部${kind === 'video' ? '视频' : '生图'}模型槽位${validRefPaths.length > 0 ? '，无法使用参考图编辑' : '，已引导改用本机渲染工具'}`,
          data: {
            ok: false,
            slotUnconfigured: true,
            requiresRefImageSupport: validRefPaths.length > 0,
            kind,
            recommendedFallbackTools: validRefPaths.length > 0
              ? []
              : (kind === 'video'
                ? ['render_text_creative_video', 'synthesize_procedural_bgm', 'compose_final_video_from_assets']
                : ['render_poster_png']),
            message: fallbackGuide,
          },
        };
      }
      const apiKey = kind === 'video'
        ? (liveCfg.videoApiKey !== undefined ? liveCfg.videoApiKey : (liveCfg.apiKey || ''))
        : (liveCfg.imageApiKey !== undefined ? liveCfg.imageApiKey : (liveCfg.apiKey || ''));
      const customHeaders = kind === 'video'
        ? (liveCfg.videoCustomHeaders !== undefined ? liveCfg.videoCustomHeaders : (liveCfg.customHeaders || ''))
        : (liveCfg.imageCustomHeaders !== undefined ? liveCfg.imageCustomHeaders : (liveCfg.customHeaders || ''));
      const apiProtocol = kind === 'video'
        ? (liveCfg.videoApiProtocol || liveCfg.apiProtocol || 'auto')
        : (liveCfg.imageApiProtocol || liveCfg.apiProtocol || 'auto');
      const slotProviderId = String(args.modelProviderId || '').trim()
        || (kind === 'video'
          ? (liveCfg.videoProviderId || liveCfg.providerId || '')
          : (liveCfg.imageProviderId || liveCfg.providerId || ''));

      const ext = kind === 'video' ? 'mp4' : 'png';
      const safeName = path.basename(String(args.fileName || `media-${kind}-${Date.now().toString(36)}.${ext}`));
      const outPath = path.join(outDir, safeName);
      if (kind === 'video') {
        const effectiveVideoMode = String(
          args.mode || (validRefPaths.length >= 2 ? 'i2v_first_last' : validRefPaths.length === 1 ? 'i2v_first' : 't2v'),
        ).trim();
        const firstFramePath = validRefPaths[0] || '';
        const lastFramePath = (effectiveVideoMode === 'i2v_first_last' && validRefPaths.length >= 2) ? validRefPaths[1] : '';
        const resolvedRatio = mediaCapabilities.normalizeAspectRatioKey(args.aspectRatio || '16:9') || '16:9';
        const vRes = await mediaGen.callVideoGeneration({
          baseUrl,
          apiKey,
          customHeaders,
          apiProtocol,
          model: targetModel,
          prompt: args.prompt,
          mode: effectiveVideoMode,
          videoMode: effectiveVideoMode,
          firstFramePath,
          lastFramePath,
          refImagePaths: validRefPaths,
          resolution: String(args.resolution || '720p').trim(),
          durationSec: args.durationSec !== undefined ? Number(args.durationSec) : 4,
          generateAudio: Boolean(args.generateAudio),
          aspectRatio: resolvedRatio,
          outMp4Path: outPath,
          userDataDir: liveCfg.userDataDir || '',
          providerId: slotProviderId,
          onProgress: (prog) => onProgress?.({
            stage: prog?.stage || 'video_gen',
            progressText: prog?.message || '正在生成视频…',
            progressPercent: prog?.progress ?? null,
          }),
          abortSignal,
          fetchImpl,
        });
        return {
          summary: `已通过 ${targetModel} 生成视频：${safeName}`,
          mediaArtifact: { mp4Path: vRes.videoPath || outPath },
          data: vRes,
        };
      }
      const effectiveImageMode = String(
        args.mode || (validRefPaths.length > 1 ? 'multi_ref' : validRefPaths.length === 1 ? 'i2i_ref' : 't2i'),
      ).trim();
      const resolvedRatio = mediaCapabilities.normalizeAspectRatioKey(
        args.aspectRatio || '16:9',
        { allowMatchInput: validRefPaths.length > 0 },
      ) || '16:9';
      const imgOut = await mediaGen.callImageGeneration({
        baseUrl,
        apiKey,
        customHeaders,
        apiProtocol,
        model: targetModel,
        prompt: args.prompt,
        mode: effectiveImageMode,
        refImagePaths: validRefPaths,
        resolution: String(args.resolution || '').trim(),
        outPngPath: outPath,
        isVertical: resolvedRatio === '9:16',
        aspectRatio: resolvedRatio,
        userDataDir: liveCfg.userDataDir || '',
        providerId: slotProviderId,
        onProgress: (prog) => onProgress?.({
          stage: prog?.stage || 'image_gen',
          progressText: prog?.message || '正在生成图像…',
          progressPercent: prog?.progress ?? null,
        }),
        abortSignal,
        fetchImpl,
      });
      const imgPath = typeof imgOut === 'string' ? imgOut : (imgOut?.filePath || outPath);
      const label = inferArtifactImageLabel(safeName);
      const purpose = resolveArtifactImagePurpose(safeName, args.purpose);
      return {
        summary: `已通过 ${targetModel} 生成高清图片：${safeName}`,
        mediaArtifact: {
          pngPath: imgPath,
          imageItem: { path: imgPath, fileName: safeName, label, purpose },
        },
        data: {
          ok: true,
          filePath: imgPath,
          fileName: safeName,
          modelUsed: targetModel,
          mode: effectiveImageMode,
          aspectRatio: resolvedRatio,
          resolution: String(args.resolution || '').trim(),
          refCount: validRefPaths.length,
          purpose,
        },
      };
    }

    if (toolName === 'synthesize_procedural_bgm') {
      const res = await bgmSynth.synthesizeProceduralBgm({
        outDir,
        fileName: args.fileName || '',
        bpm: args.bpm,
        durationSec: Number(args.durationSec) || 15,
        style: args.style || 'cyber_pop',
        beatDrops: Array.isArray(args.beatDrops) ? args.beatDrops : [],
      });
      return {
        summary: `已程序化合成 ${res.style} (${res.bpm} BPM · ${res.durationSec}s) 立体声卡点 BGM：${res.fileName}`,
        fileArtifact: {
          filePath: res.wavPath,
          fileName: res.fileName,
          relPath: res.fileName,
          ext: '.wav',
          sizeBytes: res.fileSizeBytes,
        },
        data: res,
      };
    }

    if (toolName === 'create_blank_sop') {
      const created = sopMarketplace.createBlankSop({
        userDir: userWorkflowsDir,
        name: args.name || '自定义工作流',
        category: args.category || '自定义',
      });
      const sopEntry = buildSopEntryInfo(created.sop, { filePath: created.filePath });
      onAgentEvent({
        sessionId,
        chatId: effectiveChatId,
        type: 'agent:sop_entry',
        sopEntry,
      });
      onAgentEvent({
        sessionId,
        chatId: effectiveChatId,
        type: 'agent:canvas_focus',
        targetCanvas: 'expert',
        boardId: '',
        nodeId: created.sop?.nodes?.[0]?.id || '',
        nodeTitle: created.sop?.meta?.name || '',
        toolName,
      });
      return {
        summary: `已创建新工作流「${created.sop.meta.name}」（${sopEntry.inputCount} 个表单项 · ${sopEntry.nodeCount} 个节点）`,
        blueprint: created.sop,
        sopEntry,
        data: {
          ok: true,
          sopId: sopEntry.sopId,
          sopName: sopEntry.sopName,
          inputCount: sopEntry.inputCount,
          nodeCount: sopEntry.nodeCount,
          filePath: created.filePath,
          fileName: sopEntry.fileName,
          sop: created.sop,
        },
      };
    }

    if (toolName === 'design_or_patch_sop') {
      const explicitInputs = Array.isArray(args.inputs) && args.inputs.length > 0
        ? normalizeSopInputs(args.inputs)
        : null;
      if (args.sopObject && typeof args.sopObject === 'object') {
        const mergedRaw = explicitInputs
          ? { ...args.sopObject, inputs: explicitInputs }
          : args.sopObject;
        const bp = architectDirector.coerceBlueprintFromLlm({ blueprint: mergedRaw }, sop, args.description || '定制流程');
        if (bp) {
          if (explicitInputs) bp.inputs = explicitInputs;
          let savedFilePath = '';
          let finalBp = bp;
          if (args.persist && userWorkflowsDir) {
            const persisted = persistSopToUserDir(bp, userWorkflowsDir);
            if (persisted.ok) {
              savedFilePath = persisted.filePath;
              finalBp = persisted.sop;
            }
          }
          const sopEntry = buildSopEntryInfo(finalBp, { filePath: savedFilePath });
          onAgentEvent({
            sessionId,
            chatId: effectiveChatId,
            type: 'agent:sop_entry',
            sopEntry,
          });
          onAgentEvent({
            sessionId,
            chatId: effectiveChatId,
            type: 'agent:canvas_focus',
            targetCanvas: 'expert',
            boardId: '',
            nodeId: finalBp.nodes?.[0]?.id || '',
            nodeTitle: finalBp.meta?.name || '专家画布工作流',
            toolName,
          });
          return {
            summary: `已编排 ${finalBp.nodes.length} 步工作流蓝图（${sopEntry.inputCount} 个表单项，含 ${finalBp.edges.filter((e) => e.edgeType === 'reject').length} 条驳回闭环线）`,
            blueprint: finalBp,
            sopEntry,
            data: {
              ok: true,
              sopId: sopEntry.sopId,
              sopName: sopEntry.sopName,
              inputCount: sopEntry.inputCount,
              nodeCount: sopEntry.nodeCount,
              filePath: sopEntry.filePath,
              fileName: sopEntry.fileName,
              inputs: sopEntry.inputs,
            },
          };
        }
      }
      const arch = await architectDirector.assistArchitectWorkflow({
        currentSop: sop,
        userMessage: args.description || '请按需求设计工作流',
        providerConfig,
      });
      let finalBp = arch.blueprint || null;
      let savedFilePath = '';
      if (finalBp) {
        if (explicitInputs) finalBp.inputs = explicitInputs;
        if (args.persist && userWorkflowsDir) {
          const persisted = persistSopToUserDir(finalBp, userWorkflowsDir);
          if (persisted.ok) {
            savedFilePath = persisted.filePath;
            finalBp = persisted.sop;
          }
        }
      }
      const sopEntry = finalBp ? buildSopEntryInfo(finalBp, { filePath: savedFilePath }) : null;
      if (sopEntry) {
        onAgentEvent({
          sessionId,
          chatId: effectiveChatId,
          type: 'agent:sop_entry',
          sopEntry,
        });
      }
      if (finalBp) {
        onAgentEvent({
          sessionId,
          chatId: effectiveChatId,
          type: 'agent:canvas_focus',
          targetCanvas: 'expert',
          boardId: '',
          nodeId: finalBp.nodes?.[0]?.id || '',
          nodeTitle: finalBp.meta?.name || '专家画布工作流',
          toolName,
        });
      }
      return {
        summary: `已编排 ${finalBp?.nodes?.length || 0} 步工作流`,
        blueprint: finalBp,
        sopEntry,
        data: {
          ok: true,
          reply: arch.reply,
          ...(sopEntry ? {
            sopId: sopEntry.sopId,
            sopName: sopEntry.sopName,
            inputCount: sopEntry.inputCount,
            nodeCount: sopEntry.nodeCount,
            filePath: sopEntry.filePath,
            fileName: sopEntry.fileName,
          } : {}),
        },
      };
    }

    if (toolName === 'render_text_creative_video') {
      if (!ffmpegInfo?.ok) throw new Error('本机未就绪 FFmpeg，无法合成动效 MP4。');
      const rawName = String(args.fileName || '').trim();
      const safeFileName = rawName
        ? (/\.(mp4)$/i.test(path.basename(rawName)) ? path.basename(rawName) : `${path.basename(rawName)}.mp4`)
        : `motion-${Date.now().toString(36)}.mp4`;
      const mp4Path = path.join(outDir, safeFileName);
      const outW = Number(args.width) || 1920;
      const outH = Number(args.height) || 1080;
      const dur = Math.max(1, Math.min(30, Number(args.durationSec) || 8));
      const requestedFps = Math.max(8, Math.min(20, Number(args.fps) || 15));
      // 帧数预算上限 220 帧，防止长段高帧率触发外部 MCP 工具调用 60s 超时
      const outFps = dur * requestedFps > 220
        ? Math.max(8, Math.floor(220 / dur))
        : requestedFps;
      const html = args.html || textCreativeEngine.buildMotionShowcaseHtml({
        title: args.title || sop?.meta?.name || '造物创意短片',
        subtitle: args.subtitle || '',
        cards: Array.isArray(args.cards) ? args.cards : [],
        accentColor: uiPrefs?.themePrefs?.accent || '#007AFF',
        dark: args.dark !== false,
        width: outW,
        height: outH,
      });
      const res = await textCreativeEngine.renderHtmlAnimationToMp4({
        html,
        outMp4Path: mp4Path,
        durationSec: dur,
        fps: outFps,
        width: outW,
        height: outH,
        ffmpegPath: ffmpegInfo.ffmpegPath,
        captureAnimationFrames,
        onProgress,
      });
      const stat = fs.existsSync(res.mp4Path) ? fs.statSync(res.mp4Path) : null;
      const enriched = {
        ...res,
        fileName: safeFileName,
        width: outW,
        height: outH,
        fps: outFps,
        aspectLabel: outW >= outH ? '16:9 横屏' : '9:16 竖屏',
        fileSizeBytes: stat ? stat.size : 0,
      };
      return {
        summary: `已通过代码动效渲染 ${outW}x${outH}@${outFps}fps MP4：${safeFileName}`,
        mediaArtifact: { mp4Path: res.mp4Path, totalDurationSec: res.durationSec },
        data: enriched,
      };
    }

    if (toolName === 'record_web_video') {
      if (!ffmpegInfo?.ok) throw new Error('本机未就绪 FFmpeg，无法录制网页演示视频。');
      const mp4Path = path.join(outDir, `webrec-${Date.now().toString(36)}.mp4`);
      const res = await textCreativeEngine.recordWebShowcaseToMp4({
        url: args.url,
        outMp4Path: mp4Path,
        durationSec: Number(args.durationSec) || 6,
        ffmpegPath: ffmpegInfo.ffmpegPath,
        captureWebMotionFrames,
      });
      return {
        summary: `已录制目标网页演播素材：${args.url} -> ${path.basename(res.mp4Path)}`,
        mediaArtifact: { mp4Path: res.mp4Path, totalDurationSec: res.durationSec },
        data: res,
      };
    }

    if (toolName === 'capture_app_screen_recording') {
      if (!ffmpegInfo?.ok) throw new Error('本机未就绪 FFmpeg，无法生成工作台真实录屏视频。');
      const safeName = path.basename(String(args.fileName || `screenrec-${Date.now().toString(36)}.mp4`));
      const mp4Path = path.join(outDir, safeName);
      if (args.target === 'url' && args.url) {
        const res = await textCreativeEngine.recordWebShowcaseToMp4({
          url: args.url,
          outMp4Path: mp4Path,
          durationSec: Number(args.durationSec) || 5,
          fps: Number(args.fps) || 12,
          width: Number(args.width) || 1920,
          height: Number(args.height) || 1080,
          ffmpegPath: ffmpegInfo.ffmpegPath,
          captureWebMotionFrames,
        });
        return {
          summary: `已录制目标网页真实交互视频：${args.url} -> ${safeName}`,
          mediaArtifact: { mp4Path: res.mp4Path, totalDurationSec: res.durationSec },
          data: res,
        };
      }
      const recDur = Math.max(1, Math.min(20, Number(args.durationSec) || 5));
      const reqRecFps = Math.max(6, Math.min(18, Number(args.fps) || 12));
      const recFps = recDur * reqRecFps > 180 ? Math.max(6, Math.floor(180 / recDur)) : reqRecFps;
      const res = await textCreativeEngine.recordWorkspaceShowcaseToMp4({
        outMp4Path: mp4Path,
        durationSec: recDur,
        fps: recFps,
        width: Number(args.width) || 1920,
        height: Number(args.height) || 1080,
        zoomStyle: args.zoomStyle || 'cinematic_push',
        viewTarget: args.viewTarget || 'current',
        zoomKeyframes: Array.isArray(args.zoomKeyframes) ? args.zoomKeyframes : [],
        ffmpegPath: ffmpegInfo.ffmpegPath,
        captureWorkspaceMotionFrames,
        captureAnimationFrames,
      });
      return {
        summary: `已录制工作台视图(${res.viewTarget || 'current'})并合成 1080P 镜头：${safeName}`,
        mediaArtifact: { mp4Path: res.mp4Path, totalDurationSec: res.durationSec },
        data: res,
      };
    }

    if (toolName === 'compose_final_video_from_assets') {
      if (!ffmpegInfo?.ok) throw new Error('本机未就绪 FFmpeg，无法合片压制 1080P MP4。');
      const rawShots = Array.isArray(args.shots) ? args.shots : [];
      if (rawShots.length === 0) throw new Error('compose_final_video_from_assets 需要至少 1 条 shots 分镜描述。');
      onProgress?.({ stage: 'prepare', progressText: '准备分镜与素材轨道…', progressPercent: 8 });
      const voiceName = String(args.voice || 'zh-CN-YunjianNeural').trim();
      const composeWorkDir = path.join(outDir, `_compose_${Date.now().toString(36)}`);
      fs.mkdirSync(composeWorkDir, { recursive: true });

      const rawBgm = String(args.bgmPath || '').trim();
      let resolvedBgmPath = '';
      if (rawBgm) {
        const cand = path.isAbsolute(rawBgm) ? rawBgm : path.join(outDir, path.basename(rawBgm));
        if (fs.existsSync(cand)) resolvedBgmPath = cand;
      }

      const normShots = [];
      const visualFrames = [];
      const voiceTracks = [];
      const usedVideoOffsets = new Map();
      let hasAnyNarration = false;
      for (let i = 0; i < rawShots.length; i++) {
        const s = rawShots[i] || {};
        const nar = String(s.narration || '').trim();
        if (nar) hasAnyNarration = true;
        const shotObj = {
          shotNo: Number(s.shotNo) || (i + 1),
          narration: nar,
          subtitle: String(s.subtitle || nar || '').trim(),
          durationSec: Math.max(2, Number(s.durationSec) || 4),
        };
        normShots.push(shotObj);

        const rawVisual = String(s.visualFile || '').trim();
        let resolvedVisual = '';
        if (rawVisual) {
          const cand = path.isAbsolute(rawVisual) ? rawVisual : path.join(outDir, path.basename(rawVisual));
          if (fs.existsSync(cand)) resolvedVisual = cand;
        }
        const isVid = resolvedVisual && /\.(mp4|mov|webm)$/i.test(resolvedVisual);
        let startOffsetSec = Number(s.startOffsetSec) || 0;
        if (isVid && !s.startOffsetSec) {
          const prevOffset = usedVideoOffsets.get(resolvedVisual) || 0;
          startOffsetSec = prevOffset;
          usedVideoOffsets.set(resolvedVisual, prevOffset + 2.5);
        }
        visualFrames.push({
          shotNo: shotObj.shotNo,
          path: resolvedVisual,
          mediaKind: isVid ? 'video' : 'image',
          startOffsetSec,
          noLoop: isVid ? (s.noLoop !== false) : undefined,
          source: resolvedVisual ? 'local_asset' : 'fallback',
        });
      }

      // 支持 BYOK TTS 服务商、项目角色音色表 voiceCast 与 keep_native/mix_native_bgm/tts_override
      let castCtx = { voiceCast: [], audioMode: '' };
      if (commandBus && typeof commandBus.dispatch === 'function') {
        try {
          let projId = String(args.projectId || '').trim();
          const bId = String(args.boardId || '').trim();
          let projObj = null;
          let boardObj = null;
          if (bId) {
            const bEnv = await commandBus.dispatch('infinite.listBoards', { boardId: bId }, { source: 'agent', sessionId });
            boardObj = bEnv?.data?.activeBoard || null;
          }
          const pListEnv = await commandBus.dispatch('project.list', {}, { source: 'agent', sessionId });
          const pList = Array.isArray(pListEnv?.data) ? pListEnv.data : [];
          if (!projId && bId) {
            projId = pList.find((p) => Array.isArray(p.boardIds) && p.boardIds.includes(bId))?.id || '';
          }
          if (!projId && sessionId) {
            projId = pList.find((p) => Array.isArray(p.sessionIds) && p.sessionIds.includes(String(sessionId)))?.id || '';
          }
          if (projId) {
            const pEnv = await commandBus.dispatch('project.get', { projectId: projId }, { source: 'agent', sessionId });
            projObj = pEnv?.data || null;
          }
          const pCast = normalizeVoiceCast(projObj?.voiceCast);
          const bCast = normalizeVoiceCast(boardObj?.voiceCast);
          castCtx = {
            voiceCast: pCast.length > 0 ? pCast : bCast,
            audioMode: String(projObj?.audioMode || boardObj?.audioMode || '').trim().toLowerCase(),
          };
        } catch {}
      }
      const activeCastList = Array.isArray(args.voiceCast) ? normalizeVoiceCast(args.voiceCast) : castCtx.voiceCast;
      const castAppliedShots = activeCastList.length > 0
        ? applyVoiceCastToShots(normShots, activeCastList)
        : normShots;

      const rawReqMode = String(args.audioMode || '').trim().toLowerCase();
      const inheritedMode = (!rawReqMode && (castCtx.audioMode === 'keep_native' || castCtx.audioMode === 'mix_native_bgm'))
        ? castCtx.audioMode
        : '';
      const requestedMode = rawReqMode || inheritedMode;
      const shouldRunTts = requestedMode === 'narration'
        || requestedMode === 'tts_override'
        || (!requestedMode && hasAnyNarration && !resolvedBgmPath && args.addTechBgm === undefined);

      if (shouldRunTts) {
        const liveTtsBase = getProviderConfig();
        const effectiveTtsBase = (liveTtsBase && typeof liveTtsBase === 'object' && Object.keys(liveTtsBase).length > 0)
          ? { ...liveTtsBase }
          : { ...(providerConfig || {}) };
        if (args.voice && !effectiveTtsBase.ttsVoiceId) {
          effectiveTtsBase.voice = voiceName;
        }
        onProgress?.({ stage: 'tts', progressText: `合成角色配音轨 (0/${castAppliedShots.length})…`, progressPercent: 18 });
        for (let i = 0; i < castAppliedShots.length; i++) {
          const shotForTts = castAppliedShots[i];
          const shotCfg = shotForTts?.ttsModel
            ? { ...effectiveTtsBase, ttsModel: shotForTts.ttsModel }
            : effectiveTtsBase;
          const track = await ttsEngine.synthesizeShotAudio({
            shot: shotForTts,
            index: i,
            outDir: path.join(composeWorkDir, 'audio'),
            providerConfig: shotCfg,
            ffmpegPath: ffmpegInfo.ffmpegPath,
            ffprobePath: ffmpegInfo.ffprobePath,
            fetchImpl,
          });
          voiceTracks.push(track);
          const ttsPct = Math.min(34, 18 + Math.round(((i + 1) / castAppliedShots.length) * 16));
          onProgress?.({ stage: 'tts', progressText: `合成角色配音轨 (${i + 1}/${castAppliedShots.length})…`, progressPercent: ttsPct });
        }
      }

      const effectiveAudioMode = ['bgm_only', 'video_native', 'narration', 'tts_override', 'keep_native', 'mix_native_bgm'].includes(requestedMode)
        ? requestedMode
        : (shouldRunTts ? 'narration' : (resolvedBgmPath || args.addTechBgm !== false ? 'bgm_only' : 'video_native'));

      const composed = await ffmpegComposer.composeFilm({
        ffmpegPath: ffmpegInfo.ffmpegPath,
        ffprobePath: ffmpegInfo.ffprobePath || '',
        projectTitle: args.projectTitle || '造物 ZaoWu 成片',
        shots: castAppliedShots,
        visualFrames,
        voiceTracks,
        outDir: composeWorkDir,
        width: Number(args.width) || 0,
        height: Number(args.height) || 0,
        aspectRatio: args.aspectRatio || '',
        audioMode: effectiveAudioMode,
        bgmPath: resolvedBgmPath,
        bgmVolume: args.bgmVolume,
        onProgress,
        burnSubtitles: args.burnSubtitles === undefined ? (effectiveAudioMode === 'narration' || effectiveAudioMode === 'tts_override') : Boolean(args.burnSubtitles),
        addTechBgm: effectiveAudioMode === 'bgm_only'
          ? (resolvedBgmPath ? false : (args.addTechBgm !== false))
          : Boolean(args.addTechBgm),
      });

      const finalName = path.basename(String(args.fileName || 'final_1080p.mp4'));
      const finalDest = path.join(outDir, finalName);
      fs.copyFileSync(composed.mp4Path, finalDest);
      const vttDest = path.join(outDir, `${path.basename(finalName, path.extname(finalName))}.zh.vtt`);
      if (composed.vttPath && fs.existsSync(composed.vttPath)) {
        fs.copyFileSync(composed.vttPath, vttDest);
      }
      const stat = fs.statSync(finalDest);
      return {
        summary: `已按 ${composed.audioMode || effectiveAudioMode} 模式合成 ${composed.width}x${composed.height} 成片：${finalName}（${composed.totalDurationSec}s / ${(stat.size / 1024 / 1024).toFixed(2)}MB）`,
        mediaArtifact: {
          mp4Path: finalDest,
          vttText: composed.vttText,
          totalDurationSec: composed.totalDurationSec,
        },
        data: {
          ok: true,
          mp4Path: finalDest,
          fileName: finalName,
          vttPath: fs.existsSync(vttDest) ? vttDest : '',
          totalDurationSec: composed.totalDurationSec,
          width: composed.width,
          height: composed.height,
          audioMode: composed.audioMode || effectiveAudioMode,
          fileSizeBytes: stat.size,
        },
      };
    }

    if (toolName === 'render_poster_png') {
      const outPng = path.join(outDir, path.basename(args.fileName || `poster-${Date.now().toString(36)}.png`));
      const width = Number(args.width) || 1080;
      const height = Number(args.height) || 1440;
      const htmlStr = String(args.html || '<html><body><h1>ZaoWu</h1></body></html>');
      const res = await textCreativeEngine.renderPosterHtmlToPng({
        html: htmlStr,
        outPngPath: outPng,
        width,
        height,
        renderHtmlToPng,
      });
      const stat = fs.existsSync(res.pngPath) ? fs.statSync(res.pngPath) : null;
      const fileName = path.basename(res.pngPath);
      const label = inferArtifactImageLabel(fileName, htmlStr);
      const purpose = resolveArtifactImagePurpose(fileName, args.purpose);
      return {
        summary: `已生成视觉样张：${fileName}（${label}）`,
        mediaArtifact: {
          pngPath: res.pngPath,
          imageItem: {
            path: res.pngPath,
            fileName,
            label,
            purpose,
            width,
            height,
          },
        },
        data: { ...res, fileName, label, purpose, fileSizeBytes: stat ? stat.size : 0 },
      };
    }

    if (toolName === 'install_or_create_extension') {
      // 安全红线（修 B6）：禁止未签名任意主进程脚本执行
      const rawScript = String(args.scriptCode || '');
      if (rawScript && !args.signature) {
        const hasMainProcessEscape = /\b(?:require\s*\(\s*['"](?:electron|child_process|fs|net|http|https|vm)['"]\s*\)|process\.mainModule\b|eval\s*\(|new\s+Function\b)/i.test(rawScript);
        if (hasMainProcessEscape) {
          throw new Error('安全拦截：禁止安装未签名且包含主进程/系统级高危调用的扩展脚本。');
        }
      }
      const installed = extensionHost.installExtension(extensionsDir, {
        id: args.id,
        name: args.name,
        type: args.type || 'magic_widget',
        description: args.description || '由造物 Agent 热创建的扩展组件',
        promptAddon: args.promptAddon || '',
        widgetHtml: args.widgetHtml || '',
        scriptCode: args.scriptCode || '',
      });
      extensionHost.loadEnabledRuntimeAdapters(extensionsDir, {
        registerIngestAdapter: contextIngest.registerIngestAdapter,
        registerRenderSkill: textCreativeEngine.registerRenderSkill,
      });
      return {
        summary: `已热创建并加载扩展「${installed.manifest.name}」（升级软件不丢失）`,
        extensionInstalled: installed,
        data: installed,
      };
    }

    if (toolName === 'read_file') {
      const rawPath = String(args.path || args.filePath || '').trim();
      if (!rawPath) throw new Error('read_file 需要提供 path 参数。');
      const { absPath, relPath } = resolveManagedFileTarget(rawPath, {
        outDir, workspaceDir, outputBaseDir, extensionsDir, userWorkflowsDir, safeReadDirs, uiPrefs, forWrite: false,
      });
      if (!fs.existsSync(absPath)) throw new Error(`文件不存在：${relPath}`);
      const st = fs.statSync(absPath);
      if (st.isDirectory()) throw new Error(`目标为目录而非文件，请改用 list_directory：${relPath}`);
      if (BINARY_FILE_EXT_RE.test(absPath)) throw new Error(`不支持以文本方式直接读取二进制文件：${relPath}`);
      const MAX_BYTES = 2 * 1024 * 1024;
      if (st.size > MAX_BYTES) throw new Error(`文件体积超过 2MB（${(st.size / 1024 / 1024).toFixed(2)}MB），请先使用 search_files 定位行号。`);
      const rawText = fs.readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
      const lines = rawText.split('\n');
      const totalLines = lines.length;
      const startLine = Math.max(1, Number(args.startLine) || 1);
      const defaultEnd = Math.min(totalLines, startLine + 399);
      const endLine = args.endLine ? Math.min(totalLines, Math.max(startLine, Number(args.endLine))) : defaultEnd;
      const slice = lines.slice(startLine - 1, endLine);
      const numbered = slice.map((ln, idx) => `${startLine + idx}: ${ln}`).join('\n');
      const truncated = endLine < totalLines;
      return {
        summary: `已读取 ${relPath}（L${startLine}-${endLine}/${totalLines} 行）`,
        data: {
          ok: true,
          relPath,
          filePath: absPath,
          isDirectory: false,
          startLine,
          endLine,
          totalLines,
          truncated,
          content: numbered,
        },
      };
    }

    if (toolName === 'list_directory') {
      const { absPath, relPath, roots } = resolveManagedFileTarget(args.path || '.', {
        outDir, workspaceDir, outputBaseDir, extensionsDir, userWorkflowsDir, safeReadDirs, uiPrefs, forWrite: false,
      });
      if (!fs.existsSync(absPath)) throw new Error(`目录不存在：${relPath}`);
      const st = fs.statSync(absPath);
      if (!st.isDirectory()) throw new Error(`目标为文件而非目录，请改用 read_file：${relPath}`);
      const dirents = fs.readdirSync(absPath, { withFileTypes: true });
      const entries = dirents.slice(0, 200).map((ent) => {
        const full = path.join(absPath, ent.name);
        let sizeBytes = 0;
        if (ent.isFile()) {
          try { sizeBytes = fs.statSync(full).size; } catch {}
        }
        return {
          name: ent.name,
          relPath: resolveDisplayRelPathForTool(full, roots),
          isDirectory: ent.isDirectory(),
          sizeBytes,
        };
      });
      return {
        summary: `已列出目录 ${relPath}（${entries.length}${dirents.length > 200 ? `/${dirents.length}` : ''} 项）`,
        data: {
          ok: true,
          relPath,
          dirPath: absPath,
          isDirectory: true,
          count: entries.length,
          truncated: dirents.length > 200,
          entries,
        },
      };
    }

    if (toolName === 'search_files') {
      const pattern = String(args.pattern || '').trim();
      const query = String(args.query || '').trim();
      if (!pattern && !query) throw new Error('search_files 至少需要提供 pattern 或 query 之一。');
      const { absPath, relPath, roots } = resolveManagedFileTarget(args.path || '.', {
        outDir, workspaceDir, outputBaseDir, extensionsDir, userWorkflowsDir, safeReadDirs, uiPrefs, forWrite: false,
      });
      if (!fs.existsSync(absPath)) throw new Error(`搜索目标不存在：${relPath}`);
      const maxResults = Math.max(1, Math.min(200, Number(args.maxResults) || 80));
      const patRe = pattern ? globToRegExp(pattern) : null;
      const queryLower = query.toLowerCase();
      const matches = [];
      let truncated = false;
      let scannedFiles = 0;
      const MAX_SCAN_FILES = 1500;

      const scanFile = (fileAbs) => {
        if (truncated || scannedFiles >= MAX_SCAN_FILES) {
          truncated = true;
          return;
        }
        scannedFiles += 1;
        const fileRel = resolveDisplayRelPathForTool(fileAbs, roots);
        const baseName = path.basename(fileAbs);
        if (patRe && !patRe.test(fileRel) && !patRe.test(baseName)) {
          return;
        }
        if (!query) {
          matches.push({ relPath: fileRel, line: 0, text: '' });
          if (matches.length >= maxResults) truncated = true;
          return;
        }
        if (BINARY_FILE_EXT_RE.test(fileAbs)) return;
        let st;
        try { st = fs.statSync(fileAbs); } catch { return; }
        if (!st.isFile() || st.size > 2 * 1024 * 1024) return;
        let content;
        try { content = fs.readFileSync(fileAbs, 'utf8'); } catch { return; }
        const lines = content.replace(/\r\n/g, '\n').split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          if (lines[i].toLowerCase().includes(queryLower)) {
            matches.push({ relPath: fileRel, line: i + 1, text: lines[i].trim().slice(0, 220) });
            if (matches.length >= maxResults) {
              truncated = true;
              break;
            }
          }
        }
      };

      const walk = (dirAbs) => {
        if (truncated) return;
        let dirents;
        try { dirents = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { return; }
        for (const ent of dirents) {
          if (truncated) return;
          if (ent.isDirectory()) {
            if (SEARCH_IGNORED_DIRS.has(ent.name)) continue;
            walk(path.join(dirAbs, ent.name));
          } else if (ent.isFile()) {
            scanFile(path.join(dirAbs, ent.name));
          }
        }
      };

      if (fs.statSync(absPath).isFile()) scanFile(absPath);
      else walk(absPath);

      const label = query ? `"${query.slice(0, 32)}"` : pattern;
      return {
        summary: `已在 ${relPath} 搜索 ${label}（命中 ${matches.length} 处${truncated ? '，已截断' : ''}）`,
        data: {
          ok: true,
          relPath,
          pattern,
          query,
          totalMatches: matches.length,
          truncated,
          matches,
        },
      };
    }

    if (toolName === 'edit_file') {
      const rawPath = String(args.path || args.filePath || '').trim();
      if (!rawPath) throw new Error('edit_file 需要提供 path 参数。');
      const oldText = args.oldText === undefined || args.oldText === null ? '' : String(args.oldText);
      const newText = args.newText === undefined || args.newText === null ? '' : String(args.newText);
      if (!oldText) throw new Error('edit_file 需要提供非空的 oldText 参数。');
      const replaceAll = Boolean(args.replaceAll);
      const { absPath, relPath } = resolveManagedFileTarget(rawPath, {
        outDir, workspaceDir, outputBaseDir, extensionsDir, userWorkflowsDir, safeReadDirs, uiPrefs, forWrite: true,
      });
      if (!fs.existsSync(absPath)) throw new Error(`文件不存在：${relPath}`);
      const originalRaw = fs.readFileSync(absPath, 'utf8');
      const useCrlf = originalRaw.includes('\r\n') && !oldText.includes('\r\n');
      const normalizedOrig = useCrlf ? originalRaw.replace(/\r\n/g, '\n') : originalRaw;
      const normalizedOld = useCrlf ? oldText.replace(/\r\n/g, '\n') : oldText;
      const normalizedNew = useCrlf ? newText.replace(/\r\n/g, '\n') : newText;

      const occurrences = normalizedOrig.split(normalizedOld).length - 1;
      if (occurrences === 0) {
        throw new Error(`在 ${relPath} 中未找到匹配的 oldText，请先用 read_file 核对精确文本。`);
      }
      if (occurrences > 1 && !replaceAll) {
        throw new Error(`在 ${relPath} 中找到 ${occurrences} 处匹配，请提供更长上下文或传入 replaceAll: true。`);
      }
      const updatedNorm = replaceAll
        ? normalizedOrig.split(normalizedOld).join(normalizedNew)
        : normalizedOrig.replace(normalizedOld, () => normalizedNew);
      const finalContent = useCrlf ? updatedNorm.replace(/\n/g, '\r\n') : updatedNorm;
      const diffStats = computeLineDiffStats(normalizedOrig, updatedNorm);

      const tmpPath = `${absPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, finalContent, 'utf8');
      try {
        fs.renameSync(tmpPath, absPath);
      } catch (err) {
        try { fs.unlinkSync(tmpPath); } catch {}
        throw err;
      }

      const fileName = path.basename(absPath);
      return {
        summary: `已编辑 ${relPath}（+${diffStats.added} -${diffStats.removed}）`,
        fileArtifact: {
          filePath: absPath,
          fileName,
          relPath,
          ext: path.extname(fileName).toLowerCase(),
          sizeBytes: Buffer.byteLength(finalContent, 'utf8'),
        },
        data: {
          ok: true,
          fileName,
          relPath,
          filePath: absPath,
          isDirectory: false,
          replacements: replaceAll ? occurrences : 1,
          diffStats,
        },
      };
    }

    if (toolName === 'workspace_file_write') {
      const rawPath = String(args.filePath || '').trim();
      const writeRoots = resolveManagedRoots({ outDir, workspaceDir, outputBaseDir, extensionsDir, uiPrefs, forWrite: true });
      const target = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(outDir, rawPath);
      const repoAllowed = uiPrefs?.agentPrefs?.devSourceMode && uiPrefs?.agentPrefs?.sourceRepoDir
        && isPathInside(uiPrefs.agentPrefs.sourceRepoDir, target);
      const outAllowed = isPathInside(outDir, target) || isPathInside(extensionsDir, target) || (workspaceDir && isPathInside(workspaceDir, target));
      if (!outAllowed && !repoAllowed) {
        throw new Error('写路径不在允许的沙盒输出/扩展目录内；如需修改源码请在设置开启「开发者源码直改模式」。');
      }
      const contentStr = String(args.content || '');
      const prevContent = fs.existsSync(target) && fs.statSync(target).isFile()
        ? fs.readFileSync(target, 'utf8')
        : '';
      const diffStats = computeLineDiffStats(prevContent, contentStr);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Windows PowerShell 5.1 会把不带 BOM 的 .ps1 按系统 ANSI（中文系统即 GBK）解码，脚本里的中文路径会变成乱码
      const utf8Bom = String.fromCharCode(0xFEFF);
      const needsBom = /\.ps1$/i.test(target) && !contentStr.startsWith(utf8Bom);
      fs.writeFileSync(target, needsBom ? utf8Bom + contentStr : contentStr, 'utf8');
      const fileName = path.basename(target);
      const relPath = resolveDisplayRelPathForTool(target, writeRoots);
      return {
        summary: `已生成文档产物：${relPath}（+${diffStats.added} -${diffStats.removed}）`,
        fileArtifact: {
          filePath: target,
          fileName,
          relPath,
          ext: path.extname(fileName).toLowerCase(),
          sizeBytes: Buffer.byteLength(contentStr, 'utf8'),
        },
        data: { ok: true, fileName, relPath, filePath: target, isDirectory: false, diffStats },
      };
    }

    if (toolName === 'run_shell_command') {
      const before = await localMediaDelivery.snapshotSessionVideos(outDir);
      const res = await runShell(String(args.command || ''), args.cwd || outDir, {
        ffmpegInfo,
        abortSignal,
        timeoutMs: Number(args.timeoutMs) || 60000,
        onProgress,
      });
      const discovered = res.code === 0 && !res.aborted
        ? await localMediaDelivery.discoverSessionFilms(outDir, before, { ffmpegInfo, sourceSessionId: effectiveChatId })
        : { films: [], errors: [] };
      const mediaArtifact = discovered.films.length > 0 ? {
        ...(discovered.films.length === 1 ? { mp4Path: discovered.films[0].filePath } : {}),
        localFilms: discovered.films,
      } : undefined;
      return {
        summary: res.aborted ? '命令已立即停止' : `命令退出码 ${res.code}`,
        outputTail: Array.isArray(res.outputTail) ? res.outputTail : [],
        ...(mediaArtifact ? { mediaArtifact } : {}),
        data: {
          ...res,
          ...(discovered.films.length > 0 ? {
            localFilms: discovered.films,
            archiveInstruction: '本地影片已验证，尚未绑定画布归档节点。请用 infinite_generate_node 的 compose + localVideoPath 归档到本会话的明确 boardId/nodeId；多影片须逐一明确选择，不得猜测成片或宣称已质检。',
          } : {}),
          ...(discovered.errors.length > 0 ? { mediaVerificationErrors: discovered.errors } : {}),
        },
      };
    }

    if (toolName === 'execute_workflow_run') {
      onAgentEvent({
        sessionId,
        type: 'agent:canvas_focus',
        targetCanvas: 'expert',
        boardId: '',
        nodeId: sop?.nodes?.[0]?.id || '',
        nodeTitle: sop?.meta?.name || '专家画布工作流',
        toolName,
      });
      return {
        summary: '已准备好参数并将立即触发主工作流管线运行',
        triggerWorkflowRun: true,
        extractedInputs: { ...inputs, ...(args || {}) },
        data: { ok: true, message: '主工作流即将后台启动执行。请用简洁中文向用户汇报已发起执行。' },
      };
    }

    const activeBus = (typeof getCommandBus === 'function' && getCommandBus()) || commandBus;
    const requireBus = (label) => {
      if (!activeBus) throw new Error(`命令总线尚未就绪，无法执行 ${label}`);
      return activeBus;
    };

    const emitInfiniteFocus = (bId, nId = '', nTitle = '', actionLabel = '', bTitle = '') => {
      onAgentEvent({
        sessionId,
        type: 'agent:canvas_focus',
        targetCanvas: 'infinite',
        boardId: bId || 'default-board',
        boardTitle: bTitle || '',
        nodeId: nId || '',
        nodeTitle: nTitle || nId || '',
        actionLabel: actionLabel || '正在操作节点',
        toolName,
      });
    };

    const loadTtsCastContext = async (rawArgs = {}) => {
      const bus = requireBus('tts');
      const ctxOut = {
        project: null,
        board: null,
        projectId: '',
        boardId: '',
        projectCast: [],
        boardCast: [],
        voiceCast: [],
        audioMode: DEFAULT_AUDIO_MODE,
        source: 'none',
      };
      let projectId = String(rawArgs.projectId || '').trim();
      const boardId = String(rawArgs.boardId || '').trim();
      let projectList = [];
      const fetchProjects = async () => {
        const env = await bus.dispatch('project.list', {}, { source: 'agent', sessionId });
        projectList = Array.isArray(env?.data) ? env.data : [];
        return projectList;
      };

      if (boardId) {
        const env = await bus.dispatch('infinite.listBoards', { boardId }, { source: 'agent', sessionId });
        ctxOut.board = env?.data?.activeBoard || null;
        if (!projectId) {
          await fetchProjects();
          const linked = projectList.find((p) => Array.isArray(p.boardIds) && p.boardIds.includes(boardId));
          if (linked) projectId = linked.id;
        }
      }
      if (!projectId && rawArgs.sessionId) {
        if (projectList.length === 0) await fetchProjects();
        const sessProject = projectList.find((p) => Array.isArray(p.sessionIds) && p.sessionIds.includes(String(rawArgs.sessionId)));
        if (sessProject) projectId = sessProject.id;
      }
      if (projectId) {
        const env = await bus.dispatch('project.get', { projectId }, { source: 'agent', sessionId });
        ctxOut.project = env?.data || null;
      }
      ctxOut.projectId = ctxOut.project?.id || projectId;
      ctxOut.boardId = ctxOut.board?.id || boardId;
      ctxOut.projectCast = normalizeVoiceCast(ctxOut.project?.voiceCast);
      ctxOut.boardCast = normalizeVoiceCast(ctxOut.board?.voiceCast);
      ctxOut.voiceCast = ctxOut.projectCast.length ? ctxOut.projectCast : ctxOut.boardCast;
      ctxOut.audioMode = normalizeAudioMode(ctxOut.project?.audioMode || ctxOut.board?.audioMode || DEFAULT_AUDIO_MODE);
      ctxOut.source = ctxOut.projectCast.length ? 'project' : (ctxOut.boardCast.length ? 'board' : 'none');
      return ctxOut;
    };

    const upsertCastList = (list, entry, args = {}) => {
      const out = (Array.isArray(list) ? list : []).map((x) => ({ ...x }));
      let idx = -1;
      if (args.id) idx = out.findIndex((x) => x.id === args.id);
      if (idx < 0) {
        idx = out.findIndex((x) => voiceCastRoleKey(x.roleName) === voiceCastRoleKey(entry.roleName));
      }
      if (idx >= 0) {
        out[idx] = { ...out[idx], ...entry, id: out[idx].id || entry.id };
      } else {
        out.push(entry);
      }
      return normalizeVoiceCast(out);
    };

    const ttsOutputDir = (sub = '') => path.join(
      outDir,
      'tts',
      sub || 'shots',
      `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    );

    const safePreviewName = (raw) => {
      const s = String(raw || '').trim().replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '_').slice(0, 40);
      return s || 'voice';
    };

    const resolveLiveTtsProviderConfig = (args = {}) => {
      const fromGetter = getProviderConfig();
      const base = fromGetter && typeof fromGetter === 'object' && Object.keys(fromGetter).length > 0
        ? fromGetter
        : (providerConfig || {});
      const live = { ...(base && typeof base === 'object' ? base : {}) };
      if (args.modelId) live.ttsModel = String(args.modelId).trim();
      if (args.providerId) live.ttsProviderId = String(args.providerId).trim();
      return live;
    };

    if (toolName === 'tts_list_cast') {
      const ctx = await loadTtsCastContext({ ...args, sessionId });
      return {
        summary: ctx.voiceCast.length > 0
          ? `已读取 ${ctx.voiceCast.length} 个角色音色（来源：${ctx.source === 'project' ? '项目' : '画布'}，audioMode=${ctx.audioMode}）`
          : `当前项目/画布尚未配置角色音色表（audioMode=${ctx.audioMode}）`,
        data: {
          ok: true,
          projectId: ctx.projectId,
          boardId: ctx.boardId,
          source: ctx.source,
          audioMode: ctx.audioMode,
          voiceCast: ctx.voiceCast,
          projectVoiceCast: ctx.projectCast,
          boardVoiceCast: ctx.boardCast,
          audioModes: ['tts_override', 'keep_native', 'mix_native_bgm'],
          instruction: '可用 tts_upsert_cast_voice 为旁白/男主/女主/反派等角色绑定音色，再用 tts_preview_voice 试听。',
        },
      };
    }

    if (toolName === 'tts_upsert_cast_voice') {
      const roleName = String(args.roleName || '').trim();
      const voiceId = String(args.voiceId || '').trim();
      if (!roleName) throw new Error('tts_upsert_cast_voice 需要 roleName（角色名）。');
      if (!voiceId) throw new Error('tts_upsert_cast_voice 需要 voiceId（TTS 音色 ID / reference_id / voice_id）。');
      const ctx = await loadTtsCastContext({ ...args, sessionId });
      if (!ctx.projectId && !ctx.boardId) {
        throw new Error('未找到可写入的项目或无限画布，请先指定 projectId / boardId。');
      }
      const entry = normalizeVoiceCastEntry({
        id: args.id,
        roleName,
        providerId: args.providerId,
        modelId: args.modelId,
        voiceId,
        speed: args.speed,
        emotion: args.emotion,
        sampleText: args.sampleText,
        notes: args.notes,
      }, 0);
      if (!entry) throw new Error('角色音色数据无效，请检查 roleName 与 voiceId。');
      const baseList = ctx.projectId ? ctx.projectCast : ctx.boardCast;
      const nextList = upsertCastList(baseList, entry, args);
      const nextBoardList = ctx.boardId ? upsertCastList(ctx.boardCast, entry, args) : [];
      const audioMode = args.audioMode !== undefined ? normalizeAudioMode(args.audioMode) : ctx.audioMode;
      const written = [];
      if (ctx.projectId) {
        await requireBus('tts_upsert_cast_voice').dispatch('project.update', {
          projectId: ctx.projectId,
          patch: { voiceCast: nextList, audioMode },
        }, { source: 'agent', sessionId });
        written.push('project');
      }
      if (ctx.boardId && (args.boardId || !ctx.projectId)) {
        await requireBus('tts_upsert_cast_voice').dispatch('infinite.updateBoardMeta', {
          boardId: ctx.boardId,
          patch: { voiceCast: nextBoardList, audioMode },
        }, { source: 'agent', sessionId });
        written.push('board');
      }
      return {
        summary: `已绑定角色「${entry.roleName}」音色（${entry.voiceId}，语速 ${entry.speed}），写入 ${written.map((x) => (x === 'project' ? '项目' : '画布')).join(' + ')}`,
        data: {
          ok: true,
          projectId: ctx.projectId,
          boardId: ctx.boardId,
          source: ctx.projectId ? 'project' : 'board',
          audioMode,
          written,
          voiceCast: nextList,
          updated: entry,
          instruction: '建议调用 tts_preview_voice 试听该角色，确认后再批量 tts_synthesize_shot。',
        },
      };
    }

    if (toolName === 'tts_preview_voice') {
      const ctx = await loadTtsCastContext({ ...args, sessionId });
      const roleName = String(args.roleName || '').trim();
      const resolved = roleName
        ? resolveVoiceForShot({ speaker: roleName }, ctx.voiceCast, {
          voiceId: String(args.voiceId || '').trim(),
          speed: args.speed,
        })
        : {
          matched: false,
          voiceId: String(args.voiceId || '').trim(),
          speed: args.speed !== undefined ? args.speed : 1,
          emotion: '',
          roleName,
        };
      const liveCfg = resolveLiveTtsProviderConfig(args);
      const cacheHit = roleName
        ? ctx.voiceCast.find((x) => voiceCastRoleKey(x.roleName) === voiceCastRoleKey(roleName))
        : null;
      const voiceId = String(args.voiceId || resolved.voiceId || '').trim();
      const previewText = String(args.text || cacheHit?.sampleText || '').trim()
        || `你好，我是${roleName || '角色'}，这是造物为本次项目锁定的角色声线试听。`;
      const speed = args.speed !== undefined ? args.speed : (resolved.matched ? resolved.speed : undefined);
      const emotion = String(args.emotion || resolved.emotion || cacheHit?.emotion || '').trim();
      const previewDir = ttsOutputDir('preview');
      const track = await ttsEngine.synthesizeShotAudio({
        shot: {
          shotNo: 1,
          narration: previewText,
          durationSec: 4,
          voice: voiceId,
          voiceCastSpeed: speed,
          emotion,
        },
        index: 0,
        outDir: previewDir,
        providerConfig: liveCfg,
        ffmpegPath: ffmpegInfo?.ffmpegPath || '',
        ffprobePath: ffmpegInfo?.ffprobePath || '',
        abortSignal,
        fetchImpl,
      });
      const fileName = String(args.fileName || '').trim()
        ? `${safePreviewName(String(args.fileName).replace(/\.(mp3|wav)$/i, ''))}${path.extname(track.audioPath) || '.mp3'}`
        : `${safePreviewName(roleName || voiceId || 'voice')}${path.extname(track.audioPath) || '.mp3'}`;
      let audioPath = track.audioPath;
      {
        const dest = path.join(previewDir, fileName);
        if (path.resolve(dest) !== path.resolve(track.audioPath)) {
          fs.copyFileSync(track.audioPath, dest);
          audioPath = dest;
        }
      }
      const stat = fs.existsSync(audioPath) ? fs.statSync(audioPath) : null;
      return {
        summary: `已生成角色「${roleName || voiceId || '默认音色'}」试听音频：${path.basename(audioPath)}（${track.durationSec.toFixed(1)}s · ${track.engineUsed}）`,
        data: {
          ok: true,
          audioPath,
          fileName: path.basename(audioPath),
          fileSizeBytes: stat ? stat.size : 0,
          durationSec: track.durationSec,
          engineUsed: track.engineUsed,
          protocol: track.protocol || '',
          providerName: track.providerName || '',
          roleName,
          voiceId: track.voiceId || voiceId,
          speed: track.speed,
          text: previewText,
          projectId: ctx.projectId,
          boardId: ctx.boardId,
          source: ctx.source,
        },
      };
    }

    if (toolName === 'tts_synthesize_shot') {
      const shots = Array.isArray(args.shots) ? args.shots.filter((x) => x && typeof x === 'object') : [];
      if (shots.length === 0) throw new Error('tts_synthesize_shot 需要至少 1 条 shots 分镜。');
      const ctx = await loadTtsCastContext({ ...args, sessionId });
      const cast = Array.isArray(args.voiceCast) ? normalizeVoiceCast(args.voiceCast) : ctx.voiceCast;
      const prepared = applyVoiceCastToShots(shots, cast);
      const liveCfg = resolveLiveTtsProviderConfig(args);
      const audioMode = args.audioMode !== undefined
        ? normalizeAudioMode(args.audioMode)
        : ctx.audioMode;
      const audioDir = ttsOutputDir('shots');
      const tracks = [];
      for (let i = 0; i < prepared.length; i += 1) {
        if (abortSignal?.aborted) throw ttsEngine.createAbortError();
        tracks.push(await ttsEngine.synthesizeShotAudio({
          shot: prepared[i],
          index: i,
          outDir: audioDir,
          providerConfig: liveCfg,
          ffmpegPath: ffmpegInfo?.ffmpegPath || '',
          ffprobePath: ffmpegInfo?.ffprobePath || '',
          abortSignal,
          fetchImpl,
        }));
      }
      const totalDurationSec = tracks.reduce((sum, t) => sum + (Number(t.durationSec) || 0), 0);
      return {
        summary: `已按角色音色表合成 ${tracks.length} 镜配音（audioMode=${audioMode}）：${tracks.map((t) => path.basename(t.audioPath)).join('、')}`,
        data: {
          ok: true,
          projectId: ctx.projectId,
          boardId: ctx.boardId,
          source: ctx.source,
          audioMode,
          castMatched: prepared.filter((s) => s.castRoleName).length,
          totalDurationSec,
          tracks,
          audioDir,
          note: audioMode === 'keep_native'
            ? '当前 audioMode=keep_native；本次仅生成配音轨供试听/备用，合成成片时应保留视频原生音轨。'
            : '音频轨已生成，可交由 ffmpeg-composer 按 audioMode 合成成片。',
        },
      };
    }

    if (toolName === 'patch_workflow_nodes') {
      onAgentEvent({
        sessionId,
        type: 'agent:canvas_focus',
        targetCanvas: 'expert',
        boardId: '',
        boardTitle: sop?.meta?.name || '专家画布',
        nodeId: args.operations?.[0]?.nodeId || sop?.nodes?.[0]?.id || '',
        nodeTitle: sop?.meta?.name || '专家画布增量调整',
        actionLabel: '增量调整流程',
        toolName,
      });
      if (activeBus) {
        const env = await activeBus.dispatch('workflow.patchNodes', {
          sop,
          operations: args.operations,
          persist: Boolean(args.persist),
        }, { source: 'agent', sessionId });
        const patched = env?.data?.sop || null;
        const sopEntry = patched ? buildSopEntryInfo(patched, { filePath: env?.data?.filePath || '' }) : null;
        if (sopEntry) {
          onAgentEvent({ sessionId, chatId: effectiveChatId, type: 'agent:sop_entry', sopEntry });
        }
        return {
          summary: `已增量局域修改工作流（${(env?.data?.changes || []).join('；') || '更新完成'}）`,
          patchedSop: patched,
          sopEntry,
          data: {
            ...(env?.data || { ok: true }),
            ...(sopEntry ? {
              sopId: sopEntry.sopId,
              sopName: sopEntry.sopName,
              inputCount: sopEntry.inputCount,
              nodeCount: sopEntry.nodeCount,
            } : {}),
          },
        };
      }
      const res = patchSopIncrementally(sop, args.operations);
      if (!res.ok) throw new Error((res.errors || []).join('；'));
      const sopEntry = buildSopEntryInfo(res.sop, { filePath: '' });
      if (sopEntry) {
        onAgentEvent({ sessionId, chatId: effectiveChatId, type: 'agent:sop_entry', sopEntry });
      }
      return {
        summary: `已增量局域修改工作流（${res.changes.join('；')}）`,
        patchedSop: res.sop,
        sopEntry,
        data: {
          ok: true,
          sop: res.sop,
          changes: res.changes,
          warnings: res.warnings,
          ...(sopEntry ? {
            sopId: sopEntry.sopId,
            sopName: sopEntry.sopName,
            inputCount: sopEntry.inputCount,
            nodeCount: sopEntry.nodeCount,
          } : {}),
        },
      };
    }

    const summarizeInfiniteBoardForModel = (board) => {
      if (!board || typeof board !== 'object') return null;
      const nodes = Array.isArray(board.nodes) ? board.nodes : [];
      const edges = Array.isArray(board.edges) ? board.edges : [];
      return {
        id: board.id || 'default-board',
        title: board.title || '',
        nodeCount: nodes.length,
        edgeCount: edges.length,
        nodes: nodes.map((n) => ({
          id: n.id,
          type: n.type,
          title: n.data?.title || '',
          status: n.data?.status || (n.data?.isBusy ? 'running' : 'idle'),
          ratio: n.data?.ratio || '',
          ...(Number(n.data?.actualWidth) > 0 && Number(n.data?.actualHeight) > 0
            ? { actualWidth: Number(n.data.actualWidth), actualHeight: Number(n.data.actualHeight) }
            : {}),
          ...(n.data?.imagePath ? { imagePath: n.data.imagePath } : {}),
          ...(n.data?.videoPath ? { videoPath: n.data.videoPath } : {}),
        })),
        edges: edges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          ...(e.label ? { label: e.label } : {}),
        })),
      };
    };

    if (toolName === 'infinite_list_boards_and_nodes') {
      const env = await requireBus(toolName).dispatch('infinite.listBoards', {
        boardId: args.boardId || '',
        projectId: args.projectId || '',
      }, { source: 'agent', sessionId });
      const data = env?.data || {};
      const nodeCount = Array.isArray(data.activeBoard?.nodes) ? data.activeBoard.nodes.length : 0;
      return {
        summary: `已读取无限画布 ${Array.isArray(data.boards) ? data.boards.length : 0} 张（当前画布节点 ${nodeCount} 个）`,
        data: {
          boards: Array.isArray(data.boards) ? data.boards : [],
          activeBoard: summarizeInfiniteBoardForModel(data.activeBoard),
        },
      };
    }

    if (toolName === 'infinite_create_board') {
      const env = await requireBus(toolName).dispatch('infinite.createBoard', {
        boardId: args.boardId || '',
        theme: args.theme || '',
        title: args.title || '',
        category: args.category || '',
        projectId: args.projectId || '',
      }, { source: 'agent', sessionId });
      const d = env?.data || {};
      const board = d.board || {};
      const title = board.title || d.title || args.theme || args.title || '';
      emitInfiniteFocus(board.id || d.boardId || args.boardId || '', '', title, '新建主题画布', title);
      return {
        summary: `已创建主题无限画布「${title}」（分类：${board.category || d.category || '未分类'}${board.theme ? ` · 主题：${board.theme}` : ''}）`,
        data: {
          ok: true,
          boardId: board.id || d.boardId || '',
          title,
          theme: board.theme || d.theme || '',
          category: board.category || d.category || '',
          titleLocked: board.titleLocked === true,
          boards: Array.isArray(d.boards) ? d.boards : [],
        },
      };
    }

    if (toolName === 'infinite_organize_board') {
      const env = await requireBus(toolName).dispatch('infinite.organizeBoard', {
        boardId: args.boardId || '',
        category: args.category || '',
        projectId: args.projectId || '',
      }, { source: 'agent', sessionId });
      const d = env?.data || {};
      const board = d.board || {};
      const category = d.category || board.category || args.category || '';
      emitInfiniteFocus(d.boardId || board.id || args.boardId || '', '', board.title || '', `归类为 ${category}`, board.title || '');
      return {
        summary: `已将无限画布「${board.title || d.boardId || args.boardId}」归类为「${category}」`,
        data: {
          ok: true,
          boardId: d.boardId || board.id || args.boardId || '',
          title: board.title || '',
          category,
          boards: Array.isArray(d.boards) ? d.boards : [],
        },
      };
    }

    if (toolName === 'infinite_switch_board') {
      const env = await requireBus(toolName).dispatch('infinite.switchBoard', {
        boardId: args.boardId || '',
        projectId: args.projectId || '',
      }, { source: 'agent', sessionId });
      const d = env?.data || {};
      const board = d.board || {};
      const activeBoardId = d.activeBoardId || board.id || d.boardId || args.boardId || '';
      emitInfiniteFocus(activeBoardId, '', board.title || '', '切换当前画布', board.title || '');
      return {
        summary: `已切换到无限画布「${board.title || activeBoardId}」`,
        data: {
          ok: true,
          boardId: d.boardId || activeBoardId,
          activeBoardId,
          title: board.title || '',
          category: board.category || '',
          boards: Array.isArray(d.boards) ? d.boards : [],
        },
      };
    }

    if (toolName === 'infinite_rename_board') {
      const env = await requireBus(toolName).dispatch('infinite.renameBoard', {
        boardId: args.boardId || '',
        title: args.title || '',
        projectId: args.projectId || '',
      }, { source: 'agent', sessionId });
      const d = env?.data || {};
      const board = d.board || {};
      const title = board.title || d.title || args.title || '';
      emitInfiniteFocus(d.boardId || board.id || args.boardId || '', '', title, '重命名画布', title);
      return {
        summary: `已将无限画布重命名为「${title}」`,
        data: {
          ok: true,
          boardId: d.boardId || board.id || args.boardId || '',
          title,
          titleLocked: board.titleLocked === true,
          boards: Array.isArray(d.boards) ? d.boards : [],
        },
      };
    }

    if (toolName === 'infinite_build_storyboard') {
      const targetBoardId = args.boardId || 'default-board';
      const env = await requireBus(toolName).dispatch('infinite.buildStoryboard', {
        boardId: targetBoardId,
        boardTitle: args.boardTitle || '',
        resetBoard: Boolean(args.resetBoard),
        cards: Array.isArray(args.cards) ? args.cards : [],
        connections: Array.isArray(args.connections) ? args.connections : [],
        projectId: args.projectId || '',
        batchId: args.batchId || '',
        expectedRevision: args.expectedRevision,
      }, { source: 'agent', sessionId });
      const d = env?.data || {};
      const finalBoardId = d.boardId || targetBoardId;
      const bTitle = d.board?.title || args.boardTitle || finalBoardId;
      const createdNodeIds = Array.isArray(d.createdNodeIds) ? d.createdNodeIds : [];
      const createdEdges = Array.isArray(d.createdEdges) ? d.createdEdges : [];
      const allNodes = Array.isArray(d.board?.nodes) ? d.board.nodes : [];
      const isReplay = d.idempotentReplay === true;
      const focusNode = allNodes.find((n) => createdNodeIds.includes(n.id) && (n.type === 'compose' || n.type === 'video' || n.type === 'image'))
        || allNodes.find((n) => createdNodeIds.includes(n.id))
        || allNodes[0]
        || null;
      emitInfiniteFocus(finalBoardId, focusNode?.id || '', bTitle, isReplay ? '幂等重放故事板构建结果' : '已构建故事板并完成防碰撞排版', bTitle);
      return {
        summary: isReplay
          ? `批次 ${d.batchId || args.batchId} 已幂等重放无限画布故事板「${bTitle}」（未重复写入，画布 revision=${d.revision ?? 0}）`
          : `已一次性构建无限画布故事板「${bTitle}」（${createdNodeIds.length} 张卡片 · ${createdEdges.length} 条新连线，已自动防碰撞排版）`,
        data: {
          ok: true,
          boardId: finalBoardId,
          boardTitle: bTitle,
          batchId: d.batchId || args.batchId || '',
          expectedRevision: d.expectedRevision !== undefined ? d.expectedRevision : (args.expectedRevision ?? null),
          revision: d.revision ?? null,
          idempotentReplay: isReplay,
          createdNodeIds,
          createdEdges: createdEdges.map((e) => ({
            id: e.id,
            source: e.source,
            target: e.target,
            ...(e.label ? { label: e.label } : {}),
          })),
          nodeCount: allNodes.length,
          edgeCount: Array.isArray(d.board?.edges) ? d.board.edges.length : 0,
          board: summarizeInfiniteBoardForModel(d.board),
        },
      };
    }

    if (toolName === 'infinite_auto_layout') {
      const targetBoardId = args.boardId || 'default-board';
      const env = await requireBus(toolName).dispatch('infinite.autoLayout', {
        boardId: targetBoardId,
        batchId: args.batchId || '',
        expectedRevision: args.expectedRevision,
      }, { source: 'agent', sessionId });
      const d = env?.data || {};
      const finalBoardId = d.boardId || targetBoardId;
      const bTitle = d.board?.title || finalBoardId;
      const firstNodeId = d.board?.nodes?.[0]?.id || '';
      const isReplay = d.idempotentReplay === true;
      emitInfiniteFocus(finalBoardId, firstNodeId, bTitle, isReplay ? '幂等重放自动排版结果' : '已完成防碰撞自动排版', bTitle);
      return {
        summary: isReplay
          ? `批次 ${d.batchId || args.batchId} 已幂等重放无限画布「${bTitle}」排版结果（画布 revision=${d.revision ?? 0}）`
          : `已一键整理无限画布「${bTitle}」排版（共 ${d.nodeCount || 0} 张卡片，0 重叠）`,
        data: {
          ok: true,
          boardId: finalBoardId,
          batchId: d.batchId || args.batchId || '',
          expectedRevision: d.expectedRevision !== undefined ? d.expectedRevision : (args.expectedRevision ?? null),
          revision: d.revision ?? null,
          idempotentReplay: isReplay,
          nodeCount: Number(d.nodeCount || 0),
          board: summarizeInfiniteBoardForModel(d.board),
        },
      };
    }

    if (toolName === 'infinite_add_node') {
      const targetBoardId = args.boardId || 'default-board';
      const env = await requireBus(toolName).dispatch('infinite.addNode', {
        boardId: targetBoardId,
        node: args.node || {},
      }, { source: 'agent', sessionId });
      const added = env?.data?.node;
      const bTitle = env?.data?.board?.title || '';
      emitInfiniteFocus(targetBoardId, added?.id || '', added?.data?.title || added?.id || '新节点', '新增画布卡片', bTitle);
      return {
        summary: `已在无限画布新增卡片「${added?.data?.title || added?.id || '节点'}」`,
        data: {
          ok: true,
          boardId: env?.data?.boardId || targetBoardId,
          nodeId: added?.id || '',
          type: added?.type || '',
          title: added?.data?.title || '',
          position: added?.position || null,
          node: added ? {
            id: added.id || '',
            type: added.type || '',
            title: added.data?.title || '',
            position: added.position || null,
          } : null,
        },
      };
    }

    if (toolName === 'infinite_update_node') {
      const targetBoardId = args.boardId || 'default-board';
      const env = await requireBus(toolName).dispatch('infinite.updateNode', {
        boardId: targetBoardId,
        nodeId: args.nodeId,
        patch: args.patch || {},
      }, { source: 'agent', sessionId });
      const bTitle = env?.data?.board?.title || '';
      emitInfiniteFocus(targetBoardId, args.nodeId, args.patch?.title || env?.data?.node?.data?.title || args.nodeId, '更新卡片配置/画面', bTitle);
      return {
        summary: `已更新无限画布节点「${args.nodeId}」`,
        data: {
          ok: true,
          boardId: env?.data?.boardId || targetBoardId,
          nodeId: args.nodeId,
          title: env?.data?.node?.data?.title || args.patch?.title || '',
          status: env?.data?.node?.data?.status || '',
        },
      };
    }

    if (toolName === 'infinite_delete_node') {
      const targetBoardId = args.boardId || 'default-board';
      emitInfiniteFocus(targetBoardId, '', '删除节点', '清理冗余卡片');
      const env = await requireBus(toolName).dispatch('infinite.deleteNode', {
        boardId: targetBoardId,
        nodeId: args.nodeId,
      }, { source: 'agent', sessionId });
      return {
        summary: `已删除无限画布节点「${args.nodeId}」`,
        data: {
          ok: true,
          boardId: env?.data?.boardId || targetBoardId,
          deletedNodeId: args.nodeId,
        },
      };
    }

    if (toolName === 'infinite_connect_nodes') {
      const targetBoardId = args.boardId || 'default-board';
      const env = await requireBus(toolName).dispatch('infinite.connectNodes', {
        boardId: targetBoardId,
        sourceNodeId: args.sourceNodeId,
        targetNodeId: args.targetNodeId,
        label: args.label || '',
      }, { source: 'agent', sessionId });
      const bTitle = env?.data?.board?.title || '';
      const alreadyConnected = Boolean(env?.data?.alreadyConnected);
      emitInfiniteFocus(targetBoardId, args.targetNodeId, env?.data?.board?.nodes?.find((n) => n.id === args.targetNodeId)?.data?.title || args.targetNodeId, '串联上下游节点', bTitle);
      return {
        summary: alreadyConnected
          ? `连接已存在，无需重复连线：${args.sourceNodeId} -> ${args.targetNodeId}`
          : `已连接无限画布节点：${args.sourceNodeId} -> ${args.targetNodeId}`,
        data: {
          ok: true,
          boardId: env?.data?.boardId || targetBoardId,
          sourceNodeId: args.sourceNodeId,
          targetNodeId: args.targetNodeId,
          alreadyConnected,
        },
      };
    }

    if (toolName === 'infinite_generate_node') {
      const targetBoardId = args.boardId || 'default-board';
      const hintIsVideo = args.mode === 'video';
      emitInfiniteFocus(targetBoardId, args.nodeId, args.nodeId, hintIsVideo ? '正在生成视频片段' : '正在生成高清画面');
      let env;
      try {
        env = await requireBus(toolName).dispatch('infinite.generateNode', {
          boardId: targetBoardId,
          nodeId: args.nodeId,
          mode: args.mode || '',
          localVideoPath: args.localVideoPath || '',
          generationMode: args.generationMode || '',
          ratio: args.ratio || '',
          resolution: args.resolution || '',
          duration: args.duration,
          generateAudio: args.generateAudio,
          route: args.route || '',
          model: args.model || '',
          modelProviderId: args.modelProviderId || '',
          prompt: args.prompt || '',
          cameraMove: args.cameraMove || '',
          forceNewSubmit: args.forceNewSubmit === true,
        }, {
          source: 'agent',
          sessionId,
          chatId: effectiveChatId,
          outDir,
          abortSignal,
          onProgress: (prog) => onProgress?.({
            stage: prog?.stage || 'infinite_gen',
            progressText: prog?.message || '正在生成画布节点…',
            progressPercent: prog?.progress ?? prog?.progressPercent ?? null,
          }),
        });
      } catch (err) {
        const cancelMsg = String(err?.message || '');
        const isNodeCancelled = err?.name === 'AbortError'
          || err?.aborted === true
          || /用户已取消|已取消该|取消该画布节点|AbortError|aborted/i.test(cancelMsg);
        if (isNodeCancelled && !abortSignal?.aborted) {
          emitInfiniteFocus(targetBoardId, args.nodeId, args.nodeId, '用户已取消生成', '');
          return {
            summary: '用户已手动取消该画布节点的生成任务',
            data: {
              ok: false,
              cancelled: true,
              boardId: targetBoardId,
              nodeId: args.nodeId,
              message: cancelMsg || '用户已手动取消该画布节点的生成任务',
            },
          };
        }
        throw err;
      }
      const d = env?.data || {};
      const pendingRemote = d.pendingRemote === true || d.status === 'remote_pending';
      const outIsVideo = Boolean(d.videoPath) || hintIsVideo;
      const targetTitle = d?.board?.nodes?.find((n) => n.id === args.nodeId)?.data?.title || args.nodeId;
      if (pendingRemote) {
        emitInfiniteFocus(targetBoardId, args.nodeId, targetTitle, '上游排队中，画布后台自动跟踪', d?.board?.title || '');
        const { board: _omitBoard, ...compactData } = d;
        const queueText = d.queuePosition !== null && d.queuePosition !== undefined ? `排队第 ${d.queuePosition} 位，` : '';
        const elapsedText = Number(d.elapsedSec) > 0 ? `已等待 ${Math.round(Number(d.elapsedSec))} 秒，` : '';
        return {
          summary: `任务已成功提交至上游并进入画布后台自动跟踪（${queueText}${elapsedText}任务号…${String(d.taskId || '').slice(-6)}），禁止重复提交；可稍后调用 infinite_read_node_result 或点画布「立即刷新状态」取回成品。`,
          data: {
            ...compactData,
            ok: true,
            pendingRemote: true,
            status: 'remote_pending',
            boardId: d.boardId || targetBoardId,
            nodeId: args.nodeId,
            taskId: d.taskId || '',
            queuePosition: d.queuePosition ?? null,
            elapsedSec: d.elapsedSec ?? 0,
            message: d.message || '任务已成功提交至上游并进入画布后台自动跟踪，禁止重复提交。',
          },
        };
      }
      emitInfiniteFocus(targetBoardId, args.nodeId, targetTitle, outIsVideo ? '视频片段已回传' : '画面已生成上卡', d?.board?.title || '');
      const { board: _omitBoard, ...compactData } = d;
      return {
        summary: d.localFilm
          ? `已有成片已验证并归档：${path.basename(d.videoPath)}`
          : outIsVideo
          ? `已生成无限画布视频产物：${path.basename(String(d.videoPath || 'clip.mp4'))}`
          : `已在无限画布生成 ${(d.variants || []).length} 版画稿`,
        mediaArtifact: d.videoPath ? { mp4Path: d.videoPath } : (d.variants?.[0]?.path ? { pngPath: d.variants[0].path } : undefined),
        data: {
          ...compactData,
          ok: true,
          boardId: d.boardId || targetBoardId,
          nodeId: args.nodeId,
          status: 'done',
        },
      };
    }

    if (toolName === 'infinite_read_node_result') {
      const env = await requireBus(toolName).dispatch('infinite.readNodeResult', {
        boardId: args.boardId || 'default-board',
        nodeId: args.nodeId || '',
      }, { source: 'agent', sessionId });
      const rawData = env?.data || {};
      const { board: _omitBoard, activeBoard: _omitActive, ...restRead } = rawData;
      return {
        summary: `已读取无限画布节点产出（${args.nodeId || '全画布汇总'}）`,
        data: rawData.activeBoard
          ? { ...restRead, activeBoard: summarizeInfiniteBoardForModel(rawData.activeBoard) }
          : restRead,
      };
    }

    if (toolName === 'get_workflow_run_status') {
      const env = await requireBus(toolName).dispatch('run.getStatus', {
        runId: args.runId,
      }, { source: 'agent', sessionId });
      const st = env?.data;
      return {
        summary: `运行 ${args.runId} 状态：${st?.status || '未知'}（${st?.completedSteps || 0}/${st?.totalSteps || 0}）`,
        data: st || { found: false },
      };
    }

    if (toolName === 'read_workflow_run_outputs') {
      const env = await requireBus(toolName).dispatch('run.getOutputs', {
        runId: args.runId,
        nodeId: args.nodeId || '',
      }, { source: 'agent', sessionId });
      return {
        summary: `已读取运行 ${args.runId} ${args.nodeId ? `节点 ${args.nodeId} ` : '全量'}产物`,
        data: env?.data || { found: false },
      };
    }

    if (unifiedCatalog.getUnifiedTool(toolName)) {
      const dispatched = await unifiedCatalog.dispatchUnifiedTool(toolName, args, {
        commandBus: requireBus(toolName),
        context: { source: 'agent', sessionId },
      });
      if (!dispatched || dispatched.ok === false) {
        throw new Error(dispatched?.error || `工具 ${toolName} 执行失败`);
      }
      return {
        summary: `已执行统一工具 ${toolName}`,
        data: dispatched,
      };
    }

    throw new Error(`未知工具：${toolName}`);
  }

  return {
    runWorkerDigestIfNeeded,
    runSingleTool,
  };
}

module.exports = {
  VALID_IMAGE_PURPOSES,
  resolveArtifactImagePurpose,
  inferArtifactImageLabel,
  isPathInside,
  isSafeReadOnlyCommand,
  computeLineDiffStats,
  classifyToolRisk,
  shouldRequireApproval,
  killProcessTreeSync,
  extractTailLines,
  buildToolArgsPreview,
  runShell,
  AGENT_TOOLS_SCHEMA,
  REGISTERED_TOOL_NAMES,
  VALID_CHAT_MODES,
  ASK_ALLOWED_TOOLS,
  PLAN_ALLOWED_TOOLS,
  normalizeChatMode,
  isToolAllowedInChatMode,
  getToolsSchemaForChatMode,
  extractLegacyJsonToolCalls,
  normalizeAskChoicesCard,
  normalizeProductionPlanCard,
  normalizeSopInputs,
  buildSopEntryInfo,
  persistSopToUserDir,
  summarizeToolIntent,
  M2_NEW_TOOL_NAMES,
  TOOL_CATEGORY_LABELS,
  getToolDisplayLabel,
  getAgentToolsCatalog,
  createAgentToolExecutor,
};
