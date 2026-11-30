'use strict';
/**
 * 零服务器预算 · SOP 插件新建、URL导入与 GitHub 开源社区市场服务（M5.4）：
 *   - 浏览与安装：直读 GitHub 公开仓库索引 / Issue 插件清单，免登录、零服务器费用
 *   - 投稿与点赞：生成预填好的 GitHub Issue / PR 提交链接与直接跳转点赞（Reaction +1 / Star）
 *   - 本地新建：支持快速新建干净自定义空白 SOP 工作流
 */
const fs = require('fs');
const path = require('path');
const schema = require('../../shared/sop-schema.cjs');
const sopRepo = require('./sop-repo.cjs');

const DEFAULT_REPO_SLUG = 'wqe1212/zaowu';

/** 当无网络或仓库尚未发布远端 registry.json 时提供的轻量内置开源精选条目（均可真实安装至用户目录） */
const BUILTIN_COMMUNITY_FALLBACK = [
  {
    id: 'comm-feishu-opensource-promo',
    name: '飞书/GitHub文档转纯文本动效宣传片',
    category: '开源推广',
    author: 'ZaoWu Community',
    stars: 42,
    description: '读取飞书文档或 GitHub README，由纯文本大模型写动效代码并自动录制网站画面压出 1080P 宣传片。',
    issueUrl: `https://github.com/${DEFAULT_REPO_SLUG}/issues`,
    sop: {
      schemaVersion: '1.0',
      meta: {
        id: 'comm-feishu-opensource-promo',
        name: '飞书/GitHub文档转纯文本动效宣传片',
        category: '开源推广',
        author: 'ZaoWu Community',
        description: '仅用文本大模型即可出图的开源推广 SOP',
        version: '1.0.0',
      },
      inputs: [
        { key: 'topic', label: '项目名称与核心价值', type: 'text', required: true, defaultValue: '造物 ZaoWu 开源智能体画布' },
        { key: 'dataSource', label: '项目文档 URL / GitHub / 飞书链接', type: 'text', required: false, defaultValue: '' },
        { key: 'ratio', label: '画幅', type: 'select', required: true, defaultValue: '16:9 横屏高清 (1920x1080)', options: ['16:9 横屏高清 (1920x1080)', '9:16 竖屏高清 (1080x1920)'] },
      ],
      nodes: [
        { id: 'n1_in', title: '01 项目资料读取', kind: 'data', roleLabel: '资料抓取员', slot: 'none', systemPrompt: '自动解析传入的 GitHub / 飞书 / 网页正文及界面截图', position: { x: 80, y: 120 } },
        { id: 'n2_script', title: '02 推广脚本与动效策划', kind: 'llm', roleLabel: '编导导演', slot: 'llm', requiresReview: true, systemPrompt: '提炼核心亮点，输出 4 镜宣推口播及动效脚本', position: { x: 390, y: 120 } },
        { id: 'n3_tts', title: '03 中文配音字幕对齐', kind: 'tts', roleLabel: '配音字幕师', slot: 'tts', position: { x: 700, y: 120 } },
        { id: 'n4_render', title: '04 代码动效压制 1080P 成片', kind: 'compose', roleLabel: '动效合成师', slot: 'none', position: { x: 1010, y: 120 } },
      ],
      edges: [
        { id: 'e1', source: 'n1_in', target: 'n2_script', label: '文档上下文', edgeType: 'flow' },
        { id: 'e2', source: 'n2_script', target: 'n3_tts', label: '分镜台词', edgeType: 'flow' },
        { id: 'e3', source: 'n3_tts', target: 'n4_render', label: '音轨字幕', edgeType: 'flow' },
        { id: 'e_back', source: 'n2_script', target: 'n1_in', label: '补充资料重抓', edgeType: 'reject', maxRetries: 2 },
      ],
    },
  },
  {
    id: 'comm-douyin-50team-closedloop',
    name: '品牌电商营销协同 SOP（含文案审校/投放主管打回闭环）',
    category: '商业营销',
    author: 'EcomOps Lab',
    stars: 38,
    description: '完整覆盖商品详情发布 → 素材库对比 → 编导创作与文本审核 → 视觉调优 → 投放主管终审（支持驳回打回重做）。',
    issueUrl: `https://github.com/${DEFAULT_REPO_SLUG}/issues`,
    sop: {
      schemaVersion: '1.0',
      meta: {
        id: 'comm-douyin-50team-closedloop',
        name: '品牌电商营销协同 SOP（带打回闭环）',
        category: '商业营销',
        author: 'EcomOps Lab',
        description: '编导审核+投放主管双卡点闭环模板',
        version: '1.0.0',
      },
      inputs: [
        { key: 'topic', label: '商品名称与核心卖点', type: 'text', required: true, defaultValue: '高转化家用好物' },
        { key: 'adMetricsFile', label: '过往抖音投流数据报表（CSV/XLSX）', type: 'file', required: false, defaultValue: '' },
        { key: 'assetFolder', label: '商品图与过往爆款素材目录', type: 'folder', required: false, defaultValue: '' },
        { key: 'ratio', label: '画幅', type: 'select', required: true, defaultValue: '9:16 竖屏高清 (1080x1920)', options: ['9:16 竖屏高清 (1080x1920)', '16:9 横屏高清 (1920x1080)'] },
      ],
      nodes: [
        { id: 'n1_prod', title: '01 商品图与详情页发布', kind: 'input', roleLabel: '商品团队', slot: 'none', position: { x: 60, y: 120 } },
        { id: 'n2_hist', title: '02 过往同类创意与投流解析', kind: 'data', roleLabel: '素材与数据组', slot: 'none', position: { x: 350, y: 120 } },
        { id: 'n3_edit', title: '03 编导宣传文案与脚本审核', kind: 'llm', roleLabel: '编导（创作+文本审核）', slot: 'llm', requiresReview: true, position: { x: 640, y: 120 } },
        { id: 'n4_aigc', title: '04 剪辑介入AIGC视觉调优', kind: 'image', roleLabel: '剪辑师（成片负责）', slot: 'image', position: { x: 930, y: 120 } },
        { id: 'n5_tts', title: '05 语音与节奏字幕合成', kind: 'tts', roleLabel: '剪辑配音组', slot: 'tts', position: { x: 640, y: 310 } },
        { id: 'n6_comp', title: '06 成品剪辑封装与送审', kind: 'compose', roleLabel: '剪辑师', slot: 'none', position: { x: 930, y: 310 } },
        { id: 'n7_lead', title: '07 投流主管审批与巨量千川规划', kind: 'review', roleLabel: '投流主管 & 千川团队', slot: 'none', requiresReview: true, position: { x: 1220, y: 210 } },
      ],
      edges: [
        { id: 'e12', source: 'n1_prod', target: 'n2_hist', label: '商品资料', edgeType: 'flow' },
        { id: 'e23', source: 'n2_hist', target: 'n3_edit', label: '爆款与数据洞察', edgeType: 'flow' },
        { id: 'e34', source: 'n3_edit', target: 'n4_aigc', label: '审核定稿文案', edgeType: 'flow' },
        { id: 'e35', source: 'n3_edit', target: 'n5_tts', label: '口播词', edgeType: 'flow' },
        { id: 'e46', source: 'n4_aigc', target: 'n6_comp', label: '调优画面', edgeType: 'flow' },
        { id: 'e56', source: 'n5_tts', target: 'n6_comp', label: '音频字幕', edgeType: 'flow' },
        { id: 'e67', source: 'n6_comp', target: 'n7_lead', label: '成片交付送审', edgeType: 'flow' },
        { id: 'e7_reject', source: 'n7_lead', target: 'n4_aigc', label: '效果不达标打回调优', edgeType: 'reject', maxRetries: 3 },
      ],
    },
  },
  {
    id: 'comm-psa-archive-classic',
    name: '公益短片三幕经典叙事流（致敬馆藏案例）',
    category: '公益广告',
    author: 'PSA Archive Lab',
    stars: 56,
    description: '对标中国公益影像档案馆经典短片节律，串联温情三幕拆戏、人工审核把关与中文字幕合成。',
    issueUrl: `https://github.com/${DEFAULT_REPO_SLUG}/issues`,
    sop: {
      schemaVersion: '1.0',
      meta: {
        id: 'comm-psa-archive-classic',
        name: '公益短片三幕经典叙事流',
        category: '公益广告',
        author: 'PSA Archive Lab',
        description: '从现实微光切入、三幕共情再到温情字幕成片',
        version: '1.0.0',
      },
      inputs: [
        { key: 'topic', label: '公益主题', type: 'text', required: true, defaultValue: '社区独居老人防诈骗守护' },
        { key: 'ratio', label: '画幅', type: 'select', required: true, defaultValue: '16:9 横屏高清 (1920x1080)', options: ['16:9 横屏高清 (1920x1080)', '9:16 竖屏高清 (1080x1920)'] },
      ],
      nodes: [
        { id: 'n1', title: '01 社会议题洞察', kind: 'data', roleLabel: '公益策划', slot: 'none', position: { x: 80, y: 120 } },
        { id: 'n2', title: '02 三幕温情拆戏脚本', kind: 'llm', roleLabel: '编导导演', slot: 'llm', requiresReview: true, position: { x: 380, y: 120 } },
        { id: 'n3', title: '03 中文温暖旁白与字幕', kind: 'tts', roleLabel: '配音师', slot: 'tts', position: { x: 680, y: 120 } },
        { id: 'n4', title: '04 1080P 公益片封装', kind: 'compose', roleLabel: '剪辑合成', slot: 'none', position: { x: 980, y: 120 } },
      ],
      edges: [
        { id: 'e12', source: 'n1', target: 'n2', label: '议题脉络', edgeType: 'flow' },
        { id: 'e23', source: 'n2', target: 'n3', label: '定稿旁白', edgeType: 'flow' },
        { id: 'e34', source: 'n3', target: 'n4', label: '配音字幕轨', edgeType: 'flow' },
      ],
    },
  },
  {
    id: 'comm-doc-to-motion-brief',
    name: 'Word / PPT / PDF 报告自动动效简报片',
    category: '知识宣推',
    author: 'ZaoWu Docs Engine',
    stars: 31,
    description: '直接挂载本地 Word/PPT/PDF 或网页链接，免去生图成本，由文本大模型编排 SVG/Canvas 动效直出视频。',
    issueUrl: `https://github.com/${DEFAULT_REPO_SLUG}/issues`,
    sop: {
      schemaVersion: '1.0',
      meta: {
        id: 'comm-doc-to-motion-brief',
        name: '文档转代码动效简报视频',
        category: '知识宣推',
        author: 'ZaoWu Docs Engine',
        description: '零生图成本一键把报告/文档变成动态短片',
        version: '1.0.0',
      },
      inputs: [
        { key: 'topic', label: '汇报视频标题', type: 'text', required: true, defaultValue: '项目阶段成果汇报' },
        { key: 'dataSource', label: '本地 Word / PPT / PDF / 网页路径', type: 'file', required: false, defaultValue: '' },
      ],
      nodes: [
        { id: 'n1', title: '01 文档结构解析提炼', kind: 'data', roleLabel: '资料提取', slot: 'none', position: { x: 80, y: 120 } },
        { id: 'n2', title: '02 要点卡片与口播台词', kind: 'llm', roleLabel: '主编智能体', slot: 'llm', position: { x: 380, y: 120 } },
        { id: 'n3', title: '03 中文口播语音轨', kind: 'tts', roleLabel: '配音合成', slot: 'tts', position: { x: 680, y: 120 } },
        { id: 'n4', title: '04 动效 HTML 渲染 1080P MP4', kind: 'compose', roleLabel: '代码动效引擎', slot: 'none', systemPrompt: '使用纯文本大模型动效 HTML 与 FFmpeg 合成 1080P 简报视频', position: { x: 980, y: 120 } },
      ],
      edges: [
        { id: 'e12', source: 'n1', target: 'n2', label: '结构正文', edgeType: 'flow' },
        { id: 'e23', source: 'n2', target: 'n3', label: '口播文案', edgeType: 'flow' },
        { id: 'e34', source: 'n3', target: 'n4', label: '分卡音轨', edgeType: 'flow' },
      ],
    },
  },
];

function createBlankSop({ userDir, name = '我的空白工作流', category = '自定义' }) {
  const cleanName = String(name || '我的空白工作流').trim();
  const slug = `custom-${Date.now().toString(36)}`;
  const blank = schema.normalizeSop({
    schemaVersion: '1.0',
    meta: {
      id: slug,
      name: cleanName,
      category: String(category || '自定义'),
      author: '本地自建',
      description: '从零自建的自定义工作流（可在专家画布空白处右键任意插入环节与驳回重做连线）',
      version: '1.0.0',
    },
    inputs: [
      { key: 'topic', label: '核心创作主题与目标', type: 'text', required: true, defaultValue: '' },
      { key: 'dataSource', label: '外部资料链接或本地文档（可选）', type: 'text', required: false, defaultValue: '' },
      { key: 'ratio', label: '成片画幅', type: 'select', required: true, defaultValue: '16:9 横屏高清 (1920x1080)', options: ['16:9 横屏高清 (1920x1080)', '9:16 竖屏高清 (1080x1920)'] },
    ],
    nodes: [
      {
        id: 'n1_start',
        title: '01 需求与资料输入',
        kind: 'input',
        roleLabel: '发起人 / 策划',
        slot: 'none',
        systemPrompt: '收集创作主题与外部参考资料，整理并传递至下一节点。',
        outputSchema: [{ key: 'summary', label: '任务摘要', type: 'string' }],
        position: { x: 100, y: 140 },
      },
      {
        id: 'n2_ai',
        title: '02 AI 思考与创作',
        kind: 'llm',
        roleLabel: '核心编导',
        slot: 'llm',
        systemPrompt: '结合任务摘要撰写核心脚本与逐镜分镜。',
        outputSchema: [{ key: 'shots', label: '分镜方案', type: 'array' }],
        position: { x: 430, y: 140 },
      },
    ],
    edges: [
      { id: 'e_start_ai', source: 'n1_start', target: 'n2_ai', label: '需求交接', edgeType: 'flow' },
    ],
  });

  const dest = path.join(userDir, `${slug}.sop.json`);
  const saved = sopRepo.saveWorkflow(dest, blank);
  return { ...saved, filePath: dest, sop: blank };
}

async function fetchMarketplaceIndex({ registryUrl = '', repoSlug = DEFAULT_REPO_SLUG, fetchImpl = globalThis.fetch } = {}) {
  const remoteItems = [];
  let sourceType = 'offline_curated';

  if (registryUrl) {
    try {
      const r = await fetchImpl(registryUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'ZaoWu-Studio/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const json = await r.json();
        const arr = Array.isArray(json) ? json : (Array.isArray(json.items) ? json.items : []);
        arr.forEach((it) => { if (it && it.name) remoteItems.push(it); });
        if (arr.length > 0) sourceType = 'github_registry';
      }
    } catch {}
  }

  // 同时免服务器直读 GitHub 公共仓库内带 sop-plugin 标签的 Issue 作为开源社区投稿
  try {
    const ghUrl = `https://api.github.com/repos/${repoSlug}/issues?labels=sop-plugin&state=open&per_page=20`;
    const ir = await fetchImpl(ghUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ZaoWu-Studio/1.0' },
      signal: AbortSignal.timeout(7000),
    });
    if (ir.ok) {
      const issues = await ir.json();
      if (Array.isArray(issues)) {
        for (const issue of issues) {
          const codeMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(issue.body || '');
          if (codeMatch) {
            const parsed = schema.parseSopJson(codeMatch[1]);
            if (parsed.ok) {
              remoteItems.push({
                id: `gh-issue-${issue.number}`,
                name: parsed.sop.meta?.name || issue.title,
                category: parsed.sop.meta?.category || '社区投稿',
                author: issue.user?.login || 'GitHub 贡献者',
                stars: (issue.reactions?.['+1'] || 0) + (issue.reactions?.heart || 0),
                description: parsed.sop.meta?.description || issue.title,
                issueUrl: issue.html_url,
                sop: parsed.sop,
              });
              sourceType = 'github_issues';
            }
          }
        }
      }
    }
  } catch {}

  const merged = [...remoteItems];
  for (const fallback of BUILTIN_COMMUNITY_FALLBACK) {
    if (!merged.some((x) => x.id === fallback.id || x.name === fallback.name)) {
      merged.push(fallback);
    }
  }
  return { ok: true, sourceType, items: merged };
}

async function installSopFromSource({ userDir, item, url = '', fetchImpl = globalThis.fetch }) {
  let rawObj = item?.sop || null;
  if (!rawObj && (url || item?.downloadUrl)) {
    const targetUrl = String(url || item.downloadUrl).trim();
    const res = await fetchImpl(targetUrl, {
      headers: { Accept: 'application/json,text/plain', 'User-Agent': 'ZaoWu-Studio/1.0' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(`拉取工作流失败（HTTP ${res.status}）：${targetUrl}`);
    rawObj = await res.text();
  }
  if (!rawObj) throw new Error('没有可用的工作流 JSON 或链接可供导入。');
  const parsed = typeof rawObj === 'string'
    ? schema.parseSopJson(rawObj)
    : (() => {
        const norm = schema.normalizeSop(rawObj);
        const chk = schema.validateSop(norm);
        return { ok: chk.ok, sop: norm, errors: chk.errors };
      })();
  if (!parsed.ok) {
    throw new Error(`工作流校验失败：${(parsed.errors || []).join('；')}`);
  }
  const slug = String(parsed.sop.meta?.id || `import-${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '-');
  const dest = path.join(userDir, `${slug}.sop.json`);
  const saved = sopRepo.saveWorkflow(dest, parsed.sop);
  return { ...saved, filePath: dest, sop: parsed.sop };
}

function buildGithubShareIssueUrl({ repoSlug = DEFAULT_REPO_SLUG, sop }) {
  const title = `[SOP插件投稿] ${sop?.meta?.name || '未命名工作流'}`;
  const cleanJson = JSON.stringify(sop, null, 2).slice(0, 6000);
  const body = [
    `### 工作流简介`,
    sop?.meta?.description || '由造物 ZaoWu 用户分享的社区工作流插件',
    '',
    `- 适用分类：${sop?.meta?.category || '通用'}`,
    `- 环节数量：${sop?.nodes?.length || 0} 步`,
    '',
    '```json',
    cleanJson,
    '```',
  ].join('\n');
  return `https://github.com/${repoSlug}/issues/new?labels=sop-plugin&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

module.exports = {
  DEFAULT_REPO_SLUG,
  BUILTIN_COMMUNITY_FALLBACK,
  createBlankSop,
  fetchMarketplaceIndex,
  installSopFromSource,
  buildGithubShareIssueUrl,
};
