'use strict';
/**
 * v0.0.06 演示：明文 SOP 版本化、diff、审校账本、回滚、SHA-256 交付包。
 * 运行：node scripts/demo-sop-version.cjs
 */

const fs = require('fs');
const path = require('path');
const sopRepo = require('../electron/services/sop-repo.cjs');
const sopHistory = require('../electron/services/sop-history.cjs');
const deliveryPackage = require('../electron/services/delivery-package.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const { createReviewRecord, summarizeReviewLog } = require('../shared/review-log.cjs');
const { formatDiffSummary } = require('../shared/sop-version.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'outputs', 'demo-sop-version');
fs.mkdirSync(OUT, { recursive: true });
const sopPath = path.join(OUT, 'demo.sop.json');

function baseSop() {
  return {
    schemaVersion: '1.0',
    meta: { id: 'demo-sop-version', name: 'SOP 版本化演示', version: '1.0.0', category: '演示' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '一杯咖啡的清晨' }],
    nodes: [
      { id: 'n1', title: '01 需求输入', kind: 'input', slot: 'none', outputSchema: [{ key: 'topic', type: 'string' }], position: { x: 40, y: 40 } },
      { id: 'n2', title: '02 导演脚本', kind: 'llm', slot: 'llm', systemPrompt: '写一个 30 秒短片脚本', requiresReview: true, position: { x: 360, y: 40 } },
      { id: 'n3', title: '03 成片合成', kind: 'compose', slot: 'none', position: { x: 680, y: 40 } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow', label: '需求' },
      { id: 'e2', source: 'n2', target: 'n3', edgeType: 'flow', label: '脚本' },
      { id: 'e3', source: 'n2', target: 'n1', edgeType: 'reject', label: '打回', maxRetries: 2 },
    ],
  };
}

function step(title) {
  console.log(`\n=== ${title} ===`);
}

step('1. 创建 v1');
const first = sopRepo.saveWorkflow(sopPath, baseSop(), { note: '初版：30 秒慢节奏' });
console.log(`v${first.history.version} 已创建，快照目录：${first.history.historyDir}`);

step('2. 修改第 2 镜提示词并保存 v2');
const second = baseSop();
second.nodes[1].systemPrompt = '写一个 15 秒快节奏短片脚本；前 3 秒必须出现产品特写';
second.nodes[1].requiresReview = true;
const saved2 = sopRepo.saveWorkflow(sopPath, second, { note: '改钩子：前 3 秒产品特写' });
console.log(`v${saved2.history.version} 已创建`);

step('3. 对比 v1 → v2');
const diff = sopHistory.diffVersions(sopPath, 1, 2);
console.log(diff.summaryText);
(diff.diff.nodesChanged || []).forEach((node) => {
  console.log(`- ${node.title}：${node.fields.map((f) => f.path).join('、')}`);
});

step('4. 写入审校账本（驳回 + 通过）');
const reject = createReviewRecord({
  sopId: 'demo-sop-version', sopVersion: 2, nodeId: 'n2', nodeTitle: '02 导演脚本',
  decision: 'reject', note: '产品露出太晚，打回第 1 镜', targetNodeId: 'n1', targetNodeTitle: '01 需求输入',
  attempt: 1, maxRetries: 2, output: { script: '旧脚本' }, reviewer: '制片人', reviewerRole: '制片',
});
const approve = createReviewRecord({
  sopId: 'demo-sop-version', sopVersion: 2, nodeId: 'n2', nodeTitle: '02 导演脚本',
  decision: 'approve', note: '通过', attempt: 1, maxRetries: 2, output: { script: '新脚本' },
  reviewer: '制片人', reviewerRole: '制片',
});
sopHistory.appendReview(sopPath, 2, reject);
sopHistory.appendReview(sopPath, 2, approve);
const log = sopHistory.readReviewLog(sopPath, 2);
console.log(JSON.stringify(summarizeReviewLog(log), null, 2));

step('5. 回滚到 v1（生成 v3，不覆盖历史）');
const restored = sopHistory.restoreVersion(sopPath, 1);
const saved3 = sopRepo.saveWorkflow(sopPath, restored.sop, { note: '回滚到 v1 做对照' });
console.log(`回滚完成：当前 v${saved3.history.version}，历史版本：${sopHistory.listVersions(sopPath).versions.map((v) => `v${v.version}`).join(' / ')}`);

step('6. 导出一份含 SHA-256 校验清单的交付包');
const png = infiniteRunner.createSolidPngBuffer(640, 360, 30, 60, 90);
const pngPath = path.join(OUT, 'demo-frame.png');
fs.writeFileSync(pngPath, png);
const exportVersion = sopHistory.readVersion(sopPath, 2);
deliveryPackage.exportDeliveryPackage({
  projectTitle: 'SOP 版本化演示项目',
  sop: exportVersion.sop,
  sopVersion: 2,
  manifest: exportVersion.manifest,
  reviewLog: sopHistory.readReviewLog(sopPath, 2),
  artifacts: [{ path: pngPath, name: 'demo-frame.png', kind: 'image' }],
  costRows: [{ item: 'SOP 版本化演示项目', sopVersion: 'v2', modelSlot: 'llm', estimatedCost: 0, actualCost: 0, note: '演示数据，不调用付费模型' }],
  outDir: path.join(OUT, 'deliveries'),
}).then((res) => {
  console.log(`交付包：${res.zipPath}`);
  console.log(`zip SHA-256：${res.zipSha256}`);
  console.log(`包含文件：${res.files.join(' / ')}`);
  console.log('\n完成。用资源管理器打开 outputs/demo-sop-version 查看 .sop.json、.sop-history 和 deliveries。');
}).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
