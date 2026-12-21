'use strict';

const { defaultSceneInputs, resolveOnboardingShots } = require('./onboarding-scenes.cjs');
const { createDesignScene, compileSceneToCode } = require('./visual-code-sync.cjs');

const color = value => ({ $type: 'color', $value: value });
const accents = { ecommerce: '#ffba87', knowledge: '#b8d8ff', drama: '#ff9ea7',
  training: '#b2e1c8', article: '#e7cfaf', stage3d: '#c8baff' };

function buildSceneFrameHtml(sceneId, inputs, index, { shotAsset } = {}) {
  const shots = resolveOnboardingShots(sceneId, inputs);
  const shot = shots[index];
  if (!shot) throw new RangeError('找不到指定分镜');
  const asset = shotAsset?.dataUrl;
  if (asset && !/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(asset)) {
    throw new Error('分镜只支持内嵌位图');
  }
  const label = (id, text, x, y, width, height, size, style = {}) => ({
    id, kind: 'text', text, x, y, width, height,
    style: { fontSize: size, lineHeight: 1.35, overflowWrap: 'anywhere', color: '{color.text}', ...style },
  });
  const accent = '{color.accent}';
  const nodes = [
    label('brand', shot.brandText || shot.title, 112, 98, 1000, 72, 38, { color: accent }),
    label('e-callout', shot.title, 1150, 98, 654, 100, 32, { textAlign: 'right', color: accent }),
    label('e-pain', shot.titleText || shot.title, 108, 280, 860, 440, 88, { fontWeight: 700 }),
    { id: 'shot-asset', kind: 'rect', x: 1040, y: 255, width: 768, height: 432,
      style: { borderRadius: 24, background: asset ? 'url(' + asset + ') center / cover' :
        'linear-gradient(125deg, {color.accent}, {color.bg})' } },
    label('footbar', shot.subtitle || shot.narration, 112, 830, 1696, 185, 44),
  ];
  if (!asset) nodes.push(label('number', String(index + 1).padStart(2, '0'), 1100, 322, 610, 315, 218,
    { fontWeight: 700, color: '{color.bg}' }));
  const scene = createDesignScene({ id: sceneId + '-' + shot.shotNo, title: shot.title, width: 1920, height: 1080,
    dtcgTokens: { color: { bg: color('#142334'), text: color('#fff9f1'), accent: color(accents[sceneId]) } }, nodes });
  return compileSceneToCode(scene, { frameMode: true });
}

const buildPreviewFrameHtml = (id, index) => buildSceneFrameHtml(id, defaultSceneInputs(id), index);
module.exports = { buildSceneFrameHtml, buildPreviewFrameHtml, buildCoverHtml: id => buildPreviewFrameHtml(id, 0) };
