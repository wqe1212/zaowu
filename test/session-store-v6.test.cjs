'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sessionStore = require('../electron/services/session-store.cjs');

function makeTempDir(prefix = 'zaowu-v6-session-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function repeat(text, times) {
  return String(text).repeat(times);
}

function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return total;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

/**
 * 构造 18 轮「264KB 级」真实形态消息：
 * - 单条 toolSteps 带巨量 argsPreview / outputTail / progressText；
 * - timeline 再重复一份同样的工具 payload（旧实现的双份冗余）；
 * - 正文本身不长，符合规格里“timeline + toolSteps 是体积大头”的实测分布。
 */
function makeHeavyMessages(count = 18) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const isAssistant = i % 2 === 1;
    const step = isAssistant
      ? {
        id: `step_${i}`,
        tool: 'generate_image',
        toolLabel: '生成分镜图',
        status: 'done',
        durationMs: 3200 + i,
        summary: `第 ${i} 镜生成完成，光影与角色一致性已校验。`,
        argsPreview: repeat('提示词参数', 320),
        outputTail: [repeat('工具输出结果', 320)],
        progressText: repeat('进度', 320),
      }
      : null;
    list.push({
      id: `msg_${i}`,
      role: isAssistant ? 'assistant' : 'user',
      createdAt: new Date(1700000000000 + i * 1000).toISOString(),
      text: `${repeat('镜头需求与画面描述', 10)} #${i}`,
      ...(isAssistant ? { thinking: repeat('思考', 40) } : {}),
      ...(isAssistant ? {
        toolSteps: [step],
        timeline: [
          { id: `tl_${i}`, kind: 'text', text: repeat('过程文本', 320) },
          { id: `grp_${i}`, kind: 'tool_group', steps: [step] },
        ],
      } : {}),
      attachments: [{ kind: 'image', name: `ref_${i}.png`, path: `C:/tmp/ref_${i}.png` }],
    });
  }
  return list;
}

function saveAndMeasure(sessionsDir, messages) {
  const beforeBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8');
  sessionStore.saveSession(sessionsDir, { id: 'sess_heavy_v6', title: '18 轮大会话', messages });
  const afterBytes = dirSize(sessionsDir);
  return { beforeBytes, afterBytes };
}

test('V6-S1: 18 轮 264KB 级会话落盘 ≤80KB，单条 ≤15KB，工具/时间线不再双份存巨量 payload', () => {
  const dir = makeTempDir();
  try {
    const messages = makeHeavyMessages(18);
    const beforeBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8');
    assert.ok(beforeBytes >= 240 * 1024, `构造体量应达到 264KB 级，实测 ${(beforeBytes / 1024).toFixed(1)}KB`);
    assert.ok(beforeBytes <= 380 * 1024, `构造体量不应过度失真，实测 ${(beforeBytes / 1024).toFixed(1)}KB`);

    sessionStore.saveSession(dir, { id: 'sess_heavy_v6', title: '18 轮大会话', messages });
    const afterBytes = dirSize(dir);
    const ratio = 1 - afterBytes / beforeBytes;
    console.log(`[perf] 18 轮会话：瘦身前 ${(beforeBytes / 1024).toFixed(1)}KB -> 瘦身后 ${(afterBytes / 1024).toFixed(1)}KB，压缩 ${(ratio * 100).toFixed(1)}%`);

    assert.ok(afterBytes <= 80 * 1024, `落盘应 ≤80KB，实测 ${(afterBytes / 1024).toFixed(1)}KB`);
    assert.ok(ratio >= 0.89, `瘦身应 ≥89%，实测 ${(ratio * 100).toFixed(1)}%`);

    const loaded = sessionStore.loadSession(dir, 'sess_heavy_v6');
    assert.equal(loaded.messages.length, 18, '18 轮消息必须完整保留');
    for (const msg of loaded.messages) {
      const bytes = Buffer.byteLength(JSON.stringify(msg), 'utf8');
      assert.ok(bytes <= 15 * 1024, `单条消息应 ≤15KB，实测 ${bytes} 字节`);
      if (Array.isArray(msg.toolSteps)) {
        for (const step of msg.toolSteps) {
          assert.ok(String(step.summary || '').length <= 300, '工具摘要必须 ≤300 字');
          assert.equal(step.argsPreview, undefined, 'toolSteps 不应再落盘 argsPreview 巨型参数');
          assert.equal(step.outputTail, undefined, 'toolSteps 不应再落盘 outputTail 巨型输出');
        }
      }
      if (Array.isArray(msg.timeline)) {
        const groups = msg.timeline.filter((it) => it.kind === 'tool_group');
        for (const group of groups) {
          for (const st of group.steps || []) {
            assert.equal(st.argsPreview, undefined, 'timeline 不再重复存 argsPreview');
            assert.equal(st.outputTail, undefined, 'timeline 不再重复存 outputTail');
          }
        }
      }
    }
    // 文本超长截断必须留下标记（timeline 的过程文本会被压缩）
    const assistant = loaded.messages[1];
    assert.ok(Array.isArray(assistant.timeline));
    assert.equal(assistant.text.includes('#1'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6-S2: 异步防抖写盘 300~500ms 合并，同一会话连续 3 次保存只落盘 1 次', async () => {
  const dir = makeTempDir();
  try {
    assert.ok(
      sessionStore.DEFAULT_WRITE_DEBOUNCE_MS >= 300 && sessionStore.DEFAULT_WRITE_DEBOUNCE_MS <= 500,
      `防抖窗口必须在 300~500ms，实测 ${sessionStore.DEFAULT_WRITE_DEBOUNCE_MS}ms`,
    );
    sessionStore.resetSessionWriteStats();
    const base = { id: 'sess_debounce_v6', title: '防抖测试', messages: [{ role: 'user', text: '第一版' }] };
    const p1 = sessionStore.saveSessionAsync(dir, base);
    const p2 = sessionStore.saveSessionAsync(dir, { ...base, title: '第二版' });
    const p3 = sessionStore.saveSessionAsync(dir, { ...base, title: '第三版', messages: [{ role: 'user', text: '最终内容' }] });
    const results = await Promise.all([p1, p2, p3]);
    await sessionStore.flushSessionWrites();

    const stats = sessionStore.getSessionWriteStats();
    assert.equal(stats.scheduled, 3);
    assert.equal(stats.coalesced, 2, '后两次调用应合并进同一批次');
    assert.equal(stats.batches, 1, '防抖窗口内同一会话只能真正写盘一次');
    assert.equal(stats.pending, 0);
    assert.equal(stats.inflight, 0);
    assert.equal(results.every((r) => r.title === '第三版'), true);

    const loaded = sessionStore.loadSession(dir, 'sess_debounce_v6');
    assert.equal(loaded.title, '第三版');
    assert.equal(loaded.messages[0].text, '最终内容');
    assert.equal(loaded.messages.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6-S3: 旧版内嵌 messages 大文件可读取，首次保存自动瘦身并迁移为分片', () => {
  const dir = makeTempDir();
  try {
    const messages = makeHeavyMessages(18);
    const legacyMeta = {
      id: 'sess_legacy_big',
      title: '旧版大文件',
      chatMode: 'agent',
      totalMessages: messages.length,
      messages,
    };
    fs.writeFileSync(path.join(dir, 'sess_legacy_big.json'), JSON.stringify(legacyMeta, null, 2), 'utf8');
    const legacyBytes = fs.statSync(path.join(dir, 'sess_legacy_big.json')).size;
    assert.ok(legacyBytes >= 240 * 1024, '旧文件应为 264KB 级大文件');

    const loaded = sessionStore.loadSession(dir, 'sess_legacy_big');
    assert.equal(loaded.messages.length, 18, '旧大文件必须完整读取');
    assert.equal(loaded.messages[17].text.includes('#17'), true);

    sessionStore.saveSession(dir, loaded);
    const metaBytes = fs.statSync(path.join(dir, 'sess_legacy_big.json')).size;
    const shardDir = path.join(dir, 'sess_legacy_big.shards');
    assert.equal(fs.existsSync(shardDir), true, '保存后应迁移到分片目录');
    const afterBytes = dirSize(dir);
    console.log(`[perf] 旧内嵌大文件：${(legacyBytes / 1024).toFixed(1)}KB -> ${(afterBytes / 1024).toFixed(1)}KB（meta ${metaBytes} 字节）`);
    assert.ok(afterBytes <= 80 * 1024, `旧大文件保存后应 ≤80KB，实测 ${(afterBytes / 1024).toFixed(1)}KB`);
    assert.ok(metaBytes < 8 * 1024, 'meta 不得再内嵌全量 messages');

    const reloaded = sessionStore.loadSession(dir, 'sess_legacy_big');
    assert.equal(reloaded.messages.length, 18);
    assert.equal(reloaded.messages[0].role, 'user');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6-S4: flush 后内容完整，异步读取与同步读取结果一致', async () => {
  const dir = makeTempDir();
  try {
    const messages = makeHeavyMessages(18);
    const promise = sessionStore.saveSessionAsync(dir, {
      id: 'sess_flush_v6',
      title: 'flush 完整',
      messages,
      summaryMemo: '早期镜头已归纳',
      summaryUpToCount: 4,
    });
    await sessionStore.flushSessionWrites();
    const saved = await promise;
    assert.equal(saved.totalMessages, 18);

    const syncLoaded = sessionStore.loadSession(dir, 'sess_flush_v6');
    const asyncLoaded = await sessionStore.loadSessionAsync(dir, 'sess_flush_v6');
    assert.equal(asyncLoaded.messages.length, 18);
    assert.equal(asyncLoaded.summaryMemo, '早期镜头已归纳');
    assert.equal(asyncLoaded.summaryUpToCount, 4);
    assert.deepEqual(
      asyncLoaded.messages.map((m) => [m.role, m.text, Array.isArray(m.toolSteps) ? m.toolSteps.length : 0]),
      syncLoaded.messages.map((m) => [m.role, m.text, Array.isArray(m.toolSteps) ? m.toolSteps.length : 0]),
    );
    assert.ok(syncLoaded.messages[17].text.includes('#17'), 'flush 后最后一条内容必须完整');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
