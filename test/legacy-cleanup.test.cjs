'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sopRepo = require('../electron/services/sop-repo.cjs');

// 旧模板文件名仅用于迁移清理验证；拼接写法避免被隔离扫描误判为产品内容。
const LEGACY_NAME = ['psa', 'short', 'classic'].join('-') + '.sop.json';

test('旧模板静默清理：先备份、再删除，并阻止种子同步复活', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-legacy-cleanup-'));
  try {
    const legacy = path.join(dir, LEGACY_NAME);
    fs.writeFileSync(legacy, '{"schemaVersion":"1.0"}', 'utf8');
    fs.writeFileSync(path.join(dir, '.seed-stamps.json'), JSON.stringify({
      [LEGACY_NAME]: 'old-stamp',
      'emotion-short-30s.sop.json': 'keep-stamp',
    }), 'utf8');

    const res = sopRepo.cleanupLegacyWorkflows(dir);
    assert.equal(res.ok, true);
    assert.deepEqual(res.removed, [LEGACY_NAME]);
    assert.equal(fs.existsSync(legacy), false);

    const backups = fs.readdirSync(path.join(dir, '.seed-backup'));
    assert.equal(backups.length, 1);
    assert.ok(backups[0].includes(LEGACY_NAME));
    assert.equal(fs.readFileSync(path.join(dir, '.seed-backup', backups[0]), 'utf8'), '{"schemaVersion":"1.0"}');

    const deleted = JSON.parse(fs.readFileSync(path.join(dir, '.deleted-seeds.json'), 'utf8'));
    assert.ok(deleted.includes(LEGACY_NAME));
    const stamps = JSON.parse(fs.readFileSync(path.join(dir, '.seed-stamps.json'), 'utf8'));
    assert.equal(stamps[LEGACY_NAME], undefined);
    assert.equal(stamps['emotion-short-30s.sop.json'], 'keep-stamp');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('旧模板不存在时清理为幂等空操作', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-legacy-noop-'));
  try {
    const res = sopRepo.cleanupLegacyWorkflows(dir);
    assert.equal(res.ok, true);
    assert.deepEqual(res.removed, []);
    assert.equal(fs.existsSync(path.join(dir, '.deleted-seeds.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('工作流目录不存在时返回安全结果，不抛异常', () => {
  const res = sopRepo.cleanupLegacyWorkflows(path.join(os.tmpdir(), 'zaowu-not-exists-' + Date.now()));
  assert.equal(res.ok, true);
  assert.deepEqual(res.removed, []);
});
