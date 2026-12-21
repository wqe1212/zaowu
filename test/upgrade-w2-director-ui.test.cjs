'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('W2-DIRECTOR-UI: Director guided cards wire 3 vertical skills + 9-grid approval, and ExecutionFeed hides raw node IDs by default', () => {
  const guidedPath = path.join(ROOT, 'src/components/DirectorGuidedCards.jsx');
  const feedPath = path.join(ROOT, 'src/components/director/ExecutionFeed.jsx');
  const panelPath = path.join(ROOT, 'src/components/DirectorPanel.jsx');

  const guided = fs.readFileSync(guidedPath, 'utf8');
  const feed = fs.readFileSync(feedPath, 'utf8');
  const panel = fs.readFileSync(panelPath, 'utf8');

  // 3 vertical skills in guided cards / director panel
  assert.match(guided + panel, /vertical-short-drama-director/, 'must expose vertical-short-drama-director skill flow');
  assert.match(guided + panel, /brand-campaign-studio/, 'must expose brand-campaign-studio skill flow');
  assert.match(guided + panel, /product-launch-motion/, 'must expose product-launch-motion skill flow');
  assert.match(guided + panel, /9\s*宫格|grid9/i, 'must expose 9-grid previs confirmation step');

  // Director-friendly ExecutionFeed: hides raw node IDs and unifies elapsed duration display
  assert.match(feed, /sanitizeDirectorText|hideRawNodeIds|formatDurationUnified/, 'ExecutionFeed must strip raw node IDs and unify elapsed time display');
});
