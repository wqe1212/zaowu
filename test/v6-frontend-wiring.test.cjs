'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('模块一前端接线：TTS 协议/试听/角色音色表/audioMode 入口存在', () => {
  const provider = read('src/components/settings/ProviderDetailPanel.jsx');
  assert.match(provider, /openai_tts/);
  assert.match(provider, /fish_audio/);
  assert.match(provider, /minimax_tts/);
  assert.match(provider, /previewTtsVoice/);
  assert.match(provider, /一键试听测试/);

  const hub = read('src/components/settings/ModelHubPage.jsx');
  assert.match(hub, /modelHub\.typeTts/);
  assert.match(hub, /targetKind === 'tts'/);

  const cast = read('src/components/VoiceCastPanel.jsx');
  assert.match(cast, /角色音色表/);
  assert.match(cast, /tts_override/);
  assert.match(cast, /keep_native/);
  assert.match(cast, /mix_native_bgm/);

  const card = read('src/components/infinite/CardNode.jsx');
  assert.match(card, /useThumbnail/);
  assert.match(card, /loading="lazy"/);
  assert.match(card, /audioMode/);

  const inspector = read('src/components/InspectorDrawer.jsx');
  assert.match(inspector, /音频模式/);
  assert.match(inspector, /mix_native_bgm/);
});

test('模块二/三前端接线：聚焦胶囊、流式独立组件、取消续跑、缩略图 Hook 存在', () => {
  const director = read('src/components/DirectorPanel.jsx');
  assert.match(director, /VoiceCastPanel/);
  assert.match(director, /已聚焦/);
  assert.match(director, /LiveTextBubble/);
  assert.match(director, /director\.continueNode/);

  const app = read('src/App.jsx');
  assert.ok((app.match(/onSelectedNodeChange=\{setFocusedInfiniteNode\}/g) || []).length >= 2, '专家画布与无限画布都必须回传选中节点');
  assert.match(app, /<InfiniteCanvasView[\s\S]*onSelectedNodeChange=\{setFocusedInfiniteNode\}/);

  const provider = read('src/components/settings/ProviderDetailPanel.jsx');
  assert.match(provider, /baseUrl: baseUrl\.trim\(\)/);
  assert.match(provider, /ttsEndpoint: ttsEndpoint\.trim\(\)/);

  const config = read('electron/ipc/config.cjs');
  assert.match(config, /payload\.baseUrl/);
  assert.match(config, /allowMediaRoot\(outDir\)/);

  const live = read('src/components/LiveTextBubble.jsx');
  assert.match(live, /React\.memo/);

  const helpers = read('shared/director-ui-helpers.cjs');
  assert.match(helpers, /USER_CANCELLED/);
  assert.match(helpers, /继续未完成节点/);

  const preload = read('electron/preload.cjs');
  assert.match(preload, /previewTtsVoice/);
  assert.match(preload, /getInfiniteThumbnail/);

  const ipc = read('electron/ipc/config.cjs');
  assert.match(ipc, /tts:preview/);
});

test('右侧无限画布与主 Agent 双向聚焦胶囊、去硬编码音色及项目级 run 自动注入已贯通', () => {
  const app = read('src/App.jsx');
  assert.ok(app.includes('focusedInfiniteNode'));
  assert.ok(app.includes('onSelectedNodeChange'));

  const infView = read('src/components/InfiniteCanvasView.jsx');
  assert.ok(infView.includes('onSelectedNodeChange'));

  const nodeRunner = read('src/components/infinite/node-runner.js');
  assert.ok(!nodeRunner.includes("target.data?.voice || 'zh-CN-XiaoxiaoNeural'"), '禁止在无限画布前端把空音色写死成 XiaoxiaoNeural');
  assert.ok(nodeRunner.includes('audioMode: target.data?.audioMode'));

  const runIpc = read('electron/ipc/run.cjs');
  assert.ok(runIpc.includes('effectiveInputs'));
  assert.ok(runIpc.includes('activeProj?.voiceCast'));
});
