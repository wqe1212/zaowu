'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('W1-SKILLS-DIR: declarative skill registry loads 3 vertical skills + zaowu-producer and matches user intent', () => {
  const { createSkillRegistry } = require('../electron/services/skill-registry.cjs');
  const skillsDir = path.resolve(__dirname, '../skills');
  const reg = createSkillRegistry({ skillsDir });

  const list = reg.listSkills();
  const ids = list.map((s) => s.id);
  for (const requiredId of [
    'zaowu-producer',
    'vertical-short-drama-director',
    'brand-campaign-studio',
    'product-launch-motion',
  ]) {
    assert.equal(ids.includes(requiredId), true, `missing required declarative skill: ${requiredId}`);
  }

  const dramaMatch = reg.matchSkillForPrompt('帮我拍一部3分钟竖屏重生逆袭短剧，先锁角再9宫格预演');
  assert.equal(dramaMatch?.id, 'vertical-short-drama-director');

  const brandMatch = reg.matchSkillForPrompt('给我做一套新茶饮品牌全案，包含品牌手册、海报、落地页原型和发布会Deck');
  assert.equal(brandMatch?.id, 'brand-campaign-studio');

  const motionMatch = reg.matchSkillForPrompt('把产品截图做成一个60fps动态发布片并导出1080P MP4');
  assert.equal(motionMatch?.id, 'product-launch-motion');

  const dramaDetail = reg.resolveSkill('vertical-short-drama-director');
  assert.ok(dramaDetail.steps.length >= 5, 'vertical-short-drama-director must declare stepped director stages');
});

test('W1-SKILLS-DIR: character turnaround lock + 9-grid previs gate blocks expensive video generation until approved', async () => {
  const { createDirectorPrevisService } = require('../electron/services/director-previs-service.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-w1-previs-'));
  try {
    const svc = createDirectorPrevisService({ baseDir: tmpDir });

    const turnaround = svc.buildCharacterTurnaroundSpec({
      projectId: 'drama_01',
      name: '林晓',
      appearance: '25岁女性，齐肩黑发，暗红风衣，左颊一颗细小泪痣',
      style: '电影写实微短剧',
    });
    assert.equal(turnaround.ok, true);
    assert.equal(turnaround.views.length, 3, 'turnaround spec must include front/side/back 3 views');
    assert.ok(turnaround.lockToken, 'character turnaround must emit a deterministic lockToken');

    const previs = await svc.createGrid9Previs({
      projectId: 'drama_01',
      title: '第一集：雨夜归来',
      aspectRatio: '9:16',
      characterLocks: [turnaround],
      shots: Array.from({ length: 9 }, (_, i) => ({
        shotNo: i + 1,
        title: `镜 ${i + 1}`,
        framing: i % 2 === 0 ? '中景' : '特写',
        prompt: `镜头 ${i + 1} 剧情画面`,
      })),
    });
    assert.equal(previs.ok, true);
    assert.equal(previs.previs.approved, false);
    assert.equal(fs.existsSync(previs.previs.gridSvgPath), true);
    assert.match(fs.readFileSync(previs.previs.gridSvgPath, 'utf8'), /<svg\b/i);

    // Before approval -> video generation gate must block
    const blocked = svc.assertVideoGenerationAllowed(previs.previs.id);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'GRID9_APPROVAL_REQUIRED');

    // Approve specific composition -> gate passes
    const approved = svc.approveGrid9ForVideoGeneration({
      previsId: previs.previs.id,
      approvedBy: 'director',
      selectedShots: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.previs.approved, true);

    const allowed = svc.assertVideoGenerationAllowed(previs.previs.id);
    assert.equal(allowed.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
