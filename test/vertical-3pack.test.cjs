'use strict';
/**
 * 垂直场景精修防回归测试：
 * 四大核心垂类动态版式帧（电商规格 / 知识数字断句 / 短剧双角色反打 / 企业培训步骤重绘）、专属封面与预览示意帧、
 * 字幕净空标记、声线绑定、单镜局部重渲染、video poster 与快车道微动效。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const scenes = require('../shared/onboarding-scenes.cjs');
const tpl = require('../shared/scene-frame-templates.cjs');
const { createSandboxService } = require('../electron/services/sandbox-service.cjs');

function makeService() {
  const ttsCalls = [];
  const composeCalls = [];
  const frameCalls = [];
  const ttsEngine = {
    synthesizeShotAudio: async ({ shot, index, outDir }) => {
      ttsCalls.push({
        index, narration: shot.narration, subtitle: shot.subtitle,
        speakerId: shot.speakerId || '', voiceProfile: shot.voiceProfile || '',
      });
      fs.mkdirSync(outDir, { recursive: true });
      const audioPath = path.join(outDir, `audio-${String(index + 1).padStart(2, '0')}.wav`);
      fs.writeFileSync(audioPath, Buffer.from(`RIFF-fake-${index}-${shot.narration}-${shot.speakerId || ''}`));
      return { ok: true, audioPath, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-local-voice', voiceId: 'fake-zh' };
    },
  };
  const frameRenderer = {
    renderSceneFrames: async ({ sceneId, inputs, outDir, onlyShotNos }) => {
      fs.mkdirSync(outDir, { recursive: true });
      const shotsWanted = Array.isArray(onlyShotNos) && onlyShotNos.length ? onlyShotNos.map(Number) : [1, 2, 3, 4, 5, 6];
      const frames = shotsWanted.map((shotNo) => {
        const p = path.join(outDir, `scene-${sceneId}-shot-0${shotNo}.png`);
        const payload = [
          sceneId, shotNo, inputs.brand || '', inputs.title || '', inputs.spec || '',
          JSON.stringify(inputs.roles || null), JSON.stringify(inputs.speakers || null),
          (inputs.lines || [])[shotNo - 1] || '',
        ].join('|');
        const buf = Buffer.from(`FAKE-DYNAMIC-PNG|${payload}|render-${frameCalls.length + 1}`, 'utf8');
        fs.writeFileSync(p, buf);
        return {
          shotNo, path: p, bytes: buf.length,
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
          width: 1920, height: 1080, htmlSha256: 'fake-html-sha', maxFgBottom: 700,
          footer: { top: 1010, bottom: 1034 },
        };
      });
      frameCalls.push({ sceneId, inputs, outDir, onlyShotNos: Array.isArray(onlyShotNos) && onlyShotNos.length ? shotsWanted : null });
      return { ok: true, sceneId, frames, elapsedMs: 1 };
    },
  };
  const applyVoiceCharacter = async ({ shot, res }) => ({
    engineUsed: 'windows-sapi-zh',
    voiceId: `windows-sapi-zh:${shot.speakerId === 'b' ? 'role-b-low' : 'role-a-clear'}`,
    durationSec: Number(res.durationSec) || 2.4,
  });
  const ffmpegComposer = {
    composeFilm: async (payload) => {
      composeCalls.push(payload);
      fs.mkdirSync(payload.outDir, { recursive: true });
      const mp4Path = path.join(payload.outDir, 'video-1080p.mp4');
      fs.writeFileSync(mp4Path, Buffer.from(`FAKE-MP4-${payload.voiceTracks.length}-${payload.shots[1]?.subtitle || ''}`));
      return {
        ok: true, mp4Path,
        vttPath: path.join(payload.outDir, 'subtitles.zh.vtt'),
        srtPath: path.join(payload.outDir, 'subtitles.zh.srt'),
        callSheetPath: path.join(payload.outDir, 'call-sheet.html'),
        totalDurationSec: 16.8, width: 1920, height: 1080, audioMode: 'narration',
        fastLane: true, subtitleMode: 'per_shot_burn', motionMode: 'kenburns_push_1.04_bottom_anchor',
      };
    },
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-vertical-3pack-'));
  const service = createSandboxService({
    getFfmpegInfo: () => ({
      ok: true,
      ffmpegPath: path.join(os.tmpdir(), 'missing-ffmpeg.exe'),
      ffprobePath: path.join(os.tmpdir(), 'missing-ffprobe.exe'),
    }),
    templatesDir: path.join(ROOT, 'workflows'),
    framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'),
    ttsEngine,
    ffmpegComposer,
    frameRenderer,
    applyVoiceCharacter,
    getOutputBaseDir: () => tmp,
  });
  return { service, ttsCalls, composeCalls, frameCalls, tmp };
}

const GROSS_SOURCE = '毛利率和加价率有什么区别？进价80元，售价100元，毛利率20%，加价率25%。';

test('四大核心垂类与专属素材：6 张新封面 + 2 个预览场景专属示意帧 + 报告净空达标', () => {
  assert.deepEqual(scenes.DYNAMIC_SCENE_IDS, ['ecommerce', 'knowledge', 'drama', 'training']);
  for (const s of scenes.ONBOARDING_SCENES) {
    assert.ok(['dynamic', 'preview'].includes(s.frameMode), `${s.id} frameMode 非法`);
    assert.ok(s.badge && s.badge.length > 2, `${s.id} 缺少卡片徽章`);
    assert.ok(['v1', 'v2'].includes(s.frameVariant), `${s.id} 需保留 frameVariant 兼容字段`);
    const cover = path.join(ROOT, 'src', 'assets', 'scenes', `${s.coverKey}.jpg`);
    assert.ok(fs.existsSync(cover), `缺少封面 ${cover}`);
    const buf = fs.readFileSync(cover);
    assert.ok(buf.length > 40000, `${s.id} 新专属封面体积异常 ${buf.length}`);
    assert.equal(buf.slice(0, 3).toString('hex'), 'ffd8ff', `${s.id} 封面应为 JPEG`);
  }
  const ecom = scenes.getOnboardingScene('ecommerce');
  assert.equal(ecom.specDefault, '30ml');
  assert.match(ecom.specLabel, /规格|容量/);
  assert.ok(ecom.lines[2].includes('{spec}'), '电商第 3 镜台词必须写入规格占位符');
  const drama = scenes.getOnboardingScene('drama');
  assert.equal(drama.roles.length, 2);
  assert.deepEqual(drama.speakers, ['a', 'b', 'a', 'b', 'a', 'b']);
  assert.equal(scenes.isDynamicScene('training'), true);
  assert.equal(scenes.getOnboardingScene('training').frameMode, 'dynamic');
  assert.equal(scenes.isDynamicScene('article'), false);
  assert.equal(scenes.isDynamicScene('stage3d'), false);

  const reportPath = path.join(ROOT, 'electron', 'assets', 'scenes', 'scene-assets-report.json');
  assert.ok(fs.existsSync(reportPath), '缺少 scene-assets-report.json，请重跑 scripts/scene-assets-tool.cjs --mode=assets');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.covers.length, 6);
  assert.equal(report.previewFrames.length, 12);
  assert.ok(report.summary.maxFgBottomPx <= 790, `预览帧前景底边超限 ${report.summary.maxFgBottomPx}`);
  assert.ok(report.summary.minFooterTopPx >= 1000);
  assert.ok(report.summary.maxFooterBottomPx <= 1043);
  for (const sceneId of ['article', 'stage3d']) {
    for (let i = 1; i <= 6; i += 1) {
      const no = String(i).padStart(2, '0');
      const main = path.join(ROOT, 'electron', 'assets', 'scenes', `${sceneId}-shot-${no}.jpg`);
      const thumb = path.join(ROOT, 'src', 'assets', 'scenes', `${sceneId}-${no}.jpg`);
      assert.ok(fs.existsSync(main) && fs.statSync(main).size > 20000, `缺少预览主帧 ${main}`);
      assert.ok(fs.existsSync(thumb) && fs.statSync(thumb).size > 10000, `缺少预览缩略图 ${thumb}`);
    }
  }
});

test('电商动态版式帧：青禾 / 清润修护乳 / 350毫升 实时画入 6 镜，旧词 0 残留且保留字幕净空与诚实标注', () => {
  const inputs = { brand: '青禾', title: '清润修护乳', spec: '350毫升', lines: [] };
  const htmls = [];
  for (let i = 0; i < 6; i += 1) {
    const html = tpl.buildSceneFrameHtml('ecommerce', inputs, i);
    htmls.push(html);
    assert.ok(!html.includes('栖木'), `第 ${i + 1} 镜不应残留旧品牌栖木`);
    assert.ok(!html.includes('晨露'), `第 ${i + 1} 镜不应残留旧商品名晨露`);
    assert.ok(!html.includes('30ml'), `第 ${i + 1} 镜不应残留旧规格 30ml`);
    assert.ok(html.includes('青禾'), `第 ${i + 1} 镜应画入新品牌青禾`);
    if (i !== 1) assert.ok(html.includes('350毫升'), `第 ${i + 1} 镜应画入新规格 350毫升`);
    assert.match(html, /data-subtitle-fg=/);
    assert.match(html, /data-footer="1"/);
    assert.match(html, /非 AI 实时生成/);
    assert.match(html, /时长随配音对齐/);
    assert.match(html, /bottom:46px/);
    assert.match(html, /1920px;height:1080px/);
  }
  assert.equal(new Set(htmls).size, 6, '6 镜版式必须各不相同');
  assert.ok(htmls[2].includes('清润修护乳'), '第 3 镜产品题头应显示新商品名');
  assert.ok(htmls[2].includes('产品瓶') || htmls[2].includes('product-bottle'), '第 3 镜应绘制动态产品瓶');
  assert.ok(htmls[5].includes('礼盒') || htmls[5].includes('gift-box'), '第 6 镜应绘制动态礼盒');
  assert.ok(htmls[2].includes('350毫升日常装') || htmls[2].includes('350毫升'), '第 3 镜文案/画面需带规格');

  // 用户输入含 HTML 特殊字符时必须转义
  const xss = tpl.buildSceneFrameHtml('ecommerce', { brand: '<script>alert(1)</script>', title: 'A&B"<', spec: '9<8', lines: [] }, 0);
  assert.ok(!xss.includes('<script>alert(1)</script>'));
  assert.ok(xss.includes('&lt;script&gt;'));
});

test('知识口播自动拆 6 镜：数字/百分比完整、口播带停顿空格、字幕短句干净断句', () => {
  const built = scenes.buildKnowledgeForm(GROSS_SOURCE, { brand: '晚风笔记', title: '财务小课' });
  assert.ok(built && built.lines.length === 6);
  const joined = built.lines.join('');
  for (const token of ['80', '100', '20%', '25%']) {
    assert.ok(joined.includes(token), `拆分后应保留数字 ${token}`);
  }
  assert.ok(built.lines[0].includes('毛利率和加价率有什么区别'));
  assert.ok(built.lines.some((l) => l.includes('进价80元')));
  assert.ok(built.lines.some((l) => l.includes('售价100元')));
  assert.ok(built.lines.some((l) => l.includes('毛利率20%')));
  assert.ok(built.lines.some((l) => l.includes('加价率25%')));
  for (const line of built.lines) {
    assert.ok(line.length <= 40, `单镜字幕过长：${line}`);
    assert.match(line, /[。！？]$/, `单镜字幕需有句末标点：${line}`);
  }
  assert.equal(built.speechLines[1], '进价 80 元。');
  assert.equal(built.speechLines[3], '毛利率 20%。');
  assert.equal(built.speechLines[4], '加价率 25%。');

  const shots = scenes.resolveOnboardingShots('knowledge', { brand: '晚风笔记', title: '财务小课', sourceText: GROSS_SOURCE, lines: [] });
  assert.equal(shots.length, 6);
  assert.equal(shots[1].subtitle, '进价80元。');
  assert.equal(shots[1].narration, '进价 80 元。');
  assert.ok(!shots[1].subtitle.includes(' '), '字幕文本不应带 TTS 分词空格');
  assert.ok(shots[3].narration.includes(' 20%'), '百分比前应有自然分词/停顿空格');
  assert.ok(shots[5].narration.includes('晚风笔记'), '补足收尾镜应带栏目名');

  const htmls = [];
  for (let i = 0; i < 6; i += 1) {
    const html = tpl.buildSceneFrameHtml('knowledge', { brand: '晚风笔记', title: '财务小课', sourceText: GROSS_SOURCE, lines: [] }, i);
    htmls.push(html);
    assert.ok(!html.includes('栖木') && !html.includes('晨露') && !html.includes('30ml'), '知识口播画面不得残留护肤品词');
    assert.ok(!html.includes('{brand}') && !html.includes('{title}'), '模板占位符不得裸露');
    assert.match(html, /data-subtitle-fg=/);
    assert.match(html, /非 AI 实时生成/);
  }
  assert.ok(htmls[4].includes('80') && htmls[4].includes('100') && htmls[4].includes('20%') && htmls[4].includes('25%'), '第 5 镜数字卡应展示原文 4 个数字');
  assert.equal(new Set(htmls).size, 6);
  const def = scenes.resolveOnboardingShots('knowledge', {});
  assert.equal(def.length, 6);
  assert.ok(def[5].subtitle.includes('3 个可抄的复盘习惯'));
});

test('短剧双角色：交换发言顺序后声线绑定、字幕归属与正反打模板同步（不串角色）', () => {
  const inputs = {
    brand: '晨雾车站', title: '第七次重逢',
    roles: { a: '林晚', b: '周屿' },
    speakers: ['a', 'b', 'b', 'a', 'a', 'b'],
    lines: [
      '三年了，你还是习惯坐最后一班车？',
      '那我现在告诉你，我每天都在这一站下车。',
      '不是习惯，是怕有人在站台等太久。',
      '你手里的那杯咖啡，还是加两块糖吗？',
      '早就不加了，只是今天想给自己一点甜。',
      '{title}，今晚八点更新，{brand}不见不散。',
    ],
  };
  const shots = scenes.resolveOnboardingShots('drama', inputs);
  assert.deepEqual(shots.map((s) => s.speakerId), ['a', 'b', 'b', 'a', 'a', 'b']);
  assert.deepEqual(shots.map((s) => s.speakerName), ['林晚', '周屿', '周屿', '林晚', '林晚', '周屿']);
  assert.deepEqual(shots.map((s) => s.voiceProfile), ['female', 'male', 'male', 'female', 'female', 'male']);
  assert.ok(shots[5].subtitle.includes('第七次重逢') && shots[5].subtitle.includes('晨雾车站'), '第 6 镜占位符应填入剧名/集名');
  assert.ok(!shots[5].subtitle.includes('{title}') && !shots[5].subtitle.includes('{brand}'));

  for (let i = 0; i < 5; i += 1) {
    const html = tpl.buildSceneFrameHtml('drama', inputs, i);
    const isA = shots[i].speakerId === 'a';
    assert.ok(!html.includes('栖木') && !html.includes('晨露') && !html.includes('30ml'), '短剧画面不得残留护肤品词');
    assert.ok(html.includes(shots[i].subtitle), `第 ${i + 1} 镜画面必须出现当前对白`);
    assert.ok(html.includes(shots[i].speakerName), `第 ${i + 1} 镜画面必须出现当前说话人`);
    assert.ok(html.includes(isA ? '正打' : '反打'), `第 ${i + 1} 镜机位标记应随说话人切换`);
    assert.ok(html.includes(isA ? '机位 林晚 → 周屿' : '机位 周屿 → 林晚'), `第 ${i + 1} 镜机位方向错误`);
    assert.ok(html.includes(isA ? 'd-dialog right' : 'd-dialog left'), `第 ${i + 1} 镜对白区应随反打左右切换`);
    assert.match(html, /data-subtitle-fg=/);
    assert.match(html, /非 AI 实时生成/);
  }
  const endHtml = tpl.buildSceneFrameHtml('drama', inputs, 5);
  assert.ok(endHtml.includes('第七次重逢，今晚八点更新，晨雾车站不见不散。'));
  assert.ok(endHtml.includes('林晚') && endHtml.includes('周屿'));
});

test('quickCompose 动态帧 + 配音 + poster：电商 350毫升改词全链路（旧词 0 残留）', async () => {
  const { service, ttsCalls, composeCalls, frameCalls, tmp } = makeService();
  try {
    const res = await service.quickCompose({
      sceneId: 'ecommerce',
      inputs: { brand: '青禾', title: '清润修护乳', spec: '350毫升', lines: [] },
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(frameCalls.length, 1);
    assert.equal(frameCalls[0].inputs.spec, '350毫升');
    assert.equal(ttsCalls.length, 6);
    assert.ok(ttsCalls.every((c) => !c.narration.includes('栖木') && !c.narration.includes('30ml')), 'TTS 不得残留旧品牌/旧规格');
    assert.ok(ttsCalls[2].narration.includes('350毫升'), '第 3 镜配音应含新规格');
    assert.ok(ttsCalls[3].narration.includes('350毫升') || ttsCalls[2].subtitle.includes('350毫升'));
    const st = res.state;
    assert.equal(st.frames.dynamic, true);
    assert.equal(st.frames.dynamicFrames.length, 6);
    assert.equal(st.frames.dynamicFrames[0].maxFgBottom, 700);
    const frameTexts = st.frames.dynamicFrames.map((f) => fs.readFileSync(f.path, 'utf8'));
    assert.ok(frameTexts.every((t) => t.includes('350毫升') && t.includes('青禾')), '6 张动态帧输入都必须带新规格与新品牌');
    assert.ok(frameTexts.every((t) => !t.includes('栖木') && !t.includes('30ml')), '动态帧入参不得残留旧词');
    const call = composeCalls[0];
    assert.equal(call.visualFrames.length, 6);
    call.visualFrames.forEach((f, i) => {
      assert.equal(f.path, st.frames.dynamicFrames[i].path, '合成必须使用 6 张动态版式帧');
      assert.ok(fs.existsSync(f.path));
    });
    assert.equal(call.shots[2].subtitle, '青禾清润修护乳，350毫升日常装，三重植物精粹，质地清爽不黏腻。');
    assert.equal(st.compose.posterPath, st.frames.dynamicFrames[0].path, '合成结果必须记录首帧 poster 路径');
    assert.equal(st.compose.framesMode, 'dynamic');
    assert.equal(st.compose.motionMode, 'kenburns_push_1.04_bottom_anchor');
    assert.equal(st.reviewLog.length, 1);
    assert.ok(st.reviewLog[0].note.includes('动态版式帧'));
    assert.equal(st.counters.llmApiCalls, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('短剧 quickCompose + 换序单镜重做：双声线、单镜只 +1 次 TTS 且只重渲染该镜动态帧', async () => {
  const { service, ttsCalls, composeCalls, frameCalls, tmp } = makeService();
  try {
    const res = await service.quickCompose({
      sceneId: 'drama',
      inputs: {
        brand: '晨雾车站', title: '第七次重逢',
        roles: { a: '林晚', b: '周屿' },
        speakers: ['a', 'b', 'a', 'b', 'a', 'b'],
        lines: [],
      },
    });
    assert.equal(res.ok, true, res.error);
    const st = res.state;
    assert.equal(st.voice.tracks.length, 6);
    assert.deepEqual(st.voice.tracks.map((t) => t.speakerId), ['a', 'b', 'a', 'b', 'a', 'b']);
    assert.deepEqual(st.voice.tracks.map((t) => t.voiceId), [
      'windows-sapi-zh:role-a-clear', 'windows-sapi-zh:role-b-low',
      'windows-sapi-zh:role-a-clear', 'windows-sapi-zh:role-b-low',
      'windows-sapi-zh:role-a-clear', 'windows-sapi-zh:role-b-low',
    ]);
    assert.ok(ttsCalls.every((c) => c.speakerId && c.voiceProfile));
    assert.equal(st.compose.framesMode, 'dynamic');
    const beforeFrames = st.frames.dynamicFrames.map((f) => ({ ...f }));
    const beforeTracks = st.voice.tracks.map((t) => ({ ...t }));

    // 第 2 镜（原为周屿 b）：换成林晚 a 的台词，然后把第 2 镜说话人改成 a，只重做第 2 镜
    const redo = await service.redoShot({
      runId: st.runId, shotNo: 2,
      line: '三年了，你还是习惯坐最后一班车？',
      speakerId: 'a',
    });
    assert.equal(redo.ok, true, redo.error);
    assert.equal(redo.redo.frameRendered, true);
    assert.equal(redo.redo.speakerId, 'a');
    assert.equal(redo.redo.speakerName, '林晚');
    assert.equal(redo.redo.voiceId, 'windows-sapi-zh:role-a-clear');
    assert.equal(ttsCalls.length, 7, '单镜重做只能 +1 次 TTS');
    assert.equal(frameCalls.length, 2);
    assert.deepEqual(frameCalls[1].onlyShotNos, [2], '只重渲染第 2 镜动态帧');
    const after = redo.state;
    assert.equal(after.shots[1].speakerId, 'a');
    assert.equal(after.shots[1].speakerName, '林晚');
    assert.equal(after.voice.tracks[1].speakerId, 'a');
    assert.equal(after.voice.tracks[1].voiceId, 'windows-sapi-zh:role-a-clear');
    for (const i of [0, 2, 3, 4, 5]) {
      assert.deepEqual(after.voice.tracks[i].audioPath, beforeTracks[i].audioPath, '其余 5 镜 WAV 路径必须复用');
      assert.equal(after.frames.dynamicFrames[i].sha256, beforeFrames[i].sha256, `其余第 ${i + 1} 镜动态帧文件必须复用`);
    }
    assert.notEqual(after.frames.dynamicFrames[1].sha256, beforeFrames[1].sha256, '被重做的第 2 镜动态帧应更新');
    assert.equal(composeCalls.length, 2);
    assert.equal(composeCalls[1].voiceTracks[1].text, '三年了，你还是习惯坐最后一班车？');
    assert.equal(composeCalls[1].shots[1].speakerId, 'a');
    assert.equal(after.reviewLog.length, 3);
    assert.equal(after.reviewLog[1].decision, 'reject');
    assert.equal(after.reviewLog[1].targetNodeId, 'shot_2');
    assert.ok(after.reviewLog[1].note.includes('林晚'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('企业培训动态版式：品牌/课程名/当前台词实时画入，改第 3 镜只有该镜画面变化且旧词不残留', () => {
  const inputs = {
    brand: '澄明设备', title: '退货处理流程',
    lines: [
      '欢迎学习澄明设备退货处理流程，本课演示标准四步处理规范。',
      '第一步，核对订单编号与签收时间，确认商品外包装完好。',
      '第二步，按图示复检配件清单，确认指示灯由红转绿后再登记。',
      '第三步，连接诊断工具，记录设备编号与故障代码。',
      '第四步，上传工单并请复核人签字，全程留痕可追溯。',
      '本课内容仅作示范，请结合所在单位售后规范执行。',
    ],
  };
  const htmls = [];
  for (let i = 0; i < 6; i += 1) {
    const html = tpl.buildSceneFrameHtml('training', inputs, i);
    htmls.push(html);
    assert.ok(html.includes('澄明设备'), `第 ${i + 1} 镜应画入企业品牌`);
    assert.ok(html.includes('退货处理流程'), `第 ${i + 1} 镜应画入课程名`);
    assert.ok(html.includes(inputs.lines[i]), `第 ${i + 1} 镜应画入当前镜台词`);
    assert.ok(!html.includes('新品售后操作规范'), '旧默认课程名不应残留');
    assert.ok(!html.includes('按图示复位卡扣'), '旧默认步骤台词不应残留');
    assert.match(html, /data-subtitle-fg="copy"/);
    assert.match(html, /data-subtitle-fg="training-board"/);
    assert.match(html, /data-footer="1"/);
    assert.match(html, /非 AI 实时生成/);
    assert.match(html, /内置动态版式帧/);
    assert.match(html, /bottom:46px/);
    assert.match(html, /1920px;height:1080px/);
    assert.ok(!html.includes('不随改词重绘'), '培训动态版式不应再标注不随改词重绘');
  }
  assert.equal(new Set(htmls).size, 6, '6 镜版式必须各不相同');
  assert.ok(htmls[2].includes('STEP 03 / 06') && htmls[2].includes('第二步'), '第 3 镜应带当前步骤编号/阶段');
  // 其它镜的步骤卡只放通用阶段名，不泄漏被改镜的台词（单镜重绘不连带其它 5 镜）
  assert.ok(!htmls[0].includes('第二步，按图示复检配件清单'), '未改镜画面不应夹带第 3 镜台词');
  // 单句改词后重渲染该镜 HTML：新词出现、旧词消失
  const changed = tpl.buildSceneFrameHtml('training', { ...inputs, lines: inputs.lines.map((l, i) => (i === 2 ? '第二步，按图示复检配件清单，确认指示灯由红转绿后再登记，并拍照留档。' : l)) }, 2);
  assert.ok(changed.includes('并拍照留档'), '改词后目标镜动态帧应包含新台词');
  assert.ok(!changed.includes('确认指示灯由红转绿后再登记。'), '旧句不应残留在目标镜动态帧');
  // 用户输入 HTML 特殊字符必须转义
  const xss = tpl.buildSceneFrameHtml('training', { brand: '<script>alert(1)</script>', title: 'A&B"<', lines: ['<img src=x onerror=alert(1)>', '', '', '', '', ''] }, 0);
  assert.ok(!xss.includes('<script>alert(1)</script>') && !xss.includes('<img src=x'));
  assert.ok(xss.includes('&lt;script&gt;'));
});

test('企业培训走动态版式合成：6 镜动态帧 + 单镜重做只重渲染目标镜并复用其余 5 镜帧与 WAV', async () => {
  const { service, ttsCalls, composeCalls, frameCalls, tmp } = makeService();
  try {
    const res = await service.quickCompose({ sceneId: 'training', inputs: { brand: '澄明设备', title: '退货处理流程', lines: [] } });
    assert.equal(res.ok, true, res.error);
    assert.equal(frameCalls.length, 1, '企业培训必须走动态帧渲染');
    assert.equal(frameCalls[0].inputs.title, '退货处理流程');
    const st = res.state;
    assert.equal(st.frames.dynamic, true);
    assert.equal(st.frames.dynamicFrames.length, 6);
    assert.equal(st.frames.preview, undefined, '企业培训不应再走预览示意帧');
    const call = composeCalls[0];
    assert.equal(call.visualFrames.length, 6);
    call.visualFrames.forEach((f, i) => {
      assert.equal(f.path, st.frames.dynamicFrames[i].path, '合成必须使用 6 张动态版式帧');
      assert.ok(/scene-training-shot-0[1-6]\.png$/.test(f.path));
    });
    assert.equal(st.compose.framesMode, 'dynamic');
    assert.equal(st.compose.posterPath, st.frames.dynamicFrames[0].path);
    assert.ok(st.reviewLog[0].note.includes('动态版式帧'));
    assert.ok(!st.reviewLog[0].note.includes('预览专属示意版式帧'));

    const beforeFrames = st.frames.dynamicFrames.map((f) => ({ ...f }));
    const beforeTracks = st.voice.tracks.map((t) => ({ ...t }));
    const newLine = '第二步，按图示复检配件清单，确认指示灯由红转绿后再登记，并拍照留档。';
    const redo = await service.redoShot({ runId: st.runId, shotNo: 3, line: newLine, reason: '售后口径补充拍照留档' });
    assert.equal(redo.ok, true, redo.error);
    assert.equal(redo.redo.frameRendered, true);
    assert.equal(redo.redo.reusedShots, 5);
    assert.deepEqual(redo.redo.reusedShotNos, [1, 2, 4, 5, 6]);
    assert.equal(redo.redo.ttsCallsDelta, 1);
    assert.equal(ttsCalls.length, 7, '单镜重做只 +1 次 TTS');
    assert.equal(frameCalls.length, 2);
    assert.deepEqual(frameCalls[1].onlyShotNos, [3], '只重渲染第 3 镜动态帧');
    assert.ok(frameCalls[1].inputs.lines[2].includes('并拍照留档'), '重渲染输入应带新台词');
    const after = redo.state;
    assert.equal(after.shots[2].subtitle, newLine);
    assert.equal(after.compose.framesMode, 'dynamic');
    for (const i of [0, 1, 3, 4, 5]) {
      assert.equal(after.frames.dynamicFrames[i].sha256, beforeFrames[i].sha256, `其余第 ${i + 1} 镜动态帧必须复用`);
      assert.equal(after.voice.tracks[i].audioPath, beforeTracks[i].audioPath, `其余第 ${i + 1} 镜 WAV 路径必须复用`);
      assert.equal(after.voice.tracks[i].text, beforeTracks[i].text, `其余第 ${i + 1} 镜配音文本必须保持不变`);
    }
    assert.notEqual(after.frames.dynamicFrames[2].sha256, beforeFrames[2].sha256, '被重做的第 3 镜动态帧应更新');
    assert.equal(after.voice.tracks[2].text, newLine, '被重做的第 3 镜 WAV 文本应更新');
    assert.equal(after.voice.tracks[2].redoCount, 1, '被重做的第 3 镜应记录 redoCount');
    assert.equal(composeCalls.length, 2);
    assert.equal(composeCalls[1].shots[2].subtitle, newLine);
    assert.equal(composeCalls[1].voiceTracks[2].text, newLine);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('主画布源码：video 绑首帧 poster、动态 iframe 预览、封面去 SHOT 角标与旧护肤缩略图引用', () => {
  const studio = fs.readFileSync(path.join(ROOT, 'src', 'components', 'OnboardingStudio.jsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'studio.css'), 'utf8');
  const composer = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'ffmpeg-composer.cjs'), 'utf8');
  assert.match(studio, /poster=\{posterUrl/);
  assert.match(studio, /data-poster-path/);
  assert.match(studio, /buildSceneFrameHtml\(scene\.id, deferredForm, i\)/, '故事板必须用同源模板实时渲染 6 镜');
  assert.match(studio, /studio-frame-live-/);
  assert.match(studio, /studio-spec-input/);
  assert.match(studio, /studio-source-input/);
  assert.match(studio, /studio-role-a-input/);
  assert.match(studio, /studio-speaker-\$\{shotNo\}-\$\{sid\}/);
  assert.ok(!studio.includes('v1Shot01') && !studio.includes('v2Shot01') && !studio.includes('SHOT_THUMBS'), '不得再引用旧静态护肤缩略图');
  assert.ok(!studio.includes('zw-scene-index'), '封面卡片不得再渲染 SHOT 角标');
  assert.ok(studio.includes('内置精调版式演示帧'), '保留诚实标注');
  assert.ok(!studio.includes('127.0.0.1:11434') && !studio.includes('ollama pull') && !studio.includes('BYOK Key') && !studio.includes('未检测到') && !studio.includes('未配置'));
  assert.doesNotMatch(studio, /30\s*秒|60\s*秒|10-20\s*秒/);
  assert.match(css, /\.zw-scene-badge/);
  assert.match(css, /\.zw-shot-live-frame/);
  assert.match(css, /\.zw-shot-speaker/);
  assert.match(composer, /1\+0\.04\*on\//, '快车道微运镜应使用线性 1.00→1.04 推近');
  assert.match(composer, /y='ih-\(ih\/zoom\)'/, '微运镜须以底部为锚点，不压底部字幕安全带');
  assert.match(composer, /motionMode:.*kenburns_push_1\.04_bottom_anchor/);
});

test('字幕标点优先断行：短剧收尾句不把“不见不散”拆碎，数字/观点短句保持单行', () => {
  const composer = require('../electron/services/ffmpeg-composer.cjs');
  const wrapped = composer.wrapSubtitleText('第七次重逢，今晚八点更新，晨雾车站不见不散。');
  const lines = wrapped.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '第七次重逢，今晚八点更新，');
  assert.equal(lines[1], '晨雾车站不见不散。');
  assert.equal(composer.wrapSubtitleText('毛利率20%。'), '毛利率20%。');
  assert.equal(composer.wrapSubtitleText('进价 80 元。'), '进价 80 元。');
});
