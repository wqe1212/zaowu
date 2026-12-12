#!/usr/bin/env node
'use strict';
/**
 * 造物本地模拟投流分析台（v0.0.8）。
 *
 * - 零外部依赖，默认端口 19850，只监听 127.0.0.1；
 * - GET / 高质感可视化看板；
 * - GET /api/campaigns/:id/stats 返回结构化投放详数；
 * - POST /api/campaigns/:id/optimize 接收造物工作流在人工审批通过后的二投策略，
 *   持久化状态并实时刷新看板；
 * - 全部指标来自演示种子文件，不连接任何真实广告账户，不产生真实扣费。
 *
 * 用法：
 *   node scripts/mock-ad-platform.cjs
 *   node scripts/mock-ad-platform.cjs --port 19850 --seed "C:\path\04_ad_platform_seed.json"
 *   node scripts/mock-ad-platform.cjs --state "C:\path\state.json"
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PORT = 19850;
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 256 * 1024;

const FALLBACK_SEED = {
  dataset: 'zaowu_demo_ad_platform_seed',
  data_status: 'simulated_for_demo',
  disclaimer: '本看板只用于造物本地演示，全部指标为演算值，不连接任何真实广告账户。',
  campaign_id: 'demo-campaign',
  campaign_name: '演示活动 · 首轮投放',
  product_name: '演示产品',
  status: 'running_round1',
  currency: 'CNY',
  round1: {
    budget_cny: 80000,
    impressions: 1286400,
    clicks: 47596,
    ctr_pct: 3.7,
    play_3s_rate_pct: 41.2,
    retention_15s_pct: 23.8,
    completion_30s_pct: 11.4,
    add_to_cart_rate_pct: 2.63,
    conversions: 96,
    roi: 2.04,
    gmv_cny: 163104,
    avg_order_value_cny: 1699,
    drop_off_curve: {
      unit: '以起播为 100% 的相对留存',
      timestamps_sec: [0, 3, 6, 9, 15, 30, 38],
      retention_pct: [100, 78.4, 64.1, 41.2, 36.8, 24.5, 12.1],
      note: '第 9 秒进入参数段后流失加快，是二投重点优化位置。',
    },
    audience_segments: [
      { segment: '核心人群', impressions: 720000, clicks: 29520, ctr_pct: 4.1, play_3s_rate_pct: 44.8, retention_15s_pct: 25.9, completion_30s_pct: 10.2, conversions: 58, spend_cny: 45000, roi: 2.19, note: 'CTR 最高，中段留存最弱' },
      { segment: '扩展人群', impressions: 300000, clicks: 9600, ctr_pct: 3.2, play_3s_rate_pct: 39.6, retention_15s_pct: 22.4, completion_30s_pct: 12.6, conversions: 21, spend_cny: 24000, roi: 1.49, note: '完播稳定，转化卡在价格解释' },
      { segment: '兴趣人群', impressions: 266400, clicks: 8476, ctr_pct: 3.18, play_3s_rate_pct: 37.9, retention_15s_pct: 21.1, completion_30s_pct: 13.8, conversions: 17, spend_cny: 11000, roi: 1.9, note: '完播最高，但可触达规模有限' },
    ],
  },
  optimization_playbook: {
    benchmark_ranges: { ctr_pct: [3, 5], play_3s_rate_pct: [45, 65], completion_30s_pct: [20, 35], roi: [1.5, 3] },
    diagnosis: ['第 9 秒参数段流失偏高', '核心人群 CTR 高但完播低', '扩展人群 ROI 接近盈亏线'],
    round2_actions: ['压缩参数段长度', '15 秒前加入通话对比', '价格解释改为首销价与试用', '按人群调整预算权重'],
    budget_shift: {
      before_pct: { 核心人群: 56.25, 扩展人群: 30, 兴趣人群: 13.75 },
      after_pct: { 核心人群: 65, 扩展人群: 22.5, 兴趣人群: 12.5 },
      largest_single_change_pct: 15.6,
      guardrail: '单次调整幅度不超过 20%，24 小时内不叠加第二次调整。',
    },
    round2_projected: { status: 'projected', ctr_pct: [3.9, 4.3], completion_30s_pct: [14, 17], conversions: [120, 145], roi: [2.4, 2.8] },
    approval_gate: '二投预算与素材调整必须经过人工审批卡点。',
  },
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function loadJson(filePath, fallback) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function defaultStatePath(campaignId) {
  return path.join(process.cwd(), 'outputs', 'mock-ad-platform', `${campaignId || 'demo-campaign'}-state.json`);
}

function createInitialState(seed) {
  return {
    status: String(seed?.status || 'running_round1'),
    round1: seed?.round1 || FALLBACK_SEED.round1,
    optimization: null,
    audit: [{ at: new Date().toISOString(), action: 'seed_loaded', note: '首轮投放数据已载入，等待造物工作流拉数。' }],
  };
}

function loadState(statePath, seed) {
  const saved = loadJson(statePath, null);
  if (!saved || typeof saved !== 'object') return createInitialState(seed);
  return {
    ...createInitialState(seed),
    ...saved,
    round1: seed?.round1 || saved.round1 || FALLBACK_SEED.round1,
    audit: Array.isArray(saved.audit) ? saved.audit : [],
  };
}

function saveState(statePath, state) {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  } catch {}
}

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体超过 256KB 上限'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function fmtNumber(n, digits = 0) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function buildStatsPayload(seed, state) {
  return {
    ok: true,
    dataset: seed.dataset || '',
    dataStatus: seed.data_status || 'simulated_for_demo',
    disclaimer: seed.disclaimer || '',
    campaignId: seed.campaign_id || 'demo-campaign',
    campaignName: seed.campaign_name || '演示活动',
    productName: seed.product_name || '演示产品',
    currency: seed.currency || 'CNY',
    status: state.status,
    round1: state.round1,
    optimization: state.optimization,
    playbook: seed.optimization_playbook || {},
    audit: state.audit,
    servedAt: new Date().toISOString(),
  };
}

function retentionSvg(curve, width = 760, height = 220) {
  const ts = Array.isArray(curve?.timestamps_sec) ? curve.timestamps_sec : [];
  const rs = Array.isArray(curve?.retention_pct) ? curve.retention_pct : [];
  if (ts.length < 2 || rs.length < 2) return '<div class="muted">暂无留存曲线</div>';
  const pad = 26;
  const maxT = Math.max(...ts.map(Number), 1);
  const pts = ts.map((t, i) => {
    const x = pad + (Number(t) / maxT) * (width - pad * 2);
    const y = pad + (1 - Number(rs[i] || 0) / 100) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `${pad},${height - pad} ${pts.join(' ')} ${width - pad},${height - pad}`;
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" class="retention-svg" role="img" aria-label="分秒留存曲线">
    <defs>
      <linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(112, 211, 255, 0.42)"></stop>
        <stop offset="100%" stop-color="rgba(112, 211, 255, 0.02)"></stop>
      </linearGradient>
    </defs>
    <g class="grid">
      ${[25, 50, 75, 100].map((p) => `<line x1="${pad}" y1="${(pad + (1 - p / 100) * (height - pad * 2)).toFixed(1)}" x2="${width - pad}" y2="${(pad + (1 - p / 100) * (height - pad * 2)).toFixed(1)}"></line>`).join('')}
    </g>
    <polygon points="${area}" fill="url(#areaFill)"></polygon>
    <polyline points="${pts.join(' ')}" fill="none" stroke="#70d3ff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"></polyline>
    ${ts.map((t, i) => `<circle cx="${(pad + (Number(t) / maxT) * (width - pad * 2)).toFixed(1)}" cy="${(pad + (1 - Number(rs[i] || 0) / 100) * (height - pad * 2)).toFixed(1)}" r="4" fill="#e9f8ff"></circle>`).join('')}
    ${ts.map((t, i) => `<text x="${(pad + (Number(t) / maxT) * (width - pad * 2)).toFixed(1)}" y="${height - 8}" text-anchor="middle" class="axis-label">${Number(t)}s</text>`).join('')}
  </svg>`;
}

function dashboardHtml(seed, state) {
  const payload = buildStatsPayload(seed, state);
  const initial = JSON.stringify(payload).replace(/</g, '\\u003c');
  const title = `${payload.productName} · 模拟投流分析台`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root {
    --bg: #070b12;
    --panel: rgba(18, 26, 40, 0.86);
    --panel-2: rgba(24, 35, 54, 0.72);
    --line: rgba(126, 168, 214, 0.18);
    --text: #e8f2ff;
    --muted: #8ea6c4;
    --accent: #70d3ff;
    --ok: #57d99a;
    --warn: #f2b35c;
    --danger: #f27b7b;
    --shadow: 0 24px 70px rgba(0, 0, 0, 0.45);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    color: var(--text);
    background:
      radial-gradient(1200px 700px at 16% -10%, rgba(50, 117, 180, 0.26), transparent 60%),
      radial-gradient(900px 600px at 92% 4%, rgba(112, 211, 255, 0.10), transparent 55%),
      linear-gradient(180deg, #070b12 0%, #05070c 100%);
    font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
    letter-spacing: 0.01em;
  }
  .shell { max-width: 1320px; margin: 0 auto; padding: 34px 28px 64px; }
  .topbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; margin-bottom: 24px; }
  .eyebrow { color: var(--accent); font-size: 12px; letter-spacing: 0.22em; text-transform: uppercase; margin-bottom: 8px; }
  h1 { margin: 0 0 8px; font-size: 30px; font-weight: 680; line-height: 1.2; }
  .sub { color: var(--muted); font-size: 14px; max-width: 760px; line-height: 1.65; }
  .status-pill { display: inline-flex; align-items: center; gap: 8px; padding: 9px 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel-2); font-size: 13px; white-space: nowrap; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); box-shadow: 0 0 16px currentColor; }
  .status-pill.optimized .dot { background: var(--ok); }
  .meta-row { display: flex; flex-wrap: wrap; gap: 10px 18px; color: var(--muted); font-size: 12.5px; margin-top: 14px; }
  .grid-kpi { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin: 22px 0 18px; }
  .kpi { background: linear-gradient(180deg, var(--panel), rgba(12, 18, 29, 0.92)); border: 1px solid var(--line); border-radius: 16px; padding: 15px 16px; box-shadow: var(--shadow); }
  .kpi .label { color: var(--muted); font-size: 12px; }
  .kpi .value { font-size: 25px; font-weight: 700; margin-top: 6px; font-variant-numeric: tabular-nums; }
  .kpi .note { color: var(--muted); font-size: 11.5px; margin-top: 4px; }
  .layout { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(320px, 0.85fr); gap: 16px; }
  .card { background: linear-gradient(180deg, var(--panel), rgba(10, 15, 24, 0.94)); border: 1px solid var(--line); border-radius: 18px; padding: 18px 18px 16px; box-shadow: var(--shadow); }
  .card h2 { margin: 0 0 6px; font-size: 16px; font-weight: 650; }
  .card .hint { color: var(--muted); font-size: 12px; line-height: 1.6; }
  .chart-wrap { margin-top: 10px; }
  .retention-svg { width: 100%; height: 240px; display: block; }
  .retention-svg .grid line { stroke: rgba(126, 168, 214, 0.12); stroke-width: 1; }
  .axis-label { fill: rgba(142, 166, 196, 0.8); font-size: 11px; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12.5px; }
  th { text-align: left; color: var(--muted); font-weight: 500; padding: 8px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  td { padding: 9px 8px; border-bottom: 1px solid rgba(126, 168, 214, 0.08); font-variant-numeric: tabular-nums; }
  tr:last-child td { border-bottom: none; }
  .nowrap { white-space: nowrap; }
  .muted { color: var(--muted); font-size: 12px; line-height: 1.6; }
  .panel-empty { border: 1px dashed var(--line); border-radius: 14px; padding: 16px; color: var(--muted); font-size: 12.5px; line-height: 1.7; }
  .opt-actions { margin: 10px 0 0 18px; padding: 0; color: #cfe6ff; font-size: 12.5px; line-height: 1.75; }
  .budget-row { margin-top: 10px; }
  .budget-row .name { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); margin-bottom: 5px; }
  .bar { height: 9px; border-radius: 999px; background: rgba(126, 168, 214, 0.12); overflow: hidden; }
  .bar > span { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #3c8fc4, #70d3ff); }
  .audit { margin-top: 10px; padding-left: 16px; border-left: 1px solid var(--line); }
  .audit-item { position: relative; padding: 0 0 12px 14px; font-size: 12px; color: var(--muted); }
  .audit-item:before { content: ""; position: absolute; left: -5px; top: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 12px rgba(112, 211, 255, 0.6); }
  .audit-item b { color: var(--text); font-weight: 600; }
  .footer { margin-top: 18px; display: flex; justify-content: space-between; gap: 16px; color: var(--muted); font-size: 11.5px; }
  .live { color: var(--ok); }
  @media (max-width: 1080px) { .grid-kpi { grid-template-columns: repeat(3, minmax(0, 1fr)); } .layout { grid-template-columns: 1fr; } }
  @media (max-width: 640px) { .shell { padding: 22px 16px 48px; } .grid-kpi { grid-template-columns: repeat(2, minmax(0, 1fr)); } h1 { font-size: 23px; } }
</style>
</head>
<body>
<div class="shell">
  <div class="topbar">
    <div>
      <div class="eyebrow">ZaoWu Local Ad Lab · simulated</div>
      <h1 id="page-title">${payload.productName} · 模拟投流分析台</h1>
      <div class="sub" id="page-sub">${payload.campaignName}。本看板由造物工作流通过本机 HTTP 真实拉数与回写，全部指标为演示演算值，不连接真实广告账户。</div>
      <div class="meta-row">
        <span id="campaign-id">活动：${payload.campaignId}</span>
        <span id="data-status">数据状态：${payload.dataStatus}</span>
        <span id="served-at">刷新时间：${payload.servedAt}</span>
      </div>
    </div>
    <div id="status-pill" class="status-pill ${payload.status === 'optimized' ? 'optimized' : ''}">
      <span class="dot"></span><span id="status-text">${payload.status === 'optimized' ? '二次投放优化已执行' : '首轮投放进行中'}</span>
    </div>
  </div>

  <div class="grid-kpi" id="kpi-grid"></div>

  <div class="layout">
    <div class="card">
      <h2>分秒留存与流失</h2>
      <div class="hint" id="curve-note"></div>
      <div class="chart-wrap" id="retention-chart"></div>
      <h2 style="margin-top:18px">分人群表现</h2>
      <div style="overflow:auto"><table id="audience-table"><thead></thead><tbody></tbody></table></div>
    </div>

    <div class="card">
      <h2>二次投放优化</h2>
      <div id="optimization-panel"></div>
      <h2 style="margin-top:18px">回写审计</h2>
      <div class="audit" id="audit-list"></div>
    </div>
  </div>

  <div class="footer">
    <span id="disclaimer">${payload.disclaimer}</span>
    <span class="live" id="live-state">实时轮询中</span>
  </div>
</div>
<script type="application/json" id="initial-stats">${initial}</script>
<script>
(function () {
  var initial = JSON.parse(document.getElementById('initial-stats').textContent || '{}');
  var campaignId = initial.campaignId || 'demo-campaign';
  var currency = initial.currency || 'CNY';
  var statusEl = document.getElementById('status-pill');
  var statusText = document.getElementById('status-text');
  var kpiGrid = document.getElementById('kpi-grid');
  var chartEl = document.getElementById('retention-chart');
  var table = document.getElementById('audience-table');
  var panel = document.getElementById('optimization-panel');
  var auditEl = document.getElementById('audit-list');
  var servedAtEl = document.getElementById('served-at');

  function fmt(n, d) {
    var v = Number(n);
    if (!isFinite(v)) return '0';
    return v.toLocaleString('zh-CN', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }
  function money(n) { return currency + ' ' + fmt(n, 0); }
  function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  function kpi(label, value, note) {
    return '<div class="kpi"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) + '</div><div class="note">' + esc(note || '') + '</div></div>';
  }

  function renderKpis(stats) {
    var r = stats.round1 || {};
    kpiGrid.innerHTML = [
      kpi('首轮预算', money(r.budget_cny), '模拟预算，不产生真实扣费'),
      kpi('曝光', fmt(r.impressions), '总曝光量'),
      kpi('CTR', fmt(r.ctr_pct, 2) + '%', '点击 ' + fmt(r.clicks)),
      kpi('3 秒起播率', fmt(r.play_3s_rate_pct, 1) + '%', '曝光到起播'),
      kpi('15 秒留存', fmt(r.retention_15s_pct, 1) + '%', '中段承接'),
      kpi('30 秒完播', fmt(r.completion_30s_pct, 1) + '%', '完播率'),
      kpi('转化', fmt(r.conversions), '加购率 ' + fmt(r.add_to_cart_rate_pct, 2) + '%'),
      kpi('ROI', fmt(r.roi, 2), 'GMV ' + money(r.gmv_cny)),
      kpi('客单价', money(r.avg_order_value_cny), '演示口径'),
      kpi('活动状态', stats.status === 'optimized' ? '二投已执行' : '首轮进行中', 'seed: ' + (stats.dataStatus || 'simulated'))
    ].join('');
  }

  function renderChart(stats) {
    var curve = (stats.round1 || {}).drop_off_curve || {};
    var ts = curve.timestamps_sec || [];
    var rs = curve.retention_pct || [];
    document.getElementById('curve-note').textContent = curve.note || curve.unit || '';
    if (ts.length < 2) { chartEl.innerHTML = '<div class="muted">暂无留存曲线</div>'; return; }
    var w = 760, h = 220, pad = 26;
    var maxT = Math.max.apply(null, ts.concat([1]));
    var pts = ts.map(function (t, i) {
      var x = pad + (Number(t) / maxT) * (w - pad * 2);
      var y = pad + (1 - Number(rs[i] || 0) / 100) * (h - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    var area = pad + ',' + (h - pad) + ' ' + pts.join(' ') + ' ' + (w - pad) + ',' + (h - pad);
    var grid = [25, 50, 75, 100].map(function (p) {
      var y = pad + (1 - p / 100) * (h - pad * 2);
      return '<line x1="' + pad + '" y1="' + y.toFixed(1) + '" x2="' + (w - pad) + '" y2="' + y.toFixed(1) + '"></line>';
    }).join('');
    var dots = ts.map(function (t, i) {
      var x = pad + (Number(t) / maxT) * (w - pad * 2);
      var y = pad + (1 - Number(rs[i] || 0) / 100) * (h - pad * 2);
      return '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="4" fill="#e9f8ff"></circle>';
    }).join('');
    var labels = ts.map(function (t) {
      var x = pad + (Number(t) / maxT) * (w - pad * 2);
      return '<text x="' + x.toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" class="axis-label">' + Number(t) + 's</text>';
    }).join('');
    chartEl.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" class="retention-svg" role="img" aria-label="分秒留存曲线">'
      + '<defs><linearGradient id="areaFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="rgba(112, 211, 255, 0.42)"></stop><stop offset="100%" stop-color="rgba(112, 211, 255, 0.02)"></stop></linearGradient></defs>'
      + '<g class="grid">' + grid + '</g>'
      + '<polygon points="' + area + '" fill="url(#areaFill)"></polygon>'
      + '<polyline points="' + pts.join(' ') + '" fill="none" stroke="#70d3ff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"></polyline>'
      + dots + labels + '</svg>';
  }

  function renderAudience(stats) {
    var list = ((stats.round1 || {}).audience_segments) || [];
    table.querySelector('thead').innerHTML = '<tr><th>人群</th><th>曝光</th><th>CTR</th><th>15s 留存</th><th>30s 完播</th><th>转化</th><th>花费</th><th>ROI</th></tr>';
    table.querySelector('tbody').innerHTML = list.map(function (s) {
      return '<tr><td>' + esc(s.segment) + '</td><td>' + fmt(s.impressions) + '</td><td>' + fmt(s.ctr_pct, 2) + '%</td><td>' + fmt(s.retention_15s_pct, 1) + '%</td><td>' + fmt(s.completion_30s_pct, 1) + '%</td><td>' + fmt(s.conversions) + '</td><td>' + money(s.spend_cny) + '</td><td>' + fmt(s.roi, 2) + '</td></tr>';
    }).join('') || '<tr><td colspan="8" class="muted">暂无分人群数据</td></tr>';
  }

  function budgetBars(shift) {
    if (!shift || !shift.after_pct) return '';
    var names = Object.keys(shift.after_pct);
    return names.map(function (name) {
      var before = Number((shift.before_pct || {})[name] || 0);
      var after = Number(shift.after_pct[name] || 0);
      return '<div class="budget-row"><div class="name"><span>' + esc(name) + '</span><span>' + fmt(before, 1) + '% → ' + fmt(after, 1) + '%</span></div><div class="bar"><span style="width:' + Math.max(2, Math.min(100, after)) + '%"></span></div></div>';
    }).join('');
  }

  function renderOptimization(stats) {
    var opt = stats.optimization;
    var playbook = stats.playbook || {};
    if (!opt) {
      panel.innerHTML = '<div class="panel-empty">等待造物工作流拉数诊断。人工审批通过后，二投策略会通过 <span class="nowrap">POST /api/campaigns/' + esc(campaignId) + '/optimize</span> 回写到这里，并自动切换到“二次投放优化已执行”。</div>'
        + (playbook.diagnosis ? '<div class="muted" style="margin-top:12px">种子诊断：' + playbook.diagnosis.map(esc).join('；') + '</div>' : '');
      return;
    }
    var shift = opt.budgetShift || playbook.budget_shift || {};
    var actions = opt.actions || playbook.round2_actions || [];
    panel.innerHTML = '<div class="muted">审批人：' + esc(opt.approver || '未填写') + ' · 回写时间：' + esc(opt.receivedAt || '') + '</div>'
      + '<div style="margin-top:10px;font-weight:600">预算权重调整</div>' + budgetBars(shift)
      + '<div style="margin-top:12px;font-weight:600">二投动作</div><ul class="opt-actions">' + actions.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul>'
      + (shift.guardrail ? '<div class="muted" style="margin-top:8px">护栏：' + esc(shift.guardrail) + '</div>' : '');
  }

  function renderAudit(stats) {
    var list = (stats.audit || []).slice(-8).reverse();
    auditEl.innerHTML = list.map(function (a) {
      return '<div class="audit-item"><b>' + esc(a.action || 'update') + '</b><div>' + esc(a.at || '') + '</div><div>' + esc(a.note || '') + '</div></div>';
    }).join('') || '<div class="muted">暂无审计记录</div>';
  }

  function render(stats) {
    document.getElementById('page-title').textContent = (stats.productName || '演示产品') + ' · 模拟投流分析台';
    document.getElementById('page-sub').textContent = (stats.campaignName || '') + '。本看板由造物工作流通过本机 HTTP 真实拉数与回写，全部指标为演示演算值，不连接真实广告账户。';
    document.getElementById('campaign-id').textContent = '活动：' + (stats.campaignId || '');
    document.getElementById('data-status').textContent = '数据状态：' + (stats.dataStatus || '');
    document.getElementById('served-at').textContent = '刷新时间：' + (stats.servedAt || new Date().toISOString());
    statusEl.className = 'status-pill' + (stats.status === 'optimized' ? ' optimized' : '');
    statusText.textContent = stats.status === 'optimized' ? '二次投放优化已执行' : '首轮投放进行中';
    renderKpis(stats);
    renderChart(stats);
    renderAudience(stats);
    renderOptimization(stats);
    renderAudit(stats);
  }

  function poll() {
    fetch('/api/campaigns/' + encodeURIComponent(campaignId) + '/stats', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) { if (data && data.ok) render(data); })
      .catch(function () { document.getElementById('live-state').textContent = '连接中断，等待重试'; });
  }

  render(initial);
  setInterval(poll, 2500);
})();
</script>
</body>
</html>`;
}

function createMockAdServer(options = {}) {
  const seedPath = String(options.seedPath || '').trim();
  const seed = { ...FALLBACK_SEED, ...(loadJson(seedPath, null) || {}) };
  const campaignId = String(seed.campaign_id || 'demo-campaign');
  const statePath = String(options.statePath || defaultStatePath(campaignId));
  let state = loadState(statePath, seed);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${HOST}`);
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = dashboardHtml(seed, state);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/healthz') {
        json(res, 200, { ok: true, campaignId, status: state.status });
        return;
      }
      const statsMatch = /^\/api\/campaigns\/([^/]+)\/stats$/.exec(url.pathname);
      if (req.method === 'GET' && statsMatch) {
        if (decodeURIComponent(statsMatch[1]) !== campaignId) {
          json(res, 404, { ok: false, error: 'campaign_not_found' });
          return;
        }
        state.audit.push({ at: new Date().toISOString(), action: 'stats_fetched', note: '造物工作流拉取首轮数据' });
        if (state.audit.length > 200) state.audit = state.audit.slice(-200);
        saveState(statePath, state);
        json(res, 200, buildStatsPayload(seed, state));
        return;
      }
      const optMatch = /^\/api\/campaigns\/([^/]+)\/optimize$/.exec(url.pathname);
      if (req.method === 'POST' && optMatch) {
        if (decodeURIComponent(optMatch[1]) !== campaignId) {
          json(res, 404, { ok: false, error: 'campaign_not_found' });
          return;
        }
        const raw = await readBody(req);
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { json(res, 400, { ok: false, error: 'invalid_json' }); return; }
        const strategy = body.strategy && typeof body.strategy === 'object' ? body.strategy : {};
        const approval = body.approval && typeof body.approval === 'object' ? body.approval : {};
        const shift = strategy.budgetShift || strategy.budget_shift || {};
        const actions = Array.isArray(strategy.actions) ? strategy.actions
          : (Array.isArray(strategy.round2Actions) ? strategy.round2Actions
            : (Array.isArray(strategy.round2_actions) ? strategy.round2_actions : null));
        const playbook = seed.optimization_playbook || {};
        state.status = 'optimized';
        state.optimization = {
          receivedAt: new Date().toISOString(),
          approver: String(approval.approver || approval.reviewer || approval.name || strategy.approver || '人工审批卡点'),
          approvalNote: String(approval.note || approval.comment || ''),
          summary: String(strategy.summary || body.summary || ''),
          actions: actions && actions.length > 0 ? actions.slice(0, 12) : (playbook.round2_actions || []),
          budgetShift: shift && (shift.after_pct || shift.afterPct)
            ? {
                before_pct: shift.before_pct || shift.beforePct || playbook.budget_shift?.before_pct || {},
                after_pct: shift.after_pct || shift.afterPct || playbook.budget_shift?.after_pct || {},
                largest_single_change_pct: Number(shift.largest_single_change_pct || shift.largestSingleChangePct || playbook.budget_shift?.largest_single_change_pct || 0),
                guardrail: String(shift.guardrail || playbook.budget_shift?.guardrail || ''),
              }
            : (playbook.budget_shift || null),
          source: String(body.source || 'zaowu-workflow'),
          nodeId: String(body.nodeId || ''),
          strategyRaw: strategy,
        };
        state.audit.push({
          at: state.optimization.receivedAt,
          action: 'optimization_applied',
          note: `人工审批通过 · 审批人 ${state.optimization.approver} · ${state.optimization.actions.length} 条二投动作已生效`,
        });
        if (state.audit.length > 200) state.audit = state.audit.slice(-200);
        saveState(statePath, state);
        json(res, 200, {
          ok: true,
          campaignId,
          status: state.status,
          message: 'optimization_applied',
          optimization: state.optimization,
          dashboardUrl: `http://${HOST}:${options.port || DEFAULT_PORT}/`,
        });
        return;
      }
      json(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      json(res, 500, { ok: false, error: String(err?.message || 'internal_error') });
    }
  });
  server.__mockAd = { seed, campaignId, statePath, getState: () => state };
  return server;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = Number(args.port || process.env.ZAOWU_AD_PORT || DEFAULT_PORT);
  const seedPath = String(args.seed || process.env.ZAOWU_AD_SEED || '');
  const statePath = String(args.state || process.env.ZAOWU_AD_STATE || '');
  const server = createMockAdServer({ seedPath, statePath, port });
  server.listen(port, HOST, () => {
    const { campaignId } = server.__mockAd;
    console.log(`[mock-ad-platform] http://${HOST}:${port}/`);
    console.log(`[mock-ad-platform] campaign=${campaignId} seed=${seedPath || 'built-in demo seed'}`);
    console.log(`[mock-ad-platform] stats=http://${HOST}:${port}/api/campaigns/${campaignId}/stats`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return server;
}

if (require.main === module) main();

module.exports = {
  DEFAULT_PORT,
  FALLBACK_SEED,
  createMockAdServer,
  buildStatsPayload,
  dashboardHtml,
  retentionSvg,
  parseArgs,
};
