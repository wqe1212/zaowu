import React from 'react';

export const NAV_GROUPS = [
  {
    group: '基础与创作',
    groupKey: 'settings.group.basic',
    items: [
      { id: 'general', icon: 'sliders-horizontal', label: '常规与外观', labelKey: 'settings.nav.general' },
      { id: 'model', icon: 'cpu', label: '模型与服务商', labelKey: 'settings.nav.model' },
      { id: 'agent', icon: 'zw-agent', label: '创作偏好与规则', labelKey: 'settings.nav.agent' },
    ],
  },
  {
    group: '连接与团队',
    groupKey: 'settings.group.connect',
    items: [
      { id: 'ext', icon: 'puzzle', label: '扩展与外部资料', labelKey: 'settings.nav.ext' },
      { id: 'team', icon: 'users', label: '团队协同', labelKey: 'settings.nav.team' },
    ],
  },
  {
    group: '系统',
    groupKey: 'settings.group.system',
    items: [
      { id: 'about', icon: 'heart', label: '关于与高级', labelKey: 'settings.nav.about' },
    ],
  },
];

export function getNavGroups(t) {
  if (typeof t !== 'function') return NAV_GROUPS;
  return NAV_GROUPS.map((g) => ({
    group: t(g.groupKey) || g.group,
    items: g.items.map((it) => ({
      id: it.id,
      icon: it.icon,
      label: t(it.labelKey) || it.label,
    })),
  }));
}

export const SHORTCUTS_LIST = [
  ['命令面板', 'Ctrl K'],
  ['新建对话', 'Ctrl N'],
  ['打开 / 收起专家画布', 'Ctrl ['],
  ['打开 / 收起无限画布', 'Ctrl ]'],
  ['切换侧栏', 'Ctrl B'],
  ['保存 SOP', 'Ctrl S'],
  ['新增节点（画布内）', '双击空白'],
  ['重命名节点', '双击标题'],
  ['3D 导演台 · 移动 / 旋转 / 缩放', 'W / E / R'],
  ['3D 导演台 · 预演', '空格'],
  ['关闭弹窗 / 退出导演台', 'Esc'],
];

export const FONT_SIZE_OPTIONS = [
  { id: 'compact', label: '紧凑 (92%)' },
  { id: 'standard', label: '标准 (100%)' },
  { id: 'comfortable', label: '舒适大号 (108%)' },
  { id: 'large', label: '极大字号 (116%)' },
];

export function getFontSizeOptions(language = 'zh-CN') {
  if (language === 'en-US') {
    return [
      { id: 'compact', label: 'Compact (92%)' },
      { id: 'standard', label: 'Standard (100%)' },
      { id: 'comfortable', label: 'Comfortable (108%)' },
      { id: 'large', label: 'Large (116%)' },
    ];
  }
  return FONT_SIZE_OPTIONS;
}

export const THINKING_DISPLAY_OPTIONS = [
  { id: 'collapsed', label: '默认折叠' },
  { id: 'summary', label: '摘要展示' },
  { id: 'expanded', label: '全文展开' },
];

export function getThinkingDisplayOptions(language = 'zh-CN') {
  if (language === 'en-US') {
    return [
      { id: 'collapsed', label: 'Collapsed' },
      { id: 'summary', label: 'Summary' },
      { id: 'expanded', label: 'Expanded' },
    ];
  }
  return THINKING_DISPLAY_OPTIONS;
}

export const STATUS_LEGEND = [
  { cls: 'zw-dot-think', text: '琥珀 · 思考推理' },
  { cls: 'zw-dot-tool', text: '海蓝 · 工具调度' },
  { cls: 'zw-dot-compose', text: '靛紫 · 渲染出片' },
  { cls: 'zw-dot-ok', text: '翡翠 · 执行就绪' },
  { cls: 'zw-dot-err', text: '珊瑚 · 中止异常' },
];

export function getStatusLegend(language = 'zh-CN') {
  if (language === 'en-US') {
    return [
      { cls: 'zw-dot-think', text: 'Amber · Thinking' },
      { cls: 'zw-dot-tool', text: 'Blue · Tools' },
      { cls: 'zw-dot-compose', text: 'Violet · Render' },
      { cls: 'zw-dot-ok', text: 'Emerald · Ready' },
      { cls: 'zw-dot-err', text: 'Coral · Stopped/Error' },
    ];
  }
  return STATUS_LEGEND;
}

export function renderSwitch(checked, onChange, disabled = false) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      disabled={disabled}
      className={`zw-sw${checked ? '' : ' off'}`}
      onClick={() => !disabled && onChange(!checked)}
    />
  );
}
