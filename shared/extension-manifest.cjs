'use strict';

/**
 * 造物（ZaoWu）Declarative Extension Manifest v1 标准声明式扩展包协议。
 *
 * 设计目标（轻协议、不做重商店，为未来 Skill 市场与云端热更 SOP 市场预埋零返工底座）：
 * - 统一承载 Skill（垂直导演技能）、SOP（白盒 .sop.json 工作流）、Design Pack、Bundle 与 Recipe（可分享复现配方）；
 * - 强校验唯一 ID、SemVer 版本号、作者与开源协议、输入输出 Schema、所需模型槽位、权限白名单与远程更新锚点；
 * - 提供对旧版 skills/catalog.json 与 workflows/*.sop.json 的零破坏向后兼容适配器。
 */
const crypto = require('node:crypto');

const MANIFEST_VERSION = '1.0.0';
const EXTENSION_KINDS = Object.freeze(['skill', 'sop', 'design-pack', 'bundle', 'recipe']);
const VALID_SLOTS = Object.freeze(['llm', 'image', 'video', 'tts', 'vlm']);
const VALID_SOURCE_TYPES = Object.freeze(['builtin', 'local', 'remote']);
const VALID_UPDATE_CHANNELS = Object.freeze(['stable', 'beta', 'canary', 'pinned']);
const ALLOWED_NETWORK_SCOPES = Object.freeze(['none', 'public-read', 'configured-providers']);
const ALLOWED_FS_SCOPES = Object.freeze(['none', 'workspace:read', 'workspace:write', 'exports:write']);

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_PERM_RE = /(?:child_process|shell|exec|root|admin|system:write|keychain|credentials)/i;

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function computeIntegritySha256(input) {
  const payload = typeof input === 'string' || Buffer.isBuffer(input)
    ? input
    : stableStringify(input);
  const hex = crypto.createHash('sha256').update(payload).digest('hex');
  return `sha256-${hex}`;
}

function normalizeId(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned;
}

function validateExtensionManifest(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['扩展清单根节点必须是 JSON 对象'], normalized: null };
  }

  const manifestVersion = String(raw.manifestVersion || MANIFEST_VERSION).trim();
  if (!SEMVER_RE.test(manifestVersion)) {
    errors.push(`manifestVersion 必须是合法 SemVer，当前：${manifestVersion}`);
  }

  const id = String(raw.id || '').trim();
  if (!id || id.includes('..') || /[\\/]/.test(id) || !ID_RE.test(id)) {
    errors.push(`非法扩展 id（仅允许小写字母、数字、点、短横线、下划线，禁止路径穿越）：${id || '(空)'}`);
  }

  const kind = String(raw.kind || '').trim();
  if (!EXTENSION_KINDS.includes(kind)) {
    errors.push(`非法扩展 kind：${kind || '(空)'}，允许值：${EXTENSION_KINDS.join(', ')}`);
  }

  const version = String(raw.version || '').trim();
  if (!SEMVER_RE.test(version)) {
    errors.push(`version 必须是合法 SemVer（如 1.0.0），当前：${version || '(空)'}`);
  }

  const name = String(raw.name || '').trim();
  if (!name) errors.push('name 不能为空');

  const description = String(raw.description || '').trim();
  if (!description) errors.push('description 不能为空');

  const author = isPlainObject(raw.author)
    ? { name: String(raw.author.name || '').trim(), url: String(raw.author.url || '').trim() }
    : (typeof raw.author === 'string' && raw.author.trim() ? { name: raw.author.trim(), url: '' } : null);
  if (!author || !author.name) {
    errors.push('author.name 不能为空');
  }

  const license = String(raw.license || 'Apache-2.0').trim();
  if (!license) errors.push('license 不能为空');

  const src = isPlainObject(raw.source) ? raw.source : {};
  const sourceType = String(src.type || 'builtin').trim();
  if (!VALID_SOURCE_TYPES.includes(sourceType)) {
    errors.push(`source.type 非法：${sourceType}`);
  }
  const updateChannel = String(src.updateChannel || 'stable').trim();
  if (!VALID_UPDATE_CHANNELS.includes(updateChannel)) {
    errors.push(`source.updateChannel 非法：${updateChannel}`);
  }

  const entry = isPlainObject(raw.entry) ? raw.entry : {};
  const inputsSchema = isPlainObject(raw.inputsSchema) ? raw.inputsSchema : { type: 'object', properties: {} };
  const outputsSchema = isPlainObject(raw.outputsSchema) ? raw.outputsSchema : { type: 'object', properties: {} };
  if (inputsSchema.type !== 'object') errors.push('inputsSchema.type 必须为 "object"');
  if (outputsSchema.type !== 'object') errors.push('outputsSchema.type 必须为 "object"');

  const requiredSlots = [];
  if (Array.isArray(raw.requiredSlots)) {
    raw.requiredSlots.forEach((s, idx) => {
      if (!isPlainObject(s) || !VALID_SLOTS.includes(String(s.slot || ''))) {
        errors.push(`requiredSlots[${idx}] 槽位非法：${JSON.stringify(s)}`);
        return;
      }
      requiredSlots.push({
        slot: s.slot,
        required: Boolean(s.required),
        minCapability: s.minCapability ? String(s.minCapability) : '',
        preferredCapabilities: Array.isArray(s.preferredCapabilities) ? s.preferredCapabilities.map(String) : [],
      });
    });
  }

  const rawPerms = isPlainObject(raw.permissions) ? raw.permissions : {};
  const tools = Array.isArray(rawPerms.tools) ? rawPerms.tools.map((x) => String(x || '').trim()).filter(Boolean) : [];
  const network = Array.isArray(rawPerms.network) ? rawPerms.network.map((x) => String(x || '').trim()).filter(Boolean) : ['none'];
  const filesystem = Array.isArray(rawPerms.filesystem) ? rawPerms.filesystem.map((x) => String(x || '').trim()).filter(Boolean) : ['workspace:read'];

  for (const t of tools) {
    if (FORBIDDEN_PERM_RE.test(t)) errors.push(`禁止声明高危工具权限：${t}`);
  }
  for (const n of network) {
    if (!ALLOWED_NETWORK_SCOPES.includes(n)) errors.push(`非法 network 权限范围：${n}`);
  }
  for (const f of filesystem) {
    if (!ALLOWED_FS_SCOPES.includes(f)) errors.push(`非法 filesystem 权限范围：${f}`);
  }

  const compat = isPlainObject(raw.compat) ? raw.compat : {};
  const minZaowuVersion = String(compat.minZaowuVersion || '0.0.8').trim();
  if (!SEMVER_RE.test(minZaowuVersion)) {
    errors.push(`compat.minZaowuVersion 必须是合法 SemVer：${minZaowuVersion}`);
  }

  const normalized = {
    manifestVersion,
    id,
    kind,
    version,
    name,
    description,
    category: String(raw.category || kind).trim(),
    keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String).filter(Boolean) : [],
    author: author || { name: '', url: '' },
    license,
    source: {
      type: sourceType,
      registry: String(src.registry || 'https://registry.zaowu.dev/v1').trim(),
      updateChannel,
      integrity: String(src.integrity || '').trim(),
    },
    entry: {
      skill: entry.skill ? String(entry.skill) : null,
      sop: entry.sop ? String(entry.sop) : null,
      recipe: entry.recipe ? String(entry.recipe) : null,
      assetsDir: entry.assetsDir ? String(entry.assetsDir) : null,
    },
    inputsSchema,
    outputsSchema,
    requiredSlots,
    permissions: { tools, network, filesystem },
    compat: { minZaowuVersion },
  };

  return { ok: errors.length === 0, errors, normalized };
}

function adaptLegacySkillToManifest(skill = {}) {
  const rawId = normalizeId(skill.id || skill.name || 'custom-skill');
  const fullId = rawId.startsWith('zaowu.') ? rawId : `zaowu.skill.${rawId}`;
  return validateExtensionManifest({
    manifestVersion: MANIFEST_VERSION,
    id: fullId,
    kind: 'skill',
    version: '1.0.0',
    name: skill.title || skill.name || rawId,
    description: skill.description || `${skill.title || rawId} 垂直导演技能包`,
    category: skill.category || 'director',
    keywords: Array.isArray(skill.keywords) ? skill.keywords : [],
    author: { name: 'ZaoWu Official', url: 'https://github.com/wqe1212/zaowu' },
    license: 'Apache-2.0',
    source: {
      type: 'builtin',
      registry: 'https://registry.zaowu.dev/v1',
      updateChannel: 'stable',
      integrity: computeIntegritySha256({ id: fullId, steps: skill.steps || [], tools: skill.tools || [] }),
    },
    entry: { skill: skill.entry || `${rawId}/SKILL.md` },
    inputsSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', title: '创作需求' },
      },
    },
    outputsSchema: {
      type: 'object',
      properties: {
        artifacts: { type: 'array', title: '产出文件列表' },
      },
    },
    requiredSlots: [{ slot: 'llm', required: true, minCapability: 'tool_use' }],
    permissions: {
      tools: Array.isArray(skill.tools) ? skill.tools : [],
      network: ['configured-providers'],
      filesystem: ['workspace:read', 'workspace:write'],
    },
    compat: { minZaowuVersion: '0.0.8' },
  });
}

function adaptLegacySopToManifest(sop = {}, relPath = '') {
  const meta = isPlainObject(sop.meta) ? sop.meta : {};
  const rawId = normalizeId(meta.id || relPath.replace(/\.sop\.json$/i, '') || 'custom-sop');
  const fullId = rawId.startsWith('zaowu.') ? rawId : `zaowu.sop.${rawId}`;
  const rawVer = String(meta.version || '1.0.0').replace(/^v/i, '').trim();
  const semver = SEMVER_RE.test(rawVer) ? rawVer : '1.0.0';

  const slotSet = new Set();
  const nodes = Array.isArray(sop.nodes) ? sop.nodes : [];
  for (const n of nodes) {
    const slot = String(n?.modelSlot || n?.slot || '').trim();
    if (VALID_SLOTS.includes(slot)) slotSet.add(slot);
    else if (n?.kind === 'llm') slotSet.add('llm');
    else if (n?.kind === 'image') slotSet.add('image');
    else if (n?.kind === 'video') slotSet.add('video');
    else if (n?.kind === 'tts') slotSet.add('tts');
  }
  const requiredSlots = Array.from(slotSet).map((slot) => ({
    slot,
    required: slot === 'llm',
    preferredCapabilities: slot === 'image' ? ['4K'] : [],
  }));

  const inputProps = {};
  const requiredInputs = [];
  if (Array.isArray(sop.inputs)) {
    for (const field of sop.inputs) {
      if (!field?.key) continue;
      inputProps[field.key] = {
        type: field.type === 'number' ? 'number' : 'string',
        title: field.label || field.key,
        ...(field.default !== undefined ? { default: field.default } : {}),
      };
      if (field.required) requiredInputs.push(field.key);
    }
  }

  return validateExtensionManifest({
    manifestVersion: MANIFEST_VERSION,
    id: fullId,
    kind: 'sop',
    version: semver,
    name: meta.name || rawId,
    description: meta.description || meta.summary || `${meta.name || rawId} 白盒 SOP 工作流`,
    category: meta.category || 'workflow',
    keywords: Array.isArray(meta.tags) ? meta.tags : [],
    author: { name: String(meta.author || 'ZaoWu Official'), url: 'https://github.com/wqe1212/zaowu' },
    license: String(meta.license || 'Apache-2.0'),
    source: {
      type: 'builtin',
      registry: 'https://registry.zaowu.dev/v1',
      updateChannel: 'stable',
      integrity: computeIntegritySha256(sop),
    },
    entry: { sop: relPath || `${rawId}.sop.json` },
    inputsSchema: {
      type: 'object',
      ...(requiredInputs.length ? { required: requiredInputs } : {}),
      properties: inputProps,
    },
    outputsSchema: {
      type: 'object',
      properties: {
        deliverableDir: { type: 'string', title: '交付目录' },
        mp4Path: { type: 'string', title: '成片路径' },
      },
    },
    requiredSlots,
    permissions: {
      tools: ['sop.run', 'sop.export'],
      network: ['configured-providers'],
      filesystem: ['workspace:read', 'workspace:write', 'exports:write'],
    },
    compat: { minZaowuVersion: '0.0.8' },
  });
}

module.exports = {
  MANIFEST_VERSION,
  EXTENSION_KINDS,
  VALID_SLOTS,
  VALID_SOURCE_TYPES,
  VALID_UPDATE_CHANNELS,
  ALLOWED_NETWORK_SCOPES,
  ALLOWED_FS_SCOPES,
  computeIntegritySha256,
  validateExtensionManifest,
  adaptLegacySkillToManifest,
  adaptLegacySopToManifest,
};
