'use strict';
/**
 * 造物 ZaoWu Live Artifacts & Design Studio 冻结契约（Single Source of Truth）。
 *
 * Adapted from:
 * - nexu-io/open-design (Apache-2.0): apps/daemon/src/mcp-live-artifacts-server.ts
 *   Live Artifacts create/list/update/refresh 4-tool contract shape.
 * - heygen-com/hyperframes (Apache-2.0): declarative data-start/data-duration/
 *   data-track-index + window.__timelines deterministic animation contract.
 * Modifications for ZaoWu:
 * - Unified with ZaoWu 4 first-class artifact kinds (prototype/deck/poster/hyperframes),
 *   6-dimension tweaksManifest, incremental postMessage DOM Patch protocol,
 *   Pinned Review Annotations, and Touch Edit Queue schema.
 */

const FIRST_CLASS_ARTIFACT_KINDS = Object.freeze([
  'prototype',
  'deck',
  'poster',
  'hyperframes',
]);

const ARTIFACT_EXPORT_FORMATS = Object.freeze([
  'png',
  'svg',
  'pdf-pack',
  'pptx',
  'mp4',
  'html',
  'react-tailwind',
  'vue3',
  'mcp-handoff',
]);

const TWEAK_CATEGORIES = Object.freeze([
  'color',
  'typography',
  'radius',
  'spacing',
  'motion',
  'copy',
]);

const BRIDGE_MESSAGE_TYPES = Object.freeze({
  SET_PIN_MODE: 'zw-design:set-pin-mode',
  ELEMENT_PICKED: 'zw-design:element-picked',
  ESCAPE: 'zw-design:escape',
  APPLY_TWEAKS: 'zw-design:apply-tweaks',
  APPLY_DOM_PATCH: 'zw-design:apply-dom-patch',
  DOM_PATCH_ACK: 'zw-design:dom-patch-ack',
  HIGHLIGHT_ELEMENT: 'zw-design:highlight-element',
  SYNC_PINS: 'zw-design:sync-pins',
  HYPERFRAMES_CONTROL: 'zw-design:hyperframes-control',
  HYPERFRAMES_STATE: 'zw-design:hyperframes-state',
});

const LIVE_ARTIFACT_MCP_SCHEMAS = Object.freeze({
  zaowu_live_artifact_create: {
    type: 'object',
    additionalProperties: false,
    required: ['title'],
    properties: {
      title: { type: 'string', minLength: 1 },
      kind: { type: 'string', enum: [...FIRST_CLASS_ARTIFACT_KINDS] },
      templateId: { type: 'string' },
      brief: { type: 'string' },
      designSystemId: { type: 'string' },
      templateHtml: { type: 'string' },
      tweaksManifest: { type: 'object', additionalProperties: true },
      durationSec: { type: 'number', minimum: 1, maximum: 120 },
      fps: { type: 'number', minimum: 12, maximum: 60 },
    },
  },
  zaowu_live_artifact_list: {
    type: 'object',
    additionalProperties: false,
    properties: {
      kind: { type: 'string' },
      compact: { type: 'boolean' },
    },
  },
  zaowu_live_artifact_update: {
    type: 'object',
    additionalProperties: false,
    required: ['artifactId'],
    properties: {
      artifactId: { type: 'string', minLength: 1 },
      title: { type: 'string' },
      brief: { type: 'string' },
      templateHtml: { type: 'string' },
      tweaksManifest: { type: 'object', additionalProperties: true },
      domPatches: { type: 'array', items: { type: 'object', additionalProperties: true } },
      vars: { type: 'object', additionalProperties: true },
      copy: { type: 'object', additionalProperties: true },
      pins: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },
  zaowu_live_artifact_refresh: {
    type: 'object',
    additionalProperties: false,
    required: ['artifactId'],
    properties: {
      artifactId: { type: 'string', minLength: 1 },
      designSystemId: { type: 'string' },
      designSystemName: { type: 'string' },
      tokens: { type: 'object', additionalProperties: true },
      designMd: { type: 'string' },
      syncBrandKit: { type: 'boolean' },
      syncAllArtifacts: { type: 'boolean' },
    },
  },
});

function normalizeArtifactKind(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (FIRST_CLASS_ARTIFACT_KINDS.includes(s)) return s;
  if (s === 'motion' || s === 'video' || s === 'animation' || s === 'hyperframe') return 'hyperframes';
  if (s === 'slides' || s === 'ppt' || s === 'pptx') return 'deck';
  if (s === 'social-pack' || s === 'matrix' || s === 'banner') return 'poster';
  if (s === 'landing' || s === 'dashboard' || s === 'pricing' || s === 'email-edm' || s === 'brand-guide') {
    return 'prototype';
  }
  return 'prototype';
}

function normalizeTouchEditQueueItem(raw = {}, idx = 0) {
  const now = new Date().toISOString();
  return {
    id: String(raw.id || `teq_${Date.now()}_${idx}`),
    artifactId: String(raw.artifactId || ''),
    dataZwId: String(raw.dataZwId || raw.pin?.dataZwId || ''),
    selector: String(raw.selector || raw.pin?.selector || ''),
    label: String(raw.label || raw.pin?.textPreview || raw.selector || `区域 ${idx + 1}`).slice(0, 80),
    instruction: String(raw.instruction || '').trim(),
    textPatch: raw.textPatch !== undefined ? String(raw.textPatch) : '',
    stylePatch: raw.stylePatch && typeof raw.stylePatch === 'object' ? { ...raw.stylePatch } : null,
    rect: raw.rect || raw.pin?.rect || null,
    status: ['queued', 'applied', 'failed'].includes(raw.status) ? raw.status : 'queued',
    createdAt: String(raw.createdAt || now),
  };
}

function normalizePinnedAnnotation(raw = {}, idx = 0) {
  const now = new Date().toISOString();
  return {
    id: String(raw.id || `pin_${Date.now()}_${idx}`),
    dataZwId: String(raw.dataZwId || ''),
    selector: String(raw.selector || ''),
    label: String(raw.label || raw.textPreview || `批注 #${idx + 1}`).slice(0, 80),
    comment: String(raw.comment || raw.instruction || '').trim(),
    xPct: Number.isFinite(Number(raw.xPct)) ? Number(raw.xPct) : Number(raw.rect?.xPct || 50),
    yPct: Number.isFinite(Number(raw.yPct)) ? Number(raw.yPct) : Number(raw.rect?.yPct || 50),
    resolved: Boolean(raw.resolved),
    createdAt: String(raw.createdAt || now),
  };
}

function cssDeclarationsToStylePatch(appliedCss = []) {
  const out = {};
  const list = Array.isArray(appliedCss) ? appliedCss : [];
  for (const rawDecl of list) {
    const str = String(rawDecl || '').trim();
    const colonIdx = str.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = str.slice(0, colonIdx).trim();
    const val = str.slice(colonIdx + 1).replace(/\s*!important\s*$/i, '').trim();
    if (!prop || !val || !/^[a-z-]+$/i.test(prop)) continue;
    const camel = prop.replace(/-([a-z])/gi, (_, ch) => ch.toUpperCase());
    out[camel] = val;
  }
  return out;
}

module.exports = {
  FIRST_CLASS_ARTIFACT_KINDS,
  ARTIFACT_EXPORT_FORMATS,
  TWEAK_CATEGORIES,
  BRIDGE_MESSAGE_TYPES,
  LIVE_ARTIFACT_MCP_SCHEMAS,
  normalizeArtifactKind,
  normalizeTouchEditQueueItem,
  normalizePinnedAnnotation,
  cssDeclarationsToStylePatch,
};
