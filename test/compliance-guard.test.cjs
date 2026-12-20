'use strict';
/**
 * 企业级合规违禁词预检与阻断引擎回归测试：
 * - shared/compliance-guard.cjs（分层内置词库、按场景开关、自定义词表增删、替换建议、strict/warn/off）；
 * - delivery-package + acceptance-report（compliance-report.json 入 ZIP 且计入 checksums，验收报告合规预检摘要区）；
 * - sandbox-service（strict 阻断不写 state / warn 通过写入报告并导出 / 单镜素材回灌与撤销恢复 / A/B 素材列表）；
 * - CLI（compliance-check 只读、compose/redo/ab-apply/ab-select 严格阻断不改文件、batch 违规行隔离）；
 * - MCP stdio（10 工具、zaowu_compliance_check、run_job/redo_shot 的 complianceMode）；
 * - 技能包 / 文档 / 视觉微调（回归，不依赖 Electron）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const JSZip = require('jszip');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'zaowu-cli.cjs');
const MCP = path.join(ROOT, 'bin', 'zaowu-mcp.cjs');
const FAKE = path.join(ROOT, 'test', 'helpers', 'fake-headless-worker.cjs');
const guard = require('../shared/compliance-guard.cjs');
const { ONBOARDING_SCENES, defaultSceneInputs } = require('../shared/onboarding-scenes.cjs');
const { exportDeliveryPackage, verifyChecksums } = require('../electron/services/delivery-package.cjs');
const { buildAcceptanceReport } = require('../shared/acceptance-report.cjs');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-compliance-test-'));
const BAD_LINE2 = '全网最低价，根治干燥，100%有效！';
const badEcomRow = (id = 'c-bad') => ({ id, scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升', line2: BAD_LINE2 });
const goodEcomRow = (id = 'c-good') => ({ id, scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升', line2: '换季干燥、上妆卡粉，肌肤在提醒你换一套温和护理。' });

function runCli(args, env = {}, timeout = 120000) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout, windowsHide: true, env: { ...process.env, ZAOWU_CLI_WORKER: FAKE, ...env } });
  let json = null;
  try { json = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()); } catch { /* ignore */ }
  return { status: r.status, json, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}

/** 最小 MCP stdio 客户端（newline-delimited JSON-RPC 2.0）。 */
function startMcp(env = {}) {
  const child = spawn(process.execPath, [MCP], { cwd: ROOT, env: { ...process.env, ZAOWU_CLI_WORKER: FAKE, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buf = ''; let seq = 0; const pending = new Map(); let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg = null; try { msg = JSON.parse(line); } catch { continue; }
      if (msg && msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`MCP 请求超时：${method}`)); } }, 90000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args = {}) => {
    const res = await request('tools/call', { name, arguments: args });
    const text = res.result && res.result.content && res.result.content[0] ? res.result.content[0].text : '';
    let json = null; try { json = JSON.parse(text); } catch { /* ignore */ }
    return { isError: res.result ? res.result.isError : undefined, json, text, raw: res };
  };
  const close = () => new Promise((resolve) => {
    let done = false; const finish = () => { if (!done) { done = true; resolve(); } };
    child.once('exit', finish);
    try { child.stdin.end(); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } finish(); }, 1200);
  });
  return { child, request, call, close, stderr: () => stderr };
}

test('合规引擎：66 条逐条复核（仅 4 条安全项可快捷替换，其余 62 条需按证据手改且不带自动替换词）', () => {
  assert.equal(guard.RULE_VERSION, 'zaowu-compliance-cn-2026.12-v2');
  assert.equal(guard.BUILTIN_RULES.length, 66);
  const autoRules = guard.BUILTIN_RULES.filter((r) => r.autoFix === true);
  assert.deepEqual(autoRules.map((r) => `${r.word}>${r.suggestion}`), ['爆款>常规款', '必买>可选', '抢购>选购', '闭眼入>按需选择'], '仅 4 条纯营销夸张语气词为安全项');
  const manualRules = guard.BUILTIN_RULES.filter((r) => r.autoFix !== true);
  assert.equal(manualRules.length, 62);
  for (const r of manualRules) {
    assert.equal(r.suggestion, undefined, `需按证据手改词条不得带自动替换词：${r.word}`);
    const hint = guard.handFixHintFor(r);
    assert.ok(typeof hint === 'string' && hint.length > 10 && hint.includes('手改'), `需按证据手改词条缺少手改指引：${r.word}`);
  }
  for (const r of autoRules) { assert.ok(r.suggestion && guard.handFixHintFor(r) === '', `安全项不应有手改指引：${r.word}`); }
  for (const kw of ['未命中不代表合规', '不构成法律意见', '不替代', '手改']) assert.ok(guard.COMPLIANCE_DISCLAIMER.includes(kw), '免责声明缺少：' + kw);
  const catCount = guard.BUILTIN_RULES.reduce((m, r) => { const k = `${r.category}/${r.level}`; m[k] = (m[k] || 0) + 1; return m; }, {});
  assert.deepEqual(catCount, { 'ad-law/block': 27, 'ad-law/warn': 6, 'medical/block': 11, 'medical/warn': 7, 'finance/block': 12, 'finance/warn': 3 });
});

test('反例固化：100%有效/国家级/销量第一不得被一键改成用户反馈良好/国标级品质/销量靠前；混合命中只替换安全项', () => {
  const FORBIDDEN_BACKSTOP = ['用户反馈良好', '国标级品质', '销量靠前', '舒缓改善', '高性价比优选', '国际水准', '人气靠前', '排名靠前', '广受好评', '行业靠前', '优选品牌'];
  // 三个反例 + 根治：全部 manual、无替换词、带按证据手改指引
  const counterInputs = { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: ['每个清晨都值得温柔以待。', '国家级品质，销量第一，100%有效，根治干燥！', 'x', 'y', 'z', 'w'] };
  const c = guard.checkCompliance({ sceneId: 'ecommerce', inputs: counterInputs, mode: 'strict' });
  assert.equal(c.status, 'blocked'); assert.equal(c.totalHits, 4); assert.equal(c.autoFixableCount, 0); assert.equal(c.manualFixRequiredCount, 4);
  assert.deepEqual(c.hits.map((h) => h.word), ['国家级', '销量第一', '100%有效', '根治']);
  for (const h of c.hits) { assert.equal(h.autoFix, false); assert.equal(h.action, 'manual'); assert.equal(h.suggestion, ''); assert.ok(h.handFixHint.length > 10 && h.handFixHint.includes('手改')); }
  const cJson = JSON.stringify(c);
  for (const bad of FORBIDDEN_BACKSTOP) assert.ok(!cJson.includes(bad), `报告不得出现换一种背书的措辞：${bad}`);
  assert.ok(c.disclaimer.includes('未命中不代表合规') && c.summaryText.includes('未命中不代表合规'));
  const csug = c.suggestions.find((s) => s.field === 'line2');
  assert.equal(csug.after, csug.before); assert.equal(csug.changed, false); assert.equal(csug.autoChanges.length, 0); assert.equal(csug.needsManualFix, true);
  assert.deepEqual(csug.manualChanges.map((x) => x.word), ['国家级', '销量第一', '100%有效', '根治']);
  // 一键处理：不写入任何文字、不产生任何替换结果
  const cfix = guard.applyComplianceFixes({ sceneId: 'ecommerce', inputs: counterInputs });
  assert.equal(cfix.autoChanged, false); assert.equal(cfix.fixedFields.length, 0); assert.equal(cfix.fixedInputs.lines[1], counterInputs.lines[1], '需按证据手改的台词不得被一键改写');
  assert.equal(cfix.manualHits.length, 4); assert.equal(cfix.manualFixRequiredCount, 4); assert.equal(cfix.autoFixableCount, 0);
  for (const bad of FORBIDDEN_BACKSTOP) assert.ok(!JSON.stringify(cfix).includes(bad), `一键修复结果不得出现换一种背书：${bad}`);
  // 混合命中：3 条需按证据手改（国家级/销量第一/100%有效）+ 2 条安全项（爆款/必买）
  const mixedInputs = { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: ['每个清晨都值得温柔以待。', '国家级品质，销量第一，100%有效，爆款必买！', 'x', 'y', 'z', 'w'] };
  const m = guard.checkCompliance({ sceneId: 'ecommerce', inputs: mixedInputs, mode: 'strict' });
  assert.equal(m.status, 'blocked'); assert.equal(m.totalHits, 5); assert.equal(m.blockCount, 3); assert.equal(m.warnCount, 2); assert.equal(m.autoFixableCount, 2); assert.equal(m.manualFixRequiredCount, 3);
  assert.deepEqual(m.hits.map((h) => `${h.word}:${h.action}`), ['国家级:manual', '销量第一:manual', '100%有效:manual', '爆款:auto', '必买:auto']);
  const msug = m.suggestions.find((s) => s.field === 'line2');
  assert.equal(msug.after, '国家级品质，销量第一，100%有效，常规款可选！'); assert.equal(msug.changed, true); assert.equal(msug.needsManualFix, true);
  assert.deepEqual(msug.autoChanges.map((x) => `${x.word}>${x.replacement}`), ['爆款>常规款', '必买>可选']);
  assert.deepEqual(msug.manualChanges.map((x) => x.word), ['国家级', '销量第一', '100%有效']);
  const mfix = guard.applyComplianceFixes({ sceneId: 'ecommerce', inputs: mixedInputs });
  assert.equal(mfix.autoChanged, true); assert.equal(mfix.fixedFields.length, 1);
  assert.deepEqual(mfix.fixedFields[0].changes.map((x) => `${x.word}>${x.replacement}`), ['爆款>常规款', '必买>可选']);
  assert.equal(mfix.fixedInputs.lines[1], '国家级品质，销量第一，100%有效，常规款可选！');
  assert.equal(mfix.fixedInputs.lines[0], mixedInputs.lines[0]);
  assert.equal(mfix.manualHits.length, 3); assert.deepEqual(mfix.manualHits.map((h) => h.word), ['国家级', '销量第一', '100%有效']);
  for (const bad of FORBIDDEN_BACKSTOP) assert.ok(!JSON.stringify(mfix).includes(bad), `混合命中一键结果不得出现换一种背书：${bad}`);
  // 一键后仍需手改：strict 仍阻断，剩 3 条 manual；再点一次没有可安全替换项（幂等）
  const m2 = guard.checkCompliance({ sceneId: 'ecommerce', inputs: mfix.fixedInputs, mode: 'strict' });
  assert.equal(m2.status, 'blocked'); assert.equal(m2.totalHits, 3); assert.equal(m2.autoFixableCount, 0); assert.equal(m2.manualFixRequiredCount, 3);
  assert.deepEqual(m2.hits.map((h) => h.word), ['国家级', '销量第一', '100%有效']);
  const mfix2 = guard.applyComplianceFixes({ sceneId: 'ecommerce', inputs: mfix.fixedInputs });
  assert.equal(mfix2.fixedFields.length, 0); assert.equal(mfix2.manualHits.length, 3);
  // 仅安全项（爆款/必买/抢购/闭眼入）→ 仅 warn 级别、strict 放行；一键替换后 0 命中
  const safeInputs = { brand: '青禾', title: '晨露修护精华', lines: ['爆款必买，抢购开启，闭眼入', 'x', 'y', 'z', 'w', 'v'] };
  const safeOnly = guard.checkCompliance({ sceneId: 'ecommerce', inputs: safeInputs, mode: 'strict' });
  assert.equal(safeOnly.status, 'warn'); assert.equal(safeOnly.allowed, true); assert.equal(safeOnly.totalHits, 4); assert.equal(safeOnly.autoFixableCount, 4); assert.equal(safeOnly.manualFixRequiredCount, 0);
  const sfix = guard.applyComplianceFixes({ sceneId: 'ecommerce', inputs: safeInputs });
  assert.equal(sfix.fixedInputs.lines[0], '常规款可选，选购开启，按需选择'); assert.equal(sfix.manualHits.length, 0);
  assert.equal(guard.checkCompliance({ sceneId: 'ecommerce', inputs: sfix.fixedInputs, mode: 'strict' }).totalHits, 0);
});

test('合规引擎：6 场景默认输入零误报、strict/warn/off、分层类别命中与重叠去重', () => {
  // 6 大场景默认样板输入在 strict 模式下必须全部通过（尤其知识/培训的「第一，」「第一步」不误报）
  for (const scene of ONBOARDING_SCENES) {
    const r = guard.checkCompliance({ sceneId: scene.id, inputs: defaultSceneInputs(scene.id), mode: 'strict' });
    assert.equal(r.schema, 'zaowu-compliance-report-v1');
    assert.equal(r.status, 'pass', `${scene.id} 默认输入不应命中：${JSON.stringify(r.hits)}`);
    assert.equal(r.allowed, true); assert.equal(r.totalHits, 0); assert.equal(r.passed, true);
    assert.equal(r.blockCount, 0); assert.equal(r.warnCount, 0);
    assert.equal(r.ruleVersion, guard.RULE_VERSION);
    assert.ok(Number.isFinite(Date.parse(r.checkedAt)));
    assert.equal(r.fieldsChecked.length, r.fieldCount);
    assert.ok(r.disclaimer.includes('未命中不代表合规'));
    assert.equal(r.screeningOnly, true); assert.equal(r.legalAdvice, false);
    assert.ok(r.summaryText.includes('未命中不代表合规') && !r.summaryText.includes('合规预检通过'));
  }
  const inputs = { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: ['每个清晨都值得温柔以待。', BAD_LINE2, '青禾晨露修护精华，350 毫升日常装。', '低温萃取保留植物活性。', '早晚两泵，轻拍吸收。', '现在下单，享首发礼盒装。'] };
  const strict = guard.checkCompliance({ sceneId: 'ecommerce', inputs, mode: 'strict' });
  assert.equal(strict.status, 'blocked'); assert.equal(strict.allowed, false); assert.equal(strict.passed, false);
  assert.equal(strict.totalHits, 3); assert.equal(strict.blockCount, 3); assert.equal(strict.warnCount, 0);
  assert.equal(strict.autoFixableCount, 0); assert.equal(strict.manualFixRequiredCount, 3);
  const words = strict.hits.map((h) => h.word);
  assert.deepEqual(words, ['全网最低', '根治', '100%有效']);
  const h0 = strict.hits[0];
  assert.equal(h0.shotNo, 2); assert.equal(h0.field, 'line2'); assert.equal(h0.fieldLabel, '第 2 镜台词');
  assert.equal(h0.category, 'ad-law'); assert.equal(h0.categoryLabel, '广告法极限词'); assert.equal(h0.level, 'block');
  assert.equal(h0.action, 'manual'); assert.equal(h0.autoFix, false); assert.equal(h0.suggestion, ''); assert.ok(h0.handFixHint.length > 10);
  assert.ok(h0.snippet.includes('全网最低'));
  assert.equal(strict.hits[1].category, 'medical'); assert.equal(strict.hits[1].level, 'block'); assert.equal(strict.hits[1].action, 'manual');
  assert.ok(strict.summaryText.includes('阻断') && strict.summaryText.includes('第 2 镜台词') && strict.summaryText.includes('未命中不代表合规'));
  // warn 模式放行但逐条记录（含 block 级命中）
  const warn = guard.checkCompliance({ sceneId: 'ecommerce', inputs, mode: 'warn' });
  assert.equal(warn.status, 'warn'); assert.equal(warn.allowed, true); assert.equal(warn.totalHits, 3); assert.equal(warn.blockCount, 3);
  // off 模式跳过
  const off = guard.checkCompliance({ sceneId: 'ecommerce', inputs, mode: 'off' });
  assert.equal(off.status, 'skipped'); assert.equal(off.allowed, true); assert.equal(off.totalHits, 0); assert.ok(off.summaryText.includes('跳过') && off.summaryText.includes('未命中不代表合规'));
  // 金融 + 医疗 + 广告 warn 级别都覆盖
  const mixed = guard.checkCompliance({
    sceneId: 'ecommerce',
    inputs: { brand: '稳赚不赔', title: '爆款热销品', spec: '30ml', lines: ['国家级品质', '保本高收益，抗癌消炎', 'x', 'y', 'z', 'w'] },
    mode: 'strict',
  });
  assert.equal(mixed.status, 'blocked');
  const map = Object.fromEntries(mixed.hits.map((h) => [h.word, h]));
  assert.equal(map['稳赚不赔'].category, 'finance'); assert.equal(map['稳赚不赔'].level, 'block');
  assert.equal(map['高收益'].level, 'warn'); assert.equal(map['高收益'].category, 'finance');
  assert.equal(map['保本'].level, 'block');
  assert.equal(map['国家级'].level, 'block'); assert.equal(map['爆款'].level, 'warn'); assert.equal(map['爆款'].action, 'auto'); assert.equal(map['热销'].level, 'warn'); assert.equal(map['热销'].action, 'manual');
  assert.equal(map['抗癌'].category, 'medical'); assert.equal(map['抗癌'].level, 'block'); assert.equal(map['消炎'].level, 'warn');
  assert.equal(mixed.autoFixableCount, 1); assert.equal(mixed.manualFixRequiredCount, mixed.totalHits - 1);
  // 最长匹配优先：『全网第一』只命中自身，不重复命中『第一』；『保本保息』不重复命中『保本』
  const overlap = guard.checkCompliance({ sceneId: 'drama', inputs: { brand: '晨雾车站', title: '第七次重逢', lines: ['全网第一的人气', '保本保息零风险', 'x', 'y', 'z', 'w'] }, mode: 'strict' });
  assert.deepEqual(overlap.hits.map((h) => h.word), ['全网第一', '保本保息', '零风险']);
  // 替换词安全项自身再次检测不命中
  for (const r of guard.BUILTIN_RULES.filter((x) => x.autoFix === true)) {
    const rr = guard.checkCompliance({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', lines: [r.suggestion, 'x', 'y', 'z', 'w', 'v'] }, mode: 'strict' });
    assert.equal(rr.totalHits, 0, `安全项替换词不得再次命中：${r.word}>${r.suggestion}`);
  }
});

test('合规引擎：自定义词表 JSON 增删词条与按场景开关、非法词表与非法模式报错', () => {
  const dict = {
    version: 'legal-2026q4',
    add: [
      { word: '秒杀', category: 'promo', categoryLabel: '促销词', level: 'warn', suggestion: '限时优惠', scenes: ['ecommerce'] },
      { word: '顶配神机', category: 'custom', level: 'block', suggestion: '高配机型' },
    ],
    remove: ['国家级', { word: '绝对安全', sceneId: 'ecommerce' }],
    disabledCategories: ['finance'],
    scenes: {
      ecommerce: { disabledWords: ['爆款'] },
      drama: { disabledCategories: ['ad-law'], extraRules: [{ word: '逆天', category: 'custom', level: 'block', suggestion: '出色' }], enabled: true },
      training: { enabled: false },
    },
  };
  const ecom = guard.checkCompliance({
    sceneId: 'ecommerce',
    inputs: { brand: '青禾', title: '顶配神机', spec: '30ml', lines: ['国家级品质 绝对安全 爆款', '秒杀开始，保本高收益', 'x', 'y', 'z', 'w'] },
    mode: 'strict', dict,
  });
  assert.equal(ecom.ruleVersion, `${guard.RULE_VERSION}+legal-2026q4`);
  assert.equal(ecom.dict.source, 'builtin+custom'); assert.equal(ecom.dict.customVersion, 'legal-2026q4');
  assert.equal(ecom.dict.added, 3); assert.equal(ecom.dict.removed, 3, '1 个全局移除 + 2 个按场景禁用词');
  const words = ecom.hits.map((h) => h.word);
  assert.ok(words.includes('顶配神机'), '自定义新增 block 词条必须命中'); assert.equal(ecom.hits.find((h) => h.word === '顶配神机').categoryLabel, '自定义词条');
  assert.ok(words.includes('秒杀'), '按场景生效的 add 词条必须命中');
  assert.equal(ecom.hits.find((h) => h.word === '秒杀').categoryLabel, '促销词');
  assert.equal(ecom.hits.find((h) => h.word === '秒杀').level, 'warn');
  // 自定义词条安全默认：未显式 autoFix 的 add 词条即使写了 suggestion 也按“需按证据手改”处理，suggestion 被丢弃
  const sk = ecom.hits.find((h) => h.word === '秒杀');
  assert.equal(sk.action, 'manual'); assert.equal(sk.autoFix, false); assert.equal(sk.suggestion, ''); assert.ok(sk.handFixHint.length > 10);
  const tp = ecom.hits.find((h) => h.word === '顶配神机');
  assert.equal(tp.action, 'manual'); assert.equal(tp.suggestion, '');
  assert.ok(!JSON.stringify(ecom).includes('高配机型') && !JSON.stringify(ecom).includes('限时优惠'), '未声明 autoFix 的 suggestion 不得出现在报告中');
  assert.ok(!words.includes('国家级'), 'remove 移除的词条不得命中');
  assert.ok(!words.includes('绝对安全'), '按场景 remove 的词条不得命中');
  assert.ok(!words.includes('爆款'), '按场景 disabledWords 不得命中');
  assert.ok(!words.includes('保本') && !words.includes('高收益'), '全局 disabledCategories 应关闭金融类别');
  // 短剧场景：关闭 ad-law 类别 + 专属 extraRules；且 ecommerce 才生效的「秒杀」不进入短剧
  const drama = guard.checkCompliance({ sceneId: 'drama', inputs: { brand: '晨雾车站', title: '第七次重逢', lines: ['这产品逆天，国家级品质', '秒杀开始', 'x', 'y', 'z', 'w'] }, mode: 'strict', dict });
  assert.equal(drama.status, 'blocked');
  assert.deepEqual(drama.hits.map((h) => h.word), ['逆天']);
  assert.equal(drama.hits[0].category, 'custom'); assert.equal(drama.hits[0].level, 'block');
  assert.equal(drama.hits[0].action, 'manual'); assert.equal(drama.hits[0].suggestion, ''); assert.ok(!JSON.stringify(drama).includes('出色'));
  // 场景整体关闭：skipped
  const training = guard.checkCompliance({ sceneId: 'training', inputs: { brand: '澄明设备', title: '国家级课程', lines: ['根治', 'x', 'y', 'z', 'w', 'v'] }, mode: 'strict', dict });
  assert.equal(training.status, 'skipped'); assert.equal(training.allowed, true); assert.equal(training.skippedReason, 'scene_disabled');
  // 同名词自定义覆盖内置规则（未声明 autoFix → 仍为需按证据手改，不提供替换词）
  const override = guard.checkCompliance({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: 'x', lines: ['这是国家级品质', 'x', 'y', 'z', 'w', 'v'] }, mode: 'strict', dict: { add: [{ word: '国家级', category: 'ad-law', level: 'warn', suggestion: '高规格' }] } });
  assert.equal(override.hits.length, 1); assert.equal(override.hits[0].level, 'warn'); assert.equal(override.hits[0].action, 'manual'); assert.equal(override.hits[0].suggestion, '');
  assert.ok(!JSON.stringify(override).includes('高规格'));
  // 自定义词条仅显式 autoFix:true + suggestion 才进入安全快捷替换；其余自定义词条保留原样
  const autoDict = { version: 'auto-explicit-v1', add: [
    { word: '神价', category: 'promo', level: 'warn', autoFix: true, suggestion: '日常价' },
    { word: '史低神券', category: 'promo', level: 'block', suggestion: '优惠券' },
  ] };
  const autoInputs = { brand: '青禾', title: '晨露修护精华', lines: ['神价来袭，史低神券', 'x', 'y', 'z', 'w', 'v'] };
  const ax = guard.checkCompliance({ sceneId: 'ecommerce', inputs: autoInputs, mode: 'warn', dict: autoDict });
  assert.equal(ax.status, 'warn'); assert.equal(ax.autoFixableCount, 1); assert.equal(ax.manualFixRequiredCount, 1);
  const axMap = Object.fromEntries(ax.hits.map((h) => [h.word, h]));
  assert.equal(axMap['神价'].autoFix, true); assert.equal(axMap['神价'].action, 'auto'); assert.equal(axMap['神价'].suggestion, '日常价');
  assert.equal(axMap['史低神券'].autoFix, false); assert.equal(axMap['史低神券'].action, 'manual'); assert.equal(axMap['史低神券'].suggestion, ''); assert.equal(axMap['史低神券'].handFixHint, guard.CATEGORY_HAND_HINTS.custom);
  const axFix = guard.applyComplianceFixes({ sceneId: 'ecommerce', inputs: autoInputs, dict: autoDict });
  assert.equal(axFix.fixedInputs.lines[0], '日常价来袭，史低神券'); assert.equal(axFix.manualHits.length, 1); assert.equal(axFix.manualHits[0].word, '史低神券');
  assert.equal(axFix.fixedFields.length, 1); assert.equal(axFix.fixedFields[0].after, '日常价来袭，史低神券');
  // 非法模式 / 非法词表
  assert.throws(() => guard.checkCompliance({ sceneId: 'ecommerce', inputs: {}, mode: 'yolo' }), (e) => e.code === 'BAD_COMPLIANCE_MODE');
  assert.throws(() => guard.normalizeCustomDict('{bad json'), (e) => e.code === 'COMPLIANCE_DICT_INVALID');
  assert.throws(() => guard.normalizeCustomDict({ add: [{ word: '' }] }), (e) => e.code === 'COMPLIANCE_DICT_INVALID');
  assert.throws(() => guard.normalizeCustomDict({ add: [{ word: '测试', level: 'fatal' }] }), (e) => e.code === 'COMPLIANCE_DICT_INVALID');
  assert.throws(() => guard.normalizeCustomDict({ remove: 123 }), (e) => e.code === 'COMPLIANCE_DICT_INVALID');
  assert.throws(() => guard.normalizeCustomDict({ scenes: [] }), (e) => e.code === 'COMPLIANCE_DICT_INVALID');
  // loadComplianceDict 读取文件
  const tmp = tmpRoot();
  try {
    const badJson = path.join(tmp, 'bad.json'); fs.writeFileSync(badJson, '{oops', 'utf8');
    assert.throws(() => guard.loadComplianceDict(badJson), (e) => e.code === 'COMPLIANCE_DICT_INVALID');
    const okFile = path.join(tmp, 'dict.json'); fs.writeFileSync(okFile, JSON.stringify(dict), 'utf8');
    const loaded = guard.loadComplianceDict(okFile);
    assert.equal(loaded.version, 'legal-2026q4'); assert.equal(loaded.add.length, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('验收包：compliance-report.json 入 ZIP 且计入 checksums，acceptance-report.html 增加合规预检摘要区', async () => {
  const tmp = tmpRoot();
  try {
    const video = path.join(tmp, 'video.mp4'); fs.writeFileSync(video, Buffer.from('fake-video-bytes'));
    const sop = { meta: { id: 'compliance-test', name: '合规预检交付测试' }, nodes: [] };
    const passReport = guard.checkCompliance({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', lines: [] }, mode: 'strict', checkedAt: '2026-12-17T00:00:00.000Z' });
    const warnReport = guard.checkCompliance({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '30ml', lines: ['国家级品质，爆款热销', 'x', 'y', 'z', 'w', 'v'] }, mode: 'warn', checkedAt: '2026-12-17T00:00:00.000Z' });
    async function deliver(report, name) {
      const outDir = path.join(tmp, name);
      const res = await exportDeliveryPackage({ projectTitle: '合规交付测试', sop, sopVersion: 1, manifest: { sha256: 'x', modelSlots: [], estimatedCost: null }, reviewLog: [{ decision: 'approve', reviewer: '测试', nodeId: 'n7', createdAt: '2026-12-17T00:00:00.000Z' }], artifacts: [{ path: video, name: 'video-1080p.mp4' }], costRows: [], outDir, complianceReport: report });
      assert.equal(res.ok, true, res.error);
      const extract = path.join(outDir, 'unpacked');
      const zip = await JSZip.loadAsync(fs.readFileSync(res.zipPath));
      const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
      for (const n of names) { const dest = path.join(extract, n); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, await zip.file(n).async('nodebuffer')); }
      const checksumLines = fs.readFileSync(path.join(extract, 'checksums.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
      const verify = verifyChecksums(extract);
      assert.equal(verify.ok, true, verify.errors.join('; '));
      assert.equal(verify.checked.length, names.length - 1, 'checksums.txt 必须覆盖除自身外全部文件');
      assert.equal(checksumLines.length, names.length - 1);
      assert.ok(checksumLines.some((l) => l.endsWith('  compliance-report.json')), 'checksums.txt 必须包含 compliance-report.json');
      assert.ok(names.includes('compliance-report.json'));
      const parsed = JSON.parse(fs.readFileSync(path.join(extract, 'compliance-report.json'), 'utf8'));
      assert.deepEqual(parsed, report);
      const html = fs.readFileSync(path.join(extract, 'acceptance-report.html'), 'utf8');
      assert.ok(html.includes('合规预检摘要'));
      const enHtml = buildAcceptanceReport({ locale: 'en-US', sop, checksums: [], complianceReport: report }).html;
      assert.ok(enHtml.includes('Compliance Pre-check Summary'));
      assert.ok(enHtml.includes('does not mean compliance') && enHtml.includes('not legal advice'));
      assert.ok(!/<script/i.test(html) && !/https?:\/\//i.test(html), '验收报告仍必须无脚本无外链');
      return { res, html, names, zipSha256: res.zipSha256 };
    }
    const p = await deliver(passReport, 'pass-pack');
    assert.ok(p.html.includes('词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）'));
    assert.ok(p.html.includes('data-compliance-disclaimer') && p.html.includes('未命中不代表合规') && p.html.includes('不构成法律意见'));
    assert.ok(p.html.includes(guard.RULE_VERSION));
    assert.ok(!p.html.includes('合规预检通过：未命中违禁词'), '不得再宣称“合规预检通过”');
    assert.equal(p.res.complianceReport.status, 'pass'); assert.equal(p.res.complianceReport.fileName, 'compliance-report.json');
    assert.equal(p.res.acceptanceReport.complianceStatus, 'pass');
    const w = await deliver(warnReport, 'warn-pack');
    assert.ok(w.html.includes('词库筛查提示') && w.html.includes('全国') === false);
    for (const kw of ['国家级', '爆款', '热销', '广告法极限词', '需按证据手改', '安全项 · 可快捷替换', '常规款', '未命中不代表合规', '复核签字', '声明']) assert.ok(w.html.includes(kw), '验收报告 warn 命中表缺少：' + kw);
    for (const bad of ['国标级品质', '人气款', '好评较多', '用户反馈良好', '高性价比优选', '合规预检通过']) assert.ok(!w.html.includes(bad), '验收报告不得出现换一种背书或“合规预检通过”的措辞：' + bad);
    // 未传 complianceReport 的旧流程保持兼容：不写 compliance-report.json，正常校验；仍声明仅为词库筛查
    const legacyOut = path.join(tmp, 'legacy-pack');
    const legacy = await exportDeliveryPackage({ projectTitle: '旧流程', sop, sopVersion: 1, manifest: { sha256: 'x', modelSlots: [], estimatedCost: null }, reviewLog: [], artifacts: [{ path: video, name: 'video.mp4' }], costRows: [], outDir: legacyOut });
    assert.equal(legacy.ok, true); assert.equal(legacy.files.includes('compliance-report.json'), false);
    assert.ok(legacy.reportHtml.includes('未随附合规词库筛查报告')); assert.ok(legacy.reportHtml.includes('未命中不代表合规'));
    // 纯函数 buildAcceptanceReport 直传 complianceReport 也可用
    const direct = buildAcceptanceReport({ sop, checksums: [], complianceReport: warnReport });
    assert.ok(direct.html.includes('合规预检摘要') && direct.html.includes('国家级'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('sandbox-service：strict 阻断不写 state、warn 通过并导出合规报告、redo/apply 阻断、undoShotAsset 恢复上一版、listShotAssets 扫描 A/B 账本', async () => {
  const { createSandboxService } = require('../electron/services/sandbox-service.cjs');
  const tmp = tmpRoot();
  const oldAbDir = process.env.ZAOWU_AB_DIR;
  try {
    const ttsCalls = []; const renderCalls = []; const composeCalls = [];
    const ttsEngine = { synthesizeShotAudio: async ({ shot, index, outDir }) => { ttsCalls.push(index); fs.mkdirSync(outDir, { recursive: true }); const p = path.join(outDir, `audio-0${index + 1}.wav`); fs.writeFileSync(p, Buffer.from('RIFF-fake-' + index + shot.narration)); return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-local-voice', voiceId: 'fake' }; } };
    const frameRenderer = { renderSceneFrames: async ({ sceneId, inputs, outDir, onlyShotNos, shotAssets, fileSuffix }) => {
      renderCalls.push({ sceneId, onlyShotNos: onlyShotNos || null, fileSuffix: fileSuffix || '', shotAssets: shotAssets || null });
      fs.mkdirSync(outDir, { recursive: true });
      const list = onlyShotNos && onlyShotNos.length ? onlyShotNos : [1, 2, 3, 4, 5, 6];
      const frames = list.map((n) => {
        const asset = shotAssets && (shotAssets[n] || shotAssets[String(n)]);
        const p = path.join(outDir, `scene-${sceneId}-shot-0${n}${fileSuffix || ''}.png`);
        const buf = Buffer.from(`PNG-${sceneId}-${n}-${asset ? asset.sha256 : 'base'}-${(inputs.lines || [])[n - 1] || ''}`);
        fs.writeFileSync(p, buf);
        return { shotNo: n, path: p, bytes: buf.length, sha256: sha256(buf), width: 1920, height: 1080, htmlSha256: 'h', maxFgBottom: 700, footer: { top: 1010, bottom: 1034 }, foreground: { ok: true, lumaStd: 42, colorBuckets: 300 }, foregroundAttempts: 1, asset: asset ? { version: asset.version, sha256: asset.sha256 } : null };
      });
      return { ok: true, sceneId, frames, elapsedMs: 1 };
    } };
    // 合成结果只由 6 张帧决定：撤销回到基线帧后成片字节应与基线完全一致
    const ffmpegComposer = { composeFilm: async (payload) => { composeCalls.push(payload); fs.mkdirSync(payload.outDir, { recursive: true }); const mp4Path = path.join(payload.outDir, 'video-1080p.mp4'); fs.writeFileSync(mp4Path, Buffer.from('MP4|' + payload.visualFrames.map((f) => f.path).join('|'))); return { ok: true, mp4Path, vttPath: path.join(payload.outDir, 'v.vtt'), srtPath: path.join(payload.outDir, 's.srt'), callSheetPath: path.join(payload.outDir, 'c.html'), totalDurationSec: 16.8, width: 1920, height: 1080, audioMode: 'narration', fastLane: true, subtitleMode: 'per_shot_burn', motionMode: 'kenburns_push_1.04_bottom_anchor' }; } };
    const svc = createSandboxService({ getFfmpegInfo: () => ({ ok: true, ffmpegPath: path.join(tmp, 'ffmpeg.exe'), ffprobePath: path.join(tmp, 'ffprobe.exe') }), templatesDir: path.join(ROOT, 'workflows'), framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'), sceneFramesDir: path.join(ROOT, 'electron', 'assets', 'scenes'), ttsEngine, ffmpegComposer, frameRenderer, getOutputBaseDir: () => path.join(tmp, 'outputs') });

    // 1) strict 命中 block 词：在任何 state / 帧 / 配音 / 合成写入之前阻断
    const blocked = await svc.quickCompose({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: ['每个清晨都值得温柔以待。', BAD_LINE2] }, complianceMode: 'strict' });
    assert.equal(blocked.ok, false); assert.equal(blocked.code, 'COMPLIANCE_BLOCKED');
    assert.equal(blocked.compliance.status, 'blocked'); assert.equal(blocked.compliance.hits.length, 3);
    assert.deepEqual(blocked.suggestions.map((s) => s.field), ['line2']);
    assert.equal(ttsCalls.length, 0); assert.equal(renderCalls.length, 0); assert.equal(composeCalls.length, 0);
    assert.equal(fs.existsSync(path.join(tmp, 'outputs')), false, 'strict 阻断不得写出任何 state/帧/成片文件');
    // 非法模式 / 坏词表：报错不写盘
    const badMode = await svc.quickCompose({ sceneId: 'ecommerce', inputs: {}, complianceMode: 'yolo' });
    assert.equal(badMode.ok, false); assert.equal(badMode.code, 'BAD_COMPLIANCE_MODE');
    const badDict = await svc.quickCompose({ sceneId: 'ecommerce', inputs: {}, complianceMode: 'strict', complianceDictPath: path.join(tmp, 'missing.json') });
    assert.equal(badDict.ok, false); assert.equal(badDict.code, 'COMPLIANCE_DICT_INVALID');

    // 2) warn 模式：放行并写入 state.compliance，导出包含 compliance-report.json 且 checksums 全过
    const warned = await svc.quickCompose({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: ['每个清晨都值得温柔以待。', BAD_LINE2] }, complianceMode: 'warn' });
    assert.equal(warned.ok, true, warned.error);
    const warnRunId = warned.state.runId;
    assert.equal(warned.state.compliance.status, 'warn'); assert.equal(warned.state.compliance.totalHits, 3); assert.equal(warned.state.compliance.mode, 'warn');
    const warnExported = await svc.exportPack({ runId: warnRunId });
    assert.equal(warnExported.ok, true, warnExported.error);
    const unpacked = warnExported.state.delivery.unpackDir;
    assert.ok(fs.existsSync(path.join(unpacked, 'compliance-report.json')));
    assert.ok(fs.existsSync(path.join(unpacked, 'acceptance-report.html')));
    const unpackedReport = JSON.parse(fs.readFileSync(path.join(unpacked, 'compliance-report.json'), 'utf8'));
    assert.equal(unpackedReport.status, 'warn'); assert.equal(unpackedReport.totalHits, 3);
    assert.ok(fs.readFileSync(path.join(unpacked, 'acceptance-report.html'), 'utf8').includes('词库筛查提示'));
    assert.ok(fs.readFileSync(path.join(unpacked, 'acceptance-report.html'), 'utf8').includes('未命中不代表合规'));
    assert.equal(warnExported.state.delivery.checksum.ok, true, JSON.stringify(warnExported.state.delivery.checksum));
    const unpackedFiles = (() => { const walk = (dir, rel = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name) : [rel ? `${rel}/${e.name}` : e.name])); return walk(unpacked); })();
    assert.equal(unpackedFiles.length, 15, '标准验收包应为 15 个文件（含 compliance-report.json）');
    assert.equal(warnExported.state.delivery.checksum.checked, 14, 'checksums.txt 应校验 14 项（含 compliance-report.json）');
    // 该 run 的素材回灌在 strict 下被阻断（当前台词含违规词）
    const assetBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(96, 9)]);
    const assetSha = sha256(assetBuf); const assetFile = path.join(tmp, 'asset.png'); fs.writeFileSync(assetFile, assetBuf);
    const histBefore = (svc.get({ runId: warnRunId }).state.shotAssetHistory || []).length;
    const applyBlocked = await svc.applyShotAsset({ runId: warnRunId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'v2', reason: '严格合规阻断测试', complianceMode: 'strict' });
    assert.equal(applyBlocked.ok, false); assert.equal(applyBlocked.code, 'COMPLIANCE_BLOCKED');
    assert.equal((svc.get({ runId: warnRunId }).state.shotAssetHistory || []).length, histBefore);
    // redoShot strict 命中违规词：不写 state、不调 TTS、不重合成
    const beforeTts = ttsCalls.length; const beforeCompose = composeCalls.length; const beforeReview = svc.get({ runId: warnRunId }).state.reviewLog.length;
    const redoBlocked = await svc.redoShot({ runId: warnRunId, shotNo: 3, line: '国家级品质，根治干燥', reason: '违规重做测试', complianceMode: 'strict' });
    assert.equal(redoBlocked.ok, false); assert.equal(redoBlocked.code, 'COMPLIANCE_BLOCKED');
    assert.equal(ttsCalls.length, beforeTts); assert.equal(composeCalls.length, beforeCompose); assert.equal(svc.get({ runId: warnRunId }).state.reviewLog.length, beforeReview);

    // 3) 合规台词 strict 通过；本地图片回灌 → 撤销恢复上一版（原始帧 + 成片字节恢复）
    const good = await svc.quickCompose({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: [] }, complianceMode: 'strict' });
    assert.equal(good.ok, true, good.error);
    const runId = good.state.runId;
    assert.equal(good.state.compliance.status, 'pass'); assert.equal(good.state.compliance.totalHits, 0);
    const baseState = svc.get({ runId }).state;
    const baseFrames = baseState.frames.dynamicFrames.map((f) => ({ path: f.path, sha256: f.sha256 }));
    const baseVideoBuf = fs.readFileSync(baseState.compose.mp4Path); const baseVideoSha = sha256(baseVideoBuf);
    const baseTts = ttsCalls.length;
    const applied = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'local-1', label: '本地素材 · asset.png', reason: '第 2 镜换用本地图片', action: 'ab-apply', complianceMode: 'strict' });
    assert.equal(applied.ok, true, applied.error);
    assert.equal(applied.apply.version, 'local-1'); assert.equal(applied.apply.ttsCallsDelta, 0); assert.equal(ttsCalls.length, baseTts, '素材回灌不得调用 TTS');
    const afterApply = svc.get({ runId }).state;
    assert.equal(afterApply.frames.dynamicFrames[1].assetVersion, 'local-1');
    assert.notEqual(afterApply.frames.dynamicFrames[1].sha256, baseFrames[1].sha256);
    for (let i = 0; i < 6; i += 1) { if (i !== 1) assert.equal(afterApply.frames.dynamicFrames[i].sha256, baseFrames[i].sha256); }
    assert.notEqual(sha256(fs.readFileSync(afterApply.compose.mp4Path)), baseVideoSha);
    const v2Buf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(80, 3)]);
    const v2File = path.join(tmp, 'asset2.png'); fs.writeFileSync(v2File, v2Buf);
    const applied2 = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: v2File, assetSha256: sha256(v2Buf), version: 'local-2', reason: '第 2 镜再换一张', action: 'ab-apply', complianceMode: 'strict' });
    assert.equal(applied2.ok, true, applied2.error);
    // 撤销最近一次（local-2）→ 恢复到 local-1 帧
    const undo1 = await svc.undoShotAsset({ runId, shotNo: 2, reason: 'local-2 不合适，恢复上一版', complianceMode: 'strict' });
    assert.equal(undo1.ok, true, undo1.error);
    assert.equal(undo1.undo.restoredVersion, 'local-1'); assert.equal(undo1.undo.undoneVersion, 'local-2');
    assert.equal(svc.get({ runId }).state.frames.dynamicFrames[1].assetVersion, 'local-1');
    assert.equal(svc.get({ runId }).state.frames.dynamicFrames[1].sha256, afterApply.frames.dynamicFrames[1].sha256);
    const undoReject = svc.get({ runId }).state.reviewLog.filter((r) => r.decision === 'reject').slice(-1)[0];
    assert.equal(undoReject.targetNodeId, 'shot_2'); assert.ok(undoReject.note.includes('驳回理由：local-2 不合适，恢复上一版')); assert.equal(undoReject.composeAction, 'undo-asset');
    // 再撤销（local-1）→ 恢复为原始版式帧，成片字节与基线完全一致
    const undo2 = await svc.undoShotAsset({ runId, shotNo: 2, reason: '恢复原始版式帧', complianceMode: 'strict' });
    assert.equal(undo2.ok, true, undo2.error);
    assert.equal(undo2.undo.restoredVersion, 'base'); assert.equal(undo2.undo.undoneVersion, 'local-1');
    const restored = svc.get({ runId }).state;
    assert.equal(restored.frames.dynamicFrames[1].path, baseFrames[1].path); assert.equal(restored.frames.dynamicFrames[1].sha256, baseFrames[1].sha256);
    assert.equal(restored.frames.dynamicFrames[1].assetVersion || '', '');
    assert.equal(sha256(fs.readFileSync(restored.compose.mp4Path)), baseVideoSha, '撤销全部回灌后成片应与基线字节一致');
    const undo3 = await svc.undoShotAsset({ runId, shotNo: 2, reason: '没有更多可撤销' });
    assert.equal(undo3.ok, false); assert.equal(undo3.code, 'NOTHING_TO_UNDO');
    // 撤销必填理由
    const applied3 = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'local-3', reason: '再回灌一次', complianceMode: 'strict' });
    assert.equal(applied3.ok, true, applied3.error);
    const noReasonUndo = await svc.undoShotAsset({ runId, shotNo: 2, reason: '  ' });
    assert.equal(noReasonUndo.ok, false); assert.equal(noReasonUndo.code, 'REASON_REQUIRED');

    // 4) listShotAssets：扫描 ZAOWU_AB_DIR 的 A/B 账本 + 本 run 回灌历史
    const abRoot = path.join(tmp, 'ab-project');
    fs.mkdirSync(path.join(abRoot, 'ab'), { recursive: true });
    const abPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(64, 5)]);
    const abFile1 = path.join(abRoot, 'ab', 'shot-02-v1.png'); fs.writeFileSync(abFile1, abPng);
    const abFile2 = path.join(abRoot, 'ab', 'shot-02-v2.png'); fs.writeFileSync(abFile2, Buffer.concat([abPng, Buffer.from([1])]));
    fs.writeFileSync(path.join(abRoot, 'ab-ledger.json'), JSON.stringify({ schema: 'zaowu-ab-ledger-v1', shots: { '2': { shotNo: 2, selected: 'v2', undoStack: [], versions: [
      { version: 'v1', file: abFile1, sha256: sha256(abPng) },
      { version: 'v2', file: abFile2, sha256: sha256(Buffer.concat([abPng, Buffer.from([1])])) },
      { version: 'v3', file: path.join(abRoot, 'ab', 'shot-02-v3.png'), sha256: '0'.repeat(64) },
    ] } } }), 'utf8');
    process.env.ZAOWU_AB_DIR = abRoot;
    const listed = await svc.listShotAssets({ runId, shotNo: 2 });
    assert.equal(listed.ok, true);
    const abOnes = listed.assets.filter((a) => a.source === 'ab-ledger');
    assert.deepEqual(abOnes.map((a) => a.version).sort(), ['v1', 'v2'], '只列出磁盘存在且 SHA 与账本一致的 A/B 版本');
    assert.equal(abOnes.find((a) => a.version === 'v2').selected, true);
    const histOnes = listed.assets.filter((a) => a.source === 'history');
    assert.ok(histOnes.some((a) => a.version === 'local-3'), '历史回灌素材也应可用');
    const listedShot3 = await svc.listShotAssets({ runId, shotNo: 3 });
    assert.equal(listedShot3.assets.filter((a) => a.source === 'ab-ledger').length, 0);
    // 只读合规检查方法
    const chk = await svc.checkCompliance({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', lines: ['国家级品质', 'x', 'y', 'z', 'w', 'v'] }, mode: 'strict' });
    assert.equal(chk.ok, true); assert.equal(chk.compliance.status, 'blocked'); assert.equal(chk.compliance.hits[0].word, '国家级');
  } finally {
    if (oldAbDir === undefined) delete process.env.ZAOWU_AB_DIR; else process.env.ZAOWU_AB_DIR = oldAbDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI：compliance-check 只读、compose/redo/ab strict 阻断不改文件、改合规词通过、batch strict 隔离违规行、自定义词表', () => {
  const tmp = tmpRoot();
  try {
    const badRow = badEcomRow();
    const goodRow = goodEcomRow();
    // compliance-check 只读预检 + --report-out
    const rowFile = path.join(tmp, 'bad-row.json'); fs.writeFileSync(rowFile, JSON.stringify(badRow), 'utf8');
    const before = fs.readdirSync(tmp).sort();
    const chk = runCli(['compliance-check', '--row', '@' + rowFile, '--compliance-mode', 'strict', '--json']);
    assert.equal(chk.status, 0, chk.stderr); assert.equal(chk.json.ok, true); assert.equal(chk.json.blocked, true);
    assert.equal(chk.json.compliance.status, 'blocked'); assert.equal(chk.json.compliance.hits.length, 3);
    assert.equal(chk.json.compliance.manualFixRequiredCount, 3); assert.equal(chk.json.compliance.autoFixableCount, 0);
    assert.ok(chk.json.compliance.hits.every((h) => h.action === 'manual' && h.autoFix === false && h.suggestion === '' && h.handFixHint.length > 10));
    assert.ok(chk.json.compliance.disclaimer.includes('未命中不代表合规'));
    assert.deepEqual(chk.json.suggestions.map((s) => s.field), ['line2']);
    assert.equal(chk.json.suggestions[0].changed, false); assert.equal(chk.json.suggestions[0].after, chk.json.suggestions[0].before); assert.equal(chk.json.suggestions[0].autoChanges.length, 0); assert.equal(chk.json.suggestions[0].manualChanges.length, 3);
    for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善']) assert.ok(!chk.stdout.includes(bad), 'CLI 合规输出不得出现换一种背书的替换词：' + bad);
    assert.deepEqual(fs.readdirSync(tmp).sort(), before, 'compliance-check 不得写任何文件');
    const repPath = path.join(tmp, 'rep.json');
    const chk2 = runCli(['compliance-check', '--row-json', JSON.stringify(badRow), '--compliance-mode', 'warn', '--report-out', repPath, '--json']);
    assert.equal(chk2.status, 0); assert.equal(chk2.json.compliance.mode, 'warn'); assert.equal(chk2.json.blocked, false);
    assert.equal(JSON.parse(fs.readFileSync(repPath, 'utf8')).status, 'warn');
    const chkBadMode = runCli(['compliance-check', '--row', '@' + rowFile, '--compliance-mode', 'yolo', '--json']);
    assert.equal(chkBadMode.status, 2); assert.equal(chkBadMode.json.code, 'BAD_COMPLIANCE_MODE');

    // compose strict：违规 → 阻断且不写任何文件（outDir 不创建）
    const outBad = path.join(tmp, 'out-strict');
    const blocked = runCli(['compose', '--out', outBad, '--row-json', JSON.stringify(badRow), '--compliance-mode', 'strict', '--json']);
    assert.equal(blocked.status, 2); assert.equal(blocked.json.ok, false); assert.equal(blocked.json.code, 'COMPLIANCE_BLOCKED');
    assert.equal(blocked.json.compliance.status, 'blocked'); assert.equal(blocked.json.compliance.hits[0].word, '全网最低');
    assert.ok(Array.isArray(blocked.json.suggestions) && blocked.json.suggestions.length === 1);
    assert.equal(blocked.json.suggestions[0].changed, false); assert.equal(blocked.json.suggestions[0].autoChanges.length, 0); assert.equal(blocked.json.suggestions[0].manualChanges.length, 3);
    assert.equal(blocked.json.compliance.manualFixRequiredCount, 3); assert.ok(blocked.json.compliance.disclaimer.includes('未命中不代表合规'));
    for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善']) assert.ok(!blocked.stdout.includes(bad), 'strict 阻断输出不得出现换一种背书的替换词：' + bad);
    assert.equal(fs.existsSync(outBad), false, 'strict 阻断不得创建 outDir 或写入任何污染成片/账本');
    // 改合规词 → strict 通过；导出含合规报告摘要
    const good = runCli(['compose', '--out', outBad, '--row-json', JSON.stringify(goodRow), '--compliance-mode', 'strict', '--json']);
    assert.equal(good.status, 0, good.stderr); assert.equal(good.json.ok, true);
    assert.equal(good.json.row.compliance.status, 'pass'); assert.equal(good.json.compliance.status, 'pass');
    const videoSha = good.json.row.videoSha256;
    const exp = runCli(['export', '--out', outBad, '--row', 'c-good', '--json']);
    assert.equal(exp.status, 0, exp.stderr); assert.equal(exp.json.ok, true); assert.equal(exp.json.verify.ok, true);
    assert.equal(exp.json.verify.checkedCount, exp.json.verify.totalFilesExcludingChecksums);
    assert.equal(exp.json.complianceSummary.status, 'pass');
    // 对已有合规行 strict 重做违规台词 → COMPLIANCE_BLOCKED 且 row-result / jobs 未变
    const rowPath = path.join(outBad, 'row-result.json');
    const rowBefore = fs.readFileSync(rowPath, 'utf8');
    const jobsBefore = fs.readdirSync(path.join(outBad, 'jobs')).length;
    const redoBlocked = runCli(['redo', '--out', outBad, '--row', 'c-good', '--shot', '2', '--line', BAD_LINE2, '--reason', '违规改词', '--if-sha', videoSha, '--compliance-mode', 'strict', '--json']);
    assert.equal(redoBlocked.status, 2); assert.equal(redoBlocked.json.code, 'COMPLIANCE_BLOCKED');
    assert.equal(fs.readFileSync(rowPath, 'utf8'), rowBefore, 'strict 阻断不得修改 row-result.json');
    assert.equal(fs.readdirSync(path.join(outBad, 'jobs')).length, jobsBefore, 'strict 阻断不得调用 worker');
    // warn 模式重做违规台词 → 放行并写入 warn 报告
    const redoWarn = runCli(['redo', '--out', outBad, '--row', 'c-good', '--shot', '2', '--line', BAD_LINE2, '--reason', 'warn 模式留痕', '--if-sha', videoSha, '--compliance-mode', 'warn', '--json']);
    assert.equal(redoWarn.status, 0, redoWarn.stderr); assert.equal(redoWarn.json.ok, true);
    assert.equal(redoWarn.json.compliance.status, 'warn'); assert.equal(redoWarn.json.compliance.totalHits, 3);
    const shaAfterWarn = redoWarn.json.after.videoSha256;
    const rowAfterWarn = fs.readFileSync(rowPath, 'utf8');
    // 当前行文案含违规词：ab-apply / ab-select --apply 在 strict 下阻断且不改任何文件
    const applyBlocked = runCli(['ab-apply', '--out', outBad, '--row', 'c-good', '--shot', '2', '--reason', '严格合规回灌阻断', '--if-sha', shaAfterWarn, '--compliance-mode', 'strict', '--json']);
    assert.equal(applyBlocked.status, 2); assert.equal(applyBlocked.json.code, 'COMPLIANCE_BLOCKED');
    assert.equal(fs.readFileSync(rowPath, 'utf8'), rowAfterWarn, '严格阻断不得改动主片账本');
    assert.equal(fs.existsSync(path.join(outBad, 'ab-ledger.json')), false, '严格阻断不得创建 A/B 账本');
    const selBlocked = runCli(['ab-select', '--out', outBad, '--shot', '2', '--version', 'v1', '--apply', '--row', 'c-good', '--reason', '严格合规选版阻断', '--if-sha', shaAfterWarn, '--compliance-mode', 'strict', '--json']);
    assert.equal(selBlocked.status, 2); assert.equal(selBlocked.json.code, 'COMPLIANCE_BLOCKED');
    assert.equal(fs.existsSync(path.join(outBad, 'ab-ledger.json')), false, '严格阻断必须先于 abSelect 指针修改');
    // 把 warn 重做改回合规词 + strict 重做通过，供行内 compliance-check 查询账本
    const redoGood = runCli(['redo', '--out', outBad, '--row', 'c-good', '--shot', '2', '--line', '换季干燥，换一套温和护理，早晚都安心。', '--reason', '改回合规词', '--if-sha', shaAfterWarn, '--compliance-mode', 'strict', '--json']);
    assert.equal(redoGood.status, 0, redoGood.stderr); assert.equal(redoGood.json.compliance.status, 'pass');
    const ledgerChk = runCli(['compliance-check', '--out', outBad, '--row', 'c-good', '--compliance-mode', 'strict', '--json']);
    assert.equal(ledgerChk.status, 0); assert.equal(ledgerChk.json.rowId, 'c-good'); assert.equal(ledgerChk.json.blocked, false); assert.equal(ledgerChk.json.compliance.status, 'pass');

    // CSV 批量 strict：违规行隔离为 compliance_blocked（不调 worker），其余合规行照常出片
    const csv = path.join(tmp, 'matrix.csv');
    fs.writeFileSync(csv, ['id,scene,brand,title,spec,line2,complianceMode', `b-bad,ecommerce,青禾,晨露修护精华,350 毫升,"${BAD_LINE2}",`, 'b-good,ecommerce,青禾,晨露修护精华,350 毫升,换季干燥肌肤温和护理,', 'b-badmode,ecommerce,青禾,晨露修护精华,350 毫升,x,yolo'].join('\n') + '\n', 'utf8');
    const bout = path.join(tmp, 'batch-strict');
    const batch = runCli(['batch', '--csv', csv, '--out', bout, '--compliance-mode', 'strict', '--json']);
    assert.equal(batch.status, 2, '存在违规行时整体 ok=false（exit 2），但合规行必须已成功出片');
    assert.equal(batch.json.ok, false); assert.equal(batch.json.workerCalls, 1, '只有合规行调用 worker');
    assert.equal(batch.json.summary.total, 3); assert.equal(batch.json.summary.ok, 1); assert.equal(batch.json.summary.complianceBlocked, 1); assert.equal(batch.json.summary.badRow, 1);
    const bBad = batch.json.rows.find((r) => r.rowId === 'b-bad');
    assert.equal(bBad.status, 'compliance_blocked'); assert.equal(bBad.code, 'COMPLIANCE_BLOCKED'); assert.equal(bBad.complianceStatus, 'blocked'); assert.equal(bBad.videoSha256 || '', '');
    assert.equal(batch.json.rows.find((r) => r.rowId === 'b-badmode').status, 'bad_row');
    const bGood = batch.json.rows.find((r) => r.rowId === 'b-good');
    assert.equal(bGood.status, 'ok'); assert.match(bGood.videoSha256, /^[a-f0-9]{64}$/); assert.equal(bGood.complianceStatus, 'pass');
    const ledger = JSON.parse(fs.readFileSync(path.join(bout, 'batch-ledger.json'), 'utf8'));
    assert.equal(ledger.complianceSummary.blocked, 1); assert.equal(ledger.complianceSummary.pass, 1);
    const blockedRow = ledger.rows.find((r) => r.rowId === 'b-bad');
    assert.equal(blockedRow.compliance.hits.length, 3); assert.equal(blockedRow.compliance.manualFixRequiredCount, 3); assert.equal(blockedRow.suggestions[0].changed, false); assert.equal(blockedRow.suggestions[0].manualChanges.length, 3);
    assert.ok(blockedRow.compliance.disclaimer.includes('未命中不代表合规'));
    for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善']) assert.ok(!JSON.stringify(blockedRow).includes(bad), '批量隔离行不得出现换一种背书的替换词：' + bad);
    assert.equal(fs.existsSync(path.join(bout, 'rows', 'b-bad', 'row-result.json')), false, '违规行不得产生成片记录');
    assert.ok(fs.existsSync(path.join(bout, 'rows', 'b-good', 'row-result.json')));

    // 自定义词表 JSON：新增 block 词条 + 关闭金融类别
    const dictFile = path.join(tmp, 'dict.json');
    fs.writeFileSync(dictFile, JSON.stringify({ version: 'unit-v1', add: [{ word: '顶配神机', category: 'custom', level: 'block', suggestion: '高配机型' }], disabledCategories: ['finance'] }), 'utf8');
    const dictRow = { id: 'd1', scene: 'ecommerce', line1: '顶配神机，保本高收益', line2: 'x', line3: 'y', line4: 'z', line5: 'w', line6: 'v' };
    const dchk = runCli(['compliance-check', '--row-json', JSON.stringify(dictRow), '--compliance-mode', 'strict', '--compliance-dict', dictFile, '--json']);
    assert.equal(dchk.status, 0); assert.equal(dchk.json.blocked, true); assert.equal(dchk.json.compliance.ruleVersion, `${guard.RULE_VERSION}+unit-v1`);
    assert.deepEqual(dchk.json.compliance.hits.map((h) => h.word), ['顶配神机']);
    assert.equal(dchk.json.compliance.hits[0].action, 'manual'); assert.equal(dchk.json.compliance.hits[0].suggestion, '');
    assert.ok(!dchk.stdout.includes('高配机型'), '自定义词条未声明 autoFix 时 suggestion 不得出现在输出或一键替换中');
    const outDict = path.join(tmp, 'out-dict');
    const dictBlocked = runCli(['compose', '--out', outDict, '--row-json', JSON.stringify(dictRow), '--compliance-mode', 'strict', '--compliance-dict', dictFile, '--json']);
    assert.equal(dictBlocked.status, 2); assert.equal(dictBlocked.json.code, 'COMPLIANCE_BLOCKED'); assert.equal(fs.existsSync(outDict), false);
    const badDict = path.join(tmp, 'bad-dict.json'); fs.writeFileSync(badDict, JSON.stringify({ add: [{ word: 'x', level: 'fatal' }] }), 'utf8');
    const dictErr = runCli(['compliance-check', '--row-json', JSON.stringify(dictRow), '--compliance-dict', badDict, '--json']);
    assert.equal(dictErr.status, 2); assert.equal(dictErr.json.code, 'COMPLIANCE_DICT_INVALID');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('MCP stdio：10 工具、zaowu_compliance_check 只读预检、run_job/redo_shot 的 complianceMode 严格阻断与放行', async () => {
  const tmp = tmpRoot();
  const mcp = startMcp();
  try {
    const init = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.ok(init.result && init.result.serverInfo.name === 'zaowu-mcp');
    assert.ok(init.result.instructions.includes('zaowu_compliance_check') && init.result.instructions.includes('COMPLIANCE_BLOCKED'));
    const list = await mcp.request('tools/list', {});
    const names = list.result.tools.map((t) => t.name);
    assert.ok(names.length >= 40, 'MCP 应暴露 40+ 工具，实际=' + names.length + '：' + names.join(','));
    for (const req of ['zaowu_list_scenes_sops', 'zaowu_compliance_check', 'zaowu_run_job', 'zaowu_status_fingerprints', 'zaowu_redo_shot', 'zaowu_export_pack', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo']) assert.ok(names.includes(req), '缺少工具：' + req);
    assert.ok(list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'));
    const checkTool = list.result.tools.find((t) => t.name === 'zaowu_compliance_check');
    assert.ok(checkTool.inputSchema.properties.mode && checkTool.inputSchema.properties.dictPath);
    const runTool = list.result.tools.find((t) => t.name === 'zaowu_run_job');
    assert.deepEqual(runTool.inputSchema.properties.complianceMode.enum, ['strict', 'warn', 'off']);
    const redoTool = list.result.tools.find((t) => t.name === 'zaowu_redo_shot');
    assert.ok(redoTool.inputSchema.properties.complianceMode && redoTool.inputSchema.properties.complianceDict);

    // 只读预检：无作用域被拒；row 对象 strict 命中返回 hits/suggestions；scene+inputs 合规放行
    const noScope = await mcp.call('zaowu_compliance_check', {});
    assert.equal(noScope.isError, true); assert.equal(noScope.json.code, 'SCOPE_REQUIRED');
    const badRow = badEcomRow('mcp-bad');
    const rowCheck = await mcp.call('zaowu_compliance_check', { row: badRow, mode: 'strict' });
    assert.equal(rowCheck.isError, false, rowCheck.text);
    assert.equal(rowCheck.json.ok, true); assert.equal(rowCheck.json.blocked, true); assert.equal(rowCheck.json.compliance.status, 'blocked');
    assert.equal(rowCheck.json.compliance.hits.length, 3);
    assert.equal(rowCheck.json.compliance.manualFixRequiredCount, 3); assert.equal(rowCheck.json.compliance.autoFixableCount, 0);
    assert.ok(rowCheck.json.compliance.hits.every((h) => h.action === 'manual' && h.suggestion === '' && h.handFixHint.length > 10));
    assert.equal(rowCheck.json.suggestions[0].changed, false); assert.equal(rowCheck.json.suggestions[0].manualChanges.length, 3);
    assert.ok(rowCheck.json.compliance.disclaimer.includes('未命中不代表合规'));
    for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善']) assert.ok(!rowCheck.text.includes(bad), 'MCP 合规预检输出不得出现换一种背书的替换词：' + bad);
    const passCheck = await mcp.call('zaowu_compliance_check', { scene: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: [] }, mode: 'strict' });
    assert.equal(passCheck.isError, false); assert.equal(passCheck.json.blocked, false); assert.equal(passCheck.json.compliance.status, 'pass');
    const badMode = await mcp.call('zaowu_compliance_check', { row: badRow, mode: 'yolo' });
    assert.equal(badMode.isError, true); assert.equal(badMode.json.code, 'BAD_COMPLIANCE_MODE');

    // run_job strict 违规：COMPLIANCE_BLOCKED，不写任何成片/账本文件
    const outBad = path.join(tmp, 'mcp-bad-out');
    const runBlocked = await mcp.call('zaowu_run_job', { outDir: outBad, row: badRow, complianceMode: 'strict' });
    assert.equal(runBlocked.isError, true); assert.equal(runBlocked.json.code, 'COMPLIANCE_BLOCKED');
    assert.equal(runBlocked.json.compliance.status, 'blocked'); assert.ok(runBlocked.json.suggestions.length >= 1);
    assert.equal(runBlocked.json.compliance.manualFixRequiredCount, 3); assert.equal(runBlocked.json.compliance.autoFixableCount, 0); assert.ok(runBlocked.json.compliance.disclaimer.includes('未命中不代表合规'));
    // MCP 只允许在 outDir/.mcp 写临时 row 作用域文件；不得产生任何成片、账本或运行目录
    assert.equal(fs.existsSync(path.join(outBad, 'row-result.json')), false);
    assert.equal(fs.existsSync(path.join(outBad, 'batch-ledger.json')), false);
    assert.equal(fs.existsSync(path.join(outBad, 'sandbox-runs')), false);
    assert.equal(fs.existsSync(path.join(outBad, 'jobs')), false);
    const outBadTop = fs.existsSync(outBad) ? fs.readdirSync(outBad) : [];
    assert.ok(outBadTop.every((n) => n === '.mcp'), 'strict 阻断后 outDir 内只允许 MCP 临时作用域目录 .mcp：' + outBadTop.join(','));
    const badModeRun = await mcp.call('zaowu_run_job', { outDir: path.join(tmp, 'mcp-bad-mode'), row: goodEcomRow(), complianceMode: 'yolo' });
    assert.equal(badModeRun.isError, true); assert.equal(badModeRun.json.code, 'BAD_COMPLIANCE_MODE');

    // run_job warn：放行并记录 warn 报告
    const outWarn = path.join(tmp, 'mcp-warn-out');
    const runWarn = await mcp.call('zaowu_run_job', { outDir: outWarn, row: { ...badRow, id: 'mcp-warn' }, complianceMode: 'warn' });
    assert.equal(runWarn.isError, false, runWarn.text);
    assert.equal(runWarn.json.ok, true); assert.equal(runWarn.json.row.compliance.status, 'warn'); assert.equal(runWarn.json.row.compliance.totalHits, 3);

    // run_job strict 合规单条：通过
    const outGood = path.join(tmp, 'mcp-good-out');
    const goodRow = goodEcomRow('mcp-good');
    const runGood = await mcp.call('zaowu_run_job', { outDir: outGood, row: goodRow, complianceMode: 'strict' });
    assert.equal(runGood.isError, false, runGood.text); assert.equal(runGood.json.ok, true);
    assert.equal(runGood.json.row.compliance.status, 'pass');
    const sha0 = runGood.json.row.videoSha256; assert.match(sha0, /^[a-f0-9]{64}$/);
    const rowFile = path.join(outGood, 'row-result.json');
    const rowBefore = fs.readFileSync(rowFile, 'utf8');
    // redo_shot strict 违规台词：阻断且不改主片/账本/审校
    const redoBlocked = await mcp.call('zaowu_redo_shot', { outDir: outGood, rowId: 'mcp-good', shotNo: 2, line: BAD_LINE2, reason: '严格合规重做阻断测试', expectedSha256: sha0, complianceMode: 'strict' });
    assert.equal(redoBlocked.isError, true); assert.equal(redoBlocked.json.code, 'COMPLIANCE_BLOCKED');
    assert.equal(redoBlocked.json.compliance.status, 'blocked'); assert.equal(fs.readFileSync(rowFile, 'utf8'), rowBefore, 'redo strict 阻断不得改动 row-result.json');
    const st0 = await mcp.call('zaowu_status_fingerprints', { outDir: outGood, rowId: 'mcp-good' });
    assert.equal(st0.json.rows[0].videoSha256, sha0); assert.equal(st0.json.rows[0].reviewLog.length, 1);
    // redo_shot 合规新台词：通过且刷新 compliance
    const redoGood = await mcp.call('zaowu_redo_shot', { outDir: outGood, rowId: 'mcp-good', shotNo: 2, line: '换季干燥，换一套温和护理，早晚都安心。', reason: '换成合规卖点句', expectedSha256: sha0, complianceMode: 'strict' });
    assert.equal(redoGood.isError, false, redoGood.text); assert.equal(redoGood.json.ok, true);
    assert.equal(redoGood.json.compliance.status, 'pass'); assert.notEqual(redoGood.json.after.videoSha256, sha0);
    // 对账本行做只读合规预检 + 导出校验
    const ledgerCheck = await mcp.call('zaowu_compliance_check', { outDir: outGood, rowId: 'mcp-good', mode: 'strict' });
    assert.equal(ledgerCheck.isError, false); assert.equal(ledgerCheck.json.blocked, false); assert.equal(ledgerCheck.json.compliance.status, 'pass');
    const exp = await mcp.call('zaowu_export_pack', { outDir: outGood, rowId: 'mcp-good' });
    assert.equal(exp.isError, false, exp.text); assert.equal(exp.json.ok, true);
    assert.equal(exp.json.verify.ok, true); assert.equal(exp.json.verify.checkedCount, exp.json.verify.totalFilesExcludingChecksums);
    assert.equal(exp.json.complianceSummary.status, 'pass');
    // MCP ab 工具也接受 complianceMode 选项（schema 层校验存在；无 A/B 账本时 NO_SELECTION 前先做 strict 预检）
    const outBadForAb = path.join(outGood, '..', 'mcp-good-out');
    const abStrictCheck = await mcp.call('zaowu_ab_select', { outDir: outBadForAb, rowId: 'mcp-good', shotNo: 2, version: 'v1', reason: '测试合规选项', expectedSha256: redoGood.json.after.videoSha256, complianceMode: 'strict' });
    assert.equal(abStrictCheck.isError, true);
    assert.ok(['NOT_FOUND', 'NO_SELECTION', 'VERSION_NOT_FOUND'].includes(abStrictCheck.json.code), '合规行上 ab-select 应走到 A/B 素材解析并报缺 A/B 记录：' + abStrictCheck.json.code);
  } finally {
    await mcp.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('MCP 合规全链路自检脚本（mcp-compliance-verify.cjs，fake worker）：10 工具、strict 阻断→warn 通过→改词重做→导出含合规报告', () => {
  const tmp = tmpRoot();
  try {
    const out = path.join(tmp, 'mcp-compliance');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-compliance-verify.cjs'), '--out', out, '--worker', FAKE], { encoding: 'utf8', timeout: 180000, windowsHide: true });
    assert.equal(r.status, 0, r.stderr + '\n' + String(r.stdout).slice(-1500));
    const summary = JSON.parse(fs.readFileSync(path.join(out, 'mcp-compliance-verify-summary.json'), 'utf8'));
    assert.equal(summary.ok, true, JSON.stringify(Object.entries(summary.checks).filter(([, v]) => v !== true)));
    assert.equal(summary.mode, 'full-fake-worker'); assert.ok(summary.checks.toolsCount >= 40, 'MCP 工具数应 >= 40，实际=' + summary.checks.toolsCount); assert.equal(summary.checks.requiredCoreOk, true);
    for (const k of ['checkScopeRejected', 'checkStrictHitOk', 'checkMixedSafeOnlyOk', 'checkPassOk', 'checkBadModeRejected', 'checkCustomDictOk', 'runStrictBlocked', 'strictBlockedNoArtifacts', 'runWarnOk', 'warnExportOk', 'warnZipHasComplianceReport', 'warnZipChecksumsIndependentOk', 'warnExportSummary', 'runGoodOk', 'redoStrictBlocked', 'redoBlockedNoMutation', 'redoBlockedFingerprintUnchanged', 'redoGoodOk', 'redoGoodOnlyTargetShot', 'redoGoodReviewLog', 'ledgerCheckOk', 'goodExportOk', 'goodZipHasComplianceReport', 'goodZipChecksumsIndependentOk']) {
      assert.equal(summary.checks[k], true, 'mcp-compliance-verify 检查未通过：' + k);
    }
    assert.ok(summary.transcriptEvents > 20);
    assert.ok(fs.existsSync(path.join(out, 'mcp-stdio-transcript.jsonl')));
    assert.equal(summary.evidence.goodExport.complianceSummary.status, 'pass');
    assert.equal(summary.evidence.warnExport.complianceSummary.status, 'warn');
    assert.equal(fs.readdirSync(out).some((n) => n.includes('custom-legal-dict')), true);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('技能包 / 文档 / 视觉微调回归：10 工具与合规流程写进 SKILL 与 docs，无内部工单黑话，画框顶边避开斜徽章且底边 ≤ 790', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'zaowu-producer', 'SKILL.md'), 'utf8');
  assert.ok(skill.startsWith('---\nname: zaowu-producer\ndescription:'), 'SKILL.md 需要标准 frontmatter');
  for (const kw of ['zaowu_compliance_check', 'zaowu_run_job', 'zaowu_redo_shot', 'zaowu_export_pack', 'zaowu_ab_select', 'zaowu_ab_undo', 'COMPLIANCE_BLOCKED', 'COMPLIANCE_DICT_INVALID', 'BAD_COMPLIANCE_MODE', 'complianceMode', 'compliance-report.json', '14/14', '15', '一键只替换安全项', '安全项', '需按证据手改', '未命中不代表合规', '仅为词库筛查', '不构成法律意见', 'autoFix', '替换该镜配图', '撤销恢复上一版', 'toolsCount=10']) {
    assert.ok(skill.includes(kw), 'SKILL.md 缺少关键内容：' + kw);
  }
  assert.ok(!skill.includes('一键采用建议词') && !skill.includes('合规预检通过：未命中违禁词'), 'SKILL.md 不得残留旧版一键采用/合规预检通过的措辞');
  const prior = ['zaowu_list_scenes_sops', 'zaowu_status_fingerprints', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'expectedSha256', 'checksums', 'FRAME_FOREGROUND_EMPTY'];
  for (const kw of prior) assert.ok(skill.includes(kw), 'SKILL.md 丢失既有规程：' + kw);
  const docs = fs.readFileSync(path.join(ROOT, 'docs', 'mcp-setup.md'), 'utf8');
  for (const kw of ['共 10 个', 'zaowu_compliance_check', 'zaowu_run_job', 'zaowu_redo_shot', 'complianceMode', 'COMPLIANCE_BLOCKED', 'COMPLIANCE_DICT_INVALID', 'compliance-report.json', '合规预检摘要', '15 文件', '14/14', 'y=216..744', '造物桌面工作台', '一键只替换安全项', '需按证据手改', '未命中不代表合规', '仅为词库筛查', '不构成法律意见', 'autoFix', '替换该镜配图', '撤销恢复上一版', '自定义词表', 'disabledCategories']) {
    assert.ok(docs.includes(kw), 'docs/mcp-setup.md 缺少：' + kw);
  }
  assert.ok(!docs.includes('一键采用建议词') && !docs.includes('合规预检通过：未命中违禁词') && !docs.includes('建议改为'), 'docs 不得残留旧版一键采用/建议改为/合规预检通过的措辞');
  assert.ok(!/共\s*9\s*个/.test(docs), 'docs 不应再写「共 9 个」');
  assert.ok(!/13\/13/.test(docs) && !/13\/13/.test(skill), '交付包校验数已升级为 14/14');
  // 模板视觉：画框 top=216 height=528 → 底边 744 ≤ 790；电商斜徽章（.e-callout 含旋转）实测包围盒 y=131.14..197.66，
  // 画框顶边与徽章下沿间距 18.34px；外阴影收窄为下沉式（blur 24 / spread -16），不再向上扩散到徽章区域
  const tpl = fs.readFileSync(path.join(ROOT, 'shared', 'scene-frame-templates.cjs'), 'utf8');
  const m = /\.shot-asset\{position:absolute;right:96px;top:(\d+)px;width:760px;height:(\d+)px[^}]*box-shadow:([^;]+);/.exec(tpl);
  assert.ok(m, '未找到 .shot-asset 规则'); const top = Number(m[1]); const height = Number(m[2]); const shadow = String(m[3]);
  assert.equal(top, 216); assert.equal(height, 528); assert.equal(top + height, 744); assert.ok(top + height <= 790, '素材画框底边必须 ≤ 790 字幕安全线');
  assert.ok(top >= 210, '画框顶边须低于电商右上斜徽章实测下沿 197.66px 并留出 ≥8px 间距');
  assert.ok(shadow.includes('-16px'), '画框外阴影必须收窄为下沉式，不得向上扩散覆盖徽章区域');
  assert.ok(!/z-index:30[^}]*top:176/.test(tpl), '画框不得回退到会轻擦徽章的旧位置');
  // 全仓关键目录无内部工单黑话与公益站词（拼接关键字避免测试自命中）
  const forbidden = ['ZW-' + 'P1-', 'ZW-' + 'M1-', 'HEADLESS' + '-COMFY', 'VERTICAL' + '-3PACK', 'PSA' + '-EXP', 'psa-' + 'archive'];
  const scanRoots = ['docs', 'skills', 'mcp', 'bin', 'shared', 'scripts', 'test', path.join('electron', 'workers'), path.join('electron', 'services'), path.join('electron', 'ipc'), path.join('src', 'components'), path.join('src', 'styles')];
  const textExt = /\.(cjs|js|jsx|mjs|json|md|html|css|toml|yml|yaml|txt)$/i;
  const hits = [];
  const scanFile = (file, rel) => {
    if (!textExt.test(rel)) return;
    const text = fs.readFileSync(file, 'utf8');
    for (const k of forbidden) if (text.includes(k)) hits.push(`${rel} :: ${k.slice(0, 3)}***`);
  };
  for (const r of scanRoots) {
    const dir = path.join(ROOT, r);
    if (!fs.existsSync(dir)) continue;
    const walk = (cur) => { for (const ent of fs.readdirSync(cur, { withFileTypes: true })) { const full = path.join(cur, ent.name); const rel = path.relative(ROOT, full).replace(/\\/g, '/'); if (ent.isDirectory()) walk(full); else scanFile(full, rel); } };
    walk(dir);
  }
  assert.deepEqual(hits, [], '发现内部工单黑话或公益站残留：' + hits.join('; '));
  // 桌面端接线回归：IPC / preload 新通道与 OnboardingStudio 关键交互锚点（真机 E2E 脚本见 scripts/desktop-compliance-e2e.cjs）
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'sandbox.cjs'), 'utf8');
  for (const ch of ['sandbox:applyShotAsset', 'sandbox:undoShotAsset', 'sandbox:listShotAssets', 'sandbox:complianceCheck']) assert.ok(ipc.includes(ch), 'electron/ipc/sandbox.cjs 缺少通道：' + ch);
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  for (const api of ['sandboxApplyShotAsset', 'sandboxUndoShotAsset', 'sandboxListShotAssets', 'sandboxComplianceCheck']) assert.ok(preload.includes(api), 'preload.cjs 缺少桥接：' + api);
  const studio = fs.readFileSync(path.join(ROOT, 'src', 'components', 'OnboardingStudio.jsx'), 'utf8');
  for (const kw of ['complianceGuard.checkCompliance', 'complianceGuard.applyComplianceFixes', 'studio-compliance-summary', 'studio-compliance-disclaimer', 'studio-${keyPart}-hit-${idPart}', 'studio-${keyPart}-fix-${idPart}', 'studio-${keyPart}-manual-note-${idPart}', '仅一键替换', '需按证据手改', '不会纳入一键替换', 'handFixHint', 'data-hit-action', 'studio-compliance-strict', 'sandboxQuickCompose({', 'sandboxApplyShotAsset', 'sandboxUndoShotAsset', 'sandboxListShotAssets', 'studio-asset-btn-', 'studio-asset-panel-', 'studio-asset-file-', 'studio-asset-ab-', 'studio-asset-undo-', 'studio-asset-reason-', 'complianceMode']) {
    assert.ok(studio.includes(kw), 'OnboardingStudio.jsx 缺少桌面交互锚点：' + kw);
  }
  for (const f of ['compliance-e2e.cjs', 'frame-visual-check.cjs', 'desktop-compliance-e2e.cjs', 'mcp-compliance-verify.cjs']) assert.ok(fs.existsSync(path.join(ROOT, 'scripts', f)), '缺少真机 E2E 脚本：' + f);
  const desktopE2e = fs.readFileSync(path.join(ROOT, 'scripts', 'desktop-compliance-e2e.cjs'), 'utf8');
  assert.ok(desktopE2e.includes('DOM.setFileInputFiles') && desktopE2e.includes('studio-line-fix-2') && desktopE2e.includes('studio-asset-undo-2'));
});
