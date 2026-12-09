'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { buildProjectBible, formatProjectBiblePrompt, mergeProjectBible } = require('../shared/project-bible.cjs');

test('项目制片圣经包含片名/风格/音色/模型白名单/节点摘要，并压缩到 ≤2KB', () => {
  const longPrompt = '必须使用已配置模型'.repeat(300);
  const bible = buildProjectBible({
    project: {
      name: '冬日咖啡短片',
      style: '克制、暖调、胶片质感',
      description: '一杯咖啡连接两代人的清晨',
      voiceCast: [
        { roleName: '旁白', voiceId: 'voice-narrator', providerId: 'fish', modelId: 's3-pro-free', speed: 0.95 },
        { roleName: '女主', voiceId: 'voice-heroine', providerId: 'fish', modelId: 's3-pro-free', speed: 1 },
      ],
      rules: longPrompt,
    },
    sop: {
      meta: { id: 'winter-coffee', name: '冬日咖啡', category: '品牌短片' },
      nodes: [
        { id: 'n1', title: '01 需求', kind: 'input' },
        { id: 'n2', title: '02 脚本审校', kind: 'review', requiresReview: true },
        { id: 'n3', title: '03 成片', kind: 'compose' },
      ],
    },
    inputs: { durationSec: '30 秒', projectTitle: '冬日咖啡短片' },
    providerConfig: {
      llmModel: 'deepseek-chat',
      imageModel: 'seedream-5',
      videoModel: 'minimax-h3-video',
      ttsModel: 's3-pro-free',
    },
    history: [{ role: 'user', text: '必须只用我已配置的模型，不要调用未配置的模型' }],
  });
  assert.equal(bible.title, '冬日咖啡短片');
  assert.equal(bible.cast.length, 2);
  assert.ok(bible.modelWhitelist.some((m) => m.includes('deepseek-chat')));
  assert.ok(bible.nodeSummary.some((n) => n.review));
  assert.ok(bible.userPreferences.length >= 1);

  const prompt = formatProjectBiblePrompt(bible, { maxChars: 2000 });
  assert.ok(prompt.length <= 2000, `prompt too long: ${prompt.length}`);
  assert.ok(Buffer.byteLength(prompt, 'utf8') <= 2048, `prompt bytes too large: ${Buffer.byteLength(prompt, 'utf8')}`);
  assert.match(prompt, /项目制片圣经/);
  assert.match(prompt, /已配置可用模型/);
  assert.match(prompt, /旁白/);
  assert.match(prompt, /先给 1–3 个轻量拍板项/);
});

test('项目制片圣经 merge 保留旧角色音色与硬偏好', () => {
  const merged = mergeProjectBible(
    { cast: [{ roleName: '旁白', voiceId: 'old' }], userPreferences: ['必须只用已配置模型'] },
    { cast: [], title: '新片名', userPreferences: ['不要官腔'] },
  );
  assert.equal(merged.title, '新片名');
  assert.equal(merged.cast[0].voiceId, 'old');
  assert.ok(merged.userPreferences.includes('必须只用已配置模型'));
  assert.ok(merged.userPreferences.includes('不要官腔'));
});
