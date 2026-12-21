'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('W2-CANVAS-TL-UI: InfiniteCanvasView integrates EditorTimeline, transient PlayheadStore, Ctrl+Z/Ctrl+Shift+Z CommandBus undo/redo, and categorized assets drawer', () => {
  const canvasPath = path.join(ROOT, 'src/components/InfiniteCanvasView.jsx');
  const drawerPath = path.join(ROOT, 'src/components/infinite/AssetsAndBoardsDrawer.jsx');
  const cardPath = path.join(ROOT, 'src/components/infinite/CardNode.jsx');
  const timelinePath = path.join(ROOT, 'src/components/timeline/EditorTimeline.jsx');

  assert.equal(fs.existsSync(timelinePath), true, 'EditorTimeline.jsx must exist');

  const canvas = fs.readFileSync(canvasPath, 'utf8');
  const drawer = fs.readFileSync(drawerPath, 'utf8');
  const card = fs.readFileSync(cardPath, 'utf8');

  assert.match(canvas, /EditorTimeline/, 'InfiniteCanvasView must integrate EditorTimeline');
  assert.match(canvas, /playheadStore|createPlayheadStore/, 'InfiniteCanvasView must use decoupled transient playheadStore');
  assert.match(canvas, /canvas\.undo|canvas\.redo/, 'InfiniteCanvasView must bind Ctrl+Z / Ctrl+Shift+Z to CommandBus undo/redo');
  assert.match(canvas, /HandoffBridgeModal|prepareHandoff|external-handoff/i, 'InfiniteCanvasView must wire Track-B external handoff bridge');

  // Categorized project asset view
  assert.match(drawer, /character|turnaround|角色/, 'AssetsAndBoardsDrawer must include character turnaround category');
  assert.match(drawer, /grid9|预演|场景/, 'AssetsAndBoardsDrawer must include previs/scene category');
  assert.match(drawer, /artifact|设计/, 'AssetsAndBoardsDrawer must include design live artifacts category');

  // CardNode supports external handoff & touch edit trigger
  assert.match(card, /onExternalHandoff|外部接力|网页接力/, 'CardNode must expose compliant external handoff action');
  assert.match(card, /onTouchEdit|局部精修|点选改稿/, 'CardNode must expose surgical touch edit action');
});
