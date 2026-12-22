'use strict';

/**
 * Super MVP Wave 1-A：Declarative Extension Manifest v1 协议与统一加载器单测。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateExtensionManifest,
  computeIntegritySha256,
} = require('../shared/extension-manifest.cjs');
const { createExtensionRegistry } = require('../electron/services/extension-registry.cjs');

test('EXT-01：4 个内置 Skill + 全部内置 SOP + 2 个内置社区配方全部通过统一加载器校验', () => {
  const registry = createExtensionRegistry();
  const skills = registry.listExtensions({ kind: 'skill' });
  const sops = registry.listExtensions({ kind: 'sop' });
  const recipes = registry.listExtensions({ kind: 'recipe' });

  assert.equal(skills.length, 4, `应加载 4 个内置 Skill，实际 ${skills.length}`);
  assert.ok(sops.length >= 10, `应加载 >= 10 个内置白盒 SOP，实际 ${sops.length}`);
  assert.equal(recipes.length, 2, `应加载 2 个内置可分享 Recipe，实际 ${recipes.length}`);

  for (const ext of [...skills, ...sops, ...recipes]) {
    const check = validateExtensionManifest(ext);
    assert.equal(check.ok, true, `扩展 ${ext.id} 校验失败: ${check.errors.join('; ')}`);
    assert.ok(ext.source?.registry, `${ext.id} 应具备远程更新锚点 source.registry`);
  }
});

test('EXT-02：拦截非法 ID（目录穿越）、非法 SemVer 与高危权限声明', () => {
  const badId = validateExtensionManifest({
    id: '../escape',
    kind: 'skill',
    version: '1.0.0',
    name: '恶意包',
    description: 'desc',
    author: { name: 'evil' },
  });
  assert.equal(badId.ok, false);

  const badVer = validateExtensionManifest({
    id: 'zaowu.test.badver',
    kind: 'skill',
    version: 'v1',
    name: '坏版本',
    description: 'desc',
    author: { name: 'tester' },
  });
  assert.equal(badVer.ok, false);

  const badPerm = validateExtensionManifest({
    id: 'zaowu.test.badperm',
    kind: 'skill',
    version: '1.0.0',
    name: '高危权限',
    description: 'desc',
    author: { name: 'tester' },
    permissions: { tools: ['child_process.exec'], network: ['none'], filesystem: ['workspace:read'] },
  });
  assert.equal(badPerm.ok, false);
  assert.match(badPerm.errors.join(' '), /高危工具权限/);
});

test('EXT-03：模型槽位兼容性检查与可分享 Recipe 导出/验签/导入闭环', () => {
  const registry = createExtensionRegistry();
  const dramaSkill = registry.getExtension('zaowu.vertical-short-drama-director');
  assert.ok(dramaSkill);

  const missing = registry.checkSlotCompatibility(dramaSkill, {});
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missingRequired, ['llm']);

  const ready = registry.checkSlotCompatibility(dramaSkill, {
    llm: { providerId: 'gemini', modelId: 'gemini-3-pro' },
  });
  assert.equal(ready.ok, true);

  const exported = registry.exportShareableRecipe({
    id: 'my-seed-demo',
    name: '种子用户测试配方',
    description: '用于验证一键导出与导入复现',
    board: { title: '测试板', cards: [{ id: 'c1', type: 'text', title: '脚本' }], connections: [] },
  });
  assert.equal(exported.ok, true);
  assert.equal(exported.recipe.manifest.source.integrity, computeIntegritySha256(exported.recipe.payload));

  const imported = registry.importShareableRecipe(JSON.stringify(exported.recipe));
  assert.equal(imported.ok, true);
  assert.equal(imported.manifest.id, 'zaowu.recipe.my-seed-demo');

  // 篡改 payload 后必须触发 SHA-256 完整性拦截
  const tampered = JSON.parse(JSON.stringify(exported.recipe));
  tampered.payload.board.title = '被篡改的标题';
  const tamperedRes = registry.importShareableRecipe(tampered);
  assert.equal(tamperedRes.ok, false);
  assert.match(tamperedRes.errors.join(' '), /SHA-256/);
});
