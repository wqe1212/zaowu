'use strict';
/**
 * 垂直导演预演服务：角色三视图锁角规格 + 9 宫格低成本构图预演门禁（零第三方依赖）。
 * 职责：
 * 1. buildCharacterTurnaroundSpec：生成正面/侧面/背面三视图锁角规格与确定性 SHA-256 lockToken；
 * 2. createGrid9Previs：规范化 9 镜清单，渲染高可读性 3x3 构图预演 SVG 图板并落盘（默认 approved=false）；
 * 3. assertVideoGenerationAllowed：在放行高成本批量视频算力前校验 9 宫格审批状态；
 * 4. approveGrid9ForVideoGeneration：记录导演审定状态与选定镜头，放行后续视频生成；
 * 5. listPrevis / getPrevis：查询持久化预演记录。
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DESIGN_TOKENS = Object.freeze({
  background: '#0F141C',
  panel: '#171E29',
  panelAlt: '#1E2736',
  border: '#2D3A4F',
  primary: '#E05A47',
  accent: '#F2B84B',
  success: '#3CC98D',
  text: '#F3F6FB',
  muted: '#9AA8BD',
});

function sanitizeId(raw, fallbackPrefix = 'item') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_');
  return cleaned || `${fallbackPrefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function sha256Short(input, length = 16) {
  return crypto.createHash('sha256').update(String(input || '')).digest('hex').slice(0, length);
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateText(value, maxLen = 28) {
  const s = String(value || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

function resolvePalette(designTokens) {
  const src = designTokens && typeof designTokens === 'object' ? designTokens : {};
  const pick = (key) => {
    const val = src[key] || src.colors?.[key];
    return typeof val === 'string' && /^#[0-9A-Fa-f]{3,8}$/.test(val.trim()) ? val.trim() : DEFAULT_DESIGN_TOKENS[key];
  };
  return {
    background: pick('background'),
    panel: pick('panel'),
    panelAlt: pick('panelAlt'),
    border: pick('border'),
    primary: pick('primary'),
    accent: pick('accent'),
    success: pick('success'),
    text: pick('text'),
    muted: pick('muted'),
  };
}

function computeCellSize(aspectRatio) {
  const map = {
    '9:16': { width: 220, height: 300 },
    '3:4': { width: 240, height: 280 },
    '1:1': { width: 260, height: 240 },
    '16:9': { width: 300, height: 190 },
  };
  return map[String(aspectRatio || '9:16').trim()] || map['9:16'];
}

function normalizeCharacterLocks(characterLocks) {
  if (!Array.isArray(characterLocks)) return [];
  return characterLocks
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: String(item.id || '').trim(),
      name: String(item.name || '未命名角色').trim(),
      lockToken: String(item.lockToken || '').trim(),
      style: String(item.style || '').trim(),
      consistencyPrompt: String(item.consistencyPrompt || '').trim(),
    }));
}

function normalizeShots(shots) {
  const input = Array.isArray(shots) ? shots.slice(0, 9) : [];
  const normalized = [];
  for (let i = 0; i < 9; i += 1) {
    const src = input[i] && typeof input[i] === 'object' ? input[i] : {};
    const shotNo = Number.isInteger(src.shotNo) && src.shotNo >= 1 && src.shotNo <= 9 ? src.shotNo : i + 1;
    normalized.push({
      shotNo,
      title: String(src.title || `镜 ${shotNo}`).trim(),
      framing: String(src.framing || '中景').trim(),
      prompt: String(src.prompt || `第 ${shotNo} 镜待补充画面要点`).trim(),
      cameraMove: String(src.cameraMove || '固定').trim(),
      characterNames: Array.isArray(src.characterNames)
        ? src.characterNames.map((n) => String(n || '').trim()).filter(Boolean)
        : [],
    });
  }
  return normalized;
}

function renderGrid9Svg(previs, palette) {
  const { width: cellW, height: cellH } = computeCellSize(previs.aspectRatio);
  const cols = 3;
  const rows = 3;
  const padX = 32;
  const headerH = 92;
  const footerH = 74;
  const gap = 18;

  const canvasW = padX * 2 + cols * cellW + (cols - 1) * gap;
  const canvasH = headerH + rows * cellH + (rows - 1) * gap + footerH;

  const statusColor = previs.approved ? palette.success : palette.accent;
  const statusLabel = previs.approved
    ? `已确认放行 · ${escapeXml(previs.approvedBy || 'director')}`
    : '待导演确认 · 未放行视频算力';

  const locksSummary =
    previs.characterLocks.length > 0
      ? previs.characterLocks
          .map((c) => `${c.name}[${c.lockToken ? c.lockToken.slice(0, 12) : 'NO-LOCK'}]`)
          .join('  ·  ')
      : '未绑定角色锁角';

  const cellsSvg = previs.shots
    .map((shot, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = padX + col * (cellW + gap);
      const y = headerH + row * (cellH + gap);
      const frameTop = y + 40;
      const frameH = Math.max(96, cellH - 118);
      const frameX = x + 12;
      const frameW = cellW - 24;

      const thirdX1 = frameX + Math.round(frameW / 3);
      const thirdX2 = frameX + Math.round((frameW * 2) / 3);
      const thirdY1 = frameTop + Math.round(frameH / 3);
      const thirdY2 = frameTop + Math.round((frameH * 2) / 3);

      const lockBadges = (
        shot.characterNames.length > 0
          ? shot.characterNames
          : previs.characterLocks.slice(0, 2).map((c) => c.name)
      )
        .slice(0, 2)
        .join(' / ');

      const isSelected = !Array.isArray(previs.selectedShots) || previs.selectedShots.includes(shot.shotNo);
      const strokeColor = previs.approved && isSelected ? palette.success : palette.border;

      return `
  <g data-shot-no="${shot.shotNo}">
    <rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="12" fill="${palette.panel}" stroke="${strokeColor}" stroke-width="${previs.approved && isSelected ? 2 : 1.2}" />
    <rect x="${x + 12}" y="${y + 10}" width="38" height="22" rx="6" fill="${palette.primary}" />
    <text x="${x + 31}" y="${y + 25}" text-anchor="middle" font-size="12" font-weight="700" fill="${palette.text}">${String(shot.shotNo).padStart(2, '0')}</text>
    <text x="${x + 58}" y="${y + 25}" font-size="12" font-weight="600" fill="${palette.text}">${escapeXml(truncateText(shot.title, 10))}</text>
    <rect x="${x + cellW - 64}" y="${y + 11}" width="52" height="20" rx="10" fill="${palette.panelAlt}" stroke="${palette.border}" stroke-width="1" />
    <text x="${x + cellW - 38}" y="${y + 25}" text-anchor="middle" font-size="10" fill="${palette.accent}">${escapeXml(truncateText(shot.framing, 4))}</text>

    <rect x="${frameX}" y="${frameTop}" width="${frameW}" height="${frameH}" rx="8" fill="${palette.panelAlt}" stroke="${palette.border}" stroke-dasharray="4 3" stroke-width="1" />
    <line x1="${thirdX1}" y1="${frameTop}" x2="${thirdX1}" y2="${frameTop + frameH}" stroke="${palette.border}" stroke-opacity="0.65" stroke-dasharray="3 4" />
    <line x1="${thirdX2}" y1="${frameTop}" x2="${thirdX2}" y2="${frameTop + frameH}" stroke="${palette.border}" stroke-opacity="0.65" stroke-dasharray="3 4" />
    <line x1="${frameX}" y1="${thirdY1}" x2="${frameX + frameW}" y2="${thirdY1}" stroke="${palette.border}" stroke-opacity="0.65" stroke-dasharray="3 4" />
    <line x1="${frameX}" y1="${thirdY2}" x2="${frameX + frameW}" y2="${thirdY2}" stroke="${palette.border}" stroke-opacity="0.65" stroke-dasharray="3 4" />
    <text x="${frameX + frameW / 2}" y="${frameTop + frameH / 2 - 4}" text-anchor="middle" font-size="11" fill="${palette.muted}">${escapeXml(previs.aspectRatio)} 构图预演</text>
    <text x="${frameX + frameW / 2}" y="${frameTop + frameH / 2 + 16}" text-anchor="middle" font-size="10" fill="${palette.accent}">${escapeXml(truncateText(shot.cameraMove, 8))}</text>

    <text x="${x + 12}" y="${frameTop + frameH + 22}" font-size="11" fill="${palette.text}">${escapeXml(truncateText(shot.prompt, 16))}</text>
    <text x="${x + 12}" y="${frameTop + frameH + 42}" font-size="10" fill="${palette.muted}">锁角：${escapeXml(truncateText(lockBadges || '无', 14))}</text>
    <text x="${x + cellW - 12}" y="${cellH + y - 14}" text-anchor="end" font-size="10" fill="${palette.muted}">${escapeXml(shot.shotNo)}/9</text>
  </g>`;
    })
    .join('\n');

  const swatchColors = [palette.primary, palette.accent, palette.success, palette.panelAlt, palette.text];
  const swatchSvg = swatchColors
    .map((color, idx) => `<rect x="${padX + idx * 24}" y="${canvasH - 42}" width="18" height="18" rx="4" fill="${color}" stroke="${palette.border}" stroke-width="1" />`)
    .join('\n  ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}" viewBox="0 0 ${canvasW} ${canvasH}" font-family="'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif">
  <rect x="0" y="0" width="${canvasW}" height="${canvasH}" fill="${palette.background}" />
  <text x="${padX}" y="38" font-size="22" font-weight="700" fill="${palette.text}">${escapeXml(previs.title)}</text>
  <text x="${padX}" y="62" font-size="12" fill="${palette.muted}">项目：${escapeXml(previs.projectId)}  |  画幅：${escapeXml(previs.aspectRatio)}  |  角色锁角：${escapeXml(truncateText(locksSummary, 44))}</text>
  <rect x="${canvasW - padX - 230}" y="24" width="230" height="32" rx="16" fill="${palette.panel}" stroke="${statusColor}" stroke-width="1.5" />
  <circle cx="${canvasW - padX - 210}" cy="40" r="5" fill="${statusColor}" />
  <text x="${canvasW - padX - 196}" y="44" font-size="12" font-weight="600" fill="${statusColor}">${statusLabel}</text>
${cellsSvg}
  ${swatchSvg}
  <text x="${padX + swatchColors.length * 24 + 12}" y="${canvasH - 29}" font-size="11" fill="${palette.muted}">9 宫格构图预演门禁（${escapeXml(previs.id)}）</text>
  <text x="${canvasW - padX}" y="${canvasH - 29}" text-anchor="end" font-size="11" fill="${palette.muted}">确认锁定构图后才放行批量视频算力</text>
</svg>
`;
}

function createDirectorPrevisService({ baseDir } = {}) {
  if (!baseDir) {
    throw new Error('BASE_DIR_REQUIRED: createDirectorPrevisService requires baseDir');
  }
  const rootDir = path.resolve(baseDir);
  const turnaroundDir = path.join(rootDir, 'turnarounds');
  const previsDir = path.join(rootDir, 'previs');

  function ensureDirs() {
    fs.mkdirSync(turnaroundDir, { recursive: true });
    fs.mkdirSync(previsDir, { recursive: true });
  }

  function buildCharacterTurnaroundSpec({
    projectId = 'default_project',
    name,
    appearance = '',
    style = '电影写实微短剧',
    bible = null,
  } = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return { ok: false, code: 'NAME_REQUIRED', error: '角色名称不能为空。' };
    }
    const cleanProjectId = sanitizeId(projectId, 'proj');
    const cleanAppearance = String(appearance || '').trim();
    const cleanStyle = String(style || '').trim();
    const bibleSeed = bible ? JSON.stringify(bible) : '';

    const lockFingerprint = sha256Short(`${cleanProjectId}|${cleanName}|${cleanAppearance}|${cleanStyle}|${bibleSeed}`, 16);
    const lockToken = `lock_${lockFingerprint}`;
    const id = `turn_${sanitizeId(cleanProjectId, 'proj')}_${sha256Short(`${cleanName}|${lockToken}`, 10)}`;

    const consistencyPrompt = [
      `角色锁角令牌 ${lockToken}`,
      `角色「${cleanName}」`,
      cleanAppearance ? `外貌特征：${cleanAppearance}` : '',
      cleanStyle ? `画风锚点：${cleanStyle}` : '',
      '保持面部五官、发型发色、服装配色与关键标识跨镜头严格一致',
    ]
      .filter(Boolean)
      .join('；');

    const views = [
      {
        angle: 'front',
        label: '正面',
        cameraHint: '平视正视图，全身入画，中性站姿，均匀棚拍光',
        prompt: `${consistencyPrompt}；视角：标准正面三视图（front view），双眼直视镜头`,
        lockToken,
      },
      {
        angle: 'side',
        label: '侧面',
        cameraHint: '90度侧视图，轮廓与发型发饰清晰，比例与正面一致',
        prompt: `${consistencyPrompt}；视角：标准侧面三视图（side profile view），严格保持肩腰身高比例`,
        lockToken,
      },
      {
        angle: 'back',
        label: '背面',
        cameraHint: '180度背视图，展示背影发型与服装后片结构',
        prompt: `${consistencyPrompt}；视角：标准背面三视图（back view），服装纹理与背面细节闭合`,
        lockToken,
      },
    ];

    const record = {
      ok: true,
      id,
      projectId: cleanProjectId,
      name: cleanName,
      appearance: cleanAppearance,
      style: cleanStyle,
      bible: bible || null,
      lockToken,
      views,
      consistencyPrompt,
      createdAt: new Date().toISOString(),
    };

    ensureDirs();
    const filePath = path.join(turnaroundDir, `${id}.json`);
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf8');
    return { ...record, filePath };
  }

  async function createGrid9Previs({
    projectId = 'default_project',
    title = '未命名 9 宫格构图预演',
    aspectRatio = '9:16',
    characterLocks = [],
    shots = [],
    designTokens = null,
  } = {}) {
    ensureDirs();
    const cleanProjectId = sanitizeId(projectId, 'proj');
    const id = `previs_${cleanProjectId}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const normalizedShots = normalizeShots(shots);
    const normalizedLocks = normalizeCharacterLocks(characterLocks);
    const palette = resolvePalette(designTokens);
    const gridSvgPath = path.join(previsDir, `${id}.svg`);
    const statePath = path.join(previsDir, `${id}.json`);

    const previs = {
      id,
      projectId: cleanProjectId,
      title: String(title || '未命名 9 宫格构图预演').trim(),
      aspectRatio: String(aspectRatio || '9:16').trim(),
      approved: false,
      approvedBy: null,
      approvedAt: null,
      selectedShots: null,
      approvalNotes: '',
      gridSvgPath,
      shots: normalizedShots,
      characterLocks: normalizedLocks,
      designTokens: designTokens || null,
      createdAt: new Date().toISOString(),
    };

    fs.writeFileSync(gridSvgPath, renderGrid9Svg(previs, palette), 'utf8');
    fs.writeFileSync(statePath, JSON.stringify(previs, null, 2), 'utf8');
    return { ok: true, previs };
  }

  function getPrevis(previsId) {
    const cleanId = sanitizeId(previsId, '');
    if (!cleanId) return null;
    const statePath = path.join(previsDir, `${cleanId}.json`);
    if (!fs.existsSync(statePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      return null;
    }
  }

  function listPrevis(projectId) {
    if (!fs.existsSync(previsDir)) return [];
    const targetProject = projectId ? sanitizeId(projectId, '') : null;
    const items = [];
    for (const file of fs.readdirSync(previsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(previsDir, file), 'utf8'));
        if (targetProject && record.projectId !== targetProject) continue;
        items.push(record);
      } catch {
        // 跳过损坏文件
      }
    }
    return items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  function assertVideoGenerationAllowed(previsId) {
    const previs = getPrevis(previsId);
    if (!previs) {
      return {
        ok: false,
        code: 'GRID9_NOT_FOUND',
        error: `未找到 9 宫格构图预演记录：${String(previsId || '')}`,
      };
    }
    if (!previs.approved) {
      return {
        ok: false,
        code: 'GRID9_APPROVAL_REQUIRED',
        error: '请先确认 9 宫格构图预演，再启动批量视频算力生成。',
        previs,
      };
    }
    return { ok: true, previs };
  }

  function approveGrid9ForVideoGeneration({
    previsId,
    approvedBy = 'director',
    selectedShots,
    notes = '',
  } = {}) {
    const previs = getPrevis(previsId);
    if (!previs) {
      return {
        ok: false,
        code: 'GRID9_NOT_FOUND',
        error: `未找到 9 宫格构图预演记录：${String(previsId || '')}`,
      };
    }

    const validShotNos = new Set((previs.shots || []).map((s) => s.shotNo));
    const normalizedSelected = Array.isArray(selectedShots) && selectedShots.length > 0
      ? Array.from(new Set(selectedShots.map((n) => Number(n)).filter((n) => validShotNos.has(n)))).sort((a, b) => a - b)
      : Array.from(validShotNos).sort((a, b) => a - b);

    const updated = {
      ...previs,
      approved: true,
      approvedBy: String(approvedBy || 'director').trim(),
      approvedAt: new Date().toISOString(),
      selectedShots: normalizedSelected,
      approvalNotes: String(notes || '').trim(),
    };

    const statePath = path.join(previsDir, `${sanitizeId(previs.id, 'previs')}.json`);
    const palette = resolvePalette(updated.designTokens);
    fs.writeFileSync(statePath, JSON.stringify(updated, null, 2), 'utf8');
    if (updated.gridSvgPath) {
      fs.writeFileSync(updated.gridSvgPath, renderGrid9Svg(updated, palette), 'utf8');
    }

    return { ok: true, previs: updated };
  }

  return {
    baseDir: rootDir,
    buildCharacterTurnaroundSpec,
    createGrid9Previs,
    assertVideoGenerationAllowed,
    approveGrid9ForVideoGeneration,
    listPrevis,
    getPrevis,
  };
}

module.exports = {
  createDirectorPrevisService,
};
