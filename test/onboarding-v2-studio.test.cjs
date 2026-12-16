'use strict';
/**
 * ZW-P0-ONBOARDING-V2 防回归测试：
 * 6 大商业场景数据、自定义改词真实进入 TTS/SRT、一屏快车道合成、单镜局部重做复用 WAV、
 * 离线验收包与首屏零程序员黑话的静态约束。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const scenes = require('../shared/onboarding-scenes.cjs');
const { createSandboxService } = require('../electron/services/sandbox-service.cjs');
const tpl = require('../shared/scene-frame-templates.cjs');

function makeService() {
  const ttsCalls = [];
  const composeCalls = [];
  const frameCalls = [];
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
  const ttsEngine = {
    synthesizeShotAudio: async ({ shot, index, outDir }) => {
      ttsCalls.push({ index, narration: shot.narration, subtitle: shot.subtitle });
      fs.mkdirSync(outDir, { recursive: true });
      const audioPath = path.join(outDir, `audio-${String(index + 1).padStart(2, '0')}.wav`);
      fs.writeFileSync(audioPath, Buffer.from(`RIFF-fake-${index}-${shot.narration}`));
      return { ok: true, audioPath, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-local-voice', voiceId: 'fake-zh' };
    },
  };
  const ffmpegComposer = {
    composeFilm: async (payload) => {
      composeCalls.push(payload);
      fs.mkdirSync(payload.outDir, { recursive: true });
      const mp4Path = path.join(payload.outDir, 'video-1080p.mp4');
      fs.writeFileSync(mp4Path, Buffer.from(`FAKE-MP4-${payload.voiceTracks.length}-${payload.shots[1]?.narration || ''}`));
      return {
        ok: true,
        mp4Path,
        vttPath: path.join(payload.outDir, 'subtitles.zh.vtt'),
        srtPath: path.join(payload.outDir, 'subtitles.zh.srt'),
        callSheetPath: path.join(payload.outDir, 'call-sheet.html'),
        totalDurationSec: 16.8,
        width: 1920,
        height: 1080,
        audioMode: 'narration',
        fastLane: true,
        subtitleMode: 'per_shot_burn',
        motionMode: 'kenburns_push_1.04_bottom_anchor',
      };
    },
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-onboarding-v2-'));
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

test('一屏式场景画廊：6 大商业场景数据完整、各 6 镜台词与独立封面', () => {
  assert.equal(scenes.ONBOARDING_SCENES.length, 6);
  const ids = scenes.ONBOARDING_SCENES.map((s) => s.id);
  assert.deepEqual(ids, ['ecommerce', 'knowledge', 'drama', 'training', 'article', 'stage3d']);
  for (const scene of scenes.ONBOARDING_SCENES) {
    assert.ok(scene.title && scene.subtitle && scene.durationLabel, `${scene.id} 缺少标题/副标题/时长标签`);
    assert.ok(Array.isArray(scene.tags) && scene.tags.length >= 2, `${scene.id} 缺少适用标签`);
    assert.ok(Array.isArray(scene.flow) && scene.flow.length >= 3, `${scene.id} 缺少流程亮点`);
    assert.equal(scene.lines.length, 6, `${scene.id} 必须预填 6 镜台词`);
    assert.ok(scene.lines.some((line) => line.includes('{brand}')), `${scene.id} 台词需支持品牌名改写`);
    assert.ok(scene.brandDefault && scene.titleDefault, `${scene.id} 缺少默认品牌/标题`);
    assert.ok(['v1', 'v2'].includes(scene.frameVariant), `${scene.id} 帧版本非法`);
    const coverFile = path.join(ROOT, 'src', 'assets', 'scenes', `${scene.coverKey}.jpg`);
    assert.ok(fs.existsSync(coverFile), `${scene.id} 缺少视觉封面 ${coverFile}`);
    assert.ok(fs.statSync(coverFile).size > 20000, `${scene.id} 视觉封面体积异常`);
  }
});

test('自定义改词：品牌名/标题/单句台词真实写入 6 镜 narration 与 subtitle，旧默认词不残留', () => {
  const shots = scenes.resolveOnboardingShots('ecommerce', {
    brand: '星野',
    title: '晨光修护乳',
    lines: ['', '换季干燥、上妆卡粉？用星野晨光修护乳做一次温和护理。'],
  });
  assert.equal(shots.length, 6);
  assert.equal(shots[0].narration, '每个清晨，星野都值得一次温柔以待。');
  assert.equal(shots[1].narration, '换季干燥、上妆卡粉？用星野晨光修护乳做一次温和护理。');
  assert.equal(shots[2].narration, '星野晨光修护乳，30ml日常装，三重植物精粹，质地清爽不黏腻。');
  assert.equal(shots[5].narration, '星野晨光修护乳，现在下单，享首发礼盒装。');
  for (const shot of shots) {
    assert.equal(shot.subtitle, shot.narration, '字幕必须与配音口播一致');
    assert.equal(shot.durationMode, 'voice_aligned');
    assert.ok(!shot.narration.includes('栖木'), '旧默认品牌名不应残留');
    assert.ok(!shot.narration.includes('晨露修护精华'), '旧默认商品名不应残留');
  }
  // 其它场景也支持占位符替换（知识口播只改栏目名）
  const knowledge = scenes.resolveOnboardingShots('knowledge', { brand: '晚风笔记', title: '' });
  assert.ok(knowledge[5].narration.includes('晚风笔记'));
  assert.ok(knowledge[5].narration.includes('3 个可抄的复盘习惯'));
  assert.ok(scenes.ONBOARDING_SCENES.every((s) => scenes.resolveOnboardingShots(s.id, {}).length === 6));
});

test('quickCompose：改词进入本机 TTS 与合成字幕，自动预检留痕，快车道合成可复用 runId', async () => {
  const { service, ttsCalls, composeCalls, tmp } = makeService();
  try {
    const res = await service.quickCompose({
      sceneId: 'ecommerce',
      inputs: { brand: '星野', title: '晨光修护乳', lines: [] },
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(ttsCalls.length, 6, '必须为本机真实合成 6 段配音');
    assert.ok(ttsCalls.every((c) => !c.narration.includes('栖木') && !c.narration.includes('晨露修护精华')), 'TTS 不得残留旧默认词');
    assert.ok([0, 2, 5].every((i) => ttsCalls[i].narration.includes('星野')), 'TTS 必须收到自定义品牌词');
    assert.ok(ttsCalls[2].narration.includes('晨光修护乳'), 'TTS 必须收到自定义标题');
    assert.equal(composeCalls.length, 1);
    const payload = composeCalls[0];
    assert.equal(payload.width, 1920);
    assert.equal(payload.height, 1080);
    assert.equal(payload.burnSubtitles, true);
    assert.equal(payload.shots[0].narration, '每个清晨，星野都值得一次温柔以待。');
    assert.equal(payload.shots[5].subtitle, '星野晨光修护乳，现在下单，享首发礼盒装。');
    assert.ok([0, 2, 5].every((i) => payload.voiceTracks[i].text.includes('星野')), '合成音轨文本必须使用自定义词');
    assert.ok(payload.voiceTracks.every((t) => !t.text.includes('栖木') && !t.text.includes('晨露修护精华')), '合成音轨不得残留旧默认词');
    assert.deepEqual(payload.voiceTracks.map((t) => t.shotNo), [1, 2, 3, 4, 5, 6]);
    assert.equal(payload.visualFrames.length, 6);
    for (const frame of payload.visualFrames) {
      assert.match(frame.path, /scene-ecommerce-shot-0[1-6]\.png$/);
      assert.ok(fs.existsSync(frame.path));
    }

    const state = res.state;
    assert.equal(state.stage, 'composed');
    assert.equal(state.customInputs.brand, '星野');
    assert.equal(state.customInputs.title, '晨光修护乳');
    assert.equal(state.projectTitle, '星野 · 电商新品带货（离线演示样片）');
    assert.equal(state.sceneId, 'ecommerce');
    assert.equal(state.counters.llmApiCalls, 0, '免 Key 流程不得产生模型调用');
    assert.equal(state.counters.ttsShotSynthCalls, 6);
    assert.equal(state.compose.fastLane, true);
    assert.equal(state.compose.width, 1920);
    assert.equal(state.reviewLog.length, 1);
    assert.equal(state.reviewLog[0].decision, 'approve');
    assert.equal(state.reviewLog[0].autoPrecheck, true);
    assert.ok(state.reviewLog[0].note.includes('星野') && state.reviewLog[0].note.includes('晨光修护乳'));
    const diskLog = JSON.parse(fs.readFileSync(path.join(state.runDir, 'review-log.json'), 'utf8'));
    assert.equal(diskLog.length, 1, 'review-log.json 必须真实落盘');
    assert.ok(fs.existsSync(state.compose.mp4Path));
    assert.ok(res.elapsedMs >= 0);

    // 同一 runId 改词重新合成：runId 保持、新词覆盖、TTS 再跑 6 段
    const res2 = await service.quickCompose({
      runId: state.runId,
      sceneId: 'ecommerce',
      inputs: { brand: '松岚', title: '云绒修护膏', lines: [] },
    });
    assert.equal(res2.ok, true, res2.error);
    assert.equal(res2.state.runId, state.runId);
    assert.equal(ttsCalls.length, 12);
    assert.equal(ttsCalls[6].narration, '每个清晨，松岚都值得一次温柔以待。');
    assert.equal(composeCalls[1].shots[2].subtitle, '松岚云绒修护膏，30ml日常装，三重植物精粹，质地清爽不黏腻。');
    assert.equal(res2.state.reviewLog.length, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('单镜局部重做：只重合成目标任务荐配音 1 次，其余 5 镜复用已有 WAV，并重新合成成片与账本', async () => {
  const { service, ttsCalls, composeCalls, tmp } = makeService();
  try {
    const first = await service.quickCompose({
      sceneId: 'ecommerce',
      inputs: { brand: '星野', title: '晨光修护乳', lines: [] },
    });
    assert.equal(first.ok, true, first.error);
    const runId = first.state.runId;
    const beforeTracks = JSON.parse(JSON.stringify(first.state.voice.tracks));
    const beforeShots = JSON.parse(JSON.stringify(first.state.shots));
    const newLine = '第二镜新口播：换季也能稳住水润，通勤一整天都轻松。';

    const redo = await service.redoShot({ runId, shotNo: 2, line: newLine });
    assert.equal(redo.ok, true, redo.error);
    assert.equal(ttsCalls.length, 7, '单镜重做只能再调用 1 次本机 TTS');
    assert.equal(ttsCalls[6].index, 1);
    assert.equal(ttsCalls[6].narration, newLine);
    assert.equal(redo.redo.shotNo, 2);
    assert.equal(redo.redo.reusedShots, 5);
    assert.deepEqual(redo.redo.reusedShotNos, [1, 3, 4, 5, 6]);
    assert.equal(redo.redo.ttsCallsDelta, 1);

    const after = redo.state;
    assert.equal(after.stage, 'composed');
    assert.equal(after.shots[1].narration, newLine);
    assert.equal(after.shots[1].subtitle, newLine);
    assert.deepEqual(after.shots[0], beforeShots[0], '未改镜头脚本必须保持不变');
    for (const idx of [0, 2, 3, 4, 5]) {
      assert.deepEqual(after.voice.tracks[idx], beforeTracks[idx], `第 ${idx + 1} 镜必须复用原有 WAV 记录`);
      assert.equal(after.voice.tracks[idx].audioPath, beforeTracks[idx].audioPath);
      assert.equal(fs.statSync(after.voice.tracks[idx].audioPath).mtimeMs >= 0, true);
    }
    assert.equal(after.voice.tracks[1].text, newLine);
    assert.equal(after.voice.tracks[1].redoCount, 1);
    assert.equal(after.counters.ttsShotSynthCalls, 7);
    assert.equal(after.counters.composeCalls, 2);
    assert.equal(after.shotRedos.length, 1);
    assert.equal(after.shotRedos[0].shotNo, 2);

    assert.equal(composeCalls.length, 2, '单镜重做后必须重新合成成片');
    const secondCompose = composeCalls[1];
    assert.equal(secondCompose.voiceTracks[1].text, newLine);
    assert.equal(secondCompose.shots[1].subtitle, newLine);
    assert.equal(secondCompose.voiceTracks[0].text, beforeTracks[0].text);
    assert.equal(secondCompose.voiceTracks[0].audioPath, beforeTracks[0].audioPath);
    assert.equal(secondCompose.voiceTracks[2].audioPath, beforeTracks[2].audioPath);

    assert.equal(after.reviewLog.length, 3);
    assert.equal(after.reviewLog[1].decision, 'reject');
    assert.equal(after.reviewLog[1].targetNodeId, 'shot_2');
    assert.equal(after.reviewLog[2].decision, 'approve');
    assert.equal(after.reviewLog[2].localShotRedo, true);
    const diskLog = JSON.parse(fs.readFileSync(path.join(after.runDir, 'review-log.json'), 'utf8'));
    assert.equal(diskLog.length, 3);
    assert.equal(diskLog[1].note.includes(newLine), true);

    const bad = await service.redoShot({ runId, shotNo: 9, line: 'x' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'BAD_SHOT');

    // 导出离线验收包：含成片、6 张分镜、审校账本与 SHA-256 校验
    const exported = await service.exportPack({ runId, locale: 'zh-CN' });
    assert.equal(exported.ok, true, exported.error);
    assert.equal(exported.delivery.checksum.ok, true, JSON.stringify(exported.delivery.checksum));
    assert.ok(fs.existsSync(exported.delivery.zipPath));
    const zipName = path.basename(exported.delivery.zipPath);
    assert.match(zipName, /\.zip$/);
    assert.ok(exported.delivery.files.length >= 10);
    assert.ok(exported.state.projectTitle.includes('星野'));
    assert.equal(exported.state.reviewLog.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('quickCompose 在缺少 FFmpeg 时明确返回 FFMPEG_MISSING，不伪造成功', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-onboarding-noff-'));
  try {
    const service = createSandboxService({
      getFfmpegInfo: () => ({ ok: false, ffmpegPath: '', ffprobePath: '' }),
      getOutputBaseDir: () => tmp,
    });
    const res = await service.quickCompose({ sceneId: 'ecommerce', inputs: { brand: '星野', title: '晨光修护乳' } });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'FFMPEG_MISSING');
    assert.match(res.error, /FFmpeg/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('首屏零程序员黑话与旧时长口径：Studio 组件文本不出现探测墙/命令行术语/30秒60秒承诺', () => {
  const studio = fs.readFileSync(path.join(ROOT, 'src', 'components', 'OnboardingStudio.jsx'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  const forbidden = ['127.0.0.1:11434', 'ollama pull', 'BYOK Key', '未检测到', '未配置'];
  for (const word of forbidden) {
    assert.ok(!studio.includes(word), `OnboardingStudio 不应出现首屏黑话：${word}`);
    assert.ok(!app.includes(word), `App.jsx 不应出现首屏黑话：${word}`);
  }
  assert.doesNotMatch(studio, /30\s*秒|60\s*秒|10-20\s*秒|固定\s*4\s*s/, '不得出现旧固定时长承诺');
  assert.match(studio, /内置精调版式演示帧/, '必须保留演示帧诚实标注');
  assert.match(studio, /连接 AI 模型（自由生成）/, '模型接入入口必须后置到抽屉');
  for (const preset of ['DeepSeek', '硅基流动', '通义千问', '火山方舟', '本地 Ollama']) {
    assert.ok(studio.includes(preset), `模型抽屉缺少预设：${preset}`);
  }
  assert.match(studio, /scene\.index/, '场景卡片必须渲染 6 大场景序号');
  assert.match(studio, /single-shot redo|单镜重做/);
  assert.match(studio, /acceptance-report\.html/);
  assert.match(studio, /checksums\.txt/);
  assert.match(studio, /review-log\.json/);
  assert.doesNotMatch(app, /<FirstRunWizard\b/, '旧首屏探测向导弹窗不再挂载');
  assert.doesNotMatch(app, /<OfflineSandboxModal\b/, '旧纯文字沙盒弹窗不再挂载');
});
