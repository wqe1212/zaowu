'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const { createEmptyTimelineState } = require('../shared/timeline-contract.cjs');

test('W1-TIMELINE-CORE: OpenTV-adapted timeline math, split, ripple compact, and concurrent preflight', async () => {
  const engine = require('../shared/timeline-engine.cjs');
  const tl = createEmptyTimelineState({ projectId: 'proj_tl_1', fps: 24 });
  tl.clips = [
    { id: 'c1', track: 'video', label: '开场远景', assetPath: 'assets/shot1.mp4', startSec: 0, durationSec: 4, trimStartSec: 0, volume: 1, muted: false },
    { id: 'c2', track: 'video', label: '主角特写', assetPath: 'assets/shot2.mp4', startSec: 6, durationSec: 3, trimStartSec: 0, volume: 1, muted: false },
    { id: 'a1', track: 'voice', label: '旁白配音', assetPath: 'assets/vo1.wav', startSec: 0.5, durationSec: 5, trimStartSec: 0, volume: 1, muted: false },
  ];

  // Duration & timecode
  assert.equal(engine.computeActualContentEndSec(tl), 9);
  assert.equal(engine.formatTimecode(2.5, 24), '00:02:12');

  // Split clip at 1.5s
  const split = engine.splitClipAtTime(tl, 'c1', 1.5);
  assert.equal(split.clips.filter((c) => c.track === 'video').length, 3);
  const left = split.clips.find((c) => c.id === 'c1');
  assert.equal(left.durationSec, 1.5);

  // Ripple compact closes the 2s gap between c1 and c2
  const compacted = engine.rippleCompactVideoTrack(tl);
  const c2After = compacted.clips.find((c) => c.id === 'c2');
  assert.equal(c2After.startSec, 4, 'rippleCompactVideoTrack must close gap on video track');

  // Concurrent preflight (max concurrency <= 8)
  let inFlight = 0;
  let maxConcurrent = 0;
  const bigTl = createEmptyTimelineState({ projectId: 'proj_big', fps: 24 });
  for (let i = 0; i < 20; i += 1) {
    bigTl.clips.push({
      id: `clip_${i}`,
      track: 'video',
      label: `镜头${i + 1}`,
      assetPath: `assets/s_${i}.mp4`,
      startSec: i * 2,
      durationSec: 2,
      trimStartSec: 0,
      volume: 1,
      muted: false,
    });
  }
  const ac = new AbortController();
  const preflight = await engine.checkTimelineSources('proj_big', bigTl, async (_owner, assetPath) => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    return assetPath !== 'assets/s_3.mp4';
  }, ac.signal);

  assert.ok(maxConcurrent <= 8, `preflight concurrency must be bounded <= 8, got ${maxConcurrent}`);
  assert.equal(preflight.affected.length, 1);
  assert.equal(preflight.affected[0].id, 'clip_3');
  const msg = engine.missingClipMessage(preflight.affected, 24, true);
  assert.match(msg, /镜头4/);
  assert.match(msg, /00:06:00/);
});

test('W1-TIMELINE-CORE: decoupled transient playhead store notifies only direct subscribers without mutating React tree state', async () => {
  const modUrl = pathToFileURL(path.resolve(__dirname, '../src/state/playheadStore.js')).href;
  const { createPlayheadStore } = await import(modUrl);

  const store = createPlayheadStore(0);
  let directHits = 0;
  const unsub = store.subscribe(() => { directHits += 1; });

  const start = performance.now();
  for (let i = 1; i <= 120; i += 1) {
    store.setSec(i / 60);
  }
  const elapsedMs = performance.now() - start;

  assert.equal(directHits, 120);
  assert.equal(Number(store.getSec().toFixed(2)), 2.0);
  assert.ok(elapsedMs < 50, `120 transient playhead updates must complete in < 50ms, got ${elapsedMs}ms`);
  unsub();
  store.setSec(3.5);
  assert.equal(directHits, 120, 'unsubscribed listener must not fire');
});
