'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const mc = require('../shared/model-classify.cjs');

test('按模型名规则正确归类文本/生图/视频/配音/其他槽位', () => {
  assert.equal(mc.classify('claude-3-7-sonnet'), 'llm');
  assert.equal(mc.classify('deepseek-reasoner'), 'llm');
  assert.equal(mc.classify('doubao-seedream-3-0-t2i'), 'image');
  assert.equal(mc.classify('flux-1.1-pro'), 'image');
  assert.equal(mc.classify('doubao-seedance-1-0-pro'), 'video');
  assert.equal(mc.classify('kling-v2-master'), 'video');
  assert.equal(mc.classify('cosyvoice-v2'), 'tts');
  assert.equal(mc.classify('tts-1-hd'), 'tts');
  assert.equal(mc.classify('text-embedding-3-large'), 'other');
  assert.equal(mc.classify('whisper-1'), 'other');
});

test('模型元数据字段优先级高于名称正则猜测', () => {
  assert.equal(mc.classify({ id: 'custom-v1', type: 'video' }), 'video');
  assert.equal(mc.classify({ id: 'custom-v2', capabilities: ['text-to-image'] }), 'image');
  assert.equal(mc.classify({ id: 'custom-v3', supported_endpoint_types: ['audio-tts'] }), 'tts');
});

test('模型 ID 明确模态优先于宽泛元数据，杜绝生图/配音/向量混入大脑槽位', () => {
  assert.equal(
    mc.classify({
      id: 'gemini-2.5-flash-image',
      supportedGenerationMethods: ['generateContent'],
      supported_endpoint_types: ['openai'],
    }),
    'image',
  );
  assert.equal(
    mc.classify({
      id: 'models/gemini-2.5-flash-image-preview',
      supportedGenerationMethods: ['generateContent'],
      supported_endpoint_types: ['openai', 'gemini'],
    }),
    'image',
  );
  assert.equal(
    mc.classify({
      id: 'gemini-2.5-flash-preview-tts',
      supportedGenerationMethods: ['generateContent'],
      supported_endpoint_types: ['openai'],
    }),
    'tts',
  );
  assert.equal(
    mc.classify({
      id: 'text-embedding-3-large',
      supportedGenerationMethods: ['generateContent'],
      supported_endpoint_types: ['openai'],
    }),
    'other',
  );
  assert.equal(
    mc.classify({
      id: 'gemini-4-hydrogen',
      supportedGenerationMethods: ['generateContent'],
      supported_endpoint_types: ['openai'],
    }),
    'llm',
  );
  assert.equal(
    mc.classify({
      id: 'custom-embed-model',
      supportedGenerationMethods: ['generateContent'],
      supported_endpoint_types: ['openai'],
      type: 'embedding',
    }),
    'other',
  );
});

test('规范化多种中转站 /v1/models 响应格式并去重排序', () => {
  const openaiShape = mc.normalizeModelList({
    data: [
      { id: 'seedance-pro', owned_by: 'volc' },
      { id: 'deepseek-chat', owned_by: 'deepseek' },
      { id: 'deepseek-chat', owned_by: 'dup' },
    ],
  });
  assert.equal(openaiShape.length, 2);
  assert.equal(openaiShape[0].id, 'deepseek-chat');
  assert.equal(openaiShape[0].kind, 'llm');
  assert.equal(openaiShape[1].id, 'seedance-pro');
  assert.equal(openaiShape[1].kind, 'video');

  const arrayShape = mc.normalizeModelList(['flux-dev', 'gpt-4o']);
  assert.equal(arrayShape.length, 2);
  assert.equal(arrayShape[0].id, 'flux-dev');
  assert.equal(arrayShape[0].kind, 'image');

  assert.equal(mc.normalizeModelList({ message: 'unexpected' }), null);
});
