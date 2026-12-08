import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Box,
  Brain,
  Check,
  ChevronDown,
  CircleCheck,
  Clapperboard,
  ClipboardCheck,
  Clock,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Folder,
  Globe,
  Heart,
  History,
  Image,
  KeyRound,
  Keyboard,
  Layers,
  LayoutGrid,
  ListChecks,
  Lock,
  Maximize2,
  MessageSquare,
  Mic,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Paperclip,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Search,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Sun,
  Terminal,
  Trash2,
  TriangleAlert,
  Type,
  Upload,
  UserRound,
  Users,
  Video,
  Workflow,
  X,
} from 'lucide-react';
import { BrandLockup, BrandMark, BrandTile, BRAND_META } from './BrandMark.jsx';
import { BrandIconAgent, BrandIconExpert, BrandIconInfinite } from './icons-extra.jsx';
import { NODE_KIND_META } from '../constants.js';

const COLOR_TOKENS = [
  ['--bg', '画布底色'],
  ['--surface', '卡片表面'],
  ['--surface-2', '次级表面'],
  ['--surface-3', '三层填充'],
  ['--text', '主文本'],
  ['--text-2', '次文本'],
  ['--text-3', '辅助文本'],
  ['--ink', '主按钮底'],
  ['--accent', '主强调色 · 墨青'],
  ['--warm', '人文点缀 · 陶暖'],
  ['--ok', '就绪状态'],
  ['--warn', '等待/审核'],
  ['--err', '异常/中止'],
];

const LUCIDE_SHOWCASE = [
  ['panel-left', PanelLeft],
  ['panel-right', PanelRight],
  ['plus', Plus],
  ['search', Search],
  ['settings', Settings],
  ['history', History],
  ['message-square', MessageSquare],
  ['paperclip', Paperclip],
  ['folder', Folder],
  ['file-text', FileText],
  ['brain', Brain],
  ['cpu', Cpu],
  ['book-open', BookOpen],
  ['image', Image],
  ['video', Video],
  ['mic', Mic],
  ['clapperboard', Clapperboard],
  ['film', Film],
  ['clipboard-check', ClipboardCheck],
  ['workflow', Workflow],
  ['box', Box],
  ['layers', Layers],
  ['layout-grid', LayoutGrid],
  ['sliders', SlidersHorizontal],
  ['keyboard', Keyboard],
  ['palette', Palette],
  ['type', Type],
  ['shield-check', ShieldCheck],
  ['key-round', KeyRound],
  ['users', Users],
  ['user-round', UserRound],
  ['puzzle', Puzzle],
  ['globe', Globe],
  ['terminal', Terminal],
  ['play', Play],
  ['square', Square],
  ['send', Send],
  ['save', Save],
  ['refresh-cw', RefreshCw],
  ['rotate-ccw', RotateCcw],
  ['copy', Copy],
  ['download', Download],
  ['upload', Upload],
  ['scissors', Scissors],
  ['eye', Eye],
  ['list-checks', ListChecks],
  ['clock', Clock],
  ['lock', Lock],
  ['circle-check', CircleCheck],
  ['triangle-alert', TriangleAlert],
  ['check', Check],
  ['x', X],
  ['trash-2', Trash2],
  ['external-link', ExternalLink],
  ['maximize-2', Maximize2],
  ['chevron-down', ChevronDown],
  ['arrow-right', ArrowRight],
  ['heart', Heart],
];

const TYPE_STEPS = [
  ['--fs-40', '40px', '主视觉大标题（造物 ZaoWu）'],
  ['--fs-28', '28px', '空状态 Hero 引导标题'],
  ['--fs-20', '20px', '弹层页面标题 / 表单标题'],
  ['--fs-16', '16px', '卡片主标题 / 模块标题'],
  ['--fs-14', '14px', '正文、对话流与输入框基准字号'],
  ['--fs-13', '13px', '面板控件、按钮、标签与次级正文'],
  ['--fs-12', '12px', '状态胶囊、面包屑与节点标签'],
  ['--fs-11', '11px', '键盘快捷键标记、时间戳与计数角标'],
];

const RADIUS_STEPS = [
  ['--r-sm', '6px', '微控件与快捷键'],
  ['--r-md', '10px', '按钮与输入框'],
  ['--r-lg', '14px', '画布卡与表单卡片'],
  ['--r-xl', '20px', '主输入盒与大弹层'],
  ['--r-pill', '999px', '动态岛胶囊与标签'],
];

export default function DesignSystemShowcase({ themeMode, onToggleTheme, onBack }) {
  const [segVal, setSegVal] = useState('auto');
  const [switchOn, setSwitchOn] = useState(true);
  const [inputVal, setInputVal] = useState('给独居老人留一盏灯 · 30 秒情绪短片');
  const [sampleToast, setSampleToast] = useState('');
  const [springOpen, setSpringOpen] = useState(false);

  return (
    <div className="zw-showcase" data-testid="design-system-showcase">
      <header className="zw-sc-head">
        <div className="zw-sc-head-l">
          <button type="button" className="zw-btn ghost sm" onClick={onBack}>
            <ArrowLeft size={15} strokeWidth={1.6} />
            <span>返回工作台</span>
          </button>
          <span className="zw-sc-sep" />
          <BrandTile size={28} />
          <div>
            <h1>造物 ZaoWu · v3 设计系统展示页</h1>
            <p>M1 阶段集中验收：色板 Tokens / 离线字体 / 图标规范 / 唯一标识「开物」/ 基础交互控件</p>
          </div>
        </div>
        <div className="zw-sc-head-r">
          <span className="zw-badge ok">
            <CircleCheck size={12} strokeWidth={1.6} />
            <span>当前模式：{themeMode === 'dark' ? '沉浸暗夜' : '清透浅色'}</span>
          </span>
          <button type="button" className="zw-btn sm" onClick={onToggleTheme} data-testid="showcase-theme-toggle">
            {themeMode === 'dark' ? <Sun size={14} strokeWidth={1.6} /> : <Moon size={14} strokeWidth={1.6} />}
            <span>{themeMode === 'dark' ? '切至浅色' : '切至暗夜'}</span>
          </button>
        </div>
      </header>

      <div className="zw-sc-body">
        {/* 1. 全局唯一品牌标志：方向 B「开物」 */}
        <section className="zw-sc-sec">
          <div className="zw-sc-sec-hd">
            <h2>01 · 全局唯一品牌标志：方向 B「{BRAND_META.name} · {BRAND_META.en}」</h2>
            <span>{BRAND_META.tagline}</span>
          </div>
          <div className="zw-sc-brand-grid">
            <div className="zw-sc-card">
              <span className="zw-sc-cap">应用图标瓷砖（多尺寸高清校验）</span>
              <div className="zw-sc-logo-row">
                {[16, 20, 24, 30, 44, 64, 96].map((sz) => (
                  <div key={sz} className="zw-sc-px">
                    <BrandTile size={sz} />
                    <span>{sz}px</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="zw-sc-card">
              <span className="zw-sc-cap">纯单色图形标与转曲组合标（浅/深自适应）</span>
              <div className="zw-sc-logo-row">
                <BrandMark size={16} />
                <BrandMark size={24} />
                <BrandMark size={36} />
                <BrandLockup height={28} />
                <BrandLockup height={40} />
              </div>
            </div>
          </div>
        </section>

        {/* 2. 核心色板与节点类别色 */}
        <section className="zw-sc-sec">
          <div className="zw-sc-sec-hd">
            <h2>02 · 语义色板与 8 类低饱和节点色（B-01 / B-05）</h2>
            <span>全仓组件零写死十六进制，全部引用 CSS Tokens</span>
          </div>
          <div className="zw-sc-swatch-grid">
            {COLOR_TOKENS.map(([cssVar, label]) => (
              <div key={cssVar} className="zw-sc-swatch">
                <i style={{ background: `var(${cssVar})` }} />
                <div>
                  <b>{label}</b>
                  <code className="mono">{cssVar}</code>
                </div>
              </div>
            ))}
          </div>
          <div className="zw-sc-kind-grid">
            {Object.entries(NODE_KIND_META).map(([key, meta]) => (
              <div key={key} className="zw-sc-kind-card" style={{ borderTopColor: meta.color }}>
                <span className="zw-sc-kind-dot" style={{ background: meta.color }} />
                <div>
                  <b>{meta.label}</b>
                  <code className="mono">--k-{key}</code>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 3. 字体、字号阶梯、间距与圆角动效 */}
        <section className="zw-sc-sec">
          <div className="zw-sc-sec-hd">
            <h2>03 · 离线字体、字号阶梯、圆角与弹性动效（B-02 / B-03 / B-04）</h2>
            <span>已内置 Inter + Geist Mono（WOFF），中文走思源黑体系统兜底链</span>
          </div>
          <div className="zw-sc-split">
            <div className="zw-sc-card">
              <span className="zw-sc-cap">字号阶梯（11px – 40px）</span>
              <div className="zw-sc-type-list">
                {TYPE_STEPS.map(([cssVar, px, desc]) => (
                  <div key={cssVar} className="zw-sc-type-row">
                    <code className="mono">{px}</code>
                    <span style={{ fontSize: `var(${cssVar})`, lineHeight: 1.35 }}>{desc}</span>
                  </div>
                ))}
                <div className="zw-sc-type-row">
                  <code className="mono">Mono</code>
                  <span className="mono" style={{ fontSize: 'var(--fs-13)' }}>
                    ffmpeg -i input.mp4 · ZW26-DEMO-2026-LAMP · 00:38 / 1080P
                  </span>
                </div>
              </div>
            </div>
            <div className="zw-sc-card">
              <span className="zw-sc-cap">圆角规范与 Spring 560ms 动效验证</span>
              <div className="zw-sc-rad-row">
                {RADIUS_STEPS.map(([cssVar, px, desc]) => (
                  <div key={cssVar} className="zw-sc-rad-box" style={{ borderRadius: `var(${cssVar})` }}>
                    <b>{px}</b>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
              <div className="zw-sc-motion-box">
                <div className="zw-sc-motion-hd">
                  <span>--ease-spring (560ms cubic-bezier(.32,.72,0,1))</span>
                  <button type="button" className="zw-btn sm" onClick={() => setSpringOpen((v) => !v)}>
                    {springOpen ? '收起弹性条' : '测试弹性推开'}
                  </button>
                </div>
                <div className="zw-sc-motion-track">
                  <div className={`zw-sc-motion-bar${springOpen ? ' is-open' : ''}`}>
                    <span>{springOpen ? '已展开（44%）' : '收起态'}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 4. 图标系统矩阵 */}
        <section className="zw-sc-sec">
          <div className="zw-sc-sec-hd">
            <h2>04 · 品牌自定义图标（3 项）+ Lucide 标准线型图标（B-07 / B-08 / B-11）</h2>
            <span>统一 1.6px 线宽；全仓零 Emoji、零闪电、零旧手绘路径</span>
          </div>
          <div className="zw-sc-card">
            <div className="zw-sc-brand-icons">
              <div className="zw-sc-icon-chip is-brand">
                <BrandIconAgent size={18} />
                <span>zw-agent（造物 Agent）</span>
              </div>
              <div className="zw-sc-icon-chip is-brand">
                <BrandIconExpert size={18} />
                <span>zw-expert（专家画布）</span>
              </div>
              <div className="zw-sc-icon-chip is-brand">
                <BrandIconInfinite size={18} />
                <span>zw-infinite（无限画布）</span>
              </div>
            </div>
            <div className="zw-sc-icon-grid">
              {LUCIDE_SHOWCASE.map(([name, Comp]) => (
                <div key={name} className="zw-sc-icon-item">
                  <Comp size={16} strokeWidth={1.6} />
                  <span className="mono">{name}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 5. 基础交互组件与状态矩阵 */}
        <section className="zw-sc-sec">
          <div className="zw-sc-sec-hd">
            <h2>05 · 基础交互控件与状态矩阵（G-07 悬停 / 按下 / 禁用 / 聚焦）</h2>
            <span>支持键盘 Tab 焦点导航</span>
          </div>
          <div className="zw-sc-split">
            <div className="zw-sc-card">
              <span className="zw-sc-cap">按钮、徽章、快捷键与状态指示灯</span>
              <div className="zw-sc-ctrl-row">
                <button type="button" className="zw-btn pri" onClick={() => setSampleToast('已触发主按钮动作')}>
                  <Check size={14} strokeWidth={1.6} />
                  <span>主操作按钮</span>
                </button>
                <button type="button" className="zw-btn" onClick={() => setSampleToast('已触发次按钮动作')}>
                  <Layers size={14} strokeWidth={1.6} />
                  <span>次按钮</span>
                </button>
                <button type="button" className="zw-btn ghost">
                  <span>幽灵按钮</span>
                </button>
                <button type="button" className="zw-btn danger">
                  <Trash2 size={14} strokeWidth={1.6} />
                  <span>危险移除</span>
                </button>
                <button type="button" className="zw-btn pri" disabled>
                  <span>禁用状态</span>
                </button>
              </div>
              <div className="zw-sc-ctrl-row">
                <span className="zw-badge">默认标签</span>
                <span className="zw-badge acc">墨青推荐</span>
                <span className="zw-badge ok">已完成 · 1080P</span>
                <span className="zw-badge warn">等待人工拍板</span>
                <span className="zw-badge err">校验异常</span>
                <kbd className="zw-kbd">Ctrl K</kbd>
                <kbd className="zw-kbd">Ctrl [</kbd>
              </div>
              <div className="zw-sc-ctrl-row">
                <span className="zw-dot is-warn">思考推理中</span>
                <span className="zw-dot is-info">工具调度中</span>
                <span className="zw-dot is-llm">渲染出片中</span>
                <span className="zw-dot is-ok">任务已完成</span>
                <span className="zw-dot is-err">中止 / 报错</span>
              </div>
            </div>

            <div className="zw-sc-card">
              <span className="zw-sc-cap">输入框、开关、分段选择器与提示条</span>
              <div className="zw-sc-form-col">
                <input
                  type="text"
                  className="zw-inp"
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value)}
                  aria-label="示例项目标题"
                />
                <div className="zw-sc-ctrl-row">
                  <div className="zw-seg" role="group" aria-label="授权模式">
                    {[
                      ['ask', '逐次询问'],
                      ['auto', 'Auto 审批'],
                      ['full', '全自动'],
                    ].map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        className={segVal === k ? 'on' : ''}
                        onClick={() => setSegVal(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={switchOn}
                    aria-label="测试开关"
                    className={`zw-sw${switchOn ? '' : ' off'}`}
                    onClick={() => setSwitchOn((v) => !v)}
                  />
                </div>
                {sampleToast && (
                  <div className="zw-banner ok" role="status">
                    <CircleCheck size={14} strokeWidth={1.6} />
                    <span>{sampleToast}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
