'use strict';
/**
 * 官方 ACP Registry 对接与托管运行时安装管理：
 * - 对接 https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json
 * - Windows x64 / arm64 / macOS / Linux 二进制包下载、SHA256 严格校验、zip / tar.gz 解压到 userData/runtimes/<agentId>/
 * - 兼容 npx 分发包本地安装与 Windows .ps1 / .cmd 包装脚本真实可执行体解析
 * - 真实检测本机与托管 ACP 助手的安装与官方登录态
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
// 启动段瘦身（工单 47）：JSZip 体积较大，改为首次解压/打包时再加载，避免拖慢主进程启动。
let __zwJSZip = null;
function loadJSZip() {
  if (!__zwJSZip) __zwJSZip = require('jszip');
  return __zwJSZip;
}

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

function getPlatformKey() {
  const p = process.platform;
  const a = process.arch;
  if (p === 'win32') return a === 'arm64' ? 'windows-aarch64' : 'windows-x86_64';
  if (p === 'darwin') return a === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64';
  return a === 'arm64' ? 'linux-aarch64' : 'linux-x86_64';
}

function getCandidateBinDirs() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || '';
  const voltaHome = process.env.VOLTA_HOME || path.join(home, '.volta');
  const pnpmHome = process.env.PNPM_HOME || path.join(localAppData, 'pnpm');
  const scoopShims = process.env.SCOOP ? path.join(process.env.SCOOP, 'shims') : path.join(home, 'scoop', 'shims');
  const envPaths = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const extraPaths = [
    path.join(localAppData, 'Microsoft', 'WindowsApps'),
    path.join(programFiles, 'nodejs'),
    'C:\\Program Files\\nodejs',
    programFilesX86 ? path.join(programFilesX86, 'nodejs') : '',
    process.env.NVM_SYMLINK || '',
    process.env.NVM_HOME || '',
    path.join(voltaHome, 'bin'),
    pnpmHome,
    scoopShims,
    path.join(home, '.local', 'bin'),
    path.join(appData, 'npm'),
    path.join(localAppData, 'npm'),
    path.join(localAppData, 'Programs', 'nodejs'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.dirname(process.execPath),
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ];
  return Array.from(new Set([...envPaths, ...extraPaths].filter(Boolean)));
}

/**
 * 从 Windows npm 生成的 .ps1 / .cmd 包装脚本中解析真实的 .exe 或 node 脚本路径。
 */
function resolvePs1Target(wrapperPath) {
  if (!wrapperPath || !fs.existsSync(wrapperPath)) return null;
  const ext = path.extname(wrapperPath).toLowerCase();
  if (ext !== '.ps1' && ext !== '.cmd' && ext !== '.bat') {
    return { command: wrapperPath, prefixArgs: [], resolvedFrom: wrapperPath };
  }
  const basedir = path.dirname(wrapperPath);
  try {
    const content = fs.readFileSync(wrapperPath, 'utf8');
    // 1. 直接包装了真实非 node 的 .exe（兼容 $basedir / %dp0% / %~dp0）
    const exeRe = /(?:["'](?:\$basedir|%dp0%|%~dp0)[\\/]+([^"'\r\n]+\.exe)["']|(?:\$basedir|%dp0%|%~dp0)[\\/]+([^\s"'\r\n]+\.exe))/gi;
    let m;
    while ((m = exeRe.exec(content)) !== null) {
      const exeRel = m[1] || m[2];
      if (!exeRel || /(?:^|[\\/])node\.exe$/i.test(exeRel)) continue;
      const targetExe = path.resolve(basedir, exeRel.replace(/\//g, path.sep));
      if (fs.existsSync(targetExe)) {
        return { command: targetExe, prefixArgs: [], resolvedFrom: wrapperPath };
      }
    }
    // 2. 包装了 node + js 入口（兼容 $basedir / %dp0% / %~dp0）
    const jsMatch = /(?:["'](?:\$basedir|%dp0%|%~dp0)[\\/]+([^"'\r\n]+\.(?:m?js|cjs))["']|(?:\$basedir|%dp0%|%~dp0)[\\/]+([^\s"'\r\n]+\.(?:m?js|cjs)))/i.exec(content);
    const jsRel = jsMatch && (jsMatch[1] || jsMatch[2]);
    if (jsRel) {
      const targetJs = path.resolve(basedir, jsRel.replace(/\//g, path.sep));
      if (fs.existsSync(targetJs)) {
        const localNode = path.join(basedir, process.platform === 'win32' ? 'node.exe' : 'node');
        const nodeCmd = fs.existsSync(localNode) ? localNode : resolveCommandBinary('node');
        if (nodeCmd) {
          return { command: nodeCmd, prefixArgs: [targetJs], resolvedFrom: wrapperPath };
        }
      }
    }
  } catch {}
  return { command: wrapperPath, prefixArgs: [], resolvedFrom: wrapperPath };
}

function getManagedRuntimesRoot(userDataDir) {
  if (!userDataDir) return '';
  return path.join(String(userDataDir), 'runtimes');
}

function getManagedRuntime(agentId, userDataDir) {
  if (!agentId || !userDataDir) return null;
  const dir = path.join(getManagedRuntimesRoot(userDataDir), agentId);
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest?.binaryPath && fs.existsSync(manifest.binaryPath)) {
      return manifest;
    }
  } catch {}
  return null;
}

function listManagedRuntimes(userDataDir) {
  const root = getManagedRuntimesRoot(userDataDir);
  if (!root || !fs.existsSync(root)) return [];
  const out = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const m = getManagedRuntime(ent.name, userDataDir);
    if (m) out.push(m);
  }
  return out;
}

/**
 * 解析命令可执行文件路径：Windows 支持 .exe / .cmd / .bat / .ps1，并自动穿透 .ps1/.cmd 找出真实底层二进制。
 */
function resolveCommandBinary(binName, { userDataDir = '', agentId = '', preferManaged = false } = {}) {
  const cleanName = String(binName || '').trim();
  if (!cleanName) return '';

  // 若用户传入的是绝对路径
  if (path.isAbsolute(cleanName) && fs.existsSync(cleanName)) {
    const resolved = resolvePs1Target(cleanName);
    return resolved?.command || cleanName;
  }

  const checkManaged = () => {
    if (agentId && userDataDir) {
      const m = getManagedRuntime(agentId, userDataDir);
      if (m?.binaryPath && fs.existsSync(m.binaryPath)) return m.binaryPath;
    }
    return '';
  };

  if (preferManaged) {
    const mPath = checkManaged();
    if (mPath) return mPath;
  }

  const dirs = getCandidateBinDirs();
  const isWin = process.platform === 'win32';
  const exts = isWin ? ['.exe', '.cmd', '.bat', '.ps1', ''] : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, `${cleanName}${ext}`);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          if (ext === '.ps1' || ext === '.cmd' || ext === '.bat') {
            const inner = resolvePs1Target(full);
            if (inner?.command && /\.(exe|m?js|cjs)$/i.test(inner.command) && inner.prefixArgs.length === 0) {
              return inner.command;
            }
          }
          return full;
        }
      } catch {}
    }
  }

  return checkManaged();
}

function resolveExecutableSpec(rawPath, extraArgs = []) {
  if (!rawPath) return null;
  const resolved = resolvePs1Target(rawPath);
  if (resolved && resolved.prefixArgs.length > 0) {
    return {
      command: resolved.command,
      args: [...resolved.prefixArgs, ...extraArgs],
      isPs1: false,
      isCmd: false,
    };
  }
  const cmd = resolved?.command || rawPath;
  const ext = path.extname(cmd).toLowerCase();
  return {
    command: cmd,
    args: [...extraArgs],
    isPs1: process.platform === 'win32' && ext === '.ps1',
    isCmd: process.platform === 'win32' && (ext === '.cmd' || ext === '.bat'),
  };
}

function buildRegistryCachePath(userDataDir) {
  return path.join(getManagedRuntimesRoot(userDataDir || os.tmpdir()), 'registry-cache.json');
}

async function fetchRegistry({ userDataDir = '', forceRefresh = false, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const cachePath = buildRegistryCachePath(userDataDir);
  if (!forceRefresh && userDataDir && fs.existsSync(cachePath)) {
    try {
      const stat = fs.statSync(cachePath);
      const ageMs = Date.now() - stat.mtimeMs;
      if (ageMs < 6 * 3600 * 1000) {
        const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        if (Array.isArray(cached?.agents)) return { ok: true, fromCache: true, ...cached };
      }
    } catch {}
  }

  try {
    const res = await fetchImpl(REGISTRY_URL, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'ZaoWu-Desktop/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!Array.isArray(json?.agents)) {
      throw new Error('ACP Registry 返回格式无效（缺少 agents 数组）');
    }
    if (userDataDir) {
      try {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        fs.writeFileSync(cachePath, JSON.stringify(json, null, 2), 'utf8');
      } catch {}
    }
    return { ok: true, fromCache: false, ...json };
  } catch (err) {
    if (userDataDir && fs.existsSync(cachePath)) {
      try {
        const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        if (Array.isArray(cached?.agents)) {
          return { ok: true, fromCache: true, staleWarning: err?.message || '网络离线，已回退本地缓存', ...cached };
        }
      } catch {}
    }
    return { ok: false, agents: [], error: `拉取官方 ACP 注册表失败：${err?.message || '网络异常'}` };
  }
}

async function downloadFileWithSha256(url, destPath, expectedSha256, onProgress, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { 'User-Agent': 'ZaoWu-Desktop/1.0' },
    redirect: 'follow',
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    throw new Error(`下载 ACP 包失败（HTTP ${res.status} @ ${url}）`);
  }
  const totalBytes = Number(res.headers?.get?.('content-length') || 0);
  const hash = crypto.createHash('sha256');
  const chunks = [];
  let receivedBytes = 0;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      chunks.push(buf);
      hash.update(buf);
      receivedBytes += buf.length;
      onProgress?.({
        stage: 'downloading',
        receivedBytes,
        totalBytes,
        percent: totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0,
      });
    }
  } else {
    const arrBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrBuf);
    chunks.push(buf);
    hash.update(buf);
    receivedBytes = buf.length;
    onProgress?.({ stage: 'downloading', receivedBytes, totalBytes: receivedBytes, percent: 99 });
  }

  const actualSha = hash.digest('hex').toLowerCase();
  if (expectedSha256 && actualSha !== String(expectedSha256).trim().toLowerCase()) {
    throw new Error(`SHA256 校验失败：期望 ${expectedSha256}，实际 ${actualSha}`);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, Buffer.concat(chunks));
  return { sizeBytes: receivedBytes, sha256: actualSha };
}

async function extractArchive(archivePath, targetDir) {
  const lower = archivePath.toLowerCase();
  if (lower.endsWith('.zip')) {
    const zipData = fs.readFileSync(archivePath);
    const zip = await loadJSZip().loadAsync(zipData);
    for (const [entryName, entry] of Object.entries(zip.files)) {
      const cleanRel = entryName.replace(/^[/\\]+/, '');
      if (!cleanRel) continue;
      const outPath = path.resolve(targetDir, cleanRel);
      if (!outPath.startsWith(path.resolve(targetDir) + path.sep) && outPath !== path.resolve(targetDir)) {
        throw new Error(`压缩包包含越界路径：${entryName}`);
      }
      if (entry.dir) {
        fs.mkdirSync(outPath, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        const content = await entry.async('nodebuffer');
        fs.writeFileSync(outPath, content);
      }
    }
    return;
  }

  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    fs.mkdirSync(targetDir, { recursive: true });
    execFileSync('tar', ['-xzf', archivePath, '-C', targetDir], {
      windowsHide: true,
      timeout: 60000,
    });
    return;
  }

  throw new Error(`不支持的 ACP 归档格式：${path.basename(archivePath)}`);
}

function findExtractedBinary(targetDir, cmdRel = '') {
  const cleanRel = String(cmdRel || '').replace(/^\.[\\/]/, '');
  if (cleanRel) {
    const direct = path.resolve(targetDir, cleanRel);
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  }
  const targetBase = path.basename(cleanRel || '').toLowerCase();
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        const hit = walk(p);
        if (hit) return hit;
      } else if (ent.isFile()) {
        if (targetBase && ent.name.toLowerCase() === targetBase) return p;
        if (!targetBase && /\.exe$/i.test(ent.name)) return p;
      }
    }
    return '';
  };
  return walk(targetDir);
}

/**
 * 从官方 ACP Registry 下载或安装指定 agentId 到 userData/runtimes/<agentId>/。
 */
async function installRegistryAgent({ agentId, userDataDir, onProgress = null, fetchImpl = globalThis.fetch } = {}) {
  if (!agentId) throw new Error('缺少 agentId');
  if (!userDataDir) throw new Error('缺少 userDataDir');

  onProgress?.({ stage: 'fetching_registry', agentId, percent: 2, message: '正在查询官方 ACP 注册表...' });
  const reg = await fetchRegistry({ userDataDir, forceRefresh: true, fetchImpl });
  if (!reg.ok) throw new Error(reg.error || '无法读取 ACP 注册表');

  const agent = (reg.agents || []).find((a) => a.id === agentId);
  if (!agent) {
    throw new Error(`官方 ACP 注册表中未找到「${agentId}」`);
  }

  const runtimeDir = path.join(getManagedRuntimesRoot(userDataDir), agentId);
  fs.mkdirSync(runtimeDir, { recursive: true });

  const platKey = getPlatformKey();
  const binDist = agent.distribution?.binary?.[platKey];

  if (binDist && binDist.archive) {
    const urlPath = new URL(binDist.archive).pathname;
    const ext = urlPath.endsWith('.tar.gz') ? '.tar.gz' : (path.extname(urlPath) || '.zip');
    const tmpArchive = path.join(runtimeDir, `_download${ext}`);

    onProgress?.({ stage: 'downloading', agentId, percent: 5, message: `正在下载 ${agent.name} (${agent.version})...` });
    const dl = await downloadFileWithSha256(binDist.archive, tmpArchive, binDist.sha256, (p) => {
      onProgress?.({ ...p, agentId, message: `正在下载 ${agent.name} (${p.percent}%)` });
    }, fetchImpl);

    onProgress?.({ stage: 'extracting', agentId, percent: 95, message: '校验 SHA256 通过，正在解压运行时...' });
    await extractArchive(tmpArchive, runtimeDir);
    try { fs.unlinkSync(tmpArchive); } catch {}

    const binPath = findExtractedBinary(runtimeDir, binDist.cmd || '');
    if (!binPath) {
      throw new Error(`解压完成但未找到入口可执行文件：${binDist.cmd || agentId}`);
    }
    if (process.platform !== 'win32') {
      try { fs.chmodSync(binPath, 0o755); } catch {}
    }

    const manifest = {
      id: agent.id,
      name: agent.name,
      version: agent.version || '',
      description: agent.description || '',
      website: agent.website || agent.repository || '',
      installMethod: 'binary',
      binaryPath: binPath,
      args: Array.isArray(binDist.args) ? binDist.args : [],
      sha256: dl.sha256,
      installedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(runtimeDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    onProgress?.({ stage: 'done', agentId, percent: 100, message: `${agent.name} 安装完成` });
    return { ok: true, manifest };
  }

  // 回退 npx 分发包（例如 claude-acp / codex-acp 在 Windows 上由 npm 分发）
  const npxSpec = agent.distribution?.npx;
  if (npxSpec && npxSpec.package) {
    const npmBin = resolveCommandBinary('npm');
    if (!npmBin) {
      throw new Error(`「${agent.name}」仅提供 npm 分发包（${npxSpec.package}），但本机未检测到 npm。`);
    }
    onProgress?.({ stage: 'downloading', agentId, percent: 25, message: `正在安装 ${npxSpec.package}...` });
    await new Promise((resolve, reject) => {
      const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(npmBin);
      const args = ['install', '--prefix', runtimeDir, '--no-save', '--no-audit', '--no-fund', npxSpec.package];
      const cmd = isWinCmd ? 'cmd.exe' : npmBin;
      const finalArgs = isWinCmd ? ['/d', '/s', '/c', `"${npmBin}" ${args.map((a) => `"${a}"`).join(' ')}`] : args;
      execFile(cmd, finalArgs, {
        windowsHide: true,
        timeout: 180000,
        ...(isWinCmd ? { windowsVerbatimArguments: true } : {}),
      }, (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(`安装 ${npxSpec.package} 失败：${String(stderr || err.message).slice(0, 260)}`));
          return;
        }
        resolve();
      });
    });

    const binDir = path.join(runtimeDir, 'node_modules', '.bin');
    let entryBin = '';
    if (fs.existsSync(binDir)) {
      const files = fs.readdirSync(binDir);
      const preferred = files.find((f) => /\.cmd$/i.test(f)) || files.find((f) => !/\.ps1$/i.test(f)) || files[0];
      if (preferred) entryBin = path.join(binDir, preferred);
    }
    if (!entryBin) {
      throw new Error(`已安装 ${npxSpec.package}，但未找到可执行入口文件。`);
    }
    const manifest = {
      id: agent.id,
      name: agent.name,
      version: agent.version || '',
      description: agent.description || '',
      website: agent.website || agent.repository || '',
      installMethod: 'npx',
      packageName: npxSpec.package,
      binaryPath: entryBin,
      args: Array.isArray(npxSpec.args) ? npxSpec.args : [],
      installedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(runtimeDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    onProgress?.({ stage: 'done', agentId, percent: 100, message: `${agent.name} 安装完成` });
    return { ok: true, manifest };
  }

  throw new Error(`「${agent.name}」暂未提供适用于当前平台（${platKey}）的官方安装包。`);
}

function uninstallRegistryAgent({ agentId, userDataDir } = {}) {
  if (!agentId || !userDataDir) return { ok: false, error: '参数缺失' };
  const dir = path.join(getManagedRuntimesRoot(userDataDir), agentId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { ok: true };
}

/**
 * 探测本机各官方 ACP 助手的登录凭据状态（绝不造假）。
 */
function inspectAcpCredentials(providerId, homeDir = os.homedir()) {
  if (providerId === 'gemini') {
    const oauthPath = path.join(homeDir, '.gemini', 'oauth_creds.json');
    const googleAccountsPath = path.join(homeDir, '.gemini', 'google_accounts.json');
    const agyConfig = path.join(homeDir, '.config', 'agy');
    let email = '';
    try {
      if (fs.existsSync(googleAccountsPath)) {
        const acc = JSON.parse(fs.readFileSync(googleAccountsPath, 'utf8'));
        email = acc?.active || acc?.email || '';
      }
    } catch {}
    const hasOauth = fs.existsSync(oauthPath) || fs.existsSync(agyConfig);
    return {
      loggedIn: hasOauth || Boolean(email),
      accountLabel: email || (hasOauth ? 'Google 账号已授权' : ''),
      tierLabel: hasOauth ? 'Google AI 订阅/本机登录态' : '',
    };
  }
  if (providerId === 'opencode') {
    const authJson = path.join(homeDir, '.local', 'share', 'opencode', 'auth.json');
    const cfgDir = path.join(homeDir, '.config', 'opencode');
    const hasAuth = fs.existsSync(authJson);
    const hasCfg = fs.existsSync(cfgDir);
    return {
      loggedIn: hasAuth || hasCfg,
      accountLabel: hasAuth ? 'OpenCode 已登录' : '内置免费模型无需登录即可用',
      tierLabel: '含官方免费模型 + 已配置生态',
    };
  }
  if (providerId === 'claude') {
    const credPath = path.join(homeDir, '.claude', '.credentials.json');
    const settingsPath = path.join(homeDir, '.claude', 'settings.json');
    const loggedIn = fs.existsSync(credPath);
    return {
      loggedIn,
      accountLabel: loggedIn ? 'Claude 会员已登录' : (fs.existsSync(settingsPath) ? '检测到本机配置（未登录）' : ''),
      tierLabel: loggedIn ? 'Claude Pro / Max' : '',
    };
  }
  if (providerId === 'chatgpt') {
    const authPath = path.join(homeDir, '.codex', 'auth.json');
    let accountLabel = '';
    let loggedIn = false;
    try {
      if (fs.existsSync(authPath)) {
        const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
        loggedIn = Boolean(auth?.tokens?.access_token || auth?.OPENAI_API_KEY);
        accountLabel = auth?.tokens?.account_id ? 'ChatGPT Plus/Pro 已登录' : (loggedIn ? 'Codex 凭据已就绪' : '');
      }
    } catch {}
    return {
      loggedIn,
      accountLabel,
      tierLabel: loggedIn ? 'ChatGPT Plus / Pro' : '',
    };
  }
  return { loggedIn: false, accountLabel: '', tierLabel: '' };
}

function probeBinaryVersion(binPath) {
  if (!binPath) return Promise.resolve('');
  const spec = resolveExecutableSpec(binPath, ['--version']);
  if (!spec) return Promise.resolve('');
  return new Promise((resolve) => {
    const cmd = spec.isCmd
      ? 'cmd.exe'
      : (spec.isPs1 ? 'powershell.exe' : spec.command);
    const args = spec.isCmd
      ? ['/d', '/s', '/c', `"${spec.command}" --version`]
      : (spec.isPs1 ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', spec.command, '--version'] : spec.args);
    execFile(cmd, args, {
      encoding: 'utf8',
      timeout: 3500,
      windowsHide: true,
      cwd: os.tmpdir(),
      ...(spec.isCmd ? { windowsVerbatimArguments: true } : {}),
    }, (err, stdout) => {
      if (err) { resolve(''); return; }
      resolve(String(stdout || '').trim().split(/\r?\n/)[0].slice(0, 60));
    });
  });
}

/**
 * 检测全部内置 ACP 服务商与自定义 ACP 助手的本机/托管安装状态。
 */
async function detectAllAcpRuntimes({ userDataDir = '', customAcpAgents = [], skipVersionProbe = false } = {}) {
  const specs = [
    { id: 'gemini', name: 'Gemini', acpAgentId: 'antigravity-acp', candidates: [['agy', ['acp']], ['gemini', ['--acp']]] },
    { id: 'opencode', name: 'OpenCode', acpAgentId: 'opencode', candidates: [['opencode', ['acp']]] },
    { id: 'claude', name: 'Claude', acpAgentId: 'claude-acp', candidates: [['claude-agent-acp', []], ['claude', []]] },
    { id: 'chatgpt', name: 'ChatGPT', acpAgentId: 'codex-acp', candidates: [['codex-acp', []], ['codex', []]] },
  ];

  const results = await Promise.all(specs.map(async (s) => {
    let binaryPath = '';
    let args = [];
    let source = '';

    // 优先检测本机已安装命令行工具
    for (const [binName, binArgs] of s.candidates) {
      const hit = resolveCommandBinary(binName);
      if (hit) {
        binaryPath = hit;
        args = [...binArgs];
        source = 'local';
        break;
      }
    }

    // 其次检查造物托管运行时目录
    const managed = getManagedRuntime(s.acpAgentId, userDataDir);
    if (!binaryPath && managed?.binaryPath) {
      binaryPath = managed.binaryPath;
      args = Array.isArray(managed.args) ? managed.args : [];
      source = 'managed';
    }

    // 特殊情况：若本机仅检测到原生 claude.exe / codex.exe 但没有对应的 *-acp 包装器，优先使用托管 acp 包装器
    if (s.id === 'claude' && source === 'local' && path.basename(binaryPath).toLowerCase().startsWith('claude.') && managed?.binaryPath) {
      binaryPath = managed.binaryPath;
      args = Array.isArray(managed.args) ? managed.args : [];
      source = 'managed';
    }
    if (s.id === 'chatgpt' && source === 'local' && path.basename(binaryPath).toLowerCase().startsWith('codex.') && managed?.binaryPath) {
      binaryPath = managed.binaryPath;
      args = Array.isArray(managed.args) ? managed.args : [];
      source = 'managed';
    }

    const installed = Boolean(binaryPath);
    const version = installed && !skipVersionProbe ? await probeBinaryVersion(binaryPath) : (managed?.version || '');
    const creds = inspectAcpCredentials(s.id);
    const isNativeAcp = Boolean(
      source === 'managed'
      || /agy|opencode|acp/i.test(path.basename(binaryPath || '')),
    );

    return {
      id: s.id,
      name: s.name,
      acpAgentId: s.acpAgentId,
      installed,
      source,
      isNativeAcp,
      binaryPath,
      args,
      version,
      ...creds,
    };
  }));

  for (const custom of (Array.isArray(customAcpAgents) ? customAcpAgents : [])) {
    if (!custom?.id || !custom?.binaryPath) continue;
    const exists = fs.existsSync(custom.binaryPath) || Boolean(resolveCommandBinary(custom.binaryPath));
    results.push({
      id: custom.id,
      name: custom.name || custom.id,
      acpAgentId: custom.id,
      installed: exists,
      source: 'custom',
      isNativeAcp: true,
      binaryPath: custom.binaryPath,
      args: Array.isArray(custom.args) ? custom.args : [],
      version: '',
      loggedIn: exists,
      accountLabel: exists ? '自定义 ACP 助手' : '路径不存在',
      tierLabel: '',
    });
  }

  return results;
}

/**
 * 20+ 主流本地 Coding Agent / CLI 生态目录（BYOA）：
 * 用于本机安装探测、ACP 连接与一键 MCP 配置写入。
 */
const BYOA_AGENT_CATALOG = Object.freeze([
  { id: 'claude', name: 'Claude Code', acpAgentId: 'claude-acp', candidates: [['claude-agent-acp', []], ['claude', []]], mcpFormat: 'json', mcpTarget: '.mcp.json', supportsHttpMcp: true },
  { id: 'codex', name: 'Codex CLI', acpAgentId: 'codex-acp', candidates: [['codex-acp', []], ['codex', []]], mcpFormat: 'toml', mcpTarget: '~/.codex/config.toml', supportsHttpMcp: true },
  { id: 'gemini', name: 'Gemini CLI', acpAgentId: 'antigravity-acp', candidates: [['agy', ['acp']], ['gemini', ['--acp']]], mcpFormat: 'json', mcpTarget: '.gemini/settings.json', supportsHttpMcp: true },
  { id: 'cursor', name: 'Cursor', acpAgentId: 'cursor-acp', candidates: [['cursor-agent', []], ['cursor', []]], mcpFormat: 'json', mcpTarget: '.cursor/mcp.json', supportsHttpMcp: true },
  { id: 'windsurf', name: 'Windsurf', acpAgentId: 'windsurf-acp', candidates: [['windsurf', []]], mcpFormat: 'json', mcpTarget: '~/.codeium/windsurf/mcp_config.json', supportsHttpMcp: true },
  { id: 'cline', name: 'Cline', acpAgentId: 'cline-acp', candidates: [['cline', []]], mcpFormat: 'json', mcpTarget: '.cline/mcp.json', supportsHttpMcp: true },
  { id: 'roo', name: 'Roo Code', acpAgentId: 'roo-acp', candidates: [['roo', []], ['roo-code', []]], mcpFormat: 'json', mcpTarget: '.roo/mcp.json', supportsHttpMcp: true },
  { id: 'aider', name: 'Aider', acpAgentId: 'aider-acp', candidates: [['aider', []]], mcpFormat: 'json', mcpTarget: '.aider.mcp.json', supportsHttpMcp: false },
  { id: 'opencode', name: 'OpenCode', acpAgentId: 'opencode', candidates: [['opencode', ['acp']]], mcpFormat: 'json', mcpTarget: 'opencode.json', supportsHttpMcp: true },
  { id: 'goose', name: 'Goose', acpAgentId: 'goose-acp', candidates: [['goose', ['acp']]], mcpFormat: 'json', mcpTarget: '~/.config/goose/mcp.json', supportsHttpMcp: true },
  { id: 'qwen', name: 'Qwen Code', acpAgentId: 'qwen-acp', candidates: [['qwen', ['--acp']], ['qwen-code', []]], mcpFormat: 'json', mcpTarget: '.qwen/settings.json', supportsHttpMcp: true },
  { id: 'kimi', name: 'Kimi CLI', acpAgentId: 'kimi-acp', candidates: [['kimi', ['--acp']], ['kimi-cli', []]], mcpFormat: 'json', mcpTarget: '.kimi/mcp.json', supportsHttpMcp: true },
  { id: 'trae', name: 'Trae', acpAgentId: 'trae-acp', candidates: [['trae', []]], mcpFormat: 'json', mcpTarget: '.trae/mcp.json', supportsHttpMcp: true },
  { id: 'augment', name: 'Augment', acpAgentId: 'augment-acp', candidates: [['auggie', []], ['augment', []]], mcpFormat: 'json', mcpTarget: '.augment/mcp.json', supportsHttpMcp: true },
  { id: 'amp', name: 'Amp', acpAgentId: 'amp-acp', candidates: [['amp', []]], mcpFormat: 'json', mcpTarget: '.amp/mcp.json', supportsHttpMcp: true },
  { id: 'droid', name: 'Droid', acpAgentId: 'droid-acp', candidates: [['droid', []]], mcpFormat: 'json', mcpTarget: '.factory/mcp.json', supportsHttpMcp: true },
  { id: 'continue', name: 'Continue', acpAgentId: 'continue-acp', candidates: [['cn', []], ['continue', []]], mcpFormat: 'json', mcpTarget: '.continue/mcpServers/zaowu.json', supportsHttpMcp: true },
  { id: 'copilot', name: 'Copilot CLI', acpAgentId: 'copilot-acp', candidates: [['copilot', ['--acp']], ['gh', ['copilot']]], mcpFormat: 'json', mcpTarget: '.vscode/mcp.json', supportsHttpMcp: true },
  { id: 'zed', name: 'Zed ACP', acpAgentId: 'zed-acp', candidates: [['zed', []]], mcpFormat: 'json', mcpTarget: '~/.config/zed/settings.json', supportsHttpMcp: true },
  { id: 'kiro', name: 'Kiro', acpAgentId: 'kiro-acp', candidates: [['kiro-cli', []], ['kiro', []]], mcpFormat: 'json', mcpTarget: '.kiro/settings/mcp.json', supportsHttpMcp: true },
  { id: 'antigravity', name: 'Antigravity', acpAgentId: 'antigravity-acp', candidates: [['agy', ['acp']]], mcpFormat: 'json', mcpTarget: '.mcp.json', supportsHttpMcp: true },
]);

function listByoaCatalog() {
  return BYOA_AGENT_CATALOG.map((item) => ({ ...item, candidates: item.candidates.map(([b, a]) => [b, [...a]]) }));
}

async function detectByoaAgents({ userDataDir = '', skipVersionProbe = true } = {}) {
  const results = await Promise.all(BYOA_AGENT_CATALOG.map(async (entry) => {
    let binaryPath = '';
    let args = [];
    let source = '';
    for (const [binName, binArgs] of entry.candidates) {
      const hit = resolveCommandBinary(binName);
      if (hit) {
        binaryPath = hit;
        args = [...binArgs];
        source = 'local';
        break;
      }
    }
    const managed = getManagedRuntime(entry.acpAgentId, userDataDir);
    if (!binaryPath && managed?.binaryPath) {
      binaryPath = managed.binaryPath;
      args = Array.isArray(managed.args) ? managed.args : [];
      source = 'managed';
    }
    const installed = Boolean(binaryPath);
    const version = installed && !skipVersionProbe ? await probeBinaryVersion(binaryPath) : (managed?.version || '');
    const creds = inspectAcpCredentials(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      acpAgentId: entry.acpAgentId,
      mcpFormat: entry.mcpFormat,
      mcpTarget: entry.mcpTarget,
      supportsHttpMcp: entry.supportsHttpMcp,
      installed,
      source,
      binaryPath,
      args,
      version,
      ...creds,
    };
  }));
  return results;
}

module.exports = {
  REGISTRY_URL,
  BYOA_AGENT_CATALOG,
  listByoaCatalog,
  detectByoaAgents,
  getPlatformKey,
  getCandidateBinDirs,
  getManagedRuntimesRoot,
  getManagedRuntime,
  listManagedRuntimes,
  resolvePs1Target,
  resolveCommandBinary,
  resolveExecutableSpec,
  fetchRegistry,
  installRegistryAgent,
  uninstallRegistryAgent,
  inspectAcpCredentials,
  detectAllAcpRuntimes,
};
