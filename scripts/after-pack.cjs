'use strict';
/**
 * Electron 打包后瘦身与构建指纹写入钩子（M6 U602 / U603 + 同版本热更新闭环）：
 * 1. 仅保留简体中文与英文语言包（locales/zh-CN.pak、en-US.pak）；
 * 2. 使用 Node 内置 zlib.gzipSync 将 LICENSES.chromium.html 压缩为 LICENSES.chromium.html.gz 并删除原文件（U602）；
 * 3. 全仓已核实无 WebGPURenderer 与 navigator.gpu 引用，安全移除 dxcompiler.dll 与 dxil.dll（U603）；
 * 4. 在打包输出目录 resources/build-fingerprint.json 与上级 release/build-fingerprint.json 同步写入 { version, commit, shortCommit, builtAt, buildId }。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);
const WEBGPU_SHADER_DLLS = ['dxcompiler.dll', 'dxil.dll'];

function resolveGitCommit(cwd) {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
      windowsHide: true,
    }).trim();
    if (commit) return commit;
  } catch {}
  return '';
}

function readPackageVersion(cwd) {
  try {
    const pkgPath = path.join(cwd, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg && pkg.version) return String(pkg.version);
    }
  } catch {}
  return '0.0.8';
}

function writeBuildFingerprint(appOutDir, context = {}) {
  const projectDir = context?.packager?.projectDir || path.resolve(__dirname, '..');
  const version = context?.packager?.appInfo?.version || readPackageVersion(projectDir);
  const commit = resolveGitCommit(projectDir) || String(process.env.GITHUB_SHA || process.env.ZAOWU_BUILD_COMMIT || 'unknown').trim();
  const shortCommit = commit && commit !== 'unknown' ? commit.slice(0, 7) : 'local';
  const builtAt = new Date().toISOString();
  const rand = crypto.randomBytes(3).toString('hex');
  const buildId = `${version}-${shortCommit}-${builtAt.replace(/[-:.TZ]/g, '').slice(0, 14)}-${rand}`;
  const fingerprint = { version, commit, shortCommit, builtAt, buildId };

  const payload = `${JSON.stringify(fingerprint, null, 2)}\n`;
  const resourcesDir = path.join(appOutDir, 'resources');
  fs.mkdirSync(resourcesDir, { recursive: true });
  const fpPath = path.join(resourcesDir, 'build-fingerprint.json');
  fs.writeFileSync(fpPath, payload, 'utf8');

  // 同步写一份到 release/build-fingerprint.json，便于本地与 GitHub Actions 随 Release 上传
  const releaseFpPath = path.resolve(appOutDir, '..', 'build-fingerprint.json');
  try {
    fs.mkdirSync(path.dirname(releaseFpPath), { recursive: true });
    fs.writeFileSync(releaseFpPath, payload, 'utf8');
  } catch {}
  return { fpPath, releaseFpPath, fingerprint };
}

async function afterPack(context) {
  if (!context || !context.appOutDir) {
    return { removedLocales: 0, compressedLicense: false, removedShaderDlls: [], buildFingerprint: null };
  }
  const appOutDir = context.appOutDir;
  const platform = context.electronPlatformName || process.platform;
  const summary = {
    removedLocales: 0,
    compressedLicense: false,
    removedShaderDlls: [],
    buildFingerprint: null,
  };

  if (platform === 'win32') {
    const localesDir = path.join(appOutDir, 'locales');
    if (fs.existsSync(localesDir)) {
      for (const file of fs.readdirSync(localesDir)) {
        if (file.endsWith('.pak') && !KEEP_LOCALES.has(file)) {
          try {
            fs.unlinkSync(path.join(localesDir, file));
            summary.removedLocales += 1;
          } catch {}
        }
      }
    }

    for (const dll of WEBGPU_SHADER_DLLS) {
      const dllPath = path.join(appOutDir, dll);
      if (fs.existsSync(dllPath)) {
        try {
          fs.unlinkSync(dllPath);
          summary.removedShaderDlls.push(dll);
        } catch {}
      }
    }
  }

  const licenseHtmlPath = path.join(appOutDir, 'LICENSES.chromium.html');
  const licenseGzPath = path.join(appOutDir, 'LICENSES.chromium.html.gz');
  if (fs.existsSync(licenseHtmlPath)) {
    const raw = fs.readFileSync(licenseHtmlPath);
    const compressed = zlib.gzipSync(raw, { level: 9 });
    fs.writeFileSync(licenseGzPath, compressed);
    if (fs.existsSync(licenseGzPath) && fs.statSync(licenseGzPath).size > 0) {
      fs.unlinkSync(licenseHtmlPath);
      summary.compressedLicense = true;
    }
  }

  try {
    const { fingerprint } = writeBuildFingerprint(appOutDir, context);
    summary.buildFingerprint = fingerprint;
  } catch {}

  return summary;
}

exports.default = afterPack;
exports.afterPack = afterPack;
exports.writeBuildFingerprint = writeBuildFingerprint;
