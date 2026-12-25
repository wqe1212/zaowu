'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const helpers = require('../shared/infinite-canvas-helpers.cjs');

test('IC-01: deriveTimelineFromCanvas 按空间顺序稳定推导视频/图/3D/音频/配音与字幕轨', () => {
  const nodes = [
    { id: 'n_note', type: 'note', position: { x: 10, y: 10 }, data: { title: '便签', content: '忽略' } },
    { id: 'n_img', type: 'image', position: { x: 100, y: 80 }, data: { title: '开场分镜', imagePath: '/tmp/a.png', durationSec: 3 } },
    { id: 'n_3d', type: 'stage3d', position: { x: 420, y: 80 }, data: { title: '3D 机位', previsMp4Path: '/tmp/previs.mp4', durationSec: 4 } },
    { id: 'n_vid', type: 'video', position: { x: 760, y: 85 }, data: { title: '主镜头', videoPath: '/tmp/v1.mp4', durationSec: 5, subtitle: '第一句字幕' } },
    { id: 'n_vo', type: 'audio', position: { x: 100, y: 300 }, data: { title: '旁白配音', audioPath: '/tmp/vo.wav', durationSec: 4, textResult: '这是口播' } },
    { id: 'n_bgm', type: 'audio', position: { x: 420, y: 300 }, data: { title: '氛围音乐', audioPath: '/tmp/bgm.wav', durationSec: 12, isBgm: true } },
    { id: 'n_comp', type: 'compose', position: { x: 1100, y: 80 }, data: { title: '总成片' } },
  ];
  const tl = helpers.deriveTimelineFromCanvas('board-test', nodes, []);
  assert.equal(tl.projectId, 'board-test');
  const videoClips = tl.clips.filter((c) => c.track === 'video');
  assert.equal(videoClips.length, 3);
  assert.deepEqual(videoClips.map((c) => c.nodeId), ['n_img', 'n_3d', 'n_vid']);
  assert.deepEqual(videoClips.map((c) => c.startSec), [0, 3, 7]);
  assert.deepEqual(videoClips.map((c) => c.durationSec), [3, 4, 5]);

  const voiceClips = tl.clips.filter((c) => c.track === 'voice');
  const audioClips = tl.clips.filter((c) => c.track === 'audio');
  assert.equal(voiceClips.length, 1);
  assert.equal(audioClips.length, 1);
  assert.equal(tl.subtitles.length, 2);
  assert.equal(tl.subtitles[0].text, '第一句字幕');
  assert.equal(tl.subtitles[1].text, '这是口播');
});

test('IC-02: computeLocalStoryboardAutoLayout 分阶段 0 碰撞列排且保留节点业务数据', () => {
  const nodes = [
    { id: 'v1', type: 'video', position: { x: 0, y: 0 }, data: { title: '视频 1' } },
    { id: 't1', type: 'text', position: { x: 0, y: 0 }, data: { title: '脚本 1' } },
    { id: 'c1', type: 'character', position: { x: 0, y: 0 }, data: { title: '主角' } },
    { id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: { title: '镜头 1' } },
    { id: 'i2', type: 'image', position: { x: 0, y: 0 }, data: { title: '镜头 2' } },
    { id: 'a1', type: 'audio', position: { x: 0, y: 0 }, data: { title: '配音 1' } },
    { id: 'm1', type: 'compose', position: { x: 0, y: 0 }, data: { title: '成片' } },
  ];
  const arranged = helpers.computeLocalStoryboardAutoLayout(nodes);
  const byId = new Map(arranged.map((n) => [n.id, n]));

  assert.ok(byId.get('t1').position.x < byId.get('c1').position.x);
  assert.ok(byId.get('c1').position.x < byId.get('i1').position.x);
  assert.ok(byId.get('i1').position.x < byId.get('v1').position.x);
  assert.ok(byId.get('v1').position.x < byId.get('a1').position.x);
  assert.equal(byId.get('i1').position.x, byId.get('i2').position.x);
  assert.ok(byId.get('i2').position.y > byId.get('i1').position.y + 180);
  assert.equal(byId.get('v1').data.title, '视频 1');
});

test('IC-03: buildStage3DSideCardSpecs 与 normalizeDrillFrames 精确产出零费用 3D 侧卡与钻取帧', () => {
  const specs = helpers.buildStage3DSideCardSpecs(
    { durationSec: 4, previsMp4Path: '/tmp/previs.mp4' },
    { savedStartPath: '/tmp/start.png', savedEndPath: '/tmp/end.png' },
  );
  assert.equal(specs.length, 3);
  assert.deepEqual(specs.map((s) => s.type), ['image', 'image', 'video']);
  assert.equal(specs[2].data.route, 'motion');
  assert.deepEqual(helpers.buildStage3DSideCardSpecs({ webglFallbackOnly: true }, { savedStartPath: '/tmp/s.png' }), []);

  const frames = helpers.normalizeDrillFrames({
    visualFrames: [
      { path: '/tmp/shot1.png', visualPrompt: '逆光特写', shotIndex: 0 },
      { filePath: '/tmp/shot2.mp4', prompt: '推镜', shotNo: 2 },
      { prompt: '无路径过滤' },
    ],
  });
  assert.equal(frames.length, 2);
  assert.equal(frames[0].isVid, false);
  assert.equal(frames[1].isVid, true);
});

test('IC-04: 无限画布巨石瘦身与防退化静态门禁（无重复 style、隐藏三方库水印、时间线容器查询与体积门禁）', () => {
  const canvasPath = path.join(ROOT, 'src/components/InfiniteCanvasView.jsx');
  const expertPath = path.join(ROOT, 'src/components/ExpertCanvasPanel.jsx');
  const timelineJsxPath = path.join(ROOT, 'src/components/timeline/EditorTimeline.jsx');
  const timelineCssPath = path.join(ROOT, 'src/components/timeline/editor-timeline.css');

  const canvasStat = fs.statSync(canvasPath);
  assert.ok(
    canvasStat.size < 105 * 1024,
    `InfiniteCanvasView.jsx 应保持瘦身 (< 105KB)，当前 ${(canvasStat.size / 1024).toFixed(1)}KB`,
  );

  const canvasSrc = fs.readFileSync(canvasPath, 'utf8');
  const expertSrc = fs.readFileSync(expertPath, 'utf8');
  const timelineJsx = fs.readFileSync(timelineJsxPath, 'utf8');
  const timelineCss = fs.readFileSync(timelineCssPath, 'utf8');

  // 严禁 .zw-pbody 出现重复 style 属性覆盖 --zw-tl-offset
  const pbodyMatch = canvasSrc.match(/<div\s+className=\{`zw-pbody[\s\S]*?>/);
  assert.ok(pbodyMatch, '应存在 zw-pbody 容器节点');
  const stylePropCount = (pbodyMatch[0].match(/\bstyle=\{/g) || []).length;
  assert.equal(stylePropCount, 1, `zw-pbody 不得重复声明 style 属性（当前 ${stylePropCount} 次）`);
  assert.match(pbodyMatch[0], /--zw-tl-offset/, 'zw-pbody 必须真实绑定 --zw-tl-offset 变量');

  // 全仓所有 ReactFlow 画布必须隐藏三方库水印
  assert.match(canvasSrc, /proOptions=\{\{\s*hideAttribution:\s*true\s*\}\}/, 'InfiniteCanvasView 必须隐藏 React Flow 水印');
  assert.match(expertSrc, /proOptions=\{\{\s*hideAttribution:\s*true\s*\}\}/, 'ExpertCanvasPanel 必须隐藏 React Flow 水印');

  // 时间线工具栏必须使用容器查询与更多菜单收口，禁止隐形横向滚动条吞掉右侧按钮
  assert.match(timelineCss, /container-name:\s*zwtl/, 'editor-timeline.css 必须启用 zwtl 容器查询');
  assert.doesNotMatch(
    timelineCss.match(/\.zw-tl-toolbar\s*\{[\s\S]*?\}/)?.[0] || '',
    /overflow-x:\s*auto/,
    '.zw-tl-toolbar 不得通过隐形横向滚动隐藏右侧控件',
  );
  assert.match(timelineJsx, /ZwMenu/, 'EditorTimeline 窄容器下应通过 ZwMenu 收纳低频控件');
});
