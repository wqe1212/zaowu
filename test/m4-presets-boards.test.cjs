'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const uiPresets = require('../shared/ui-presets.cjs');
const configStore = require('../electron/services/config-store.cjs');
const infiniteRepo = require('../electron/services/infinite-board-repo.cjs');

test('ui-presets 能正确切换三档预设并防止所有工作区视图被同时隐藏', () => {
  const lite = uiPresets.normalizeUiPrefs({}, { applyTier: 'lite' });
  assert.equal(lite.tier, 'lite');
  assert.equal(lite.onboarded, true);
  assert.equal(lite.blocks.expertCanvas, false);
  assert.equal(lite.blocks.employeeForm, true);

  const ent = uiPresets.normalizeUiPrefs(lite, { applyTier: 'enterprise' });
  assert.equal(ent.tier, 'enterprise');
  assert.equal(ent.blocks.teamSync, true);
  assert.equal(ent.blocks.infiniteCanvas, true);

  const fallback = uiPresets.normalizeUiPrefs(ent, {
    blocks: { expertCanvas: false, infiniteCanvas: false, employeeForm: false },
  });
  assert.equal(fallback.blocks.employeeForm, true);
});

test('config-store 可完整保存并脱敏返回 uiPrefs 与局域网/服务器协同设置', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m4-cfg-'));
  try {
    const cfgPath = path.join(dir, 'cfg.json');
    configStore.saveConfigPatch(cfgPath, {
      uiPrefs: { applyTier: 'pro', muteHints: true, dismissHintKey: 'infinite-intro' },
      teamCollab: { mode: 'server', serverUrl: 'http://10.0.0.8:19620', memberName: '主笔编导' },
    });
    const pub = configStore.toPublicState(configStore.loadRawConfig(cfgPath), true);
    assert.equal(pub.uiPrefs.tier, 'pro');
    assert.equal(pub.uiPrefs.muteHints, true);
    assert.ok(pub.uiPrefs.dismissedHints.includes('infinite-intro'));
    assert.equal(pub.teamCollab.mode, 'server');
    assert.equal(pub.teamCollab.serverUrl, 'http://10.0.0.8:19620');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('infinite-board-repo 能创建默认无限画布（含 3D 导演节点）并持久化读写自定义画布', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m4-board-'));
  try {
    const list = infiniteRepo.listBoards(dir);
    assert.equal(list.length, 1);
    const loaded = infiniteRepo.loadBoard(dir, list[0].id);
    assert.ok(loaded.nodes.some((n) => n.type === 'infStage3d'));

    loaded.linkedNodeId = 'n5_shots';
    loaded.linkedNodeTitle = '05 分镜故事板矩阵';
    loaded.nodes.push({
      id: 'inf_ref_99',
      type: 'infRefImage',
      position: { x: 200, y: 360 },
      data: { title: '测试参考图', imagePath: '' },
    });
    infiniteRepo.saveBoard(dir, loaded);

    const reloaded = infiniteRepo.loadBoard(dir, list[0].id);
    assert.equal(reloaded.linkedNodeId, 'n5_shots');
    assert.equal(reloaded.nodes.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
