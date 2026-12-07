'use strict';
/**
 * 首启向导后端链路实测：mock LLM（演示数据）-> 9 节点运行 -> 两次人工审校 -> 本地合成 -> 交付包 -> checksums 校验。
 * 不联网、不写真密钥、不上传任何内容；所有输出都在系统临时目录。
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const REPO = path.resolve(__dirname, '..');
const runner = require(path.join(REPO, 'electron/services/workflow-runner.cjs'));
const { getFfmpegInfo } = require(path.join(REPO, 'test/helpers/ffmpeg-test-env.cjs'));
const { exportDeliveryPackage, verifyChecksums } = require(path.join(REPO, 'electron/services/delivery-package.cjs'));
const schema = require(path.join(REPO, 'shared/sop-schema.cjs'));

const SHOTS = Array.from({ length: 6 }, (_, i) => ({
  shotNo: i + 1,
  shotType: i === 0 ? '特写' : (i === 5 ? '全景' : '中景'),
  durationSec: 5,
  camera: i === 5 ? '缓慢拉远留白' : '固定稳镜',
  visualPrompt: `真实生活电影质感，第 ${i + 1} 镜，暖色台灯与日常桌面细节`,
  narration: [
    '她把饭菜又热了一遍。',
    '手机亮了一下，又暗下去。',
    '门锁响了一声。',
    '她没有问怎么这么晚。',
    '只是把那盏灯往前推了推。',
    '灯还亮着，人就还在。',
  ][i],
  sfx: i === 0 ? '夜晚环境底噪' : '柔和环境音',
}));

const FULL_REPLY = {
  coreMessage: '等待不是催促，是留一盏灯。',
  tone: '克制温暖',
  propAnchor: '一盏留到深夜的灯',
  beatSheet: [
    { time: '00:00-00:08', beat: '日常细节开场：热饭、看时间。' },
    { time: '00:09-00:20', beat: '情绪转折：门锁响动。' },
    { time: '00:21-00:30', beat: '温暖留白：把灯往前推。' },
  ],
  title: '《留一盏灯》',
  acts: ['第一幕：日常等待', '第二幕：门锁响动', '第三幕：留白收尾'],
  endingLine: '灯还亮着，人就还在。',
  characterBible: '中年女性，深色针织衫，暖色台灯下真实皮肤质感',
  visualPrompts: ['夜晚餐桌与一盏台灯', '门锁与玄关的暖光'],
  shots: SHOTS,
  vttText: 'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n她把饭菜又热了一遍。\n',
};

async function main() {
  const ff = getFfmpegInfo();
  if (!ff.ok) {
    console.log(JSON.stringify({ ok: false, skipped: true, reason: ff.error }));
    return;
  }
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: 'mock-emotion',
        choices: [{ message: { content: '```json\n' + JSON.stringify(FULL_REPLY) + '\n```' } }],
      }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const port = mock.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-onboarding-e2e-'));
  const outDir = path.join(tmp, 'run');
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const parsed = schema.parseSopJson(fs.readFileSync(path.join(REPO, 'workflows/emotion-short-30s.sop.json'), 'utf8'));
    if (!parsed.ok) throw new Error(parsed.errors.join('；'));
    const session = runner.startWorkflowRun({
      runId: 'onboarding-e2e',
      sop: parsed.sop,
      inputs: {
        topic: '加班回家，家人留了一盏灯',
        audience: '通勤上班族',
        durationSec: '30 秒（6 镜头）',
        tone: '克制温暖',
        extraNote: '不要说教',
      },
      providerConfig: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-mock', llmModel: 'mock-emotion' },
      ffmpegInfo: ff,
      outputBaseDir: outDir,
      onEvent: (ev) => {
        if (ev.type === 'node:waiting_review') setImmediate(() => session.resumeReview(ev.output));
      },
    });
    const res = await session.promise;
    const context = res.context || {};
    const deliver = context.n7_deliver || {};
    const voice = context.n6_voice || {};
    const artifacts = [deliver.mp4Path, deliver.callSheetPath, deliver.vttPath]
      .concat((voice.voiceTracks || []).map((t) => t.path || t.audioPath))
      .filter((p) => p && fs.existsSync(p));

    const findFile = (dir, name) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = findFile(full, name);
          if (found) return found;
        } else if (entry.name === name) {
          return full;
        }
      }
      return '';
    };
    const logPath = findFile(outDir, 'review-log.json');
    const reviewLog = logPath ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];

    const delivery = await exportDeliveryPackage({
      projectTitle: '首启向导实测 · 留一盏灯',
      sop: parsed.sop,
      sopVersion: 1,
      manifest: { sha256: 'e2e-demo-data', modelSlots: ['llm', 'tts'], estimatedCost: null },
      reviewLog,
      artifacts,
      costRows: [],
      outDir: path.join(tmp, 'delivery'),
    });

    let checksum = { ok: false, errors: ['not exported'], checked: [] };
    if (delivery.ok) {
      const extract = path.join(tmp, 'verify');
      const zip = await JSZip.loadAsync(fs.readFileSync(delivery.zipPath));
      for (const [name, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        const target = path.join(extract, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, await entry.async('nodebuffer'));
      }
      checksum = verifyChecksums(extract);
    }

    console.log(JSON.stringify({
      ok: Boolean(res.ok && delivery.ok && checksum.ok),
      demoData: true,
      runOk: res.ok,
      error: res.error || '',
      nodes: Object.keys(context),
      reviewLogCount: reviewLog.length,
      reviewDecisions: reviewLog.map((r) => r.decision),
      deliveryMode: deliver.deliveryMode || '',
      placeholder: Boolean(deliver._placeholder),
      mp4Bytes: deliver.mp4Path && fs.existsSync(deliver.mp4Path) ? fs.statSync(deliver.mp4Path).size : 0,
      artifacts: artifacts.length,
      zipPath: delivery.zipPath,
      checksums: checksum.checked?.length || 0,
      checksumOk: checksum.ok,
      checksumErrors: checksum.errors,
      outDir: tmp,
    }, null, 2));
  } finally {
    await new Promise((r) => mock.close(r));
  }
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exitCode = 1;
});
