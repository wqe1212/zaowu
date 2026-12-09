'use strict';
/**
 * 离线演示交付包：不改仓库、不调模型、不伪造真人审校。
 * 用法：
 *   node scripts/demo-delivery-pack.cjs [--out=<目录>] [--title=<标题>]
 * 产出：<out>/<标题>.v1.delivery.zip，并自动解压校验 checksums.txt 全项匹配。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const { exportDeliveryPackage, verifyChecksums } = require('../electron/services/delivery-package.cjs');
const { parseSopJson } = require('../shared/sop-schema.cjs');

function parseArgs(argv) {
  const out = { out: '', title: '演示数据（Demo Data）· 我的第一支片' };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--out=')) out.out = arg.slice('--out='.length);
    else if (arg.startsWith('--title=')) out.title = arg.slice('--title='.length);
  }
  return out;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const DEMO_NOTE = [
  '演示数据（Demo Data）',
  '====================',
  '',
  '本交付包由 scripts/demo-delivery-pack.cjs 离线生成，用于演示与体验，不是真实客户项目。',
  '- 审校账本为空：没有伪造任何真人审校姓名或审校记录。',
  '- 成本报告留空：没有价格数据时不编造金额。',
  '- 占位图与字幕均为演示素材，可替换为真实产物。',
  '',
  '校验方法：解压后执行 sha256sum -c checksums.txt（macOS/Linux）或逐项比对 Get-FileHash（Windows）。',
].join('\n');

const DEMO_VTT = [
  'WEBVTT',
  '',
  '00:00:00.000 --> 00:00:05.000',
  '演示字幕：日常细节开场（Demo Data）',
  '',
  '00:00:05.000 --> 00:00:12.000',
  '演示字幕：一个可见的小动作带来情绪转折',
  '',
  '00:00:12.000 --> 00:00:18.000',
  '演示字幕：克制收尾，留一句日常对白',
  '',
  '00:00:18.000 --> 00:00:24.000',
  '演示字幕：以上均为演示数据，不是真实项目',
  '',
].join('\n');

function demoPosterSvg() {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">',
    '<rect width="1080" height="1920" fill="#101614"/>',
    '<rect x="60" y="60" width="960" height="1800" rx="28" fill="none" stroke="#2C6E69" stroke-width="4"/>',
    '<text x="540" y="780" fill="#E8F1EE" font-size="64" text-anchor="middle" font-family="sans-serif">演示数据（Demo Data）</text>',
    '<text x="540" y="880" fill="#9FB8B2" font-size="34" text-anchor="middle" font-family="sans-serif">造物 · 我的第一支片 · 占位图</text>',
    '<text x="540" y="1010" fill="#6F8A84" font-size="26" text-anchor="middle" font-family="sans-serif">这不是正式成片画面，仅用于交付包演示</text>',
    '</svg>',
  ].join('');
}

async function main() {
  const args = parseArgs(process.argv);
  const root = args.out ? path.resolve(args.out) : path.join(os.tmpdir(), 'zaowu-demo-delivery-pack');
  const workRoot = path.join(root, `pack-${stamp()}`);
  fs.mkdirSync(workRoot, { recursive: true });

  const sopPath = path.resolve(__dirname, '../workflows/emotion-short-30s.sop.json');
  const parsed = parseSopJson(fs.readFileSync(sopPath, 'utf8'));
  if (!parsed.ok) throw new Error(`内置模板校验失败：${parsed.errors.join('；')}`);

  const assetsDir = path.join(workRoot, 'demo-assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const posterPath = path.join(assetsDir, 'demo-poster.svg');
  const vttPath = path.join(assetsDir, 'demo-subtitles.vtt');
  const notePath = path.join(assetsDir, 'DEMO-DATA.txt');
  fs.writeFileSync(posterPath, demoPosterSvg(), 'utf8');
  fs.writeFileSync(vttPath, DEMO_VTT, 'utf8');
  fs.writeFileSync(notePath, DEMO_NOTE, 'utf8');

  const result = await exportDeliveryPackage({
    projectTitle: args.title,
    sop: parsed.sop,
    sopVersion: 1,
    manifest: {
      sha256: 'DEMO-DATA-NO-REAL-PROJECT',
      modelSlots: ['llm', 'tts'],
      estimatedCost: null,
    },
    reviewLog: [],
    artifacts: [posterPath, vttPath, notePath],
    costRows: [],
    outDir: workRoot,
    demoMode: true,
    versionDiff: null,
  });
  if (!result.ok) throw new Error(result.error || '交付包生成失败');

  const extractDir = path.join(workRoot, 'verify');
  fs.mkdirSync(extractDir, { recursive: true });
  const zip = await JSZip.loadAsync(fs.readFileSync(result.zipPath));
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const target = path.join(extractDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, await entry.async('nodebuffer'));
  }
  const verify = verifyChecksums(extractDir);
  const reportPath = path.join(extractDir, 'acceptance-report.html');
  const reportExists = fs.existsSync(reportPath);
  const reportHtml = reportExists ? fs.readFileSync(reportPath, 'utf8') : '';
  const reportCheck = {
    exists: reportExists,
    noScript: reportExists && !/<script/i.test(reportHtml),
    noExternalUrl: reportExists && !/https?:\/\//i.test(reportHtml),
    demoMarked: reportExists && /Demo Data/.test(reportHtml) && /非真人审校/.test(reportHtml),
  };
  const reportOk = reportCheck.exists && reportCheck.noScript && reportCheck.noExternalUrl && reportCheck.demoMarked;

  console.log(JSON.stringify({
    ok: Boolean(result.ok && verify.ok && reportOk),
    demoData: true,
    zipPath: result.zipPath,
    zipSha256: result.zipSha256,
    bytes: result.bytes,
    files: result.files,
    checksums: result.checksums.length,
    checksumVerify: verify,
    acceptanceReport: reportCheck,
    outDir: workRoot,
  }, null, 2));
  if (!verify.ok) {
    console.error('checksums.txt 校验失败：', verify.errors.join('；'));
    process.exitCode = 1;
  }
  if (!reportOk) {
    console.error('acceptance-report.html 校验失败：', JSON.stringify(reportCheck));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exitCode = 1;
});
