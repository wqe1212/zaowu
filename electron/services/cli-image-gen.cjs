'use strict';
/**
 * 官方 CLI 原生生图调度器（Codex CLI / Antigravity agy CLI）。
 *
 * 合规与体验原则：
 * 1. 仅调用用户本机已安装并经官方 OAuth 登录的 `codex` / `agy` CLI（复用 ChatGPT Plus/Pro 与 Google Antigravity 订阅额度）；
 * 2. 零网页 Cookie 读取、零伪装登录窗口、零反代请求；
 * 3. 原生支持文生图（t2i）与参考图垫图/编辑（i2i_ref / image_edit），自动穿透 Windows 含空格 .cmd/.ps1 路径，
 *    通过三层产物抓取（目标文件 → 工作区新增图 → JSON/JSONL 输出路径或 base64）把真实生成图落盘至 outPngPath。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const cliBridge = require('./cli-bridge.cjs');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');

const CODEX_IMAGE_MODEL_ID = 'codex-image-gen';
const AGY_IMAGE_MODEL_ID = 'antigravity-nano-banana';

const NATIVE_CLI_IMAGE_MODELS = Object.freeze({
  chatgpt: Object.freeze({
    id: CODEX_IMAGE_MODEL_ID,
    name: 'ChatGPT / Codex 原生生图（会员额度）',
    label: 'ChatGPT / Codex 原生生图（会员额度）',
    kind: 'image',
    owner: 'chatgpt',
  }),
  gemini: Object.freeze({
    id: AGY_IMAGE_MODEL_ID,
    name: 'Antigravity Nano Banana 生图（会员额度）',
    label: 'Antigravity Nano Banana 生图（会员额度）',
    kind: 'image',
    owner: 'gemini',
  }),
});

const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

function resolveCliImageKind(baseUrl = '', model = '', providerId = '') {
  const b = String(baseUrl || '').trim().toLowerCase();
  const m = String(model || '').trim().toLowerCase();
  const p = String(providerId || '').trim().toLowerCase();

  if (
    m === CODEX_IMAGE_MODEL_ID
    || b.startsWith('acp://chatgpt')
    || b.startsWith('cli://codex')
    || (p === 'chatgpt' && (b.startsWith('acp://') || b.startsWith('cli://')))
  ) {
    return 'codex';
  }
  if (
    m === AGY_IMAGE_MODEL_ID
    || m === 'agy-image-gen'
    || b.startsWith('acp://gemini')
    || b.startsWith('cli://gemini')
    || (p === 'gemini' && (b.startsWith('acp://') || b.startsWith('cli://')))
  ) {
    return 'agy';
  }
  return '';
}

function isCliImageTarget(baseUrl = '', model = '', providerId = '') {
  return Boolean(resolveCliImageKind(baseUrl, model, providerId));
}

function hasValidImageMagic(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 64) return false;
    const fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(12);
    const readBytes = fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    if (readBytes < 8) return false;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return true;
    // JPEG: FF D8 FF
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
    // WEBP: RIFF....WEBP
    if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP') return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * 穿透 Windows .cmd / .bat / .ps1 包装脚本为可直接 shell:false 执行的 [cmd, prefixArgs]，
 * 彻底避免路径含空格（如 "D:\claude code  专属\..."）被 cmd.exe 截断。
 */
function unwrapExecutable(binPath) {
  const raw = String(binPath || '').trim();
  if (!raw) return { cmd: '', prefixArgs: [] };
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(raw) && fs.existsSync(raw)) {
    try {
      const txt = fs.readFileSync(raw, 'utf8');
      const jsMatch = txt.match(/"%dp0%\\([^"]+\.(?:js|cjs|mjs))"/i)
        || txt.match(/%~dp0\\([^\s"]+\.(?:js|cjs|mjs))/i);
      if (jsMatch) {
        const jsEntry = path.resolve(path.dirname(raw), jsMatch[1]);
        if (fs.existsSync(jsEntry)) {
          const siblingNode = path.join(path.dirname(raw), 'node.exe');
          return {
            cmd: fs.existsSync(siblingNode) ? siblingNode : process.execPath,
            prefixArgs: [jsEntry],
          };
        }
      }
      const exeMatch = txt.match(/"%dp0%\\([^"]+\.exe)"/i);
      if (exeMatch) {
        const exeEntry = path.resolve(path.dirname(raw), exeMatch[1]);
        if (fs.existsSync(exeEntry)) return { cmd: exeEntry, prefixArgs: [] };
      }
    } catch {
      // 无法解析时回退原路径
    }
  }
  return { cmd: raw, prefixArgs: [] };
}

function findNewestImageInDir(dirPath, excludeSet = new Set(), minMtimeMs = 0) {
  if (!dirPath || !fs.existsSync(dirPath)) return '';
  let bestPath = '';
  let bestMtime = 0;
  const walk = (cur, depth = 0) => {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && IMAGE_EXT_RE.test(ent.name)) {
        const norm = path.resolve(full).toLowerCase();
        if (excludeSet.has(norm)) continue;
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= minMtimeMs && st.mtimeMs >= bestMtime && hasValidImageMagic(full)) {
            bestMtime = st.mtimeMs;
            bestPath = full;
          }
        } catch {}
      }
    }
  };
  walk(dirPath, 0);
  return bestPath;
}

function extractImagePathsFromText(text = '', workDir = '', excludeSet = new Set()) {
  const raw = String(text || '');
  const candidates = [];
  // Windows absolute paths (supports spaces inside backticks/quotes) & POSIX paths
  const patterns = [
    /`([^`\r\n]+\.(?:png|jpe?g|webp))`/gi,
    /"([^"\r\n]+\.(?:png|jpe?g|webp))"/gi,
    /'([^'\r\n]+\.(?:png|jpe?g|webp))'/gi,
    /([A-Za-z]:\\[^\s"'`<>|]+\.(?:png|jpe?g|webp))/gi,
    /([A-Za-z]:\/[^\s"'`<>|]+\.(?:png|jpe?g|webp))/gi,
    /(\/[^\s"'`<>|]+\.(?:png|jpe?g|webp))/gi,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(raw)) !== null) {
      const p = String(m[1] || '').trim();
      if (!p) continue;
      const resolved = path.isAbsolute(p) ? p : (workDir ? path.resolve(workDir, p) : p);
      const norm = path.resolve(resolved).toLowerCase();
      if (!excludeSet.has(norm) && hasValidImageMagic(resolved)) {
        candidates.push(resolved);
      }
    }
  }
  return Array.from(new Set(candidates));
}

function buildImagePromptText({
  toolKind,
  prompt,
  outPngPath,
  refImagePaths = [],
  aspectRatio = '',
  resolution = '',
  negativePrompt = '',
  mode = '',
}) {
  const parts = [];
  if (toolKind === 'codex') {
    parts.push('Use your built-in image_generation tool to generate the requested image directly. Do NOT write Python/PIL/SVG placeholder code.');
  } else {
    parts.push('Use your built-in image-generator capability (Nano Banana) to generate or edit the requested image directly. Do NOT write Python/PIL/SVG placeholder code.');
  }
  parts.push(`Prompt: ${String(prompt || '').trim()}`);
  if (aspectRatio && aspectRatio !== 'match_input') {
    parts.push(`Aspect Ratio: ${aspectRatio}`);
  }
  if (resolution) {
    const tier = mediaCapabilities.normalizeResolutionTier(resolution);
    const dims = mediaCapabilities.resolvePixelDimensions({
      aspectRatio: aspectRatio || '16:9',
      resolution: tier,
      delimiter: 'x',
    });
    parts.push(`Resolution Quality: ${tier} (Target Dimensions: ${dims.size})`);
  }
  if (mode) {
    parts.push(`Mode: ${mode}`);
  }
  if (negativePrompt) {
    parts.push(`Avoid: ${String(negativePrompt).trim()}`);
  }
  if (Array.isArray(refImagePaths) && refImagePaths.length > 0) {
    parts.push(`Reference image(s) to preserve subject/style consistency:\n${refImagePaths.map((p, i) => `${i + 1}. ${p}`).join('\n')}`);
  }
  parts.push(`Save or copy the final generated image file directly to this exact path: "${outPngPath}".`);
  parts.push('Reply with the saved file path once completed.');
  return parts.join('\n');
}

function killProcessTree(child) {
  if (!child) return;
  const pid = Number(child.pid);
  if (process.platform === 'win32' && Number.isFinite(pid) && pid > 0) {
    try {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {}
  }
  try { child.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1200).unref?.();
}

function runSpawnedProcess({
  cmd,
  args,
  cwd,
  env,
  timeoutMs = 180000,
  idleTimeoutMs = 0,
  abortSignal = null,
  spawnImpl = spawn,
}) {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      const err = new Error('官方 CLI 生图已取消');
      err.name = 'AbortError';
      err.code = 'ABORT_ERR';
      reject(err);
      return;
    }

    const child = spawnImpl(cmd, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let idleTimer = null;
    const effectiveIdleMs = Math.max(500, Number(idleTimeoutMs) || Number(timeoutMs) || 180000);

    const cleanup = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
    };

    const killTree = () => killProcessTree(child);

    const resetIdleTimer = () => {
      if (settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        killTree();
        reject(new Error(`官方 CLI 生图无响应超时（连续 ${Math.max(1, Math.round(effectiveIdleMs / 1000))} 秒无输出）`));
      }, effectiveIdleMs);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      killTree();
      const err = new Error('官方 CLI 生图已取消');
      err.name = 'AbortError';
      err.code = 'ABORT_ERR';
      reject(err);
    };

    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });
    resetIdleTimer();

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        resetIdleTimer();
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
        resetIdleTimer();
      });
    }
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code: Number(code ?? 0), stdout, stderr });
    });
  });
}

function extractCodexJsonlInfo(stdout = '') {
  const errors = [];
  const messages = [];
  let base64Image = '';
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type === 'error' && obj.message) {
      errors.push(String(obj.message));
    }
    if (obj.type === 'turn.failed' && obj.error?.message) {
      errors.push(String(obj.error.message));
    }
    const item = obj.item;
    if (item && typeof item === 'object') {
      if (item.type === 'agent_message' && item.text) messages.push(String(item.text));
      if (typeof item.message === 'string' && item.severity !== 'warning') messages.push(item.message);
      if ((item.type === 'image_generation_call' || item.type === 'image_generation') && typeof item.result === 'string' && item.result.length >= 64) {
        base64Image = item.result;
      }
      if (typeof item.image_base64 === 'string' && item.image_base64.length >= 64) {
        base64Image = item.image_base64;
      }
    }
  }
  return {
    errors: Array.from(new Set(errors)),
    text: messages.join('\n'),
    base64Image,
  };
}

function finalizeCapturedImage({
  outPngPath,
  workDir,
  excludeSet,
  startedAtMs,
  responseText,
  base64Image = '',
}) {
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });

  // 1. Direct target file
  if (hasValidImageMagic(outPngPath)) {
    return outPngPath;
  }

  // 2. Base64 image from JSONL/event
  if (base64Image) {
    const cleanB64 = base64Image.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length >= 64) {
      fs.writeFileSync(outPngPath, buf);
      if (hasValidImageMagic(outPngPath)) return outPngPath;
    }
  }

  // 3. Newest valid image file dropped in isolated workDir
  const inWorkDir = findNewestImageInDir(workDir, excludeSet, startedAtMs - 2000);
  if (inWorkDir) {
    if (path.resolve(inWorkDir) !== path.resolve(outPngPath)) {
      fs.copyFileSync(inWorkDir, outPngPath);
    }
    return outPngPath;
  }

  // 4. Explicit valid image path mentioned in CLI response text
  const mentioned = extractImagePathsFromText(responseText, workDir, excludeSet);
  if (mentioned.length > 0) {
    const picked = mentioned[mentioned.length - 1];
    if (path.resolve(picked) !== path.resolve(outPngPath)) {
      fs.copyFileSync(picked, outPngPath);
    }
    return outPngPath;
  }

  return '';
}

async function generateImageViaCodexCli({
  prompt,
  outPngPath,
  refImagePaths = [],
  aspectRatio = '',
  resolution = '',
  mode = '',
  negativePrompt = '',
  timeoutMs = 180000,
  abortSignal = null,
  onProgress = null,
  spawnImpl = spawn,
  binPathOverride = '',
} = {}) {
  const binPath = binPathOverride || cliBridge.resolveCommandBinary(['codex']);
  if (!binPath) {
    throw new Error('未检测到本机 Codex CLI，请先安装并执行 `codex login` 登录 ChatGPT Plus/Pro 账号。');
  }
  const { cmd, prefixArgs } = unwrapExecutable(binPath);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-codex-img-'));
  const validRefs = (Array.isArray(refImagePaths) ? refImagePaths : [])
    .map((p) => String(p || '').trim())
    .filter((p) => p && fs.existsSync(p));
  const excludeSet = new Set(validRefs.map((p) => path.resolve(p).toLowerCase()));
  const startedAtMs = Date.now();

  try {
    if (typeof onProgress === 'function') {
      try { onProgress({ stage: 'cli_image_gen', percent: 18, label: '正在通过 Codex CLI（ChatGPT 会员额度）生图…' }); } catch {}
    }

    const fullPrompt = buildImagePromptText({
      toolKind: 'codex',
      prompt,
      outPngPath,
      refImagePaths: validRefs,
      aspectRatio,
      resolution,
      negativePrompt,
      mode,
    });

    const args = [
      ...prefixArgs,
      'exec',
      '--enable', 'image_generation',
      '--skip-git-repo-check',
      '-s', 'workspace-write',
      '--json',
      '-C', workDir,
    ];
    for (const refPath of validRefs) {
      args.push('-i', refPath);
    }
    args.push(fullPrompt);

    const runRes = await runSpawnedProcess({
      cmd,
      args,
      cwd: workDir,
      env: cliBridge.buildCliChildEnv(binPath),
      timeoutMs,
      abortSignal,
      spawnImpl,
    });

    const parsed = extractCodexJsonlInfo(runRes.stdout);
    const saved = finalizeCapturedImage({
      outPngPath,
      workDir,
      excludeSet,
      startedAtMs,
      responseText: `${parsed.text}\n${runRes.stdout}`,
      base64Image: parsed.base64Image,
    });

    if (!saved) {
      const detail = parsed.errors[0]
        || parsed.text.slice(0, 320)
        || runRes.stderr.slice(-320)
        || `Codex CLI 退出码 ${runRes.code}，未产出有效图片文件`;
      throw new Error(`ChatGPT / Codex CLI 生图失败：${detail}`);
    }

    if (typeof onProgress === 'function') {
      try { onProgress({ stage: 'cli_image_gen', percent: 100, label: 'Codex CLI 生图完成' }); } catch {}
    }
    return {
      path: saved,
      source: 'cli_codex_image',
      model: CODEX_IMAGE_MODEL_ID,
      providerId: 'chatgpt',
      usedRefs: validRefs.length,
    };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

async function generateImageViaAgyCli({
  prompt,
  outPngPath,
  refImagePaths = [],
  aspectRatio = '',
  resolution = '',
  mode = '',
  negativePrompt = '',
  timeoutMs = 180000,
  abortSignal = null,
  onProgress = null,
  spawnImpl = spawn,
  binPathOverride = '',
} = {}) {
  const binPath = binPathOverride || cliBridge.resolveCommandBinary(['agy']);
  if (!binPath) {
    throw new Error('未检测到本机 Antigravity CLI（agy），请先安装并执行 `agy login` 登录 Google 账号。');
  }
  const { cmd, prefixArgs } = unwrapExecutable(binPath);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-agy-img-'));
  const validRefs = (Array.isArray(refImagePaths) ? refImagePaths : [])
    .map((p) => String(p || '').trim())
    .filter((p) => p && fs.existsSync(p));
  const excludeSet = new Set(validRefs.map((p) => path.resolve(p).toLowerCase()));
  const startedAtMs = Date.now();

  try {
    if (typeof onProgress === 'function') {
      try { onProgress({ stage: 'cli_image_gen', percent: 18, label: '正在通过 Antigravity CLI（Nano Banana 会员额度）生图…' }); } catch {}
    }

    const fullPrompt = buildImagePromptText({
      toolKind: 'agy',
      prompt,
      outPngPath,
      refImagePaths: validRefs,
      aspectRatio,
      resolution,
      negativePrompt,
      mode,
    });

    const addDirs = Array.from(new Set([
      workDir,
      path.dirname(outPngPath),
      ...validRefs.map((p) => path.dirname(p)),
    ].filter((d) => d && fs.existsSync(d))));

    const args = [
      ...prefixArgs,
      '--mode', 'auto',
      '--output-format', 'json',
    ];
    for (const dir of addDirs) {
      args.push('--add-dir', dir);
    }
    args.push('-p', fullPrompt);

    const runRes = await runSpawnedProcess({
      cmd,
      args,
      cwd: workDir,
      env: cliBridge.buildCliChildEnv(binPath),
      timeoutMs,
      abortSignal,
      spawnImpl,
    });

    let responseText = runRes.stdout;
    try {
      const json = JSON.parse(runRes.stdout.trim());
      if (json && typeof json.response === 'string') {
        responseText = json.response;
      }
    } catch {
      // 容错非标准单行 JSON
    }

    const saved = finalizeCapturedImage({
      outPngPath,
      workDir,
      excludeSet,
      startedAtMs,
      responseText: `${responseText}\n${runRes.stdout}`,
    });

    if (!saved) {
      const detail = String(responseText || runRes.stderr || `agy 退出码 ${runRes.code}`)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 360);
      throw new Error(`Antigravity CLI（Nano Banana）生图失败：${detail}`);
    }

    if (typeof onProgress === 'function') {
      try { onProgress({ stage: 'cli_image_gen', percent: 100, label: 'Antigravity CLI 生图完成' }); } catch {}
    }
    return {
      path: saved,
      source: 'cli_agy_image',
      model: AGY_IMAGE_MODEL_ID,
      providerId: 'gemini',
      usedRefs: validRefs.length,
    };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

async function generateImageViaOfficialCli(params = {}) {
  const kind = resolveCliImageKind(params.baseUrl, params.model, params.providerId);
  if (kind === 'codex') {
    return generateImageViaCodexCli(params);
  }
  if (kind === 'agy') {
    return generateImageViaAgyCli(params);
  }
  throw new Error(`不支持的官方 CLI 生图目标：${params.baseUrl || params.model || 'unknown'}`);
}

module.exports = {
  CODEX_IMAGE_MODEL_ID,
  AGY_IMAGE_MODEL_ID,
  NATIVE_CLI_IMAGE_MODELS,
  resolveCliImageKind,
  isCliImageTarget,
  hasValidImageMagic,
  unwrapExecutable,
  buildImagePromptText,
  runSpawnedProcess,
  killProcessTree,
  extractImagePathsFromText,
  extractCodexJsonlInfo,
  generateImageViaCodexCli,
  generateImageViaAgyCli,
  generateImageViaOfficialCli,
};
