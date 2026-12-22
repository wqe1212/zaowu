'use strict';

/**
 * 设计工作室 Agentic Design Surface 真链路集成测试：
 * 1. Per-Turn Model Override（含 ACP 的 acpArgs / userDataDir / thoughtLevel 完整透传）；
 * 2. 多轮 Agentic Loop 工具调用（design_create_artifact -> design_patch_element -> design_self_review）；
 * 3. Human-in-the-Loop Interrupt（Plan 模式下触发 design_ask_clarification 澄清卡暂停）；
 * 4. 三源统一版本撤销栈（对话建稿 -> 局部精修 -> Tweaks 微调 -> Undo -> Redo）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createDesignStudioService, DESIGN_AGENTS } = require('../electron/services/design-studio-service.cjs');

test('DS-AGENT-01：内置 5 个专职设计智能体 + Per-Turn 模型覆写完整透传 ACP 参数', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-agent-01-'));
  try {
    const capturedCalls = [];
    const capturedOverrides = [];
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: (override) => {
        capturedOverrides.push(override || null);
        if (override?.providerId === 'claude') {
          return {
            providerType: 'acp',
            providerId: 'claude',
            acpAgentId: 'claude',
            baseUrl: 'acp://claude',
            apiKey: '',
            model: override.model || 'claude-sonnet-4-5',
            thoughtLevel: override.thoughtLevel || 'high',
            thoughtConfigId: 'reasoning_effort',
            binaryPath: 'claude',
            acpArgs: ['--acp'],
            userDataDir: tmpDir,
            cwd: tmpDir,
          };
        }
        return null;
      },
      llmClient: {
        async callChatCompletion(params) {
          capturedCalls.push(params);
          return {
            cleanText: '已完成方案说明。',
            toolCalls: [],
          };
        },
      },
    });

    const agentsRes = await svc.listAgents();
    assert.equal(agentsRes.ok, true);
    assert.equal(agentsRes.agents.length, DESIGN_AGENTS.length);
    assert.ok(agentsRes.agents.some((a) => a.id === 'ui-prototyper'));
    assert.ok(agentsRes.agents.some((a) => a.id === 'motion-director'));

    const res = await svc.agentChatTurn({
      message: '请帮我规划一个极简品牌官网信息架构',
      agentId: 'ui-prototyper',
      chatMode: 'agent',
      modelOverride: { providerId: 'claude', model: 'claude-sonnet-4-5', thoughtLevel: 'high' },
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.agentId, 'ui-prototyper');
    assert.equal(res.modelUsed, 'claude-sonnet-4-5');
    assert.equal(capturedOverrides[0]?.providerId, 'claude');
    assert.equal(capturedCalls.length, 1);
    assert.deepEqual(capturedCalls[0].acpArgs, ['--acp']);
    assert.equal(capturedCalls[0].userDataDir, tmpDir);
    assert.equal(capturedCalls[0].thoughtLevel, 'high');
    assert.ok(Array.isArray(capturedCalls[0].tools) && capturedCalls[0].tools.length >= 6);
    assert.equal(typeof capturedCalls[0].executeTool, 'function');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-AGENT-02：真正的多轮 Agentic Loop（自动建稿 -> 局部精修 -> 真实评审）+ 三源统一 Undo/Redo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-agent-02-'));
  try {
    let callIdx = 0;
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({
        providerType: 'api',
        providerId: 'deepseek',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test-token',
        model: 'deepseek-chat',
      }),
      llmClient: {
        async callChatCompletion(params) {
          callIdx += 1;
          // 第 1 次（Agent Loop Turn 1）：模型主动调用 design_create_artifact
          if (callIdx === 1) {
            return {
              cleanText: '',
              toolCalls: [{
                id: 'tc_1',
                name: 'design_create_artifact',
                arguments: {
                  title: '极简智能家居官网',
                  brief: '极简北欧风智能家居品牌官网，突出核心产品与定价',
                  templateId: 'landing',
                },
              }],
            };
          }
          // 第 2 次（createArtifact 内部流式生成 HTML）
          if (callIdx === 2) {
            return {
              content: '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><style>:root{--zw-ds-bg:#F6F6F4;--zw-ds-surface:#FFFFFF;--zw-ds-text:#18181B;--zw-ds-primary:#2C6E69;--zw-ds-accent:#D9774F;}body{background:var(--zw-ds-bg);color:var(--zw-ds-text);}</style></head><body><header><h1 data-zw-id="hero-title">极简智能家居官网</h1></header><main><section data-zw-id="sec-1"><h2>产品矩阵</h2><button data-zw-id="cta-1" aria-label="立即预约">立即预约</button></section></main></body></html>',
            };
          }
          // 第 3 次（Agent Loop Turn 2）：拿到建稿结果后，主动发起 design_self_review
          if (callIdx === 3) {
            return {
              cleanText: '',
              toolCalls: [{
                id: 'tc_2',
                name: 'design_self_review',
                arguments: { autoFix: false },
              }],
            };
          }
          // 第 4 次（Agent Loop Turn 3）：汇总交付
          return {
            cleanText: '已为你完成「极简智能家居官网」并同步执行了五维视觉审计。',
            toolCalls: [],
          };
        },
      },
    });

    const turnRes = await svc.agentChatTurn({
      message: '帮我做一个极简北欧风智能家居官网，并顺手帮我评审一下',
      agentId: 'design-director',
      chatMode: 'agent',
    });
    assert.equal(turnRes.ok, true, turnRes.error);
    assert.ok(turnRes.artifact?.id, '应产出真实活产物');
    assert.ok(turnRes.review && typeof turnRes.review.totalScore === 'number', '应完成真实五维评审');
    assert.equal(turnRes.toolSteps.length, 2);
    assert.equal(turnRes.toolSteps[0].tool, 'design_create_artifact');
    assert.equal(turnRes.toolSteps[1].tool, 'design_self_review');

    // 第 2 个来源：局部定点改稿
    const patched = await svc.patchElement({
      artifactId: turnRes.artifact.id,
      dataZwId: 'hero-title',
      textPatch: '未来智能家居体验馆',
      instruction: '改标题',
    });
    assert.equal(patched.ok, true, patched.error);
    assert.match(patched.artifact.html, /未来智能家居体验馆/);

    // 第 3 个来源：Tweaks 微调主色
    const tweaked = await svc.applyTweaks({
      artifactId: turnRes.artifact.id,
      vars: { '--zw-ds-primary': '#1D4ED8' },
    });
    assert.equal(tweaked.ok, true, tweaked.error);
    assert.equal(tweaked.artifact.tokens.colors.primary, '#1D4ED8');
    assert.equal(tweaked.artifact.revisionState.canUndo, true);

    // 统一撤销 1 次 -> 回到 Tweaks 前（主色回退、标题仍是「未来智能家居体验馆」）
    const undo1 = await svc.undoArtifactRevision({ artifactId: turnRes.artifact.id });
    assert.equal(undo1.ok, true, undo1.error);
    assert.match(undo1.artifact.html, /未来智能家居体验馆/);
    assert.equal(undo1.revisionState.canRedo, true);

    // 统一撤销 2 次 -> 回到初始版本（「极简智能家居官网」）
    const undo2 = await svc.undoArtifactRevision({ artifactId: turnRes.artifact.id });
    assert.equal(undo2.ok, true, undo2.error);
    assert.match(undo2.artifact.html, /极简智能家居官网/);
    assert.doesNotMatch(undo2.artifact.html, /未来智能家居体验馆/);

    // 重做 1 次 -> 恢复「未来智能家居体验馆」
    const redo1 = await svc.redoArtifactRevision({ artifactId: turnRes.artifact.id });
    assert.equal(redo1.ok, true, redo1.error);
    assert.match(redo1.artifact.html, /未来智能家居体验馆/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-AGENT-03：Plan 模式 Human-in-the-Loop 澄清中断卡（design_ask_clarification）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-agent-03-'));
  try {
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({
        providerType: 'api',
        providerId: 'openai',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-5',
      }),
      llmClient: {
        async callChatCompletion() {
          return {
            cleanText: '',
            toolCalls: [{
              id: 'tc_clarify',
              name: 'design_ask_clarification',
              arguments: {
                title: '先确认官网视觉方向',
                question: '更偏好哪种页面气质？',
                options: [
                  { label: 'Apple 极简科技风', value: 'apple', desc: '大留白、强字阶、克制蓝点缀' },
                  { label: 'Linear 暗夜极客风', value: 'linear', desc: '深邃石墨底、细腻高光描边' },
                ],
              },
            }],
          };
        },
      },
    });

    const res = await svc.agentChatTurn({
      message: '帮我做个产品官网',
      agentId: 'design-director',
      chatMode: 'plan',
    });
    assert.equal(res.ok, true, res.error);
    assert.ok(res.clarification, '必须返回结构化澄清确认卡');
    assert.equal(res.clarification.options.length, 2);
    assert.equal(res.clarification.options[0].label, 'Apple 极简科技风');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
