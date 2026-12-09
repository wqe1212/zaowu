'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const schema = require('../shared/sop-schema.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const architectDirector = require('../electron/services/architect-director.cjs');
const { createLanHostManager } = require('../electron/services/collab-host.cjs');
const { createCollabClient } = require('../electron/services/collab-client.cjs');

test('M4.2 infinite-runner 能保存 3D 快照、抽取 2 套视觉对比图并 FFmpeg 渲染真实运镜 MP4', async (t) => {
  const ffmpeg = requireFfmpeg(t);
  if (!ffmpeg) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m42-inf-'));
  try {
    const pngB64 = infiniteRunner.createSolidPngBuffer(64, 36, 40, 70, 120).toString('base64');
    const snapPath = infiniteRunner.saveDataUrlSnapshot({
      boardId: 'test-b1',
      nodeId: 'n3d',
      dataUrl: `data:image/png;base64,${pngB64}`,
      outDir: dir,
    });
    assert.ok(fs.existsSync(snapPath));

    const drawRes = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'test-b1',
      nodeId: 'ngen',
      prompt: '清晨厨房窗口暖阳下的手冲咖啡特写',
      stage3d: {
        shotType: '特写 · 表情/道具',
        focalMm: 50,
        cameraMove: '缓慢前推（Dolly In）',
        snapshotPath: snapPath,
      },
      count: 2,
      outDir: dir,
    });
    assert.equal(drawRes.variants.length, 2);
    assert.ok(fs.existsSync(drawRes.variants[0].path));
    assert.ok(fs.existsSync(drawRes.variants[1].path));

    const vidRes = await infiniteRunner.runInfiniteVideoClip({
      boardId: 'test-b1',
      nodeId: 'nvid',
      sourceImagePath: drawRes.variants[0].path,
      cameraMove: '缓慢前推（Dolly In）',
      outDir: dir,
      ffmpegInfo: ffmpeg,
    });
    assert.ok(fs.existsSync(vidRes.videoPath));
    assert.ok(fs.statSync(vidRes.videoPath).size > 2000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4.2 流程架构师能依据团队角色/投流数据/法务终审描述生成合法且排好坐标的新 SOP', async () => {
  const res = await architectDirector.assistArchitectWorkflow({
    currentSop: { meta: { id: 'demo-base', name: '基础流程' }, nodes: [], edges: [] },
    userMessage: '我们是4人电商带货团队，要接投流 CSV 数据分析、编导审核拍板、法务违禁词终审，然后配图配音自动剪 1080P 成片',
  });
  assert.ok(res.blueprint);
  const check = schema.validateSop(res.blueprint);
  assert.equal(check.ok, true, `校验失败：${check.errors.join('; ')}`);
  assert.ok(res.blueprint.nodes.some((n) => n.roleLabel.includes('投流')));
  assert.ok(res.blueprint.nodes.some((n) => n.roleLabel.includes('法务')));
  assert.ok(res.blueprint.nodes.every((n) => typeof n.position?.x === 'number'));
});

test('M4.4 局域网/同构协同服务端：支持自定义海量岗位、多客户端接入、待办卡点推送与远端交棒放行', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m44-host-'));
  const lanHost = createLanHostManager({ getUserDataDir: () => userDataDir });
  const eventsA = [];
  const eventsB = [];
  const clientA = createCollabClient({ onEvent: (e) => eventsA.push(e) });
  const clientB = createCollabClient({ onEvent: (e) => eventsB.push(e) });

  try {
    const hostInfo = await lanHost.startHost({
      port: 0,
      roomCode: 'M44-TEST',
      roomName: '测试协同工作坊',
      hostMemberName: '发起人A',
    });
    assert.equal(hostInfo.running, true);
    assert.ok(hostInfo.port > 0);

    await clientA.connect({
      baseUrl: hostInfo.localUrl,
      roomCode: 'M44-TEST',
      memberName: '发起人A',
      memberRole: '总编导',
    });
    await clientB.connect({
      baseUrl: hostInfo.localUrl,
      roomCode: 'M44-TEST',
      memberName: '审批人B',
      memberRole: '法务合规官',
    });

    // 新增企业自定义海量岗位
    const roleRes = await clientA.saveRole({
      name: '法务合规官',
      group: '风控部',
      canApproveReview: true,
    });
    assert.ok(roleRes.snapshot.roles.some((r) => r.name === '法务合规官'));

    // 发起人 A 派发任务卡并等待远端审批人 B 接力放行
    const waitPromise = clientA.dispatchTaskAndAwait({
      runId: 'run_collab_1',
      sopName: '企业测试流转 SOP',
      nodeId: 'n_legal',
      nodeTitle: '合规审查卡点',
      requiredRole: '法务合规官',
      payload: { endingLine: '原稿片尾台词' },
    });

    // 等待审批人 B 端 WebSocket 收到 pending 待办任务
    await new Promise((r) => setTimeout(r, 150));
    const snapB = await clientB.fetchSnapshot();
    const pendingTask = snapB.tasks.find((t) => t.status === 'pending' && t.requiredRole === '法务合规官');
    assert.ok(pendingTask);

    await clientB.submitTask(pendingTask.taskId, {
      editedOutput: { endingLine: '法务终审修订后片尾词', approved: true },
      comment: '合规放行',
    });

    const completed = await waitPromise;
    assert.equal(completed.status, 'completed');
    assert.equal(completed.editedOutput.endingLine, '法务终审修订后片尾词');
  } finally {
    clientA.disconnect();
    clientB.disconnect();
    await lanHost.stopHost();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
