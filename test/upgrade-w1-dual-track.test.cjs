'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('W1-DUAL-TRACK: compliant external handoff prepares structured prompt+refs and auto-ingests from watched dir and clipboard', async () => {
  const { createExternalHandoffService } = require('../electron/services/external-handoff-service.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-w1-handoff-'));
  const refImg = path.join(tmpDir, 'char-turnaround.png');
  fs.writeFileSync(refImg, TINY_PNG);

  const ingestedEvents = [];
  const boundCards = [];
  let copiedClipboardText = '';
  let openedExternalUrl = '';

  const svc = createExternalHandoffService({
    baseDir: path.join(tmpDir, 'handoffs'),
    assetsDir: path.join(tmpDir, 'assets'),
    writeClipboardText: (txt) => { copiedClipboardText = txt; },
    openExternalUrl: (url) => { openedExternalUrl = url; return true; },
    onIngested: (evt) => { ingestedEvents.push(evt); },
    onBindCardAsset: async (binding) => { boundCards.push(binding); return { ok: true }; },
  });

  try {
    // 1. Prepare ChatGPT Web handoff
    const prep = await svc.prepareHandoff({
      target: 'chatgpt-web',
      boardId: 'board_01',
      cardId: 'card_shot_03',
      prompt: '赛博霓虹雨夜，主角转身回眸，35mm 电影镜头',
      characterAnchor: '保持林晓三视图红色风衣与左颊泪痣一致',
      aspectRatio: '9:16',
      refImagePaths: [refImg],
      openBrowser: true,
    });
    assert.equal(prep.ok, true);
    assert.equal(prep.handoff.officialUrl, 'https://chatgpt.com/');
    assert.equal(openedExternalUrl, 'https://chatgpt.com/');
    assert.match(copiedClipboardText, /林晓三视图/);
    assert.equal(fs.existsSync(prep.handoff.watchDir), true);

    // 2. Drop generated PNG into watchDir -> auto-ingest and bind back to card_shot_03
    const droppedFile = path.join(prep.handoff.watchDir, 'chatgpt-output-01.png');
    fs.writeFileSync(droppedFile, TINY_PNG);

    // Wait up to 2s for watcher or poll ingest
    const deadline = Date.now() + 2000;
    while (ingestedEvents.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(ingestedEvents.length, 1, 'watchDir drop must auto-trigger ingest');
    assert.equal(ingestedEvents[0].cardId, 'card_shot_03');
    assert.equal(fs.existsSync(ingestedEvents[0].assetPath), true);
    assert.equal(boundCards.length, 1);
    assert.equal(boundCards[0].boardId, 'board_01');

    // 3. Prepare Google Flow handoff & ingest from clipboard buffer with SHA-256 dedupe
    const prepFlow = await svc.prepareHandoff({
      target: 'google-flow',
      boardId: 'board_01',
      cardId: 'card_shot_04',
      prompt: '镜头缓缓推近主角眼睛',
      refImagePaths: [refImg],
      openBrowser: false,
    });
    assert.equal(prepFlow.ok, true);
    assert.equal(prepFlow.handoff.officialUrl, 'https://labs.google/fx/tools/flow');

    const clip1 = await svc.ingestClipboardImage({
      handoffId: prepFlow.handoff.id,
      imageBuffer: TINY_PNG,
      ext: '.png',
    });
    assert.equal(clip1.ok, true);
    assert.equal(clip1.boundCardId, 'card_shot_04');

    const clipDup = await svc.ingestClipboardImage({
      handoffId: prepFlow.handoff.id,
      imageBuffer: TINY_PNG,
      ext: '.png',
    });
    assert.equal(clipDup.deduped, true, 'identical clipboard image must be deduped');
  } finally {
    await svc.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W1-DUAL-TRACK: static compliance scan asserts zero cookie scraping or web-proxy residue', () => {
  const root = path.resolve(__dirname, '..');
  const forbidden = /cookies\.get\(|session\.fromPartition\(|chatgpt\.com\/backend-api|gemini\.google\.com\/_\/BardChatUi|playwright-extra/i;
  const hits = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/\.(cjs|js|jsx|mjs)$/.test(ent.name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (forbidden.test(text)) hits.push(path.relative(root, full));
      }
    }
  }
  walk(path.join(root, 'electron'));
  walk(path.join(root, 'src'));
  walk(path.join(root, 'shared'));
  assert.deepEqual(hits, [], `forbidden web cookie/proxy code found: ${hits.join(', ')}`);
});
