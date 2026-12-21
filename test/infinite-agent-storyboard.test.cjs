'use strict';
/**
 * Agent 原子驱动无限画布故事板回归测试：
 * 验证 infinite.buildStoryboard 一次性建 6+ 张分镜卡与连线、infinite.autoLayout 与 infinite.addNode
 * 满足连线端点 100% 合法、任意两张卡片 BoundingBox 间距 >= 40px、0 重叠。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const projectStore = require('../electron/services/project-store.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');

function cardBox(node) {
  const kind = node.type === 'infNote' ? 'note'
    : (node.type === 'infRefImage' || node.type === 'infImageGen') ? 'image'
      : node.type === 'infStage3d' ? 'stage3d'
        : node.type === 'infVideoGen' ? 'video'
          : node.type;
  const ratio = node.data?.ratio || '16:9';
  let w = 300;
  let h = 206;
  if (kind === 'text') { w = 260; h = 220; }
  else if (kind === 'audio') { w = 280; h = 122; }
  else if (kind === 'note') { w = 230; h = 172; }
  else if (ratio === '9:16') { w = 170; h = 338; }
  else if (ratio === '1:1') { w = 210; h = 246; }
  const x = Number(node.position?.x || 0);
  const y = Number(node.position?.y || 0);
  return { id: node.id, x1: x, y1: y, x2: x + w, y2: y + h };
}

function assertNoOverlapWithGap(nodes, minGap = 40) {
  const boxes = nodes.map(cardBox);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const gapX = Math.max(b.x1 - a.x2, a.x1 - b.x2);
      const gapY = Math.max(b.y1 - a.y2, a.y1 - b.y2);
      const separated = gapX >= minGap || gapY >= minGap;
      assert.ok(separated, `卡片重叠或间距不足(<${minGap}px): ${a.id}(${a.x1},${a.y1}-${a.x2},${a.y2}) vs ${b.id}(${b.x1},${b.y1}-${b.x2},${b.y2})`);
    }
  }
}

test('Agent 无限画布：infinite.buildStoryboard 原子建 7 卡 + 连线 + autoLayout + addNode 0 重叠', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-inf-sb-'));
  const boardsDir = path.join(tmpDir, 'boards');
  const projectsDir = path.join(tmpDir, 'projects');
  fs.mkdirSync(boardsDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  try {
    const handlers = createM2CommandHandlers({
      getInfiniteBoardsDir: () => boardsDir,
      getProjectsDir: () => projectsDir,
      getSessionsDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      infiniteBoardRepo,
      projectStore,
      onProjectsChanged: () => {},
    });
    const commandBus = createCommandBus({ handlers, onCommandExecuted: () => {} });

    const res = (await commandBus.dispatch('infinite.buildStoryboard', {
      boardId: 'coffee-ad-30s',
      boardTitle: '30 秒精品咖啡广告分镜板',
      resetBoard: true,
      cards: [
        { id: 'script', type: 'text', title: '脚本大纲', prompt: '30 秒冷萃咖啡新品节奏脚本' },
        { id: 'hero_char', type: 'character', title: '出镜主理人', prompt: '28 岁女性咖啡师，自然光' },
        { id: 'shot_1', type: 'image', title: '镜 1 开场特写', ratio: '9:16', prompt: '冰块撞击咖啡液特写' },
        { id: 'shot_2', type: 'image', title: '镜 2 萃取出液', ratio: '9:16', prompt: '金黄油脂慢动作' },
        { id: 'shot_3', type: 'video', title: '镜 3 递杯互动', ratio: '9:16', durationSec: 5, prompt: '主理人递出冷萃杯' },
        { id: 'vo_1', type: 'audio', title: '旁白配音', prompt: '这一口，唤醒整座城市' },
        { id: 'final_mp4', type: 'compose', title: '成片合成输出', ratio: '9:16' },
      ],
    }, { source: 'agent' })).data;

    assert.equal(res.ok, true);
    assert.equal(res.board.nodes.length, 7);
    assert.ok(res.board.edges.length >= 4, `自动串联至少应生成 4 条连线，实际 ${res.board.edges.length}`);
    const idSet = new Set(res.board.nodes.map((n) => n.id));
    for (const e of res.board.edges) {
      assert.ok(idSet.has(e.source) && idSet.has(e.target), `发现悬空连线: ${e.source} -> ${e.target}`);
    }
    assertNoOverlapWithGap(res.board.nodes, 40);

    // 追加 2 张卡片，验证 nextBoardNodePosition 依然 0 重叠 >= 40px
    const add1 = (await commandBus.dispatch('infinite.addNode', {
      boardId: 'coffee-ad-30s',
      node: { id: 'shot_4', type: 'image', data: { title: '镜 4 品牌落版', ratio: '9:16' } },
    }, { source: 'agent' })).data;
    const add2 = (await commandBus.dispatch('infinite.addNode', {
      boardId: 'coffee-ad-30s',
      node: { id: 'shot_5', type: 'video', data: { title: '镜 5 尾帧定格', ratio: '9:16' } },
    }, { source: 'agent' })).data;
    assert.equal(add1.ok, true);
    assert.equal(add2.ok, true);
    assertNoOverlapWithGap(add2.board.nodes, 40);

    // 刻意打乱坐标后调 infinite.autoLayout，验证恢复 0 重叠
    const dirty = infiniteBoardRepo.loadBoard(boardsDir, 'coffee-ad-30s');
    dirty.nodes = dirty.nodes.map((n) => ({ ...n, position: { x: 10, y: 10 } }));
    infiniteBoardRepo.saveBoard(boardsDir, dirty);

    const laid = (await commandBus.dispatch('infinite.autoLayout', { boardId: 'coffee-ad-30s' }, { source: 'agent' })).data;
    assert.equal(laid.ok, true);
    assert.equal(laid.nodeCount, 9);
    assertNoOverlapWithGap(laid.board.nodes, 40);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
