'use strict';
/**
 * Electron 打包后瘦身钩子（M6 U602 / U603）：
 * 1. 仅保留简体中文与英文语言包（locales/zh-CN.pak、en-US.pak）；
 * 2. 使用 Node 内置 zlib.gzipSync 将 LICENSES.chromium.html 压缩为 LICENSES.chromium.html.gz 并删除原文件（U602）；
 * 3. 全仓已核实无 WebGPURenderer 与 navigator.gpu 引用，安全移除 dxcompiler.dll 与 dxil.dll（U603）。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak']);
const WEBGPU_SHADER_DLLS = ['dxcompiler.dll', 'dxil.dll'];

async function afterPack(context) {
  if (!context || !context.appOutDir) return { removedLocales: 0, compressedLicense: false, removedShaderDlls: [] };
  const appOutDir = context.appOutDir;
  const platform = context.electronPlatformName || process.platform;
  const summary = {
    removedLocales: 0,
    compressedLicense: false,
    removedShaderDlls: [],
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

  return summary;
}

exports.default = afterPack;
exports.afterPack = afterPack;
