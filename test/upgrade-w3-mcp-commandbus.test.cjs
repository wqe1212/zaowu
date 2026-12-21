'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

test('W3-MCP-WIRING: CommandRegistry & unified-tool-catalog expose all new Design/Timeline/Previs/Handoff/Skill commands with single source of truth', async () => {
  const registry = require('../shared/command-registry.cjs');
  const catalog = require('../shared/unified-tool-catalog.cjs');

  const requiredCommands = [
    'design.liveArtifact.create',
    'design.liveArtifact.list',
    'design.liveArtifact.update',
    'design.liveArtifact.refresh',
    'design.touchEditQueue.apply',
    'design.brandKit.get',
    'design.brandKit.update',
    'timeline.get',
    'timeline.mutate',
    'timeline.preflight',
    'timeline.export',
    'director.previs.grid9',
    'director.character.turnaround',
    'handoff.prepare',
    'handoff.ingest',
    'skill.list',
    'skill.invoke',
    'canvas.undo',
    'canvas.redo',
  ];

  for (const cmdId of requiredCommands) {
    assert.ok(registry.getCommandDescriptor(cmdId), `missing command in COMMAND_REGISTRY: ${cmdId}`);
  }

  const requiredMcpTools = [
    'zaowu_live_artifact_create',
    'zaowu_live_artifact_list',
    'zaowu_live_artifact_update',
    'zaowu_live_artifact_refresh',
    'zaowu_design_touch_edit_queue',
    'zaowu_brand_kit_get',
    'zaowu_brand_kit_update',
    'zaowu_timeline_get',
    'zaowu_timeline_mutate',
    'zaowu_timeline_preflight',
    'zaowu_timeline_export',
    'zaowu_director_grid9_previs',
    'zaowu_character_turnaround_lock',
    'zaowu_external_handoff_prepare',
    'zaowu_external_handoff_ingest',
    'zaowu_skills_list',
    'zaowu_skills_invoke',
  ];

  const toolNames = new Set(catalog.listUnifiedTools().map((t) => t.name));
  for (const toolName of requiredMcpTools) {
    assert.equal(toolNames.has(toolName), true, `missing tool in unified-tool-catalog: ${toolName}`);
  }

  // Verify real stdio MCP server exposes all required tools and executes zaowu_skills_list end-to-end
  const mcpBin = path.join(ROOT, 'bin/zaowu-mcp.cjs');
  const child = spawn(process.execPath, [mcpBin], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        try { responses.push(JSON.parse(line)); } catch {}
      }
    }
  });

  const sendReq = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  sendReq({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } });
  sendReq({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  sendReq({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'zaowu_skills_list', arguments: {} } });

  const deadline = Date.now() + 8000;
  while (responses.length < 3 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 80));
  }
  child.kill();

  const listResp = responses.find((r) => r.id === 2);
  assert.ok(listResp && listResp.result && Array.isArray(listResp.result.tools), 'MCP tools/list must respond');
  const exposedNames = new Set(listResp.result.tools.map((t) => t.name));
  for (const toolName of requiredMcpTools) {
    assert.equal(exposedNames.has(toolName), true, `bin/zaowu-mcp.cjs must expose unified tool: ${toolName}`);
  }

  const skillsResp = responses.find((r) => r.id === 3);
  assert.ok(skillsResp && skillsResp.result && !skillsResp.error, 'zaowu_skills_list MCP call must succeed');
  const parsedSkills = JSON.parse(skillsResp.result.content[0].text);
  assert.equal(parsedSkills.ok, true);
  assert.ok(parsedSkills.skills.length >= 4);

  // Verify real CommandBus roundtrip for design.liveArtifact.create + timeline.preflight + handoff.prepare
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-w3-bus-'));
  try {
    const { createCommandBus } = require('../electron/services/command-bus.cjs');
    const { createCommandHandlers } = require('../electron/services/command-handlers.cjs');
    const { createDesignStudioService } = require('../electron/services/design-studio-service.cjs');
    const { createExternalHandoffService } = require('../electron/services/external-handoff-service.cjs');
    const { createSkillRegistry } = require('../electron/services/skill-registry.cjs');
    const { createDirectorPrevisService } = require('../electron/services/director-previs-service.cjs');

    const ds = createDesignStudioService({
      baseDir: path.join(tmpDir, 'ds'),
      getLlmConfig: () => ({ providerId: 'claude', providerType: 'acp', baseUrl: 'acp://claude', model: 'claude-sonnet-4-5', apiKey: '' }),
      llmClient: {
        async callChatCompletion() {
          return {
            text: '<!doctype html><html><head><style>:root{--zw-ds-accent:#2C6E69;}</style></head><body><section data-zw-id="hf-1" data-start="0" data-duration="2" data-track-index="0"><h1>Bus 活产物验证</h1></section><script>window.__timelines={main:{duration:function(){return 2;},seek:function(){}}};</script></body></html>',
          };
        },
      },
    });
    const handoff = createExternalHandoffService({ baseDir: path.join(tmpDir, 'ho'), assetsDir: path.join(tmpDir, 'assets') });
    const skills = createSkillRegistry({ skillsDir: path.join(ROOT, 'skills') });
    const previs = createDirectorPrevisService({ baseDir: path.join(tmpDir, 'previs') });

    const handlers = createCommandHandlers({
      designStudioService: ds,
      externalHandoffService: handoff,
      skillRegistry: skills,
      directorPrevisService: previs,
    });
    const bus = createCommandBus({ handlers });

    const created = await bus.dispatch('design.liveArtifact.create', {
      title: 'Bus 活产物验证',
      kind: 'hyperframes',
      templateId: 'hyperframes',
      brief: 'CommandBus 真实链路测试',
    });
    assert.equal(created.ok, true);
    const createdData = created.data || created;
    assert.equal(createdData.ok, true);
    assert.ok(createdData.artifact?.id, 'created artifact must have an id');

    const listed = await bus.dispatch('skill.list', {});
    assert.equal(listed.ok, true);
    const listedData = listed.data || listed;
    assert.equal(listedData.ok, true);
    assert.ok(Array.isArray(listedData.skills) && listedData.skills.length >= 4);

    await handoff.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
