'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createCommandBus } = require('../electron/services/command-bus.cjs');
const ROOT = path.resolve(__dirname, '..');

test('P1-INT-01: command-bus 同一 boardId 并发写严格串行，不同 boardId 互不阻塞并发', async () => {
  const trace = [];
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const bus = createCommandBus({
    handlers: {
      'infinite.updateNode': async (args) => {
        trace.push(`${args.boardId}:${args.tag}:start`);
        await delay(args.delayMs || 10);
        trace.push(`${args.boardId}:${args.tag}:end`);
        return { updated: args.tag };
      },
    },
  });

  const pA1 = bus.dispatch('infinite.updateNode', { boardId: 'b_alpha', tag: 'A1', delayMs: 35 }, { sessionId: 's1' });
  const pA2 = bus.dispatch('infinite.updateNode', { boardId: 'b_alpha', tag: 'A2', delayMs: 5 }, { sessionId: 's1' });
  const pB1 = bus.dispatch('infinite.updateNode', { boardId: 'b_beta', tag: 'B1', delayMs: 10 }, { sessionId: 's2' });

  const [rA1, rA2, rB1] = await Promise.all([pA1, pA2, pB1]);
  assert.equal(rA1.ok, true);
  assert.equal(rA2.ok, true);
  assert.equal(rB1.ok, true);
  assert.ok(
    trace.indexOf('b_alpha:A1:end') < trace.indexOf('b_alpha:A2:start'),
    `同 boardId 写命令必须严格串行: ${trace.join(' -> ')}`,
  );
  assert.ok(
    trace.indexOf('b_beta:B1:start') < trace.indexOf('b_alpha:A1:end'),
    `不同 boardId 写命令不应互相阻塞: ${trace.join(' -> ')}`,
  );
});

test('P1-INT-02: workspaceStore 与 InfiniteCanvasView 已完成统一文档、事务 Undo/Redo 与状态机 Strangler 接线', () => {
  const storeSrc = fs.readFileSync(path.join(ROOT, 'src/state/workspaceStore.js'), 'utf8');
  assert.match(storeSrc, /document-graph\.cjs/);
  assert.match(storeSrc, /command-transaction\.cjs/);
  assert.match(storeSrc, /lifecycle-statecharts\.cjs/);
  assert.match(storeSrc, /commitDocumentTx/);
  assert.match(storeSrc, /undoDocument/);
  assert.match(storeSrc, /redoDocument/);
  assert.match(storeSrc, /sendTurnEvent/);
  assert.match(storeSrc, /sendNodeEvent/);

  const canvasSrc = fs.readFileSync(path.join(ROOT, 'src/components/InfiniteCanvasView.jsx'), 'utf8');
  assert.match(canvasSrc, /workspaceStore\.enqueueScopeWrite/);
  assert.match(canvasSrc, /workspaceStore\.commitDocumentTx/);
  assert.match(canvasSrc, /workspaceStore\.hydrateBoardDocument/);
  assert.match(canvasSrc, /workspaceStore\.sendNodeEvent/);
  assert.match(canvasSrc, /workspaceStore\.undoDocument/);
  assert.match(canvasSrc, /workspaceStore\.redoDocument/);
});
