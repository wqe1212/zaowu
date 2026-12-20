'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');

const ROOT = path.resolve(__dirname, '..');
const catalog = require('../shared/template-catalog.cjs');
const plan = require('../shared/sandbox-plan.cjs');
const schema = require('../shared/sop-schema.cjs');
const { topoSortNodes } = require('../shared/template-engine.cjs');
const { createSandboxService } = require('../electron/services/sandbox-service.cjs');
const { verifyChecksums, exportDeliveryPackage } = require('../electron/services/delivery-package.cjs');
const { buildAcceptanceReport } = require('../shared/acceptance-report.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');

function listWorkflowItems() {
  const dir = path.join(ROOT, 'workflows');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sop.json')).map((fileName) => {
    const sop = JSON.parse(fs.readFileSync(path.join(dir, fileName), 'utf8'));
    return { fileName, filePath: path.join(dir, fileName), ok: true, sop };
  });
}

function makeFakes({ ffmpegOk = true } = {}) {
  const composeCalls = [];
  const ttsEngine = {
    synthesizeShotAudio: async ({ shot, index, outDir }) => {
      fs.mkdirSync(outDir, { recursive: true });
      const audioPath = path.join(outDir, `audio-${String(index + 1).padStart(2, '0')}.wav`);
      fs.writeFileSync(audioPath, Buffer.from('RIFF-fake-wav-' + index));
      return { ok: true, audioPath, durationSec: 3.2, text: shot.narration, engineUsed: 'fake-local-voice', voiceId: 'fake-zh' };
    },
  };
  const ffmpegComposer = {
    composeFilm: async (payload) => {
      composeCalls.push(payload);
      fs.mkdirSync(payload.outDir, { recursive: true });
      const mp4Path = path.join(payload.outDir, 'video-1080p.mp4');
      fs.writeFileSync(mp4Path, Buffer.from('FAKE-MP4-BYTES-' + payload.visualFrames.length + '-' + payload.voiceTracks.length));
      return {
        ok: true, mp4Path, vttPath: path.join(payload.outDir, 'captions.vtt'), srtPath: path.join(payload.outDir, 'captions.srt'),
        callSheetPath: path.join(payload.outDir, 'call-sheet.html'), totalDurationSec: 19.2, width: 1920, height: 1080, audioMode: 'narration',
      };
    },
  };
  return {
    composeCalls,
    deps: {
      getFfmpegInfo: () => (ffmpegOk
        ? { ok: true, ffmpegPath: path.join(os.tmpdir(), 'no-such-ffmpeg.exe'), ffprobePath: path.join(os.tmpdir(), 'no-such-ffprobe.exe') }
        : { ok: false, ffmpegPath: '', ffprobePath: '' }),
      templatesDir: path.join(ROOT, 'workflows'),
      framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'),
      ttsEngine,
      ffmpegComposer,
    },
  };
}

test('模板目录分组：内置模板中置顶 1 套商业主推模板，其余折叠（含新增企业标杆 SOP）', () => {
  const items = listWorkflowItems();
  assert.ok(items.length >= 11, `内置模板应不少于 11 套，实际=${items.length}`);
  const part = catalog.partitionTemplateItems(items);
  assert.equal(part.total, items.length);
  assert.ok(part.featured);
  assert.equal(part.featured.sop.meta.id, 'product-launch-ad-loop');
  assert.equal(part.featured.fileName, catalog.FEATURED_TEMPLATE_FILE);
  assert.equal(part.others.length, items.length - 1);
  assert.ok(!part.others.some((x) => x.sop.meta.id === 'product-launch-ad-loop'));
  assert.ok(part.others.some((x) => x.sop.meta.id === 'emotion-short-30s'));
  assert.ok(part.others.some((x) => x.sop.meta.id === 'enterprise-data-video-loop'));
  assert.ok(part.others.some((x) => x.sop.meta.id === 'brand-design-video-sync'));
  assert.match(catalog.FEATURED_BADGE, /推荐：团队标准生产线（免配置体验）/);
  assert.equal(catalog.partitionTemplateItems([]).featured, null);
  assert.equal(catalog.partitionTemplateItems(items).moreCount, items.length - 1);
});

test('离线沙盒 SOP：合法性、拓扑、诚实标注与 6 镜样板脚本', () => {
  const sop = plan.buildSandboxSop();
  const check = schema.validateSop(sop);
  assert.equal(check.ok, true, check.errors.join('; '));
  const topo = topoSortNodes(sop.nodes, sop.edges);
  assert.equal(topo.ok, true);
  assert.equal(sop.nodes.length, 7);
  assert.ok(sop.nodes.some((n) => n.kind === 'review' && n.id === 'n3_review_script'));
  assert.ok(sop.nodes.some((n) => n.kind === 'review' && n.id === 'n7_review_final'));
  assert.equal(sop.meta.offlineSample, true);
  assert.equal(sop.meta.notice, plan.SANDBOX_NOTICE);
  assert.match(sop.meta.notice, /离线演示样板数据（免 API Key 体验）/);
  assert.match(sop.meta.notice, /接入自有模型 Key \/ 本地 Ollama 即切为真实项目生产/);
  assert.equal(sop.meta.baseTemplateId, 'product-launch-ad-loop');
  assert.equal(plan.SANDBOX_SHOTS.length, 6);
  assert.equal(plan.SANDBOX_FRAME_FILES.v1.length, 6);
  assert.equal(plan.SANDBOX_FRAME_FILES.v2.length, 6);
  const allText = plan.SANDBOX_SHOTS.map((s) => s.narration + s.subtitle).join('\n');
  assert.doesNotMatch(allText, /根治|治愈|疗效|100%|第一/);
  const frameDigests = [];
  for (const variant of ['v1', 'v2']) {
    for (const name of plan.SANDBOX_FRAME_FILES[variant]) {
      const file = path.join(ROOT, 'electron', 'assets', 'sandbox', name);
      assert.ok(fs.existsSync(file), `缺少内置分镜帧 ${name}`);
      const buf = fs.readFileSync(file);
      assert.equal(buf.slice(1, 4).toString('ascii'), 'PNG');
      // 高质感商业分镜帧门禁：12 张均为 1920x1080 真彩色 PNG 且体积达到成品样片帧水平（约 1.3-1.7MB），
      // 防止回退成旧版深蓝底几何圆圈/无字横线的简陋占位图。
      assert.equal(buf.readUInt32BE(16), 1920, `${name} 宽度必须为 1920`);
      assert.equal(buf.readUInt32BE(20), 1080, `${name} 高度必须为 1080`);
      assert.ok(buf[24] === 8, `${name} 位深必须为 8bit`);
      assert.ok(buf.length > 1_000_000, `${name} 体积异常（疑似退回简陋占位帧）：${buf.length}`);
      frameDigests.push(buf.toString('base64'));
    }
  }
  assert.equal(new Set(frameDigests).size, 12, '12 张分镜帧必须互不相同');

  for (const shot of plan.SANDBOX_SHOTS) {
    assert.equal(shot.durationMode, 'voice_aligned', `第 ${shot.shotNo} 镜必须按配音对齐而非固定秒数`);
    assert.ok(!Object.prototype.hasOwnProperty.call(shot, 'durationSec'), `第 ${shot.shotNo} 镜不得写死 durationSec`);
  }
  for (const shot of plan.SANDBOX_SHOTS_V2) {
    assert.equal(shot.durationMode, 'voice_aligned');
    assert.ok(!Object.prototype.hasOwnProperty.call(shot, 'durationSec'));
  }
  const sopText = JSON.stringify(sop);
  assert.doesNotMatch(sopText, /30 秒|"durationSec":\s*4\b/, '离线沙盒 SOP 不应写死 30 秒或单镜 4 秒');
  assert.match(sop.sandbox.timingNote, /不预设固定秒数/);
  assert.match(sop.sandbox.timingNote, /本机配音实际长度/);
});

test('离线沙盒分镜帧美术源：12 镜带清晰镜头编号与中英分镜排版，v1 暖橙 / v2 深蓝金双版本', () => {
  const art = require('../scripts/sandbox-frames-art.cjs');
  assert.equal(art.SHOTS.length, 6);
  for (const variant of ['v1', 'v2']) {
    for (let i = 0; i < 6; i += 1) {
      const html = art.buildFrameHtml(variant, i);
      assert.match(html, new RegExp(`SHOT 0${i + 1} / 06`));
      assert.match(html, /栖木/);
      assert.match(html, /晨露修护精华/);
      assert.match(html, new RegExp(variant === 'v1' ? 'V1 初稿 · 暖橙' : 'V2 重做 · 深蓝金'));
      assert.match(html, /离线演示样板 · 非 AI 实时生成/);
      assert.match(html, /Microsoft YaHei/);
      assert.match(html, /时长随配音对齐/, '分镜帧必须注明时长随配音对齐');
      assert.doesNotMatch(html, /<span class="meta-dur">\s*\d+(?:\.\d+)?\s*(?:s|秒)\s*<\/span>/i, '分镜帧不得标注静态秒数');
      assert.doesNotMatch(html, />\s*4s\s*</i, '分镜帧不得出现固定 4s 标注');
      assert.doesNotMatch(html, /30 秒/, '分镜帧不得沿用与成片不符的 30 秒口径');
      assert.doesNotMatch(html, /https?:\/\//, '分镜帧美术源禁止外链');
    }
  }
  const v1 = art.buildFrameHtml('v1', 2);
  const v2 = art.buildFrameHtml('v2', 2);
  assert.match(v1, /every|Every|晨间护理/);
  assert.match(v2, /深蓝玻璃瓶身与金色光影/);
  assert.match(v2, /新主视觉 · V2 深蓝金 VI/);
});

test('分镜帧底部烧录字幕安全净空带：12 张前景底边 ≤ 790px、页脚贴底且不与两行字幕相撞', () => {
  const crypto = require('crypto');
  const art = require('../scripts/sandbox-frames-art.cjs');
  const assetsDir = path.join(ROOT, 'electron', 'assets', 'sandbox');
  const reportPath = path.join(assetsDir, 'frame-safe-zones.json');
  assert.ok(fs.existsSync(reportPath), '缺少 frame-safe-zones.json，请重跑 npx electron scripts/generate-sandbox-frames.cjs');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.subtitleSafeTopPx, art.SUBTITLE_SAFE_TOP);
  assert.equal(report.subtitleSafeTopPx, 790);
  // 成片 libass 烧录两行字幕白字实测 y=816..944、含描边约 808..951；安全净空带上限须留出余量。
  assert.ok(report.subtitleSafeTopPx <= 800, '安全净空带上限必须高于成片两行字幕顶边（白字约 816）至少 16px');
  assert.ok(Array.isArray(report.subtitleBurnBandPx) && report.subtitleBurnBandPx[1] <= 1000);
  assert.equal(report.frames.length, 12, '应覆盖 v1/v2 共 12 张分镜帧');
  const frameNames = new Set(report.frames.map((f) => f.name));
  for (const variant of ['v1', 'v2']) {
    for (let i = 0; i < 6; i += 1) {
      const name = `frame-${variant}-0${i + 1}.png`;
      const f = report.frames.find((x) => x.name === name);
      assert.ok(f, `缺少 ${name} 的烧录安全区实测记录`);
      const html = art.buildFrameHtml(variant, i);
      const htmlSha = crypto.createHash('sha256').update(Buffer.from(html, 'utf8')).digest('hex');
      assert.equal(f.htmlSha256, htmlSha, `${name} 美术源已变更，请重跑 npx electron scripts/generate-sandbox-frames.cjs 重出帧与安全区报告`);
      const pngSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(assetsDir, name))).digest('hex');
      assert.equal(f.pngSha256, pngSha, `${name} PNG 与安全区报告不一致，请重新生成 12 张分镜帧`);
      assert.ok(Array.isArray(f.items) && f.items.length >= 1, `${name} 应有前景元素测量`);
      for (const item of f.items) {
        assert.ok(item.role, `${name} 前景测量缺少角色标识`);
        assert.ok(item.bottom <= art.SUBTITLE_SAFE_TOP + 0.05, `${name} 的 ${item.role} 底边 ${item.bottom}px 超过烧录字幕安全净空上限 ${art.SUBTITLE_SAFE_TOP}px`);
      }
      assert.ok(f.maxFgBottom <= art.SUBTITLE_SAFE_TOP + 0.05, `${name} 最大前景底边 ${f.maxFgBottom}px 超限`);
      assert.ok(f.footer && f.footer.top >= 1000, `${name} 页脚应贴底（实测顶 ${f.footer && f.footer.top}px）`);
      assert.ok(f.footer.bottom <= 1043, `${name} 页脚不得压到内框线（实测底 ${f.footer.bottom}px）`);
      assert.ok(f.footer.top >= report.subtitleBurnBandPx[1], `${name} 页脚顶不得进入字幕带`);
    }
  }
  assert.equal(frameNames.size, 12);
  const rolesOf = (name) => report.frames.find((x) => x.name === name).items.map((x) => x.role);
  for (const v of ['v1', 'v2']) {
    assert.ok(rolesOf(`frame-${v}-02.png`).includes('barrier-visual'), '第 2 镜须实测右侧圆盘主体');
    assert.ok(rolesOf(`frame-${v}-03.png`).includes('product-bottle'), '第 3 镜须实测右侧产品瓶');
    assert.ok(rolesOf(`frame-${v}-04.png`).includes('craft-meter'), '第 4 镜须实测品控环与滴管主体');
    assert.ok(rolesOf(`frame-${v}-05.png`).includes('sill'), '第 5 镜须实测窗台');
    assert.ok(rolesOf(`frame-${v}-05.png`).includes('commute-bag'), '第 5 镜须实测通勤包');
    assert.ok(rolesOf(`frame-${v}-05.png`).includes('mini-bottle'), '第 5 镜须实测随身小瓶');
    assert.ok(rolesOf(`frame-${v}-06.png`).includes('gift-box'), '第 6 镜须实测礼盒与金标');
    assert.ok(rolesOf(`frame-${v}-06.png`).includes('gift-bottle'), '第 6 镜须实测礼盒旁产品瓶');
  }
});

test('样片时长口径：按本机配音实际长度对齐，不写死 4s / 30 秒 / 60 秒承诺', () => {
  const composer = require('../electron/services/ffmpeg-composer.cjs');
  const voiceDurs = [3.787574, 8.430295, 6.046939, 5.76, 4.305941, 5.355692];
  let sum = 0;
  voiceDurs.forEach((voiceDur, i) => {
    const aligned = composer.resolveAlignedShotDuration(
      { shotNo: i + 1, durationMode: 'voice_aligned', narration: '样板口播' },
      { durationSec: voiceDur, engineUsed: 'windows-sapi-zh' },
      { audioMode: 'narration' },
    );
    assert.equal(aligned, Number((voiceDur + 0.35).toFixed(2)), `第 ${i + 1} 镜应按配音 + 0.35s 对齐`);
    sum += aligned;
  });
  assert.ok(Math.abs(sum - 35.79) < 0.06, `六镜合计应约 35.8 秒，实际 ${sum}`);
  const shortAligned = composer.resolveAlignedShotDuration(
    { shotNo: 1, durationMode: 'voice_aligned', narration: '短句' },
    { durationSec: 2.5, engineUsed: 'windows-sapi-zh' },
    { audioMode: 'narration' },
  );
  assert.equal(shortAligned, 2.85, '短配音不得被拉长到固定 4 秒');

  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const sandboxFiles = [
    'shared/sandbox-plan.cjs', 'shared/template-catalog.cjs', 'shared/i18n.cjs',
    'electron/services/sandbox-service.cjs', 'scripts/sandbox-frames-art.cjs',
    'src/components/OfflineSandboxModal.jsx', 'src/components/DirectorPanel.jsx',
    'src/components/SopMarketplaceModal.jsx',
  ];
  const banned = [
    '30 秒宣发合规成片线', '30 秒脚本', '30s launch line', 'Brand 30s compliant launch film',
    '60 秒免配置体验', '60 秒实战预演', '60s rehearsal', 'Start 60s rehearsal', '60s sandbox',
    '约 60 秒', 'about 60s', '约 10-20 秒', 'about 10-20s',
  ];
  for (const rel of sandboxFiles) {
    const text = read(rel);
    for (const phrase of banned) {
      assert.ok(!text.includes(phrase), `${rel} 不应再出现未兑现的固定承诺：${phrase}`);
    }
  }
  const i18n = read('shared/i18n.cjs');
  assert.match(i18n, /进入零密钥离线沙盒（约 1–2 分钟）/);
  assert.match(i18n, /Open zero-key offline sandbox \(about 1–2 min\)/);
  const modal = read('src/components/OfflineSandboxModal.jsx');
  assert.match(modal, /全程通常 1–2 分钟/);
  assert.match(modal, /实际耗时取决于本机性能与配音时长/);
  const zhReadme = read('README.md');
  const enReadme = read('README.en.md');
  assert.doesNotMatch(zhReadme, /约 1 分钟，非 AI 实时生成/);
  assert.match(zhReadme, /单机单次.*非.*承诺|不是固定耗时承诺/);
  assert.match(enReadme, /not a fixed (timing )?promise|not a guarantee/i);
});

test('安全提速快车道：逐镜预烧字幕 + 流复制封装，仍产出对齐的 1080P H.264/AAC 成片', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const os = require('os');
  const { execFileSync } = require('child_process');
  const ttsEngine = require('../electron/services/tts-engine.cjs');
  const composer = require('../electron/services/ffmpeg-composer.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sandbox-fastlane-'));
  try {
    const shots = [plan.SANDBOX_SHOTS[0], plan.SANDBOX_SHOTS[4]].map((s) => ({ ...s }));
    const voiceDir = path.join(tmp, 'voice');
    const tracks = await Promise.all(shots.map(async (shot, i) => {
      const res = await ttsEngine.synthesizeShotAudio({
        shot, index: i, outDir: path.join(voiceDir, `shot-${i + 1}`), providerConfig: {},
        ffmpegPath: ff.ffmpegPath, ffprobePath: ff.ffprobePath, localOnly: true,
      });
      assert.equal(res.ok, true);
      return { shotNo: shot.shotNo, audioPath: res.audioPath, durationSec: res.durationSec, text: shot.narration, engineUsed: res.engineUsed };
    }));
    const outDir = path.join(tmp, 'compose');
    const expectedSec = tracks.reduce((sum, tr) => sum + Math.round((tr.durationSec + 0.35) * 25) / 25, 0);
    const res = await composer.composeFilm({
      ffmpegPath: ff.ffmpegPath, ffprobePath: ff.ffprobePath, projectTitle: '快车道测试',
      shots, visualFrames: ['frame-v2-01.png', 'frame-v2-05.png'].map((name, i) => ({
        path: path.join(ROOT, 'electron', 'assets', 'sandbox', name), shotNo: i + 1, mediaKind: 'image',
      })),
      voiceTracks: tracks, outDir, width: 1920, height: 1080, audioMode: 'narration', burnSubtitles: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.fastLane, true, '静态图 + 真实配音 + 烧字幕应启用逐镜预烧字幕后流复制快车道');
    assert.equal(res.subtitleMode, 'per_shot_burn');
    assert.equal(res.motionMode, 'kenburns_push_1.04_bottom_anchor', '静态图快车道应带底部锚定 1.00→1.04 平滑推近微动效');
    assert.ok(Math.abs(res.plannedDurationSec - expectedSec) < 0.06, `字幕总时长应按配音实测对齐：${res.plannedDurationSec} vs ${expectedSec}`);
    assert.ok(Math.abs(res.totalDurationSec - expectedSec) < 0.12, `成片时长应按配音实测对齐：${res.totalDurationSec} vs ${expectedSec}`);
    assert.ok(fs.existsSync(res.mp4Path) && fs.statSync(res.mp4Path).size > 20000);
    assert.equal(fs.readdirSync(outDir).filter((n) => /^seg-.*\.zh\.srt$/.test(n)).length, 0, '临时逐镜字幕应在合成后清理');
    const probe = JSON.parse(execFileSync(ff.ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', res.mp4Path], { encoding: 'utf8' }));
    const v = (probe.streams || []).find((s) => s.codec_type === 'video');
    const a = (probe.streams || []).find((s) => s.codec_type === 'audio');
    assert.ok(v && v.codec_name === 'h264' && Number(v.width) === 1920 && Number(v.height) === 1080);
    assert.ok(a && a.codec_name === 'aac');
    const srtText = fs.readFileSync(res.srtPath, 'utf8');
    assert.match(srtText, /每个清晨，肌肤都值得一次温柔以待。/);
    assert.match(srtText, /早晚两泵，轻拍吸收，陪你从容出门。/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('computeRejectImpact 真实影响集：打回画面分支时并行配音 n5_voice 保留复用', () => {
  const nodes = plan.createInitialNodes().map((n) => (
    ['n6_compose', 'n7_review_final'].includes(n.id) ? n : { ...n, status: 'completed', revision: 1 }
  ));
  const impact = plan.computeSandboxImpact({ nodeStates: nodes, targetNodeId: 'n4_visual' });
  assert.equal(impact.ok, true);
  assert.deepEqual(impact.resetNodeIds, ['n4_visual', 'n6_compose', 'n7_review_final']);
  assert.deepEqual(impact.reusedNodeIds, ['n1_brief', 'n2_script', 'n3_review_script', 'n5_voice']);
  assert.equal(impact.reusedParallelVoice, true);
  assert.equal(impact.savedVoiceCalls, 1);
  assert.match(impact.summary, /并行配音分支/);
  const whole = plan.computeSandboxImpact({ nodeStates: nodes, targetNodeId: 'n2_script' });
  assert.deepEqual(whole.resetNodeIds, ['n2_script', 'n3_review_script', 'n4_visual', 'n5_voice', 'n6_compose', 'n7_review_final']);
  assert.deepEqual(whole.reusedNodeIds, ['n1_brief']);
  assert.equal(whole.reusedParallelVoice, false);
});

test('零密钥离线全链路服务：预演→打回→签字→1080P 合成→验收包（真实 review-log 与 SHA-256）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sandbox-'));
  const fakes = makeFakes();
  const service = createSandboxService({ ...fakes.deps, getOutputBaseDir: () => tmp });
  try {
    const started = await service.start({});
    assert.equal(started.ok, true);
    const state0 = started.state;
    assert.equal(state0.stage, 'created');
    assert.equal(state0.dataSource, 'offline_sample');
    assert.equal(state0.counters.llmApiCalls, 0);
    assert.ok(fs.existsSync(path.join(state0.runDir, 'sandbox-scene.sop.json')));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state0.runDir, 'sandbox-scene.sop.json'), 'utf8')).meta.notice, plan.SANDBOX_NOTICE);

    const prepared = await service.prepare({ runId: state0.runId });
    assert.equal(prepared.ok, true, prepared.error);
    assert.equal(prepared.state.stage, 'prepared');
    assert.equal(prepared.state.voice.tracks.length, 6);
    assert.equal(prepared.state.counters.ttsShotSynthCalls, 6);
    assert.equal(prepared.state.counters.ttsBatchRuns, 1);
    assert.equal(prepared.state.nodes.find((n) => n.id === 'n5_voice').status, 'completed');
    assert.equal(prepared.state.reviewLog.length, 0, '预演不得伪造人工签字记录');

    // 用另一轮独立 run 验证未签字不能合成
    const run2 = await service.start({});
    const run2prep = await service.prepare({ runId: run2.state.runId });
    assert.equal(run2prep.ok, true);
    const earlyCompose = await service.compose({ runId: run2.state.runId });
    assert.equal(earlyCompose.ok, false);
    assert.equal(earlyCompose.code, 'NOT_APPROVED');

    // 继续第 1 轮：打回必须带理由
    const noNote = await service.reject({ runId: state0.runId, targetNodeId: 'n4_visual', note: '   ' });
    assert.equal(noNote.ok, false);
    assert.equal(noNote.code, 'NOTE_REQUIRED');

    const rejected = await service.reject({
      runId: state0.runId, targetNodeId: 'n4_visual', note: '第 3 镜主色偏旧版暖橙，按新版 VI 重做画面',
      reviewerName: '测试审核人', reviewerRole: '内容负责人',
    });
    assert.equal(rejected.ok, true, rejected.error);
    assert.deepEqual(rejected.impact.resetNodeIds, ['n4_visual', 'n6_compose', 'n7_review_final']);
    assert.deepEqual(rejected.impact.reusedNodeIds, ['n1_brief', 'n2_script', 'n3_review_script', 'n5_voice']);
    assert.equal(rejected.impact.reusedParallelVoice, true);
    assert.equal(rejected.state.stage, 'rejected');
    assert.equal(rejected.state.frames.revision, 'v2');
    assert.equal(rejected.state.counters.ttsShotSynthCalls, 6, '打回画面分支不得重复合成配音');
    assert.equal(rejected.state.counters.ttsBatchRuns, 1);
    assert.equal(rejected.state.counters.voiceReuseCount, 1);
    assert.equal(rejected.state.counters.llmApiCalls, 0);
    assert.equal(rejected.state.nodes.find((n) => n.id === 'n5_voice').reusedCount, 1);
    assert.equal(rejected.state.nodes.find((n) => n.id === 'n4_visual').revision, 2);
    const logAfterReject = JSON.parse(fs.readFileSync(path.join(state0.runDir, 'review-log.json'), 'utf8'));
    assert.equal(logAfterReject.length, 1);
    assert.equal(logAfterReject[0].decision, 'reject');
    assert.equal(logAfterReject[0].note, '第 3 镜主色偏旧版暖橙，按新版 VI 重做画面');
    assert.equal(logAfterReject[0].outputHash.length, 64);
    assert.equal(logAfterReject[0].dataSource, 'offline_sample');

    const approved = service.approve({
      runId: state0.runId, reviewerName: '测试审核人', reviewerRole: '内容负责人', note: '画面已重做，同意合成。',
    });
    assert.equal(approved.ok, true, approved.error);
    assert.equal(approved.state.stage, 'approved');
    assert.equal(approved.record.decision, 'approve');
    assert.equal(approved.record.reviewer, '测试审核人');
    const logAfterApprove = JSON.parse(fs.readFileSync(path.join(state0.runDir, 'review-log.json'), 'utf8'));
    assert.equal(logAfterApprove.length, 2);
    assert.deepEqual(logAfterApprove.map((r) => r.decision), ['reject', 'approve']);
    assert.deepEqual(logAfterApprove[0].targetNodeId, 'n4_visual');

    const composed = await service.compose({ runId: state0.runId });
    assert.equal(composed.ok, true, composed.error);
    assert.equal(composed.state.stage, 'composed');
    assert.equal(fakes.composeCalls.length, 1);
    const call = fakes.composeCalls[0];
    assert.equal(call.width, 1920);
    assert.equal(call.height, 1080);
    assert.equal(call.shots.length, 6);
    assert.ok(call.shots.every((s) => s.durationMode === 'voice_aligned' && !Object.prototype.hasOwnProperty.call(s, 'durationSec')), '沙盒传给 FFmpeg 合成的分镜必须按配音对齐而非固定 4s');
    assert.equal(call.visualFrames.length, 6);
    assert.match(call.visualFrames[0].path.replace(/\\/g, '/'), /frames\/v2\/frame-v2-01\.png$/);
    assert.equal(call.voiceTracks.length, 6);
    assert.ok(call.voiceTracks.every((t) => fs.existsSync(t.audioPath)));
    assert.equal(composed.state.counters.ttsShotSynthCalls, 6);
    assert.equal(composed.state.counters.composeCalls, 1);
    assert.equal(composed.state.counters.realFfmpegCompose, true);
    assert.equal(composed.state.counters.llmApiCalls, 0);
    assert.equal(composed.state.compose.voiceReused, true);

    const exported = await service.exportPack({ runId: state0.runId, locale: 'zh-CN' });
    assert.equal(exported.ok, true, exported.error);
    assert.equal(exported.state.stage, 'exported');
    const d = exported.delivery;
    assert.equal(d.checksum.ok, true, d.checksum.errors.join('; '));
    assert.equal(d.checksum.checked, d.zippedFileCount - 1, 'checksums.txt 覆盖除自身外的全部文件');
    assert.equal(verifyChecksums(d.unpackDir).ok, true);
    assert.ok(fs.existsSync(d.zipPath));
    assert.ok(fs.existsSync(d.reportPath));
    const zip = await JSZip.loadAsync(fs.readFileSync(d.zipPath));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    for (const required of ['review-log.json', 'review-log.csv', 'cost-report.csv', 'compliance-report.json', 'checksums.txt', 'acceptance-report.html', 'README.md']) {
      assert.ok(names.includes(required), `验收包缺少 ${required}`);
    }
    assert.ok(names.includes('final/video-1080p.mp4'));
    assert.ok(names.some((n) => n.startsWith('sop/') && n.endsWith('.sop.json')));
    assert.equal(names.filter((n) => /^final\/shot-\d+\.png$/.test(n)).length, 6);
    const zipLog = JSON.parse(await zip.file('review-log.json').async('string'));
    assert.equal(zipLog.length, 2);
    assert.equal(zipLog[0].decision, 'reject');
    assert.equal(zipLog[1].decision, 'approve');
    assert.equal(zipLog[1].reviewer, '测试审核人');
    const report = await zip.file('acceptance-report.html').async('string');
    assert.match(report, /离线演示样板数据（免 API Key 体验）/);
    assert.doesNotMatch(report, /<script/i);
    assert.doesNotMatch(report, /https?:\/\//i);
    const readme = await zip.file('README.md').async('string');
    assert.match(readme, /离线演示样板数据（免 API Key 体验）/);
    assert.match(readme, /审校记录：2 条（通过 1 \/ 驳回 1）/);
    const cost = await zip.file('cost-report.csv').async('string');
    assert.match(cost, /离线样板（无模型 API 调用）/);
    assert.match(cost, /并行配音分支复用 1 次/);
    assert.match(cost, /0 次模型 API 调用；本机配音 6 段（1 次批量）/);
    const summary = d.reviewSummary;
    assert.equal(summary.total, 2);
    assert.equal(summary.rejects, 1);
    assert.equal(summary.approves, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('打回脚本分支：受影响节点全部重做并重新本机配音；缺 FFmpeg 时给出明确错误', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sandbox-n2-'));
  const fakes = makeFakes();
  const service = createSandboxService({ ...fakes.deps, getOutputBaseDir: () => tmp });
  try {
    const started = await service.start({});
    const runId = started.state.runId;
    await service.prepare({ runId });
    const rejected = await service.reject({ runId, targetNodeId: 'n2_script', note: '第 3 镜卖点不够清楚，重写脚本' });
    assert.equal(rejected.ok, true, rejected.error);
    assert.equal(rejected.impact.reusedParallelVoice, false);
    assert.equal(rejected.state.counters.ttsBatchRuns, 2);
    assert.equal(rejected.state.counters.ttsShotSynthCalls, 12);
    assert.equal(rejected.state.scriptRevision, 2);
    assert.equal(rejected.state.nodes.find((n) => n.id === 'n5_voice').revision, 2);
    assert.equal(fakes.composeCalls.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sandbox-noff-'));
  const fakesNoFf = makeFakes({ ffmpegOk: false });
  const service2 = createSandboxService({ ...fakesNoFf.deps, getOutputBaseDir: () => tmp2 });
  try {
    const started = await service2.start({});
    const runId = started.state.runId;
    await service2.prepare({ runId });
    await service2.reject({ runId, targetNodeId: 'n4_visual', note: '画面重做' });
    service2.approve({ runId, reviewerName: '体验者' });
    const res = await service2.compose({ runId });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'FFMPEG_MISSING');
    assert.match(res.error, /一键下载并安装官方 FFmpeg/);
  } finally {
    fs.rmSync(tmp2, { recursive: true, force: true });
  }
});

test('交付包 sampleNotice 扩展不破坏原有 demoMode 与英文交付', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sample-notice-'));
  try {
    const video = path.join(dir, 'final.mp4');
    fs.writeFileSync(video, Buffer.from('fake-video'));
    const res = await exportDeliveryPackage({
      projectTitle: '离线样板', sop: plan.buildSandboxSop(), sopVersion: 1, reviewLog: [], artifacts: [video], outDir: path.join(dir, 'out'),
      demoMode: true, sampleNotice: plan.SANDBOX_NOTICE, locale: 'zh-CN',
    });
    assert.equal(res.ok, true);
    assert.match(res.reportHtml, /离线演示样板数据（免 API Key 体验）/);
    assert.ok(!res.reportHtml.includes('非真人审校 · 非真实 AI 成片'), 'sampleNotice 模式不得误标为非真实合成');
    assert.equal(res.acceptanceReport.sampleNotice, true);
    const plain = buildAcceptanceReport({ projectTitle: 'Demo', demoMode: true, locale: 'zh-CN' });
    assert.match(plain.html, /Demo Data（演示样本）/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('前端与主进程接线：首启一屏式场景引导 + 主画布导演台 + 一键合成/单镜重做/导出 API', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const wizard = read('src/components/FirstRunWizard.jsx');
  const director = read('src/components/DirectorPanel.jsx');
  const market = read('src/components/SopMarketplaceModal.jsx');
  const app = read('src/App.jsx');
  const preload = read('electron/preload.cjs');
  const main = read('electron/main.cjs');
  const modal = read('src/components/OfflineSandboxModal.jsx');
  const studio = read('src/components/OnboardingStudio.jsx');

  // 旧向导与旧弹窗文件仍保留供历史回归检查，但首启链路已切换为 OnboardingStudio。
  assert.match(wizard, /partitionTemplateItems/);
  assert.match(wizard, /onOpenSandbox/);
  assert.match(modal, /sandbox-prepare-btn/);

  assert.match(director, /partitionTemplateItems/);
  assert.match(director, /hero-featured-template/);
  assert.match(director, /hero-sandbox-btn/);
  assert.match(director, /hero-more-templates-btn/);
  assert.match(director, /FEATURED_BADGE/);

  assert.match(market, /partitionTemplateItems/);
  assert.match(market, /market-more-templates-btn/);
  assert.match(market, /className="zw-ov is-submodal"/);

  // 新一屏引导接线：App 挂载 OnboardingStudio，主界面入口打开导演台，不再挂载旧双弹窗。
  assert.match(app, /OnboardingStudio/);
  assert.match(app, /onOpenSandbox=\{openOfflineSandbox\}/);
  assert.doesNotMatch(app, /<FirstRunWizard\b/);
  assert.doesNotMatch(app, /<OfflineSandboxModal\b/);
  assert.match(app, /studioEntry/);
  assert.match(studio, /ONBOARDING_SCENES/);
  assert.match(studio, /data-testid="scene-gallery"/);
  assert.match(studio, /data-testid="model-drawer-btn"/);
  assert.match(studio, /data-testid="studio-compose-btn"/);
  assert.match(studio, /data-testid="studio-export-btn"/);
  assert.match(studio, /studio-redo-btn-/);
  assert.match(studio, /sandboxQuickCompose/);
  assert.match(studio, /sandboxRedoShot/);
  assert.match(studio, /sandboxExport/);
  assert.match(studio, /内置精调版式演示帧/);

  for (const api of ['sandboxStart', 'sandboxGet', 'sandboxPrepare', 'sandboxReject', 'sandboxApprove', 'sandboxCompose', 'sandboxQuickCompose', 'sandboxRedoShot', 'sandboxExport']) {
    assert.match(preload, new RegExp(`${api}:`), `preload 缺少 ${api}`);
  }
  assert.match(main, /registerSandboxIpc/);
  assert.match(main, /createSandboxService/);
});
