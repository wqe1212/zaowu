'use strict';
/**
 * 声明式垂直导演 Skill 注册引擎（零第三方依赖）。
 * 范式灵感源自 nexu-io/opentv (Apache-2.0)：
 * - 扫描 skills/<id>/SKILL.md 并解析 YAML frontmatter（name / description / category / keywords / steps / tools）；
 * - 与 skills/catalog.json 声明式索引合并，补齐标题、分类、步进列表与推荐 MCP 工具；
 * - 提供列表查询、详情解析、基于权重关键词的意图匹配及上下文提示词构建。
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SKILLS_DIR = path.resolve(__dirname, '../../skills');

function stripQuotes(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseInlineArray(raw) {
  const inner = String(raw || '').trim().slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => stripQuotes(item))
    .filter(Boolean);
}

/**
 * 轻量 YAML frontmatter 解析器：支持标量、行内数组（[a, b]）与块列表（- item）。
 */
function parseFrontmatter(markdown) {
  const text = String(markdown || '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) {
    return { data: {}, body: text };
  }
  const endIdx = text.indexOf('\n---\n', 4);
  const altEndIdx = endIdx === -1 ? text.indexOf('\n---', 4) : -1;
  const closeIdx = endIdx !== -1 ? endIdx : altEndIdx;
  if (closeIdx === -1) {
    return { data: {}, body: text };
  }

  const rawYaml = text.slice(4, closeIdx);
  const bodyStart = endIdx !== -1 ? endIdx + 5 : closeIdx + 4;
  const body = text.slice(bodyStart).replace(/^\n+/, '');

  const data = {};
  let currentKey = null;

  for (const line of rawYaml.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // 块列表项：  - value
    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      const val = stripQuotes(listMatch[1]);
      if (val) data[currentKey].push(val);
      continue;
    }

    // 键值对：key: value
    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const value = kvMatch[2].trim();
    currentKey = key;

    if (!value) {
      data[key] = [];
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = parseInlineArray(value);
    } else {
      data[key] = stripQuotes(value);
    }
  }

  return { data, body };
}

function uniqueStrings(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const s = String(item || '').trim();
      if (!s) continue;
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

function loadCatalogMap(skillsDir) {
  const catalogPath = path.join(skillsDir, 'catalog.json');
  const map = new Map();
  if (!fs.existsSync(catalogPath)) return map;
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.skills) ? parsed.skills : [];
    for (const entry of entries) {
      const id = String(entry?.id || entry?.name || '').trim();
      if (id) map.set(id, entry);
    }
  } catch {
    // catalog.json 异常时退回纯 SKILL.md 扫描，不阻塞注册引擎启动
  }
  return map;
}

function cloneSummary(skill) {
  return {
    id: skill.id,
    name: skill.name,
    title: skill.title,
    description: skill.description,
    category: skill.category,
    keywords: [...skill.keywords],
    steps: [...skill.steps],
    tools: [...skill.tools],
    entry: skill.entry,
    filePath: skill.filePath,
  };
}

function cloneDetail(skill) {
  return {
    ...cloneSummary(skill),
    frontmatter: { ...skill.frontmatter },
    markdown: skill.markdown,
    body: skill.body,
  };
}

function createSkillRegistry({ skillsDir = DEFAULT_SKILLS_DIR } = {}) {
  const resolvedDir = path.resolve(skillsDir);
  let skillsMap = new Map();

  function reload() {
    const catalogMap = loadCatalogMap(resolvedDir);
    const nextMap = new Map();

    if (fs.existsSync(resolvedDir)) {
      const entries = fs.readdirSync(resolvedDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const skillFile = path.join(resolvedDir, entry.name, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;

        const markdown = fs.readFileSync(skillFile, 'utf8');
        const { data, body } = parseFrontmatter(markdown);
        const id = String(data.name || entry.name).trim();
        const cat = catalogMap.get(id) || catalogMap.get(entry.name) || {};

        const skill = {
          id,
          name: id,
          title: String(cat.title || data.title || id).trim(),
          description: String(data.description || cat.description || '').trim(),
          category: String(data.category || cat.category || 'general').trim(),
          keywords: uniqueStrings(cat.keywords, Array.isArray(data.keywords) ? data.keywords : []),
          steps: uniqueStrings(Array.isArray(data.steps) ? data.steps : [], cat.steps),
          tools: uniqueStrings(Array.isArray(data.tools) ? data.tools : [], cat.tools),
          entry: String(cat.entry || `${entry.name}/SKILL.md`).replace(/\\/g, '/'),
          filePath: skillFile,
          frontmatter: data,
          markdown,
          body,
        };
        nextMap.set(id, skill);
      }
    }

    skillsMap = nextMap;
    return listSkills();
  }

  function listSkills() {
    return Array.from(skillsMap.values()).map(cloneSummary);
  }

  function resolveSkill(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    const found = skillsMap.get(key);
    return found ? cloneDetail(found) : null;
  }

  function scoreSkill(skill, normalizedPrompt) {
    let score = 0;
    let matchedCount = 0;

    for (const kw of skill.keywords) {
      const normKw = kw.toLowerCase();
      if (!normKw) continue;
      if (normalizedPrompt.includes(normKw)) {
        matchedCount += 1;
        // 更具特异性的长关键词赋予更高权重
        score += 2 + Math.min(normKw.length, 10) * 0.45;
      }
    }

    if (normalizedPrompt.includes(skill.id.toLowerCase())) {
      matchedCount += 1;
      score += 8;
    }
    if (skill.title && normalizedPrompt.includes(skill.title.toLowerCase())) {
      matchedCount += 1;
      score += 6;
    }

    // 多个关键词同时命中时给予协同加权，避免单泛词抢占垂直 Skill
    if (matchedCount >= 2) {
      score += matchedCount * 1.25;
    }

    return { score, matchedCount };
  }

  function matchSkillForPrompt(promptText) {
    const text = String(promptText || '').trim().toLowerCase();
    if (!text) return null;

    let best = null;
    let bestScore = 0;
    let bestHits = 0;

    for (const skill of skillsMap.values()) {
      const { score, matchedCount } = scoreSkill(skill, text);
      if (score <= 0) continue;
      if (
        score > bestScore ||
        (score === bestScore && matchedCount > bestHits) ||
        (score === bestScore && matchedCount === bestHits && skill.category !== 'producer-core')
      ) {
        best = skill;
        bestScore = score;
        bestHits = matchedCount;
      }
    }

    return best ? cloneDetail(best) : null;
  }

  function buildSkillPromptContext(id, userInput = '') {
    const skill = resolveSkill(id);
    if (!skill) {
      throw new Error(`SKILL_NOT_FOUND: ${String(id || '')}`);
    }

    const lines = [
      `# 已激活垂直导演技能：${skill.title} (${skill.id})`,
      '',
      skill.description ? `> ${skill.description}` : '',
      '',
      '## 标准步进流程',
      ...skill.steps.map((step, i) => `${i + 1}. ${step}`),
    ];

    if (skill.tools.length > 0) {
      lines.push('', '## 推荐造物 MCP 工具', skill.tools.map((t) => `- \`${t}\``).join('\n'));
    }

    lines.push('', '## 技能规范正文', skill.body.trim());

    const inputText = String(userInput || '').trim();
    if (inputText) {
      lines.push('', '## 当前用户指令', inputText);
    }

    return lines.filter((line) => line !== undefined).join('\n');
  }

  reload();

  return {
    skillsDir: resolvedDir,
    reload,
    listSkills,
    resolveSkill,
    matchSkillForPrompt,
    buildSkillPromptContext,
  };
}

module.exports = {
  createSkillRegistry,
  parseFrontmatter,
};
