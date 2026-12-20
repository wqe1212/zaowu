'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DOCUMENT_SCHEMA_VERSION,
  createEmptyDocument,
  normalizeDocument,
  validateDocumentGraph,
  upsertAsset,
  removeAsset,
  upsertCanvasNode,
  removeCanvasNode,
  upsertCanvasEdge,
  removeCanvasEdge,
  upsertShotLayer,
  removeShotLayer,
  listDependentsOfAsset,
  computeEntityHash,
  fromLegacyBoard,
  toLegacyBoard,
  cloneDocument,
} = require('../shared/document-graph.cjs');

test('DG-01: createEmptyDocument 与 normalizeDocument 生成规范化 Document Tree 且通过校验', () => {
  const doc = createEmptyDocument({ docId: 'proj_alpha', title: '春季新品片' });
  assert.equal(doc.schemaVersion, DOCUMENT_SCHEMA_VERSION);
  assert.equal(doc.docId, 'proj_alpha');
  assert.equal(doc.title, '春季新品片');
  assert.equal(doc.revision, 0);
  assert.ok(doc.assets && doc.assets.characters && doc.assets.scenes && doc.assets.voices && doc.assets.tokens);
  assert.ok(doc.canvas && Array.isArray(doc.canvas.nodes) && Array.isArray(doc.canvas.edges));
  assert.ok(doc.shots && typeof doc.shots === 'object');
  assert.ok(doc.sopBinding && typeof doc.sopBinding === 'object');

  const v = validateDocumentGraph(doc);
  assert.equal(v.ok, true, `规范空文档应通过校验: ${(v.errors || []).join('; ')}`);

  // 归一化能兜底脏输入并剔除不可克隆的函数字段
  const dirty = normalizeDocument({
    docId: 'proj_dirty',
    canvas: {
      nodes: [{ id: 'n1', type: 'image', position: { x: 10, y: 20 }, data: { prompt: 'hi', onRunNode: () => {} } }],
      edges: [{ id: 'e1', source: 'n1', target: 'n_missing' }],
    },
  });
  assert.equal(dirty.canvas.nodes.length, 1);
  assert.equal(dirty.canvas.nodes[0].data.onRunNode, undefined, '不可克隆函数字段必须被剥离');
  // 孤立边在 validateDocumentGraph 中应被报告
  const dirtyValidation = validateDocumentGraph(dirty);
  assert.equal(dirtyValidation.ok, false);
  assert.ok(dirtyValidation.errors.some((e) => e.includes('e1') || e.includes('n_missing')));
});

test('DG-02: 全局资产（角色/场景/音色/Token）与画布节点、单镜图层不可变更新及依赖反查', () => {
  let doc = createEmptyDocument({ docId: 'doc_deps' });
  const orig = doc;

  // 写入角色资产与场景资产
  doc = upsertAsset(doc, 'characters', {
    id: 'char_hero',
    name: '林雾',
    prompt: '28岁东方女性，深青色风衣',
    refImagePaths: ['/assets/hero-front.png'],
  });
  doc = upsertAsset(doc, 'scenes', {
    id: 'scene_studio',
    name: '晨光茶室',
    prompt: '木质格栅与柔和侧逆光',
    refImagePaths: ['/assets/tea-room.png'],
  });
  doc = upsertAsset(doc, 'tokens', {
    id: 'tok_brand',
    name: '品牌主色板',
    values: { primary: '#2C6E69', bg: '#F6F6F4' },
  });

  // 不可变性：原始对象未被原地修改，且 revision 递增
  assert.equal(Object.keys(orig.assets.characters).length, 0);
  assert.equal(doc.revision, 3);

  // 添加引用了 char_hero 与 scene_studio 的画布节点，以及引用了 char_hero 与 tok_brand 的单镜设计图层
  doc = upsertCanvasNode(doc, {
    id: 'card_shot_1',
    type: 'image',
    position: { x: 100, y: 120 },
    data: {
      title: '镜头 01',
      prompt: '开场特写',
      assetRefs: ['char_hero', 'scene_studio'],
    },
  });
  doc = upsertCanvasNode(doc, {
    id: 'card_shot_2',
    type: 'image',
    position: { x: 420, y: 120 },
    data: {
      title: '镜头 02',
      prompt: '空镜转场',
      assetRefs: ['scene_studio'],
    },
  });
  doc = upsertCanvasEdge(doc, { id: 'edge_1_2', source: 'card_shot_1', target: 'card_shot_2' });
  doc = upsertShotLayer(doc, 'shot_1', {
    id: 'layer_title',
    kind: 'text',
    text: '春季新品发布',
    x: 80,
    y: 60,
    width: 480,
    height: 96,
    assetRefs: ['tok_brand', 'char_hero'],
  });

  // 资产依赖反查：改 char_hero 应精确命中 card_shot_1 和 shot_1/layer_title，不误伤 card_shot_2
  const charDeps = listDependentsOfAsset(doc, 'char_hero');
  assert.deepEqual(charDeps.nodeIds, ['card_shot_1']);
  assert.deepEqual(charDeps.shotIds, ['shot_1']);
  assert.deepEqual(charDeps.layerRefs, [{ shotId: 'shot_1', layerId: 'layer_title' }]);

  // 改 scene_studio 应命中 card_shot_1 和 card_shot_2
  const sceneDeps = listDependentsOfAsset(doc, 'scene_studio');
  assert.deepEqual(sceneDeps.nodeIds.sort(), ['card_shot_1', 'card_shot_2']);

  // 删除节点时级联清理相连边
  const afterDel = removeCanvasNode(doc, 'card_shot_1');
  assert.equal(afterDel.canvas.nodes.length, 1);
  assert.equal(afterDel.canvas.edges.length, 0);

  // 删除单镜图层与资产
  const afterLayerDel = removeShotLayer(doc, 'shot_1', 'layer_title');
  assert.equal((afterLayerDel.shots.shot_1?.layers || []).length, 0);
  const afterAssetDel = removeAsset(doc, 'characters', 'char_hero');
  assert.equal(afterAssetDel.assets.characters.char_hero, undefined);
});

test('DG-03: 确定性内容哈希与旧版无限画布/localStorage 角色库无损迁移往返', () => {
  const h1 = computeEntityHash({ b: 2, a: 1, nested: { z: 'x', y: 'w' } });
  const h2 = computeEntityHash({ nested: { y: 'w', z: 'x' }, a: 1, b: 2 });
  assert.equal(h1, h2, '对象键顺序不同但语义相同时哈希必须完全一致');
  assert.match(h1, /^[a-f0-9]{16,64}$/);

  const legacyBoard = {
    id: 'board_001',
    title: '短剧分镜板',
    nodes: [
      {
        id: 'n_img_1',
        type: 'image',
        position: { x: 120, y: 80 },
        data: { title: '分镜一', prompt: '雨夜霓虹', ratio: '16:9', onRunNode: () => 'strip-me' },
      },
      {
        id: 'n_vid_1',
        type: 'video',
        position: { x: 480, y: 80 },
        data: { title: '动态镜头一', prompt: '缓慢推近', durationSec: 5 },
      },
    ],
    edges: [{ id: 'e_1', source: 'n_img_1', target: 'n_vid_1', label: '首帧' }],
  };
  const legacyCharBank = [
    { id: 'c1', name: '陈舟', desc: '穿灰西装的建筑师', img: '/local/chenzhou.png' },
  ];

  const migrated = fromLegacyBoard(legacyBoard, { characterBank: legacyCharBank });
  assert.equal(migrated.docId, 'board_001');
  assert.equal(migrated.title, '短剧分镜板');
  assert.equal(migrated.canvas.nodes.length, 2);
  assert.equal(migrated.canvas.nodes[0].data.onRunNode, undefined);
  assert.ok(migrated.assets.characters.c1);
  assert.equal(migrated.assets.characters.c1.name, '陈舟');
  assert.deepEqual(migrated.assets.characters.c1.refImagePaths, ['/local/chenzhou.png']);

  const roundTrip = toLegacyBoard(migrated);
  assert.equal(roundTrip.id, 'board_001');
  assert.equal(roundTrip.title, '短剧分镜板');
  assert.equal(roundTrip.nodes.length, 2);
  assert.equal(roundTrip.edges.length, 1);
  assert.equal(roundTrip.characterBank.length, 1);
  assert.equal(roundTrip.characterBank[0].name, '陈舟');

  // cloneDocument 深拷贝隔离
  const cloned = cloneDocument(migrated);
  cloned.canvas.nodes[0].data.title = '被改了';
  assert.equal(migrated.canvas.nodes[0].data.title, '分镜一');
});
