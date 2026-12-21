'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('W2-DS-STUDIO-UI: DesignStudioPanel wires incremental postMessage DOM Patch, BrandKitDrawer, TouchEditQueueBar, and HyperFrames 60fps controls', () => {
  const panelPath = path.join(ROOT, 'src/components/DesignStudioPanel.jsx');
  const brandKitPath = path.join(ROOT, 'src/components/design/BrandKitDrawer.jsx');
  const queueBarPath = path.join(ROOT, 'src/components/design/TouchEditQueueBar.jsx');

  assert.equal(fs.existsSync(brandKitPath), true, 'BrandKitDrawer.jsx must exist');
  assert.equal(fs.existsSync(queueBarPath), true, 'TouchEditQueueBar.jsx must exist');

  const panel = fs.readFileSync(panelPath, 'utf8');
  const brandKit = fs.readFileSync(brandKitPath, 'utf8');
  const queueBar = fs.readFileSync(queueBarPath, 'utf8');

  // 1. Incremental DOM Patch bridge (no full iframe reload on touch edit)
  assert.match(panel, /zw-design:apply-dom-patch/, 'DesignStudioPanel must dispatch zw-design:apply-dom-patch');
  assert.match(panel, /__zwDesignPerfMetrics/, 'DesignStudioPanel must record perf metrics for Tweaks (<50ms) and DOM Patch (<200ms)');

  // 2. First-class HyperFrames support + 60fps playback + PNG/SVG/MP4 exports
  assert.match(panel, /hyperframes/i, 'DesignStudioPanel must support hyperframes first-class artifact');
  assert.match(panel, /zw-design:hyperframes-control/, 'DesignStudioPanel must control HyperFrames playback via postMessage');
  assert.match(panel, /['"]mp4['"]/, 'DesignStudioPanel must expose MP4 export');
  assert.match(panel, /['"]png['"]/, 'DesignStudioPanel must expose PNG export');
  assert.match(panel, /['"]svg['"]/, 'DesignStudioPanel must expose SVG export');

  // 3. BrandKitDrawer & TouchEditQueueBar wiring
  assert.match(panel, /BrandKitDrawer/, 'DesignStudioPanel must render BrandKitDrawer');
  assert.match(panel, /TouchEditQueueBar/, 'DesignStudioPanel must render TouchEditQueueBar');
  assert.match(brandKit, /evaluateTokenContract|DESIGN\.md/, 'BrandKitDrawer must show token contract score & DESIGN.md editing');
  assert.match(brandKit, /subtitleStyle|同步到分镜|videoSpec/, 'BrandKitDrawer must sync Brand Kit to storyboard/subtitle specs');
  assert.match(queueBar, /applyTouchEditQueue|onApplyQueue/, 'TouchEditQueueBar must support applying queued touch edits atomically');
  assert.match(queueBar, /pin|批注|annotation/i, 'TouchEditQueueBar must manage pinned review annotations');
});
