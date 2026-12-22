'use strict';

/**
 * 造物（ZaoWu）统一声明式扩展注册与加载引擎（Extension Registry）。
 *
 * 统一加载并校验：
 * 1. skills/*\/zaowu-extension.json（缺失时自动兼容回退 skill-registry.cjs）；
 * 2. workflows/*.sop.json（自动映射为标准 Declarative Extension Manifest v1）；
 * 3. recipes/*.recipe.json（可分享一键复现的社区创作配方包）。
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  MANIFEST_VERSION,
  computeIntegritySha256,
  validateExtensionManifest,
  adaptLegacySkillToManifest,
  adaptLegacySopToManifest,
} = require('../../shared/extension-manifest.cjs');
const { createSkillRegistry } = require('./skill-registry.cjs');

const DEFAULT_ROOT = path.resolve(__dirname, '../..');

function safeReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function createExtensionRegistry(options = {}) {
  const skillsDir = path.resolve(options.skillsDir || path.join(DEFAULT_ROOT, 'skills'));
  const workflowsDir = path.resolve(options.workflowsDir || path.join(DEFAULT_ROOT, 'workflows'));
  const recipesDir = path.resolve(options.recipesDir || path.join(DEFAULT_ROOT, 'recipes'));
  const skillRegistry = createSkillRegistry({ skillsDir });

  function scanAll() {
    const items = [];
    const seenIds = new Set();

    // 1. 扫描声明式 Skills（优先读取 zaowu-extension.json，向下兼容旧 SKILL.md）
    if (fs.existsSync(skillsDir)) {
      for (const ent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const manifestPath = path.join(skillsDir, ent.name, 'zaowu-extension.json');
        if (!fs.existsSync(manifestPath)) continue;
        const parsed = safeReadJson(manifestPath);
        const res = validateExtensionManifest(parsed);
        if (res.ok && !seenIds.has(res.normalized.id)) {
          seenIds.add(res.normalized.id);
          items.push({
            ...res.normalized,
            manifestPath,
            baseDir: path.join(skillsDir, ent.name),
          });
        }
      }
    }
    for (const legacySkill of skillRegistry.listSkills()) {
      const expectedId = legacySkill.id.startsWith('zaowu.') ? legacySkill.id : `zaowu.${legacySkill.id}`;
      const altId = `zaowu.skill.${legacySkill.id}`;
      if (seenIds.has(expectedId) || seenIds.has(altId)) continue;
      const adapted = adaptLegacySkillToManifest(legacySkill);
      if (adapted.ok && !seenIds.has(adapted.normalized.id)) {
        seenIds.add(adapted.normalized.id);
        items.push({
          ...adapted.normalized,
          manifestPath: legacySkill.filePath,
          baseDir: path.dirname(legacySkill.filePath || skillsDir),
        });
      }
    }

    // 2. 扫描内置白盒 SOP（workflows/*.sop.json）
    if (fs.existsSync(workflowsDir)) {
      for (const file of fs.readdirSync(workflowsDir).sort()) {
        if (!file.endsWith('.sop.json')) continue;
        const fullPath = path.join(workflowsDir, file);
        const sop = safeReadJson(fullPath);
        if (!sop) continue;
        const adapted = adaptLegacySopToManifest(sop, file);
        if (adapted.ok && !seenIds.has(adapted.normalized.id)) {
          seenIds.add(adapted.normalized.id);
          items.push({
            ...adapted.normalized,
            manifestPath: fullPath,
            baseDir: workflowsDir,
          });
        }
      }
    }

    // 3. 扫描可分享社区配方包（recipes/*.recipe.json）
    if (fs.existsSync(recipesDir)) {
      for (const file of fs.readdirSync(recipesDir).sort()) {
        if (!file.endsWith('.recipe.json')) continue;
        const fullPath = path.join(recipesDir, file);
        const raw = safeReadJson(fullPath);
        if (!raw || !raw.manifest) continue;
        const res = validateExtensionManifest(raw.manifest);
        if (res.ok && !seenIds.has(res.normalized.id)) {
          seenIds.add(res.normalized.id);
          items.push({
            ...res.normalized,
            manifestPath: fullPath,
            baseDir: recipesDir,
            recipePayload: raw.payload || {},
          });
        }
      }
    }

    return items;
  }

  function listExtensions(filter = {}) {
    const all = scanAll();
    const kind = String(filter.kind || '').trim();
    const query = String(filter.query || '').trim().toLowerCase();
    return all.filter((item) => {
      if (kind && item.kind !== kind) return false;
      if (!query) return true;
      const hay = `${item.id} ${item.name} ${item.description} ${item.category} ${(item.keywords || []).join(' ')}`.toLowerCase();
      return hay.includes(query);
    });
  }

  function getExtension(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    return scanAll().find((x) => x.id === key || x.id === `zaowu.${key}` || x.id === `zaowu.sop.${key}` || x.id === `zaowu.skill.${key}`) || null;
  }

  function checkSlotCompatibility(idOrManifest, slotBindings = {}) {
    const manifest = typeof idOrManifest === 'string' ? getExtension(idOrManifest) : idOrManifest;
    if (!manifest) return { ok: false, missingRequired: ['extension_not_found'], missingOptional: [] };
    const missingRequired = [];
    const missingOptional = [];
    for (const req of manifest.requiredSlots || []) {
      const bound = slotBindings?.[req.slot];
      const hasModel = Boolean(bound && (bound.modelId || bound.model) && bound.providerId);
      if (!hasModel) {
        if (req.required) missingRequired.push(req.slot);
        else missingOptional.push(req.slot);
      }
    }
    return {
      ok: missingRequired.length === 0,
      missingRequired,
      missingOptional,
    };
  }

  function exportShareableRecipe({ id, name, description, author, board = null, sop = null, designTokens = null, tags = [] } = {}) {
    const safeSlug = String(id || 'custom-recipe').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    const fullId = safeSlug.startsWith('zaowu.recipe.') ? safeSlug : `zaowu.recipe.${safeSlug}`;
    const payload = {
      ...(board ? { board } : {}),
      ...(sop ? { sop } : {}),
      ...(designTokens ? { designTokens } : {}),
    };
    const manifestCandidate = {
      manifestVersion: MANIFEST_VERSION,
      id: fullId,
      kind: 'recipe',
      version: '1.0.0',
      name: name || safeSlug,
      description: description || '造物可复现创作配方包',
      category: 'community-recipe',
      keywords: Array.isArray(tags) ? tags : [],
      author: author || { name: 'ZaoWu Creator', url: '' },
      license: 'Apache-2.0',
      source: {
        type: 'local',
        registry: 'https://registry.zaowu.dev/v1',
        updateChannel: 'pinned',
        integrity: computeIntegritySha256(payload),
      },
      entry: { recipe: `${safeSlug}.recipe.json` },
      inputsSchema: { type: 'object', properties: {} },
      outputsSchema: { type: 'object', properties: {} },
      requiredSlots: [{ slot: 'llm', required: true }],
      permissions: {
        tools: ['infinite.buildStoryboard'],
        network: ['configured-providers'],
        filesystem: ['workspace:read', 'workspace:write'],
      },
      compat: { minZaowuVersion: '0.0.8' },
    };
    const validated = validateExtensionManifest(manifestCandidate);
    if (!validated.ok) {
      return { ok: false, errors: validated.errors };
    }
    return {
      ok: true,
      recipe: {
        schema: 'zaowu.recipe.v1',
        manifest: validated.normalized,
        payload,
      },
    };
  }

  function importShareableRecipe(rawInput) {
    const parsed = typeof rawInput === 'string' ? (() => { try { return JSON.parse(rawInput); } catch { return null; } })() : rawInput;
    if (!parsed || typeof parsed !== 'object' || !parsed.manifest) {
      return { ok: false, errors: ['无效配方包格式：缺少 manifest 声明'] };
    }
    const validated = validateExtensionManifest(parsed.manifest);
    if (!validated.ok) {
      return { ok: false, errors: validated.errors };
    }
    const expectedIntegrity = validated.normalized.source.integrity;
    if (expectedIntegrity && parsed.payload) {
      const actual = computeIntegritySha256(parsed.payload);
      if (actual !== expectedIntegrity) {
        return { ok: false, errors: [`配方包 SHA-256 完整性校验失败（期望 ${expectedIntegrity}，实际 ${actual}）`] };
      }
    }
    return {
      ok: true,
      manifest: validated.normalized,
      payload: parsed.payload || {},
    };
  }

  return {
    listExtensions,
    getExtension,
    checkSlotCompatibility,
    exportShareableRecipe,
    importShareableRecipe,
  };
}

module.exports = {
  createExtensionRegistry,
};
