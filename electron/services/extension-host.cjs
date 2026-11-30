'use strict';
/**
 * 造物本机热扩展沙盒（M5.2 自进化 / 魔改造物能力）：
 * 扫描并热加载 userData/extensions/ 下的用户自定义插件（新积木卡片、新资料适配器、新渲染模板、Agent 新技能）。
 * 客户端后续版本升级覆盖安装包，已魔改的热扩展资产不会丢失；也支持开发者模式直改源码仓库。
 */
const fs = require('fs');
const path = require('path');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

const LEGACY_BUILT_IN_SKILL_IDS = [
  'skill_viral_hook_copywriter',
  'skill_real_screen_code_vfx',
  'skill_director_storyboard_camera',
  'skill_audio_beat_mastering',
];

const BUILT_IN_DIRECTOR_SKILLS = [
  {
    id: 'director_ecommerce_ad',
    name: '电商投流爆款导演',
    type: 'agent_skill',
    roleTag: '电商投流',
    icon: 'sparkles',
    builtin: true,
    builtinRole: true,
    description: '聚焦黄金前 3 秒痛点钩子、卖点可视化对比、快节奏 2-3 秒切镜与高转化收口。',
    promptAddon: '【导演角色 · 电商投流爆款导演】创作电商投流短视频时：1) 前 3 秒用强痛点反问或直观反差画面抓注意力；2) 核心卖点必须可视化实证（对比实验、前后反差、细节特写），拒绝空洞形容词；3) 保持 2-3 秒快节奏切镜与高密短句口播；4) 结尾给出明确行动号召与利益收口，严禁虚构未经核实的销量或好评数据。',
  },
  {
    id: 'director_short_drama',
    name: '强冲突短剧导演',
    type: 'agent_skill',
    roleTag: '爆款短剧',
    icon: 'clapperboard',
    builtin: true,
    builtinRole: true,
    description: '聚焦强情绪开场、人物定妆锚点一致性、正反打景别调度与悬念卡点。',
    promptAddon: '【导演角色 · 强冲突短剧导演】创作短剧时：1) 首镜直接抛出人物冲突或反转悬念，不做冗长背景铺垫；2) 先固化主角与关键配角的定妆锚点（发型、服装、主色、年代质感）并在全部分镜中保持一致；3) 规范运用正反打、过肩镜头、眼神特写与景别推进情绪；4) 结尾留强钩子悬念卡点，并预留底部 14% 字幕安全区。',
  },
  {
    id: 'director_cinema_narrative',
    name: '电影感品牌叙事导演',
    type: 'agent_skill',
    roleTag: '电影叙事',
    icon: 'film',
    builtin: true,
    builtinRole: true,
    description: '聚焦三幕情绪递进、克制空镜与生活细节意象、光影影调统一。',
    promptAddon: '【导演角色 · 电影感品牌叙事导演】创作电影感品牌片或故事短片时：1) 按起承转合三幕递进情绪，通过人物处境与微小抉择自然呈现品牌价值；2) 善用克制空镜、环境声、光影质感与生活细节意象建立沉浸氛围；3) 统一全片色温、景深与缓推/横移运镜呼吸感；4) 旁白克制留白，让画面叙事主导。',
  },
  {
    id: 'director_psa_docu',
    name: '公益纪实温情导演',
    type: 'agent_skill',
    roleTag: '公益纪实',
    icon: 'heart',
    builtin: true,
    builtinRole: true,
    description: '聚焦去说教口号、真实人物微表情特写、小切口折射大主题与余韵字幕。',
    promptAddon: '【导演角色 · 公益纪实温情导演】创作公益宣传片与纪实短片时：1) 坚决去说教与空洞口号，用真实生活切片与小人物故事折射宏大议题；2) 聚焦自然光下真实人物微表情、眼神停顿与手势特写，保持纪实呼吸感；3) 配乐克制铺底，情绪高点适度留静；4) 结尾用一句克制而有余韵的压屏字幕收尾点题。',
  },
  {
    id: 'director_tech_motion',
    name: '科技产品与代码动效导演',
    type: 'agent_skill',
    roleTag: '科技动效',
    icon: 'code-xml',
    builtin: true,
    builtinRole: true,
    description: '聚焦真实界面录屏推镜、HTML5/SVG 动效排版与 120BPM 卡点混剪。',
    promptAddon: '【导演角色 · 科技产品与代码动效导演】创作软件发布片、AI 产品演示或科技宣传片时：1) 优先用 capture_app_screen_recording 或 record_web_video 录制真实界面动态推镜素材，并结合 render_text_creative_video 制作高对比 HTML5/SVG 代码动效与排版；2) 贴合 120BPM 节拍卡点切镜，突出真实交互与效率反差；3) 合成成片优先调用 compose_final_video_from_assets 完成配音测长对齐、BGM 闪避与字幕烧录。',
  },
  {
    id: 'director_knowledge_visual',
    name: '知识科普与视觉拆解导演',
    type: 'agent_skill',
    roleTag: '知识科普',
    icon: 'book-open',
    builtin: true,
    builtinRole: true,
    description: '聚焦复杂概念图形化隐喻、信息层级卡片与短句口播零废话。',
    promptAddon: '【导演角色 · 知识科普与视觉拆解导演】创作科普解读与教程拆解视频时：1) 开篇直抛核心问题或反常识结论，口播短句清晰零废话；2) 将复杂概念转译为图形化隐喻、流程图解、对比矩阵与清晰信息层级卡片（可配合 render_poster_png 或 render_text_creative_video 出图）；3) 每段聚焦单一核心要点并给出结构化小结锚点。',
  },
];

function ensureBuiltInDirectorSkills(extensionsDir) {
  if (!extensionsDir) return [];
  ensureDir(extensionsDir);

  // 安全清理旧版 4 个内置无脑全注入目录（仅清理 manifest.builtin === true 的内置项）
  for (const legacyId of LEGACY_BUILT_IN_SKILL_IDS) {
    const legacyDir = path.join(extensionsDir, legacyId);
    const legacyManifestPath = path.join(legacyDir, 'manifest.json');
    if (!fs.existsSync(legacyManifestPath)) continue;
    try {
      const legacyManifest = JSON.parse(fs.readFileSync(legacyManifestPath, 'utf8'));
      if (legacyManifest && legacyManifest.builtin === true) {
        fs.rmSync(legacyDir, { recursive: true, force: true });
      }
    } catch {
      // 解析失败时跳过，避免误删用户文件
    }
  }

  const ensured = [];
  for (const skill of BUILT_IN_DIRECTOR_SKILLS) {
    const targetDir = path.join(extensionsDir, skill.id);
    const manifestPath = path.join(targetDir, 'manifest.json');
    ensureDir(targetDir);
    if (!fs.existsSync(manifestPath)) {
      fs.writeFileSync(manifestPath, JSON.stringify({
        id: skill.id,
        name: skill.name,
        version: '2.0.0',
        type: skill.type,
        roleTag: skill.roleTag,
        icon: skill.icon,
        description: skill.description,
        promptAddon: skill.promptAddon,
        builtin: true,
        builtinRole: true,
        enabled: true,
        updatedAt: new Date().toISOString(),
      }, null, 2), 'utf8');
    } else {
      try {
        const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const nextManifest = {
          ...existing,
          id: skill.id,
          name: skill.name,
          type: skill.type,
          roleTag: skill.roleTag,
          icon: skill.icon,
          description: skill.description,
          promptAddon: skill.promptAddon,
          builtin: true,
          builtinRole: true,
          enabled: existing.enabled !== false,
        };
        const changed = (
          existing.builtin !== true
          || existing.builtinRole !== true
          || existing.roleTag !== skill.roleTag
          || existing.icon !== skill.icon
          || existing.name !== skill.name
          || existing.description !== skill.description
          || existing.promptAddon !== skill.promptAddon
        );
        if (changed) {
          nextManifest.updatedAt = new Date().toISOString();
          fs.writeFileSync(manifestPath, JSON.stringify(nextManifest, null, 2), 'utf8');
        }
      } catch {
        fs.writeFileSync(manifestPath, JSON.stringify({
          id: skill.id,
          name: skill.name,
          version: '2.0.0',
          type: skill.type,
          roleTag: skill.roleTag,
          icon: skill.icon,
          description: skill.description,
          promptAddon: skill.promptAddon,
          builtin: true,
          builtinRole: true,
          enabled: true,
          updatedAt: new Date().toISOString(),
        }, null, 2), 'utf8');
      }
    }
    ensured.push(skill.id);
  }
  return ensured;
}

function listExtensions(extensionsDir) {
  if (!extensionsDir || !fs.existsSync(extensionsDir)) return [];
  const entries = fs.readdirSync(extensionsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  const out = [];
  for (const d of entries) {
    const extPath = path.join(extensionsDir, d.name);
    const manifestPath = path.join(extPath, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      let widgetHtml = '';
      if (manifest.widgetFile && fs.existsSync(path.join(extPath, manifest.widgetFile))) {
        widgetHtml = fs.readFileSync(path.join(extPath, manifest.widgetFile), 'utf8').slice(0, 60000);
      }
      out.push({
        id: manifest.id || d.name,
        name: manifest.name || d.name,
        version: manifest.version || '1.0.0',
        type: manifest.type || 'magic_widget', // 'magic_widget' | 'ingest_adapter' | 'render_skill' | 'agent_skill'
        roleTag: manifest.roleTag || '',
        icon: manifest.icon || '',
        builtin: Boolean(manifest.builtin),
        builtinRole: Boolean(manifest.builtinRole),
        description: manifest.description || '',
        promptAddon: manifest.promptAddon || '',
        widgetHtml,
        enabled: manifest.enabled !== false,
        dir: extPath,
      });
    } catch (err) {
      out.push({
        id: d.name,
        name: d.name,
        type: 'broken',
        enabled: false,
        error: `manifest.json 解析失败：${err.message}`,
        dir: extPath,
      });
    }
  }
  return out;
}

function installExtension(extensionsDir, { id, name, type = 'magic_widget', description = '', promptAddon = '', widgetHtml = '', scriptCode = '' }) {
  ensureDir(extensionsDir);
  const safeId = String(id || `ext-${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '-');
  const targetDir = path.join(extensionsDir, safeId);
  ensureDir(targetDir);

  const manifest = {
    id: safeId,
    name: name || safeId,
    version: '1.0.0',
    type,
    description,
    promptAddon,
    enabled: true,
    updatedAt: new Date().toISOString(),
  };

  if (widgetHtml) {
    manifest.widgetFile = 'widget.html';
    fs.writeFileSync(path.join(targetDir, 'widget.html'), String(widgetHtml), 'utf8');
  }
  if (scriptCode) {
    manifest.entryFile = 'index.cjs';
    fs.writeFileSync(path.join(targetDir, 'index.cjs'), String(scriptCode), 'utf8');
  }

  fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return { ok: true, id: safeId, dir: targetDir, manifest };
}

function toggleExtension(extensionsDir, id, enabled) {
  const manifestPath = path.join(extensionsDir, String(id || ''), 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`找不到扩展：${id}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.enabled = Boolean(enabled);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return { ok: true, id, enabled: manifest.enabled };
}

function removeExtension(extensionsDir, id) {
  const safeId = path.basename(String(id || ''));
  const target = path.join(extensionsDir, safeId);
  if (safeId && fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
    return { ok: true };
  }
  return { ok: false, error: '插件不存在' };
}

function loadEnabledRuntimeAdapters(extensionsDir, { registerIngestAdapter, registerRenderSkill } = {}) {
  const list = listExtensions(extensionsDir);
  const loaded = [];
  for (const ext of list) {
    if (!ext.enabled || ext.type === 'broken') continue;
    const entryPath = path.join(ext.dir, 'index.cjs');
    if (fs.existsSync(entryPath)) {
      try {
        delete require.cache[require.resolve(entryPath)];
        const mod = require(entryPath);
        if (ext.type === 'ingest_adapter' && typeof registerIngestAdapter === 'function' && mod?.match && mod?.ingest) {
          registerIngestAdapter({ id: ext.id, ...mod });
          loaded.push(ext.id);
        } else if (ext.type === 'render_skill' && typeof registerRenderSkill === 'function' && typeof mod?.render === 'function') {
          registerRenderSkill(ext.id, mod.render);
          loaded.push(ext.id);
        }
      } catch {
        // 隔离单插件异常不影响宿主程序启动
      }
    }
  }
  return { extensions: list, loadedAdapters: loaded };
}

module.exports = {
  BUILT_IN_DIRECTOR_SKILLS,
  ensureBuiltInDirectorSkills,
  listExtensions,
  installExtension,
  toggleExtension,
  removeExtension,
  loadEnabledRuntimeAdapters,
};
