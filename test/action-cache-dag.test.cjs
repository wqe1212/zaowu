'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createEmptyDocument,
  upsertAsset,
  upsertCanvasNode,
  upsertCanvasEdge,
} = require('../shared/document-graph.cjs');
const {
  computeActionCacheKey,
  computeDirtySubgraph,
  createActionCacheStore,
  executeIncrementalDag,
} = require('../shared/action-cache-dag.cjs');

function buildThreeShotDoc() {
  let doc = createEmptyDocument({ docId: 'doc_media_dag', title: '三镜广告片' });
  doc = upsertAsset(doc, 'characters', {
    id: 'char_hero',
    name: '女主林雾',
    prompt: '深青风衣、齐肩黑发',
    refImagePaths: ['/assets/hero_v1.png'],
  });
  doc = upsertAsset(doc, 'scenes', {
    id: 'scene_cafe',
    name: '木质咖啡馆',
    prompt: '暖光窗边',
    refImagePaths: ['/assets/cafe_v1.png'],
  });
  // 镜头1 引用 char_hero + scene_cafe -> 下游视频1
  doc = upsertCanvasNode(doc, {
    id: 'img_shot1',
    type: 'image',
    position: { x: 100, y: 100 },
    data: { title: '分镜1', prompt: '女主推门进咖啡馆', ratio: '16:9', assetRefs: ['char_hero', 'scene_cafe'] },
  });
  doc = upsertCanvasNode(doc, {
    id: 'vid_shot1',
    type: 'video',
    position: { x: 400, y: 100 },
    data: { title: '动态1', prompt: '缓慢跟拍', durationSec: 4 },
  });
  // 镜头2 仅引用 scene_cafe（不引用 char_hero）-> 下游视频2
  doc = upsertCanvasNode(doc, {
    id: 'img_shot2',
    type: 'image',
    position: { x: 100, y: 320 },
    data: { title: '分镜2', prompt: '手冲咖啡特写空镜', ratio: '16:9', assetRefs: ['scene_cafe'] },
  });
  doc = upsertCanvasNode(doc, {
    id: 'vid_shot2',
    type: 'video',
    position: { x: 400, y: 320 },
    data: { title: '动态2', prompt: '蒸汽升腾慢动作', durationSec: 4 },
  });
  // 合成节点汇总 vid_shot1 + vid_shot2
  doc = upsertCanvasNode(doc, {
    id: 'compose_final',
    type: 'compose',
    position: { x: 760, y: 200 },
    data: { title: '终版合成' },
  });
  doc = upsertCanvasEdge(doc, { id: 'e1', source: 'img_shot1', target: 'vid_shot1' });
  doc = upsertCanvasEdge(doc, { id: 'e2', source: 'img_shot2', target: 'vid_shot2' });
  doc = upsertCanvasEdge(doc, { id: 'e3', source: 'vid_shot1', target: 'compose_final' });
  doc = upsertCanvasEdge(doc, { id: 'e4', source: 'vid_shot2', target: 'compose_final' });
  return doc;
}

test('DAG-01: 内容寻址哈希忽略 UI 坐标与瞬态进度，但对提示词、上游哈希与资产变化 100% 敏感', () => {
  const baseNode = {
    id: 'img_1',
    type: 'image',
    position: { x: 10, y: 20 },
    data: { title: '镜1', prompt: '晨雾茶山', ratio: '16:9', isBusy: false, busyPercent: 0 },
  };
  const movedNode = {
    ...baseNode,
    position: { x: 980, y: 450 },
    data: { ...baseNode.data, isBusy: true, busyPercent: 72, busyText: '渲染中' },
  };
  const k1 = computeActionCacheKey({
    node: baseNode,
    upstreamHashes: { up1: 'aaa' },
    referencedAssets: [{ id: 'char_1', prompt: '风衣' }],
    modelConfig: { model: 'flux-pro', seed: 42 },
  });
  const k2 = computeActionCacheKey({
    node: movedNode,
    upstreamHashes: { up1: 'aaa' },
    referencedAssets: [{ id: 'char_1', prompt: '风衣' }],
    modelConfig: { model: 'flux-pro', seed: 42 },
  });
  assert.equal(k1, k2, '拖拽坐标或 UI 瞬态字段变化绝不应使缓存失效');

  const kPromptChanged = computeActionCacheKey({
    node: { ...baseNode, data: { ...baseNode.data, prompt: '夕阳茶山' } },
    upstreamHashes: { up1: 'aaa' },
    referencedAssets: [{ id: 'char_1', prompt: '风衣' }],
    modelConfig: { model: 'flux-pro', seed: 42 },
  });
  assert.notEqual(k1, kPromptChanged, '提示词变更必须产出新 cacheKey');

  const kAssetChanged = computeActionCacheKey({
    node: baseNode,
    upstreamHashes: { up1: 'aaa' },
    referencedAssets: [{ id: 'char_1', prompt: '白色大衣' }],
    modelConfig: { model: 'flux-pro', seed: 42 },
  });
  assert.notEqual(k1, kAssetChanged, '引用的全局资产变更必须产出新 cacheKey');
});

test('DAG-02: 修改全局角色资产后，仅计算最小脏子图并保护 locked 节点', () => {
  const doc = buildThreeShotDoc();
  const plan = computeDirtySubgraph(doc, { changedAssetIds: ['char_hero'] });
  // 改 char_hero -> img_shot1 -> vid_shot1 -> compose_final，绝不误伤 img_shot2 / vid_shot2
  assert.deepEqual(plan.dirtyNodeIds.slice().sort(), ['compose_final', 'img_shot1', 'vid_shot1']);
  assert.deepEqual(plan.reusableNodeIds.slice().sort(), ['img_shot2', 'vid_shot2']);
  assert.ok(plan.dirtyNodeIds.indexOf('img_shot1') < plan.dirtyNodeIds.indexOf('vid_shot1'));
  assert.ok(plan.dirtyNodeIds.indexOf('vid_shot1') < plan.dirtyNodeIds.indexOf('compose_final'));

  // 若 vid_shot1 已锁定，它应被放进 lockedSkippedNodeIds 而非自动覆盖重算
  const lockedDoc = upsertCanvasNode(doc, {
    ...doc.canvas.nodes.find((n) => n.id === 'vid_shot1'),
    data: { ...doc.canvas.nodes.find((n) => n.id === 'vid_shot1').data, locked: true },
  });
  const planLocked = computeDirtySubgraph(lockedDoc, { changedAssetIds: ['char_hero'] });
  assert.ok(planLocked.lockedSkippedNodeIds.includes('vid_shot1'));
  assert.ok(!planLocked.dirtyNodeIds.includes('vid_shot1'));
});

test('DAG-03: 增量 DAG 执行器首轮全算入缓存；全局角色修改后次轮 0 成本复用未受影响镜头', async () => {
  const docV1 = buildThreeShotDoc();
  const cache = createActionCacheStore({ maxEntries: 100 });
  const runLog = [];

  const runner = async ({ node, cacheKey }) => {
    runLog.push(node.id);
    return { nodeId: node.id, cacheKey, artifactPath: `/out/${node.id}_${cacheKey.slice(0, 8)}.bin` };
  };

  // 第 1 轮：全图冷启动（5 个节点全部执行并入缓存）
  const r1 = await executeIncrementalDag({ doc: docV1, cacheStore: cache, runner });
  assert.equal(r1.ok, true);
  assert.equal(r1.executedNodeIds.length, 5);
  assert.equal(r1.cachedNodeIds.length, 0);

  // 第 2 轮：仅修改女主角色资产 char_hero 的服装，不改 scene_cafe 和镜头2
  runLog.length = 0;
  const docV2 = upsertAsset(docV1, 'characters', {
    id: 'char_hero',
    name: '女主林雾',
    prompt: '米白羊毛大衣、齐肩黑发',
    refImagePaths: ['/assets/hero_v2.png'],
  });
  const r2 = await executeIncrementalDag({
    doc: docV2,
    changedAssetIds: ['char_hero'],
    cacheStore: cache,
    runner,
  });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.executedNodeIds.slice().sort(), ['compose_final', 'img_shot1', 'vid_shot1']);
  assert.deepEqual(r2.cachedNodeIds.slice().sort(), ['img_shot2', 'vid_shot2']);
  assert.ok(!runLog.includes('img_shot2'), '镜头2图片应 0 成本命中缓存');
  assert.ok(!runLog.includes('vid_shot2'), '镜头2视频应 0 成本命中缓存');

  // 快照序列化/恢复后命中率保持
  const snap = cache.exportSnapshot();
  const cache2 = createActionCacheStore();
  cache2.importSnapshot(snap);
  runLog.length = 0;
  const r3 = await executeIncrementalDag({ doc: docV2, cacheStore: cache2, runner });
  assert.equal(r3.executedNodeIds.length, 0, '无变更再次执行应 100% 命中缓存');
  assert.equal(r3.cachedNodeIds.length, 5);
});
