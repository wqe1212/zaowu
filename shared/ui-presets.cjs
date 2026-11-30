'use strict';
/**
 * 造物 UI 分层入口、昼夜自定义主题、积木魔方与 Agent 偏好持久化规范。
 * 已移除写死的 thinkingDepth 手动挡，改为由模型能力真实探测驱动。
 */

const DEFAULT_BLOCKS = {
  directorPanel: true,
  expertCanvas: true,
  infiniteCanvas: true,
  employeeForm: true,
  teamSync: false,
  modelHub: true,
  sopPortal: true,
  themeSwitcher: true,
  giftCode: true,
};

const TIER_PRESETS = {
  lite: {
    id: 'lite',
    name: 'AIGC 创作',
    subtitle: '极简对话 · 零门槛直出成片',
    badge: '轻量推荐',
    description: '打开即居全屏「造物 Agent」对话，按需要一键导引进入画布或直接出片。',
    defaultView: 'agent',
    blocks: {
      directorPanel: true,
      expertCanvas: false,
      infiniteCanvas: false,
      employeeForm: true,
      teamSync: false,
      modelHub: true,
      sopPortal: true,
      themeSwitcher: true,
      giftCode: true,
    },
  },
  pro: {
    id: 'pro',
    name: '高阶 AIGC 创作',
    subtitle: '造物 Agent + 专家流程画布 + 无限画布（3D 导演台）',
    badge: '导演主推',
    description: '居中全屏 Agent 对话起步，按任务导引进入专家画布排流程或无限画布 3D 摆机位。',
    defaultView: 'agent',
    blocks: {
      directorPanel: true,
      expertCanvas: true,
      infiniteCanvas: true,
      employeeForm: true,
      teamSync: false,
      modelHub: true,
      sopPortal: true,
      themeSwitcher: true,
      giftCode: true,
    },
  },
  enterprise: {
    id: 'enterprise',
    name: '企业超高阶 AIGC 创作',
    subtitle: '全能力双画布 + 局域网/服务器协同 + 高阶魔方',
    badge: '团队与企业',
    description: '面向成熟团队与极客：开放全部画布组件、多人局域网/私有服务器接力与魔方自由排版。',
    defaultView: 'agent',
    blocks: {
      directorPanel: true,
      expertCanvas: true,
      infiniteCanvas: true,
      employeeForm: true,
      teamSync: true,
      modelHub: true,
      sopPortal: true,
      themeSwitcher: true,
      giftCode: true,
    },
  },
};

const UI_BLOCK_META = [
  { key: 'directorPanel', label: '造物 Agent 总控台', desc: '居中全屏首屏 / 任意缩放拖拽浮窗，调度全部画布、资料与编码任务' },
  { key: 'expertCanvas', label: '专家工作流画布', desc: '节点式 SOP 流程编排、环节自定义岗位与驳回打回闭环' },
  { key: 'infiniteCanvas', label: 'AIGC 无限画布（含 3D 导演台）', desc: '自由排布参考图、多版视觉对比与商业双视图 3D 运镜导演台' },
  { key: 'employeeForm', label: '发起与审批（员工填单）', desc: '收拢进设置菜单，也可单独放回积木或顶栏用于一键发起工单' },
  { key: 'sopPortal', label: 'SOP 门户与社区市场入口', desc: '新建空白 SOP、本地/URL 导入与零成本 GitHub 社区市场' },
  { key: 'teamSync', label: '团队与企业协同（局域网 / 服务器）', desc: '开启多人局域网房或接入企业服务器、海量岗位待办收件箱' },
  { key: 'modelHub', label: '服务商与本机引擎设置', desc: '管理 ACP 助手、API 服务商、创作槽位、额度账本与本机 FFmpeg' },
  { key: 'themeSwitcher', label: '昼夜主题与自定义色彩快捷切换', desc: '沉浸暗夜模式（Dark Mode）与自定义品牌主题强调色' },
  { key: 'giftCode', label: '公益共创码（默认展示）', desc: '轻巧常显于右上角，支持公益共创码核验与权益查看' },
];

const MAGIC_CUBE_ATOMS = [
  { atomId: 'atom_review_inbox', title: '发起与审批待办收件箱', kind: 'workflow', defaultZone: 'left', defaultSize: { w: 3, h: 4 } },
  { atomId: 'atom_mini_3d', title: '3D 机位快捷预览窗', kind: 'stage3d', defaultZone: 'left', defaultSize: { w: 4, h: 4 } },
  { atomId: 'atom_theater', title: '1080P 成片实时放映厅', kind: 'media', defaultZone: 'left', defaultSize: { w: 4, h: 4 } },
  { atomId: 'atom_context_drop', title: '外部文档 / 文件夹 / 网页直投盒', kind: 'data', defaultZone: 'left', defaultSize: { w: 3, h: 3 } },
  { atomId: 'atom_theme_bar', title: '昼夜模式与色板调节条', kind: 'tool', defaultZone: 'top', defaultSize: { w: 2, h: 1 } },
  { atomId: 'atom_notes', title: '导演灵感便签板', kind: 'note', defaultZone: 'left', defaultSize: { w: 3, h: 3 } },
];

const DEFAULT_MAGIC_CUBE = {
  enabled: false,
  editMode: false,
  activeRecipeName: '官方精简布局',
  items: [],
  recipes: [],
};

const THEME_ACCENTS = [
  { name: '墨青（默认）', value: '#2C6E69' },
  { name: '经典蓝', value: '#007AFF' },
  { name: '星云紫', value: '#5E5CE6' },
  { name: '翡翠青', value: '#0D9488' },
  { name: '琥珀金', value: '#D97706' },
  { name: '珊瑚红', value: '#E11D48' },
];

function defaultThemePrefs() {
  return {
    mode: 'light',
    accent: '#2C6E69',
    fontSize: 'standard',
  };
}

function defaultAgentPrefs() {
  return {
    chatMode: 'agent', // 'agent' | 'plan' | 'ask'
    permissionMode: 'auto', // 'ask' | 'auto' | 'allow_all'
    pulseEffect: false,
    useRouterWorker: true,
    thinkingDisplay: 'collapsed', // 'collapsed' | 'summary' | 'expanded'
    translateThinkingToZh: true,
    videoRoute: 'model', // 'model' | 'llm'
    devSourceMode: false,
    sourceRepoDir: '',
  };
}

function defaultUserProfile() {
  return {
    name: '',
    role: '',
    globalRules: '',
  };
}

function defaultIdeLayout() {
  return {
    layoutMode: 'centered',
    autoSlideCanvas: true,
    startupView: 'last',
    sidebarOpen: false,
    leftWidth: 268,
    rightWidth: 348,
    leftCollapsed: false,
    rightCollapsed: false,
  };
}

function defaultAgentWindow() {
  return {
    floatX: null,
    floatY: null,
    floatW: 430,
    floatH: 640,
  };
}

function defaultUiPrefs() {
  return {
    language: 'zh-CN',
    tier: 'pro',
    onboarded: false,
    muteHints: false,
    dismissedHints: [],
    blocks: { ...TIER_PRESETS.pro.blocks },
    themePrefs: defaultThemePrefs(),
    agentPrefs: defaultAgentPrefs(),
    userProfile: defaultUserProfile(),
    ideLayout: defaultIdeLayout(),
    agentWindow: defaultAgentWindow(),
    magicCube: JSON.parse(JSON.stringify(DEFAULT_MAGIC_CUBE)),
  };
}

function normalizeUiPrefs(raw, patch) {
  const base = defaultUiPrefs();
  const cur = (raw && typeof raw === 'object') ? raw : {};
  const allowedAtoms = new Set(MAGIC_CUBE_ATOMS.map((a) => a.atomId));
  const legacyAliasMap = { node_palette: 'atom_context_drop', run_progress: 'atom_review_inbox', theme_quick: 'atom_theme_bar' };
  const seenAtomIds = new Set();
  const cleanMagicItems = [];
  if (Array.isArray(cur.magicCube?.items)) {
    for (const it of cur.magicCube.items) {
      if (!it || !it.atomId) continue;
      const canonId = legacyAliasMap[it.atomId] || it.atomId;
      if (!allowedAtoms.has(canonId) && !String(canonId).startsWith('ext:')) continue;
      if (seenAtomIds.has(canonId)) continue;
      seenAtomIds.add(canonId);
      cleanMagicItems.push({ ...it, atomId: canonId });
    }
  }
  let next = {
    language: ['zh-CN', 'en-US'].includes(cur.language) ? cur.language : 'zh-CN',
    tier: TIER_PRESETS[cur.tier] ? cur.tier : base.tier,
    onboarded: Boolean(cur.onboarded),
    muteHints: Boolean(cur.muteHints),
    dismissedHints: Array.isArray(cur.dismissedHints) ? cur.dismissedHints.filter((x) => typeof x === 'string') : [],
    blocks: { ...DEFAULT_BLOCKS, ...(cur.blocks || {}), giftCode: true },
    themePrefs: {
      mode: ['light', 'dark', 'system'].includes(cur.themePrefs?.mode) ? cur.themePrefs.mode : 'light',
      accent: typeof cur.themePrefs?.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(cur.themePrefs.accent) ? cur.themePrefs.accent : '#2C6E69',
      fontSize: ['compact', 'standard', 'comfortable', 'large'].includes(cur.themePrefs?.fontSize) ? cur.themePrefs.fontSize : 'standard',
    },
    agentPrefs: {
      chatMode: ['agent', 'plan', 'ask'].includes(cur.agentPrefs?.chatMode) ? cur.agentPrefs.chatMode : 'agent',
      permissionMode: ['ask', 'auto', 'allow_all'].includes(cur.agentPrefs?.permissionMode) ? cur.agentPrefs.permissionMode : 'auto',
      pulseEffect: Boolean(cur.agentPrefs?.pulseEffect),
      useRouterWorker: cur.agentPrefs?.useRouterWorker !== false,
      thinkingDisplay: ['collapsed', 'summary', 'expanded'].includes(cur.agentPrefs?.thinkingDisplay) ? cur.agentPrefs.thinkingDisplay : 'collapsed',
      translateThinkingToZh: cur.agentPrefs?.translateThinkingToZh !== false,
      videoRoute: ['model', 'llm'].includes(cur.agentPrefs?.videoRoute) ? cur.agentPrefs.videoRoute : 'model',
      devSourceMode: Boolean(cur.agentPrefs?.devSourceMode),
      sourceRepoDir: typeof cur.agentPrefs?.sourceRepoDir === 'string' ? cur.agentPrefs.sourceRepoDir : '',
    },
    userProfile: {
      name: typeof cur.userProfile?.name === 'string' ? cur.userProfile.name : '',
      role: typeof cur.userProfile?.role === 'string' ? cur.userProfile.role : '',
      globalRules: typeof cur.userProfile?.globalRules === 'string' ? cur.userProfile.globalRules : '',
    },
    ideLayout: {
      // 废除三栏常驻，任何历史 'tri' 自动迁移为 'centered'
      layoutMode: 'centered',
      autoSlideCanvas: cur.ideLayout?.autoSlideCanvas !== false,
      startupView: ['last', 'new'].includes(cur.ideLayout?.startupView) ? cur.ideLayout.startupView : 'last',
      sidebarOpen: Boolean(cur.ideLayout?.sidebarOpen),
      leftWidth: typeof cur.ideLayout?.leftWidth === 'number' ? Math.max(210, Math.min(420, cur.ideLayout.leftWidth)) : 268,
      rightWidth: typeof cur.ideLayout?.rightWidth === 'number' ? Math.max(260, Math.min(540, cur.ideLayout.rightWidth)) : 348,
      leftCollapsed: Boolean(cur.ideLayout?.leftCollapsed),
      rightCollapsed: Boolean(cur.ideLayout?.rightCollapsed),
    },
    agentWindow: {
      floatX: typeof cur.agentWindow?.floatX === 'number' ? cur.agentWindow.floatX : null,
      floatY: typeof cur.agentWindow?.floatY === 'number' ? cur.agentWindow.floatY : null,
      floatW: typeof cur.agentWindow?.floatW === 'number' ? Math.max(320, Math.min(960, cur.agentWindow.floatW)) : 430,
      floatH: typeof cur.agentWindow?.floatH === 'number' ? Math.max(360, Math.min(1100, cur.agentWindow.floatH)) : 640,
    },
    magicCube: {
      enabled: Boolean(cur.magicCube?.enabled),
      editMode: Boolean(cur.magicCube?.editMode),
      activeRecipeName: typeof cur.magicCube?.activeRecipeName === 'string' ? cur.magicCube.activeRecipeName : '官方精简布局',
      items: cleanMagicItems,
      recipes: Array.isArray(cur.magicCube?.recipes) ? cur.magicCube.recipes : [],
    },
  };

  if (patch && typeof patch === 'object') {
    if (typeof patch.language === 'string' && ['zh-CN', 'en-US'].includes(patch.language)) {
      next.language = patch.language;
    }
    if (patch.applyTier && TIER_PRESETS[patch.applyTier]) {
      next.tier = patch.applyTier;
      next.blocks = { ...TIER_PRESETS[patch.applyTier].blocks, giftCode: true };
      next.onboarded = true;
    }
    if (typeof patch.tier === 'string' && TIER_PRESETS[patch.tier]) {
      next.tier = patch.tier;
    }
    if (typeof patch.onboarded === 'boolean') {
      next.onboarded = patch.onboarded;
    }
    if (typeof patch.muteHints === 'boolean') {
      next.muteHints = patch.muteHints;
    }
    if (Array.isArray(patch.dismissedHints)) {
      next.dismissedHints = [...new Set(patch.dismissedHints.filter((x) => typeof x === 'string'))];
    }
    if (typeof patch.dismissHintKey === 'string' && patch.dismissHintKey) {
      next.dismissedHints = [...new Set([...next.dismissedHints, patch.dismissHintKey])];
    }
    if (patch.blocks && typeof patch.blocks === 'object') {
      next.blocks = { ...next.blocks, ...patch.blocks, giftCode: true };
    }
    if (patch.themePrefs && typeof patch.themePrefs === 'object') {
      next.themePrefs = {
        mode: ['light', 'dark', 'system'].includes(patch.themePrefs.mode) ? patch.themePrefs.mode : next.themePrefs.mode,
        accent: typeof patch.themePrefs.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.themePrefs.accent)
          ? patch.themePrefs.accent
          : next.themePrefs.accent,
        fontSize: ['compact', 'standard', 'comfortable', 'large'].includes(patch.themePrefs.fontSize)
          ? patch.themePrefs.fontSize
          : next.themePrefs.fontSize,
      };
    }
    if (patch.agentPrefs && typeof patch.agentPrefs === 'object') {
      next.agentPrefs = {
        chatMode: ['agent', 'plan', 'ask'].includes(patch.agentPrefs.chatMode)
          ? patch.agentPrefs.chatMode
          : next.agentPrefs.chatMode,
        permissionMode: ['ask', 'auto', 'allow_all'].includes(patch.agentPrefs.permissionMode)
          ? patch.agentPrefs.permissionMode
          : next.agentPrefs.permissionMode,
        pulseEffect: patch.agentPrefs.pulseEffect !== undefined ? Boolean(patch.agentPrefs.pulseEffect) : next.agentPrefs.pulseEffect,
        useRouterWorker: patch.agentPrefs.useRouterWorker !== undefined ? Boolean(patch.agentPrefs.useRouterWorker) : next.agentPrefs.useRouterWorker,
        thinkingDisplay: ['collapsed', 'summary', 'expanded'].includes(patch.agentPrefs.thinkingDisplay)
          ? patch.agentPrefs.thinkingDisplay
          : next.agentPrefs.thinkingDisplay,
        translateThinkingToZh: patch.agentPrefs.translateThinkingToZh !== undefined
          ? Boolean(patch.agentPrefs.translateThinkingToZh)
          : next.agentPrefs.translateThinkingToZh,
        videoRoute: ['model', 'llm'].includes(patch.agentPrefs.videoRoute)
          ? patch.agentPrefs.videoRoute
          : (next.agentPrefs.videoRoute || 'model'),
        devSourceMode: patch.agentPrefs.devSourceMode !== undefined ? Boolean(patch.agentPrefs.devSourceMode) : next.agentPrefs.devSourceMode,
        sourceRepoDir: typeof patch.agentPrefs.sourceRepoDir === 'string' ? patch.agentPrefs.sourceRepoDir.trim() : next.agentPrefs.sourceRepoDir,
      };
    }
    if (patch.userProfile && typeof patch.userProfile === 'object') {
      next.userProfile = {
        name: typeof patch.userProfile.name === 'string' ? patch.userProfile.name.slice(0, 60) : next.userProfile.name,
        role: typeof patch.userProfile.role === 'string' ? patch.userProfile.role.slice(0, 80) : next.userProfile.role,
        globalRules: typeof patch.userProfile.globalRules === 'string' ? patch.userProfile.globalRules.slice(0, 4000) : next.userProfile.globalRules,
      };
    }
    if (patch.ideLayout && typeof patch.ideLayout === 'object') {
      next.ideLayout = {
        layoutMode: 'centered',
        autoSlideCanvas: patch.ideLayout.autoSlideCanvas !== undefined ? Boolean(patch.ideLayout.autoSlideCanvas) : next.ideLayout.autoSlideCanvas,
        startupView: ['last', 'new'].includes(patch.ideLayout.startupView) ? patch.ideLayout.startupView : next.ideLayout.startupView,
        sidebarOpen: patch.ideLayout.sidebarOpen !== undefined ? Boolean(patch.ideLayout.sidebarOpen) : next.ideLayout.sidebarOpen,
        leftWidth: typeof patch.ideLayout.leftWidth === 'number' ? Math.max(210, Math.min(420, patch.ideLayout.leftWidth)) : next.ideLayout.leftWidth,
        rightWidth: typeof patch.ideLayout.rightWidth === 'number' ? Math.max(260, Math.min(540, patch.ideLayout.rightWidth)) : next.ideLayout.rightWidth,
        leftCollapsed: patch.ideLayout.leftCollapsed !== undefined ? Boolean(patch.ideLayout.leftCollapsed) : next.ideLayout.leftCollapsed,
        rightCollapsed: patch.ideLayout.rightCollapsed !== undefined ? Boolean(patch.ideLayout.rightCollapsed) : next.ideLayout.rightCollapsed,
      };
    }
    if (patch.agentWindow && typeof patch.agentWindow === 'object') {
      next.agentWindow = {
        floatX: patch.agentWindow.floatX === null ? null : (typeof patch.agentWindow.floatX === 'number' ? patch.agentWindow.floatX : next.agentWindow.floatX),
        floatY: patch.agentWindow.floatY === null ? null : (typeof patch.agentWindow.floatY === 'number' ? patch.agentWindow.floatY : next.agentWindow.floatY),
        floatW: typeof patch.agentWindow.floatW === 'number' ? Math.max(320, Math.min(960, patch.agentWindow.floatW)) : next.agentWindow.floatW,
        floatH: typeof patch.agentWindow.floatH === 'number' ? Math.max(360, Math.min(1100, patch.agentWindow.floatH)) : next.agentWindow.floatH,
      };
    }
    if (patch.magicCube && typeof patch.magicCube === 'object') {
      const nextItems = Array.isArray(patch.magicCube.items)
        ? patch.magicCube.items.filter((it) => it && (allowedAtoms.has(it.atomId) || String(it.atomId || '').startsWith('ext:')))
        : next.magicCube.items;
      next.magicCube = {
        ...next.magicCube,
        ...patch.magicCube,
        items: nextItems,
        recipes: Array.isArray(patch.magicCube.recipes) ? patch.magicCube.recipes : next.magicCube.recipes,
      };
    }
    // 防止所有主工作区视图被同时关闭
    if (!next.blocks.expertCanvas && !next.blocks.infiniteCanvas && !next.blocks.employeeForm) {
      next.blocks.employeeForm = true;
    }
  }
  return next;
}

module.exports = {
  DEFAULT_BLOCKS,
  TIER_PRESETS,
  UI_BLOCK_META,
  MAGIC_CUBE_ATOMS,
  DEFAULT_MAGIC_CUBE,
  THEME_ACCENTS,
  defaultThemePrefs,
  defaultAgentPrefs,
  defaultUserProfile,
  defaultIdeLayout,
  defaultAgentWindow,
  defaultUiPrefs,
  normalizeUiPrefs,
};
