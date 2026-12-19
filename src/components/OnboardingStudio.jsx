import React, { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import { markStartup } from '../startup-marks.js';
import { ZwIcon } from './Icons.jsx';
import FfmpegSetupCard from './FfmpegSetupCard.jsx';
import {
  ONBOARDING_SCENES,
  getOnboardingScene,
  defaultSceneInputs,
  buildKnowledgeForm,
  isDynamicScene,
} from '../../shared/onboarding-scenes.cjs';
import { buildSceneFrameHtml } from '../../shared/scene-frame-templates.cjs';
import complianceGuard from '../../shared/compliance-guard.cjs';

import coverEcommerce from '../assets/scenes/ecommerce.jpg';
import coverKnowledge from '../assets/scenes/knowledge.jpg';
import coverDrama from '../assets/scenes/drama.jpg';
import coverTraining from '../assets/scenes/training.jpg';
import coverArticle from '../assets/scenes/article.jpg';
import coverStage3d from '../assets/scenes/stage3d.jpg';

const SCENE_COVERS = {
  ecommerce: coverEcommerce,
  knowledge: coverKnowledge,
  drama: coverDrama,
  training: coverTraining,
  article: coverArticle,
  stage3d: coverStage3d,
};

// 预览场景（文章 / 3D）的专属示意版式缩略图；动态四场景由同源 HTML 模板在 iframe 内实时渲染。
const PREVIEW_MODULES = import.meta.glob('../assets/scenes/{article,stage3d}-[0-9][0-9].jpg', { eager: true, query: '?url', import: 'default' });
function previewThumb(sceneId, index) {
  const key = `../assets/scenes/${sceneId}-${String(index + 1).padStart(2, '0')}.jpg`;
  const hit = PREVIEW_MODULES[key];
  return typeof hit === 'string' ? hit : (hit && hit.default) || '';
}

function LiveShotFrame({ html, testId }) {
  const boxRef = useRef(null);
  const [scale, setScale] = useState(0.22);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const update = () => {
      const w = el.clientWidth || 0;
      if (w > 0) setScale(w / 1920);
    };
    update();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    return () => { if (ro) ro.disconnect(); };
  }, []);
  return (
    <div className="zw-shot-live-frame" ref={boxRef} data-testid={testId}>
      <iframe
        title={testId || 'dynamic-shot-frame'}
        srcDoc={html}
        sandbox=""
        tabIndex={-1}
        scrolling="no"
        style={{
          width: '1920px', height: '1080px', border: 0,
          transform: `scale(${scale})`, transformOrigin: 'top left',
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}

const MODEL_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', note: '文案与脚本强，性价比高' },
  { id: 'siliconflow', name: '硅基流动', note: '多模型聚合，国内直连' },
  { id: 'qwen', name: '通义千问', note: '中文商业文案与长文稳定' },
  { id: 'doubao', name: '火山方舟 · 豆包兼容接口', note: '豆包模型，兼容 OpenAI 协议' },
  { id: 'ollama', name: '本地 Ollama', note: '模型留在本机，离线可用' },
];

function defaultFormFor(sceneId) {
  const base = defaultSceneInputs(sceneId);
  return {
    brand: base.brand,
    title: base.title,
    spec: base.spec || '',
    roles: base.roles || { a: '', b: '' },
    speakers: base.speakers || [],
    sourceText: '',
    lines: base.lines,
  };
}

function formInputs(form) {
  return {
    brand: form.brand,
    title: form.title,
    spec: form.spec,
    roles: form.roles,
    speakers: form.speakers,
    sourceText: form.sourceText,
    lines: form.lines,
  };
}

function toFileUrl(mp4Path, cacheKey) {
  const raw = String(mp4Path || '').trim();
  if (!raw) return '';
  const norm = raw.replace(/\\/g, '/');
  const parts = norm.split('/');
  const drive = parts[0] || '';
  const rest = parts.slice(1).map((seg) => encodeURIComponent(seg)).join('/');
  const base = `file:///${drive}/${rest}`;
  return cacheKey ? `${base}?v=${encodeURIComponent(cacheKey)}` : base;
}

markStartup('onboardingStudioModule');
export default function OnboardingStudio({
  open = true,
  language = 'zh-CN',
  appState,
  initialView = 'gallery',
  initialSceneId = '',
  onOpenSettings,
  onOpenInfiniteCanvas,
  onAppStateChange,
  onShowToast,
  onDone,
}) {
  const en = /^en(-i)?/i.test(String(language || ''));
  const tr = (zh, english) => (en ? english : zh);
  const startSceneId = getOnboardingScene(initialSceneId || 'ecommerce').id;

  const [view, setView] = useState(initialView === 'studio' ? 'studio' : 'gallery');
  const [sceneId, setSceneId] = useState(startSceneId);
  const [form, setForm] = useState(() => defaultFormFor(startSceneId));
  const deferredForm = useDeferredValue(form);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [ffmpegCardOpen, setFfmpegCardOpen] = useState(false);
  const [runState, setRunState] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [composeMs, setComposeMs] = useState(0);
  const [lastRedo, setLastRedo] = useState(null);
  const [redoneShots, setRedoneShots] = useState([]);
  const [exportInfo, setExportInfo] = useState(null);
  const [complianceMode, setComplianceMode] = useState('strict');
  const [assetPanelShot, setAssetPanelShot] = useState(0);
  const [assetPick, setAssetPick] = useState(null);
  const [assetReason, setAssetReason] = useState('');
  const [abAssets, setAbAssets] = useState([]);
  const [abAssetsLoading, setAbAssetsLoading] = useState(false);
  const [lastAsset, setLastAsset] = useState(null);
  const [assetError, setAssetError] = useState('');
  const runIdRef = useRef('');
  const scene = useMemo(() => getOnboardingScene(sceneId), [sceneId]);
  const dynamicScene = isDynamicScene(sceneId);
  const ffmpegMissing = appState?.ffmpeg?.ok === false;
  const stage = runState?.stage || '';
  const composed = Boolean(runState?.compose?.mp4Path);
  const mp4Url = useMemo(
    () => toFileUrl(runState?.compose?.mp4Path, `${runState?.compose?.calls || 1}-${runState?.compose?.composedAt || ''}`),
    [runState?.compose?.mp4Path, runState?.compose?.calls, runState?.compose?.composedAt],
  );
  const posterUrl = useMemo(
    () => toFileUrl(runState?.compose?.posterPath || '', `poster-${runState?.compose?.calls || 1}-${runState?.compose?.composedAt || ''}`),
    [runState?.compose?.posterPath, runState?.compose?.calls, runState?.compose?.composedAt],
  );
  const stateRunId = runState?.runId || '';
  // 合成前实时合规预检（与后端/CLI/MCP 共用 shared/compliance-guard.cjs 同一词库）：输入即标红、给替换建议
  const compliance = useMemo(
    () => complianceGuard.checkCompliance({ sceneId, inputs: formInputs(form), mode: complianceMode }),
    [form, sceneId, complianceMode],
  );
  const complianceFixes = useMemo(
    () => complianceGuard.applyComplianceFixes({ sceneId, inputs: formInputs(form) }),
    [form, sceneId],
  );
  const hitsByShot = useMemo(() => {
    const map = {};
    for (const h of compliance.hits || []) {
      if (h.shotNo > 0) {
        if (!map[h.shotNo]) map[h.shotNo] = [];
        map[h.shotNo].push(h);
      }
    }
    return map;
  }, [compliance]);

  useEffect(() => {
    if (open) markStartup('onboardingStudioOpenEffect');
  }, [open]);

  if (!open) return null;

  const syncRunState = (next) => {
    if (!next) return;
    setRunState(next);
    if (next.runId) runIdRef.current = next.runId;
  };

  const enterScene = (id) => {
    const nextScene = getOnboardingScene(id);
    setSceneId(nextScene.id);
    setForm(defaultFormFor(nextScene.id));
    setRunState(null);
    runIdRef.current = '';
    setComposeMs(0);
    setError('');
    setNotice('');
    setLastRedo(null);
    setRedoneShots([]);
    setExportInfo(null);
    setAssetPanelShot(0);
    setAssetPick(null);
    setAssetReason('');
    setAbAssets([]);
    setAbAssetsLoading(false);
    setLastAsset(null);
    setAssetError('');
    setDrawerOpen(false);
    setView('studio');
  };

  const backToGallery = () => {
    setView('gallery');
    setError('');
    setNotice('');
  };

  const updateBrand = (value) => {
    setForm((prev) => {
      const oldBrand = prev.brand;
      const nextBrand = String(value);
      let lines = !nextBrand || !oldBrand || oldBrand === nextBrand
        ? prev.lines
        : prev.lines.map((line) => line.split(oldBrand).join(nextBrand));
      if (scene.id === 'knowledge' && prev.sourceText.includes('{brand}')) {
        const built = buildKnowledgeForm(prev.sourceText, { brand: nextBrand || scene.brandDefault, title: prev.title });
        if (built) lines = built.lines;
      }
      return { ...prev, brand: nextBrand, lines };
    });
  };

  const updateTitle = (value) => {
    setForm((prev) => {
      const oldTitle = prev.title;
      const nextTitle = String(value);
      let lines = !nextTitle || !oldTitle || oldTitle === nextTitle
        ? prev.lines
        : prev.lines.map((line) => line.split(oldTitle).join(nextTitle));
      if (scene.id === 'knowledge' && prev.sourceText.includes('{title}')) {
        const built = buildKnowledgeForm(prev.sourceText, { brand: prev.brand, title: nextTitle || scene.titleDefault });
        if (built) lines = built.lines;
      }
      return { ...prev, title: nextTitle, lines };
    });
  };

  const updateSpec = (value) => {
    setForm((prev) => {
      const oldSpec = prev.spec;
      const nextSpec = String(value);
      const lines = !nextSpec || !oldSpec || oldSpec === nextSpec
        ? prev.lines
        : prev.lines.map((line) => line.split(oldSpec).join(nextSpec));
      return { ...prev, spec: nextSpec, lines };
    });
  };

  const updateRole = (roleId, value) => {
    setForm((prev) => {
      const oldName = prev.roles?.[roleId] || '';
      const nextName = String(value);
      const lines = !nextName || !oldName || oldName === nextName
        ? prev.lines
        : prev.lines.map((line) => line.split(oldName).join(nextName));
      return { ...prev, roles: { ...(prev.roles || { a: '', b: '' }), [roleId]: nextName }, lines };
    });
  };

  const updateSpeaker = (index, speakerId) => {
    setForm((prev) => {
      const speakers = Array.isArray(prev.speakers) && prev.speakers.length
        ? [...prev.speakers]
        : [...(scene.speakers || ['a', 'b', 'a', 'b', 'a', 'b'])];
      speakers[index] = speakerId;
      return { ...prev, speakers };
    });
  };

  const updateSource = (value) => {
    setForm((prev) => {
      const next = String(value);
      let lines = prev.lines;
      if (scene.id === 'knowledge') {
        if (!next.trim()) {
          lines = defaultSceneInputs('knowledge').lines;
        } else {
          const built = buildKnowledgeForm(next, { brand: prev.brand || scene.brandDefault, title: prev.title || scene.titleDefault });
          if (built) lines = built.lines;
        }
      }
      return { ...prev, sourceText: next, lines };
    });
  };

  const updateLine = (index, value) => {
    setForm((prev) => ({
      ...prev,
      lines: prev.lines.map((line, i) => (i === index ? String(value) : line)),
    }));
  };

  const handleCompose = async () => {
    if (busy) return;
    if (typeof window === 'undefined' || !window.zaowuAPI?.sandboxQuickCompose) {
      setError(tr('当前环境不支持本机合成，请在造物桌面客户端中打开。', 'Local compose requires the ZaoWu desktop app.'));
      return;
    }
    // 合成前词库筛查：strict 命中阻断级词条直接拦截，不调用后端、不写任何成片或账本文件。
    // 需按证据手改的词条绝不提供一键替换；安全项也仅作快捷去修辞，是否发布仍由用户与法务判断。
    if (!compliance.allowed) {
      const autoCount = Number(compliance.autoFixableCount) || 0;
      const manualCount = Number(compliance.manualFixRequiredCount) || 0;
      setError(tr(
        `合规词库筛查未通过（strict）：${compliance.summaryText}${autoCount > 0 ? ` 可点下方「一键替换安全项」处理 ${autoCount} 条安全词条（仅去修辞，不新增背书）。` : ''}${manualCount > 0 ? ` 其余 ${manualCount} 条需按证据手改，不会自动改写。` : ''} 仅为词库筛查，未命中不代表合规。`,
        `Keyword screening blocked (strict): ${compliance.summaryText}${autoCount > 0 ? ` You may quick-replace ${autoCount} safe wording item(s).` : ''}${manualCount > 0 ? ` ${manualCount} evidence-dependent item(s) must be revised manually and are never auto-written.` : ''}`,
      ));
      return;
    }
    setBusy('compose');
    setError('');
    setNotice('');
    setExportInfo(null);
    setLastRedo(null);
    setLastAsset(null);
    setAssetError('');
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await window.zaowuAPI.sandboxQuickCompose({
        runId: runIdRef.current || '',
        sceneId,
        inputs: formInputs(form),
        projectTitle: `${form.brand || scene.brandDefault} · ${scene.title}（离线演示样片）`,
        complianceMode,
      });
      if (!res?.ok) {
        setError(res?.error || tr('合成未完成，请重试。', 'Compose did not complete. Please retry.'));
        if (res?.code === 'FFMPEG_MISSING') setFfmpegCardOpen(true);
        return;
      }
      const elapsed = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      syncRunState(res.state);
      setComposeMs(elapsed);
      setRedoneShots([]);
      const msg = tr(`1080P 有声成片已就绪：本机实测 ${(elapsed / 1000).toFixed(1)} 秒`, `1080P narrated film ready in ${(elapsed / 1000).toFixed(1)}s on this PC`);
      setNotice(msg);
      onShowToast?.(msg, 'ok');
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  };

  const handleRedoShot = async (shotNo) => {
    if (busy || !stateRunId) return;
    if (!compliance.allowed) {
      setError(tr('当前文案未通过严格合规词库筛查：需按证据手改的词条不会自动改写，请按标红提示处理后再重做本镜（仅为词库筛查，未命中不代表合规）。', 'Fix the keyword-screening hits first; evidence-dependent terms are never auto-replaced.'));
      return;
    }
    setBusy(`redo-${shotNo}`);
    setError('');
    setNotice('');
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await window.zaowuAPI.sandboxRedoShot({
        runId: stateRunId,
        shotNo,
        line: form.lines[shotNo - 1] || '',
        speakerId: scene.id === 'drama' ? (form.speakers[shotNo - 1] || '') : '',
        complianceMode,
      });
      if (!res?.ok) {
        setError(res?.error || tr('单镜重做未完成，请重试。', 'Shot redo did not complete.'));
        return;
      }
      const elapsed = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      syncRunState(res.state);
      setLastRedo({ ...(res.redo || {}), elapsedMs: elapsed });
      setLastAsset(null);
      setRedoneShots((prev) => (prev.includes(shotNo) ? prev : [...prev, shotNo]));
      setExportInfo(null);
      const who = res.redo?.speakerName ? tr(`（${res.redo.speakerName}）`, ` (${res.redo.speakerName})`) : '';
      const msg = tr(
        `第 ${shotNo} 镜已局部重做${who}：仅重算该镜的配音${res.redo?.frameRendered ? '与动态版式帧' : ''}，其余 5 镜复用已有 WAV（${(elapsed / 1000).toFixed(1)} 秒）`,
        `Shot ${shotNo} redone locally; only that shot's voice${res.redo?.frameRendered ? ' and dynamic frame were' : ' was'} regenerated (${(elapsed / 1000).toFixed(1)}s)`,
      );
      setNotice(msg);
      onShowToast?.(msg, 'ok');
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  };

  const handleExport = async () => {
    if (busy || !stateRunId) return;
    setBusy('export');
    setError('');
    try {
      const res = await window.zaowuAPI.sandboxExport({ runId: stateRunId, locale: en ? 'en-US' : 'zh-CN' });
      if (!res?.ok) {
        setError(res?.error || tr('导出离线验收包未完成，请重试。', 'Export did not complete.'));
        return;
      }
      syncRunState(res.state);
      setExportInfo(res.state?.delivery || res.delivery || null);
      setNotice(tr('离线验收包已导出：含成片、6 张当前分镜、合规预检报告、审校账本与校验清单。', 'Offline acceptance pack exported with film, current frames, compliance report, review log and checksums.'));
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  };

  const applyFieldFix = (field) => {
    const fix = (complianceFixes.fixedFields || []).find((f) => f && f.field === field);
    if (!fix) return;
    if (field === 'brand' || field === 'title' || field === 'spec') {
      setForm((prev) => ({ ...prev, [field]: fix.after }));
      return;
    }
    const m = /^line([1-6])$/.exec(field);
    if (m) updateLine(Number(m[1]) - 1, fix.after);
  };

  const renderFieldCompliance = (field, shotNo = 0) => {
    const hits = (compliance.hits || []).filter((h) => (shotNo > 0 ? (h.shotNo === shotNo && h.field === `line${shotNo}`) : h.field === field));
    if (!hits.length) return null;
    const fix = (complianceFixes.fixedFields || []).find((f) => f && f.field === field);
    const autoHits = hits.filter((h) => h.autoFix === true);
    const manualHits = hits.filter((h) => h.autoFix !== true);
    const worst = hits.some((h) => h.level === 'block') ? 'block' : 'warn';
    const keyPart = shotNo > 0 ? `line` : 'field';
    const idPart = shotNo > 0 ? String(shotNo) : field;
    return (
      <div className={`zw-studio-compliance-hit is-${worst}`} data-testid={`studio-${keyPart}-hit-${idPart}`} data-hits={hits.length} data-worst-level={worst} data-manual-hits={manualHits.length} data-auto-hits={autoHits.length}>
        {hits.map((h, k) => {
          const isAuto = h.autoFix === true && Boolean(h.suggestion);
          return (
            <div key={`${h.word}-${k}`} className={`zw-studio-compliance-hit-row ${isAuto ? 'is-auto' : 'is-manual'}`} data-hit-action={isAuto ? 'auto' : 'manual'}>
              <span className="zw-studio-compliance-tag">{h.level === 'block' ? tr('阻断', 'Block') : tr('提示', 'Warn')}</span>
              <span className="zw-studio-compliance-text">
                {tr(`命中「${h.word}」（${h.categoryLabel}）`, `Matched "${h.word}" (${h.categoryLabel})`)}
                {isAuto
                  ? <b className="is-auto-label">{tr(` → 安全项，可快捷替换为「${h.suggestion}」`, ` → safe item, quick replace with "${h.suggestion}"`)}</b>
                  : <b className="is-manual-label">{tr(' → 需按证据手改，不会自动改写', ' → manual fix with evidence; never auto-replaced')}</b>}
              </span>
              <span className="zw-studio-compliance-snippet">“{h.snippet}”</span>
              {!isAuto && h.handFixHint ? (
                <span className="zw-studio-compliance-hint" data-testid={`studio-${keyPart}-hint-${idPart}-${k}`}>{tr(h.handFixHint, h.handFixHint)}</span>
              ) : null}
            </div>
          );
        })}
        {manualHits.length > 0 ? (
          <div className="zw-studio-compliance-manual-note" data-testid={`studio-${keyPart}-manual-note-${idPart}`}>
            {tr(`其中 ${manualHits.length} 条需按证据手改，不会纳入一键替换，也不提供替换词；请删除或按可核验事实改写后再合成。仅为词库筛查，未命中不代表合规。`, `${manualHits.length} hit(s) need manual revision with evidence and are never auto-replaced. Screening only; no hit does not mean compliance.`)}
          </div>
        ) : null}
        {fix && fix.changed ? (
          <button
            type="button"
            className="zw-studio-btn is-sm zw-studio-compliance-fix"
            data-testid={`studio-${keyPart}-fix-${idPart}`}
            onClick={() => applyFieldFix(field)}
            title={fix.after}
          >
            {tr(`仅一键替换 ${fix.autoFixableCount || autoHits.length} 条安全项（安全去修辞，不新增背书${(fix.manualFixRequiredCount || manualHits.length) > 0 ? `；${fix.manualFixRequiredCount || manualHits.length} 条需按证据手改的词条不会改写` : ''}）：${fix.after}`, `Quick-replace only ${fix.autoFixableCount || autoHits.length} safe wording item(s)${(fix.manualFixRequiredCount || manualHits.length) > 0 ? `; ${fix.manualFixRequiredCount || manualHits.length} evidence-dependent item(s) are left untouched` : ''}: ${fix.after}`)}
          </button>
        ) : null}
      </div>
    );
  };

  const openAssetPanel = async (shotNo) => {
    if (busy || !stateRunId) return;
    setAssetError('');
    if (assetPanelShot === shotNo) { setAssetPanelShot(0); return; }
    setAssetPanelShot(shotNo);
    setAssetPick(null);
    setAssetReason('');
    setAbAssets([]);
    if (typeof window !== 'undefined' && window.zaowuAPI?.sandboxListShotAssets) {
      setAbAssetsLoading(true);
      try {
        const res = await window.zaowuAPI.sandboxListShotAssets({ runId: stateRunId, shotNo });
        if (res?.ok && Array.isArray(res.assets)) setAbAssets(res.assets.filter((a) => Number(a.shotNo) === shotNo));
      } catch { /* 列表失败不阻断本地图片选择 */ } finally {
        setAbAssetsLoading(false);
      }
    }
  };

  const handlePickAssetFile = (shotNo, file) => {
    if (!file) return;
    setAssetError('');
    const localPath = (typeof window !== 'undefined' && window.zaowuAPI?.getPathForFile) ? window.zaowuAPI.getPathForFile(file) : (file.path || '');
    if (!localPath) {
      setAssetError(tr('无法读取所选图片的本地路径，请重新选择。', 'Could not read the local path of the selected image.'));
      return;
    }
    const baseName = String(localPath).split(/[\\/]/).pop() || file.name || tr('本地图片', 'local image');
    const version = `local-${Date.now().toString(36)}`;
    setAssetPick({ path: localPath, name: baseName, version, sha256: '', label: `本地素材 · ${baseName}`, source: 'local' });
  };

  const chooseAbAsset = (shotNo, asset) => {
    setAssetError('');
    const baseName = String(asset.file || '').split(/[\\/]/).pop() || asset.version || 'ab-asset';
    setAssetPick({ path: asset.file, name: baseName, version: asset.version, sha256: asset.sha256 || '', label: asset.label || `A/B · ${asset.version}`, source: 'ab' });
  };

  const handleApplyAsset = async (shotNo) => {
    if (busy || !stateRunId) return;
    const reasonText = String(assetReason || '').trim();
    if (!assetPick || !assetPick.path) {
      setAssetError(tr('请先选择本地 PNG/JPG 图片，或选择一个已有 A/B 版本。', 'Pick a local PNG/JPG image or an existing A/B version first.'));
      return;
    }
    if (!reasonText) {
      setAssetError(tr('请填写修改理由（必填，会写入审校账本）。', 'Please enter a reason (required, written to the review ledger).'));
      return;
    }
    if (!compliance.allowed) {
      setAssetError(tr('当前文案未通过严格合规预检，请先按标红建议修改台词后再回灌。', 'Fix the compliance hits in the script before applying shot assets.'));
      return;
    }
    setBusy(`asset-${shotNo}`);
    setAssetError('');
    setError('');
    setNotice('');
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await window.zaowuAPI.sandboxApplyShotAsset({
        runId: stateRunId, shotNo, assetPath: assetPick.path, assetSha256: assetPick.sha256 || '', version: assetPick.version,
        label: assetPick.label || '', reason: reasonText, action: 'ab-apply', complianceMode,
      });
      if (!res?.ok) {
        setAssetError(res?.error || tr('单镜素材回灌未完成，请重试。', 'Shot asset apply did not complete.'));
        return;
      }
      const elapsed = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      syncRunState(res.state);
      setLastAsset({ ...(res.apply || {}), shotNo, elapsedMs: elapsed });
      setExportInfo(null);
      setRedoneShots([]);
      setAssetPick(null);
      setAssetReason('');
      setAssetPanelShot(0);
      const msg = tr(`第 ${shotNo} 镜素材已回灌并重新合成 1080P 成片：只重渲染本镜，其余 5 镜动态帧与 6 镜配音复用（${(elapsed / 1000).toFixed(1)} 秒）`, `Shot ${shotNo} asset applied and film recomposed locally in ${(elapsed / 1000).toFixed(1)}s; other 5 frames and all 6 voice tracks reused.`);
      setNotice(msg);
      onShowToast?.(msg, 'ok');
    } catch (err) {
      setAssetError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  };

  const handleUndoAsset = async (shotNo) => {
    if (busy || !stateRunId) return;
    const reasonText = String(assetReason || '').trim();
    if (!reasonText) {
      setAssetError(tr('请先填写撤销理由（必填，会写入审校账本）。', 'Please enter an undo reason first (required).'));
      return;
    }
    setBusy(`undo-asset-${shotNo}`);
    setAssetError('');
    setError('');
    setNotice('');
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await window.zaowuAPI.sandboxUndoShotAsset({ runId: stateRunId, shotNo, reason: reasonText, complianceMode });
      if (!res?.ok) {
        setAssetError(res?.error || tr('撤销恢复上一版未完成，请重试。', 'Undo to the previous version did not complete.'));
        return;
      }
      const elapsed = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      syncRunState(res.state);
      setLastAsset({ ...(res.undo || {}), shotNo, action: 'undo-asset', elapsedMs: elapsed });
      setExportInfo(null);
      setRedoneShots([]);
      setAssetPick(null);
      setAssetReason('');
      setAssetPanelShot(0);
      const restoredLabel = res.undo?.restoredVersion && res.undo.restoredVersion !== 'base'
        ? tr(`恢复到素材版本 ${res.undo.restoredVersion}`, `restored asset ${res.undo.restoredVersion}`)
        : tr('恢复为原始版式帧', 'restored the original layout frame');
      const msg = tr(`第 ${shotNo} 镜已撤销素材回灌并${restoredLabel}：重新合成完成（${(elapsed / 1000).toFixed(1)} 秒）`, `Shot ${shotNo} asset reverted (${restoredLabel}) and film recomposed in ${(elapsed / 1000).toFixed(1)}s`);
      setNotice(msg);
      onShowToast?.(msg, 'ok');
    } catch (err) {
      setAssetError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  };

  const finishStudio = async () => {
    try {
      await onDone?.({ onboarded: true });
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const openModelSettings = (preset) => {
    setDrawerOpen(true);
    onOpenSettings?.('model', preset?.id || '');
  };

  const renderTopBar = () => (
    <header className="zw-studio-top">
      <div className="zw-studio-brand" data-testid="studio-brand">
        <b>{tr('造物 ZaoWu', 'ZaoWu')}</b>
        <span>{tr('商业成片工作台 · 一屏出片', 'Commercial film studio · one-screen output')}</span>
      </div>
      <span className="zw-studio-spacer" />
      {view === 'studio' && (
        <button type="button" className="zw-studio-btn is-ghost" data-testid="studio-back-btn" onClick={backToGallery}>
          <ZwIcon name="chevron-left" size={14} />
          {tr('返回场景画廊', 'Back to scenes')}
        </button>
      )}
      <button
        type="button"
        className="zw-studio-btn"
        data-testid="model-drawer-btn"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen((v) => !v)}
      >
        <ZwIcon name="plug" size={14} />
        {tr('连接 AI 模型（自由生成）', 'Connect AI model (free generation)')}
      </button>
      <button type="button" className="zw-studio-btn is-ghost" data-testid="studio-skip-btn" onClick={finishStudio}>
        {tr('进入工作台', 'Open workspace')}
      </button>
    </header>
  );

  const renderModelDrawer = () => {
    if (!drawerOpen) return null;
    return (
      <aside className="zw-studio-drawer" data-testid="model-drawer" aria-label={tr('连接 AI 模型', 'Connect AI model')}>
        <div className="zw-studio-drawer-head">
          <div>
            <b>{tr('连接 AI 模型（自由生成）', 'Connect AI model')}</b>
            <small>{tr('想让模型按你的想法自由写词、生成画面时再连。不连也能先用当前场景走完 1080P 样片。', 'Optional for free-form scripts and visuals. The current scene can already render a 1080P sample without it.')}</small>
          </div>
          <button type="button" className="zw-studio-btn is-sm is-ghost" data-testid="model-drawer-close" onClick={() => setDrawerOpen(false)} aria-label={tr('关闭抽屉', 'Close')}>
            <ZwIcon name="x" size={14} />
          </button>
        </div>
        <div className="zw-model-preset-list">
          {MODEL_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="zw-model-preset"
              data-testid={`model-preset-${preset.id}`}
              onClick={() => openModelSettings(preset)}
            >
              <div>
                <b>{preset.name}</b>
                <small>{preset.note}</small>
              </div>
              <span>{tr('一键预设', 'Preset')}</span>
            </button>
          ))}
        </div>
      </aside>
    );
  };

  const renderGallery = () => (
    <div className="zw-studio-body" data-testid="scene-gallery">
      <div className="zw-studio-hero">
        <div>
          <p className="zw-studio-kicker">{tr('选一个场景，直接进画布出片', 'Pick a scene and go straight to the canvas')}</p>
          <h1>{tr('今天想拍哪一类视频？', 'What kind of video do you want to make today?')}</h1>
          <p>
            {tr(
              '点一张场景卡 → 改 1–2 句自己的品牌名、规格、要点或台词 → 点一下合成，约 45 秒内在本机拿到 1080P 有声成片。不用配 Key，也不用敲命令。',
              'Pick a scene card, edit a brand, spec or line, then compose. Get a 1080P narrated film on this PC in about 45 seconds, with no key and no command line.',
            )}
          </p>
        </div>
        <div className="zw-studio-steps" data-testid="studio-steps">
          <span><b>1</b>{tr('选场景', 'Pick a scene')}</span>
          <span><b>2</b>{tr('改两句词', 'Edit a line')}</span>
          <span><b>3</b>{tr('立即合成 1080P', 'Compose 1080P')}</span>
        </div>
      </div>
      {ffmpegMissing && (
        <div className="zw-studio-note zw-studio-ffmpeg-hint" data-testid="studio-ffmpeg-hint">
          {tr('这台电脑还没装 FFmpeg：不影响先逛场景，点合成时可在应用内一键安装（只装一次，不动系统 PATH）。', 'FFmpeg is not installed yet. You can still browse scenes; install it in-app in one click when composing.')}
          <button type="button" className="zw-studio-btn is-sm zw-studio-ffmpeg-btn" data-testid="studio-ffmpeg-hint-btn" onClick={() => setFfmpegCardOpen((v) => !v)}>
            {tr('查看一键安装', 'Set up FFmpeg')}
          </button>
        </div>
      )}
      {ffmpegMissing && ffmpegCardOpen && (
        <div className="zw-studio-panel zw-studio-ffmpeg-card" data-testid="studio-ffmpeg-card">
          <FfmpegSetupCard appState={appState} language={language} compact onStateChange={onAppStateChange} onShowToast={onShowToast} />
        </div>
      )}
      <div className="zw-scene-grid" role="list" aria-label={tr('6 大商业场景', 'Six commercial scenes')}>
        {ONBOARDING_SCENES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="listitem"
            className={`zw-scene-card is-${item.frameMode}`}
            data-testid={`scene-card-${item.id}`}
            data-scene-index={item.index}
            data-frame-mode={item.frameMode}
            onClick={() => enterScene(item.id)}
          >
            <img src={SCENE_COVERS[item.coverKey]} alt="" loading="eager" />
            <span className="zw-scene-shade" />
            <span className={`zw-scene-badge is-${item.frameMode}`}>{item.badge}</span>
            <span className="zw-scene-duration">{item.durationLabel}</span>
            <span className="zw-scene-meta">
              <span className="zw-scene-title-row">
                <b>{item.title}</b>
                <em>{item.subtitle}</em>
              </span>
              <span className="zw-scene-flow">
                {item.flow.map((step) => <span key={step}>{step}</span>)}
              </span>
              <span className="zw-scene-tags">
                {item.tags.map((tag) => <span key={tag}>#{tag}</span>)}
              </span>
            </span>
          </button>
        ))}
      </div>
      <p className="zw-studio-note" data-testid="gallery-honesty-note">
        {tr(
          '画面说明：电商新品带货、知识口播、微短剧分镜、企业培训 4 大场景为动态版式帧，品牌、规格、数字、角色与每镜步骤台词会实时画入 6 镜画面；文章与 3D 为预览示意版式帧。全部画面为内置精调版式演示帧，非 AI 实时生成；配音由本机语音真实合成、成片由本机 FFmpeg 真实合成。想自由生成新画面，点右上角「连接 AI 模型（自由生成）」。',
          'E-commerce, knowledge, drama and training scenes draw your brand, spec, numbers, roles and per-shot lines into the 6 dynamic frames; article and 3D are preview layouts. All visuals are built-in tuned demo frames, not live AI generation. Narration and film are composed locally on this PC.',
        )}
      </p>
    </div>
  );

  const renderStage = () => (
    <div className="zw-studio-panel zw-studio-video-wrap" data-testid="studio-preview-canvas">
      <div className="zw-studio-video-frame">
        {composed ? (
          <video
            key={mp4Url}
            data-testid="studio-video-result"
            data-mp4-path={runState?.compose?.mp4Path || ''}
            data-compose-calls={runState?.compose?.calls || 0}
            data-poster-path={runState?.compose?.posterPath || ''}
            poster={posterUrl || undefined}
            controls
            playsInline
            preload="auto"
            src={mp4Url}
          />
        ) : (
          <div className="zw-studio-video-placeholder" data-testid="studio-video-placeholder">
            <ZwIcon name="film" size={30} />
            <b>{busy === 'compose' ? tr('正在本机配音并合成 1080P…', 'Composing 1080P locally…') : tr('你的 1080P 成片会出现在这里', 'Your 1080P film will appear here')}</b>
            <span>
              {dynamicScene
                ? tr('改好左边的品牌、规格或台词，点「立即合成 1080P 预览成片」。画面按当前输入实时绘制并带平滑推近动效，声音由这台电脑真实配音并烧录字幕。', 'Edit the fields on the left and click Compose. Frames follow your inputs with a gentle push-in; subtitles are burned from your lines.')
                : tr('当前是预览示意版式：改词会进入本机配音与字幕，画面为专属示意帧；点「立即合成 1080P 预览成片」可直出。', 'Preview layout: your edits drive local narration and subtitles while visuals stay illustrative; compose to get the 1080P film.')}
            </span>
          </div>
        )}
      </div>
      <div className="zw-studio-result-bar">
        <div className="zw-studio-result-meta">
          {composed ? (
            <>
              <b data-testid="studio-video-meta">
                {tr('1080P 有声成片', '1080P narrated film')} · {runState.compose.width}×{runState.compose.height} · H.264 + AAC · {Number(runState.compose.durationSec || 0).toFixed(2)}s
                {runState.compose.motionMode ? tr(' · 平滑推近', ' · smooth push-in') : ''}
              </b>
              <span data-testid="studio-compose-meta">
                {composeMs > 0 ? tr(`本次合成实测 ${(composeMs / 1000).toFixed(1)} 秒`, `Measured compose ${(composeMs / 1000).toFixed(1)}s`) : tr('由本机 FFmpeg 快车道合成', 'Composed by local FFmpeg fast lane')}
                {runState?.compose?.fastLane ? tr(' · 逐镜烧录字幕快车道', ' · per-shot subtitle burn fast lane') : ''}
                {runState?.compose?.framesMode === 'dynamic' ? tr(' · 动态版式帧', ' · dynamic frames') : ''}
              </span>
            </>
          ) : (
            <span>{tr('等待合成', 'Waiting for compose')}</span>
          )}
        </div>
        <div className="zw-studio-result-actions">
          {composed && (
            <button
              type="button"
              className="zw-studio-btn"
              data-testid="studio-export-btn"
              disabled={busy === 'export'}
              onClick={handleExport}
            >
              <ZwIcon name="download" size={14} />
              {busy === 'export' ? tr('正在导出验收包…', 'Exporting…') : tr('一键导出离线验收包', 'Export offline acceptance pack')}
            </button>
          )}
          <button type="button" className="zw-studio-btn is-primary" data-testid="studio-finish-btn" onClick={finishStudio}>
            {tr('进入造物工作台', 'Open ZaoWu workspace')}
            <ZwIcon name="chevron-right" size={14} />
          </button>
        </div>
      </div>
      {exportInfo && (
        <div className="zw-studio-export" data-testid="studio-export-result">
          <b>{tr('离线验收包已导出', 'Offline acceptance pack exported')}</b>
          {' · '}
          {exportInfo.zipName || ''} · {Number(exportInfo.bytes || 0).toLocaleString()} B ·{' '}
          {tr('校验', 'checksum')} {exportInfo.checksum?.ok ? tr('通过', 'passed') : tr('未通过', 'failed')}（{tr('已校验', 'checked')} {exportInfo.checksum?.checked ?? 0} {tr('项', 'files')} · {tr('共', 'total')} {exportInfo.zippedFileCount ?? exportInfo.files?.length ?? 0} {tr('个文件', 'files')}）
          <div>{exportInfo.zipPath}</div>
          <div>{tr('含 compliance-report.json / review-log.json / acceptance-report.html / checksums.txt', 'Includes compliance-report.json / review-log.json / acceptance-report.html / checksums.txt')}</div>
        </div>
      )}
      {error && <div className="zw-studio-error zw-studio-mt12" data-testid="studio-error">{error}</div>}
    </div>
  );

  const renderComposeActions = () => (
    <>
      <div
        className={`zw-studio-compliance is-${compliance.status}`}
        data-testid="studio-compliance-summary"
        data-compliance-status={compliance.status}
        data-compliance-hits={compliance.totalHits}
        data-compliance-mode={compliance.mode}
        data-manual-count={compliance.manualFixRequiredCount || 0}
        data-auto-count={compliance.autoFixableCount || 0}
      >
        <div className="zw-studio-compliance-head">
          <b data-testid="studio-compliance-title">
            {compliance.status === 'pass'
              ? tr('词库筛查通过：未命中词库词条（未命中不代表合规）', 'Keyword screening passed: no list terms found (no hit does not mean compliance)')
              : (compliance.status === 'blocked'
                ? tr(`词库筛查阻断：命中 ${compliance.blockCount} 条阻断级词条（需按证据手改 ${compliance.manualFixRequiredCount || 0} 条），不会自动改写`, `Keyword screening blocked: ${compliance.blockCount} block-level hit(s); ${compliance.manualFixRequiredCount || 0} need manual evidence`)
                : tr(`词库筛查提示：命中 ${compliance.totalHits} 条（需按证据手改 ${compliance.manualFixRequiredCount || 0} 条），请复核`, `Keyword screening notice: ${compliance.totalHits} hit(s); ${compliance.manualFixRequiredCount || 0} need manual evidence`))}
          </b>
          <label className="zw-studio-compliance-mode" title={tr('勾选：命中阻断级词条时拦截合成；取消：仅提示仍可合成', 'Checked: block compose on block-level hits; unchecked: warn only')}>
            <input
              type="checkbox"
              data-testid="studio-compliance-strict"
              checked={complianceMode === 'strict'}
              onChange={(e) => setComplianceMode(e.target.checked ? 'strict' : 'warn')}
            />
            {tr('严格合规（命中即拦截）', 'Strict (block on hits)')}
          </label>
        </div>
        <small>{compliance.summaryText}</small>
        <small className="zw-studio-compliance-disclaimer" data-testid="studio-compliance-disclaimer">
          {tr('仅为内置词库离线筛查，不构成法律意见，也不替代平台审核或法务判断；未命中不代表合规。需按证据手改的词条只提示手改，绝不自动改写或写入替换词；安全项仅限去修辞语气词。', 'Offline keyword screening only; no hit does not mean compliance. Evidence-dependent terms are never auto-replaced.')}
        </small>
      </div>
      <button
        type="button"
        className="zw-studio-btn is-primary is-lg"
        data-testid="studio-compose-btn"
        disabled={busy === 'compose'}
        onClick={handleCompose}
      >
        <ZwIcon name="sparkles" size={16} />
        {busy === 'compose'
          ? tr('正在本机配音并合成 1080P…', 'Composing 1080P locally…')
          : (composed ? tr('重新合成 1080P 预览成片', 'Re-compose 1080P preview') : tr('立即合成 1080P 预览成片', 'Compose 1080P preview now'))}
      </button>
      <div className="zw-studio-hint" data-testid="studio-compose-hint">
        {tr(
          '免 Key 直出：本机真实配音 + FFmpeg 1080P 快车道（逐镜烧录字幕 + 平滑推近，约 45 秒内完成，取决于电脑性能）。合成后可单独重做任意一镜，其余镜头复用已有配音与画面。',
          'No key needed: local narration + FFmpeg 1080P fast lane (per-shot burned subtitles with gentle push-in, usually within 45s). After compose you can redo any single shot while the rest reuse cached audio and frames.',
        )}
      </div>
      {notice && <div className="zw-studio-okline" data-testid="studio-notice">{notice}</div>}
      {error && (
        <div className="zw-studio-error" data-testid="studio-error-form">
          {error}
          {ffmpegMissing && (
            <div className="zw-studio-mt8">
              <button type="button" className="zw-studio-btn is-sm" data-testid="studio-ffmpeg-inline-btn" onClick={() => setFfmpegCardOpen((v) => !v)}>
                {tr('展开应用内一键安装', 'Set up FFmpeg in-app')}
              </button>
              {ffmpegCardOpen && (
                <div className="zw-studio-mt10" data-testid="studio-ffmpeg-card-inline">
                  <FfmpegSetupCard appState={appState} language={language} compact onStateChange={onAppStateChange} onShowToast={onShowToast} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );

  const renderForm = () => (
    <aside className="zw-studio-panel zw-studio-form" data-testid="studio-director-form">
      <div className="zw-studio-form-head">
        <b>{tr('导演表单', 'Director form')}</b>
        <span className="zw-studio-chip">{scene.title}</span>
      </div>
      <div className="zw-studio-honesty" data-testid="studio-honesty-note">
        {dynamicScene
          ? tr(
            '当前为动态版式帧（内置精调版式演示帧，非 AI 绘图）：你改写的品牌名、商品名、规格、数字要点、台词与角色会实时画入 1080P 分镜，并真实写入本机配音和烧录字幕。',
            'Dynamic built-in layouts (not AI painting): your brand, title, spec, numbers, lines and roles are drawn into the 1080p frames and written into local narration and subtitles.',
          )
          : tr(
            '当前为预览示意版式：画面是专属示意帧，不随改词重绘（非 AI 实时生成）；你改写的品牌、标题与台词会写入本机配音和烧录字幕，可正常合成 1080P 成片。',
            'Preview layout: visuals stay as dedicated illustrative frames while your edits drive local narration and subtitles.',
          )}
      </div>
      {renderComposeActions()}
      <div className="zw-studio-field">
        <label htmlFor="studio-brand-input">{scene.brandLabel}</label>
        <input
          id="studio-brand-input"
          data-testid="studio-brand-input"
          type="text"
          value={form.brand}
          maxLength={24}
          onChange={(e) => updateBrand(e.target.value)}
          className={((compliance.hits || []).some((h) => h.field === 'brand' && h.level === 'block')) ? 'is-compliance-block' : (((compliance.hits || []).some((h) => h.field === 'brand')) ? 'is-compliance-warn' : undefined)}
          aria-invalid={((compliance.hits || []).some((h) => h.field === 'brand' && h.level === 'block')) ? 'true' : undefined}
        />
        {renderFieldCompliance('brand')}
      </div>
      <div className="zw-studio-field">
        <label htmlFor="studio-title-input">{scene.titleLabel}</label>
        <input
          id="studio-title-input"
          data-testid="studio-title-input"
          type="text"
          value={form.title}
          maxLength={28}
          onChange={(e) => updateTitle(e.target.value)}
          className={((compliance.hits || []).some((h) => h.field === 'title' && h.level === 'block')) ? 'is-compliance-block' : (((compliance.hits || []).some((h) => h.field === 'title')) ? 'is-compliance-warn' : undefined)}
          aria-invalid={((compliance.hits || []).some((h) => h.field === 'title' && h.level === 'block')) ? 'true' : undefined}
        />
        {renderFieldCompliance('title')}
      </div>
      {scene.specDefault && (
        <div className="zw-studio-field">
          <label htmlFor="studio-spec-input">{scene.specLabel || tr('规格 / 容量', 'Spec')}</label>
          <input
            id="studio-spec-input"
            data-testid="studio-spec-input"
            type="text"
            value={form.spec}
            maxLength={20}
            onChange={(e) => updateSpec(e.target.value)}
            className={((compliance.hits || []).some((h) => h.field === 'spec' && h.level === 'block')) ? 'is-compliance-block' : (((compliance.hits || []).some((h) => h.field === 'spec')) ? 'is-compliance-warn' : undefined)}
            aria-invalid={((compliance.hits || []).some((h) => h.field === 'spec' && h.level === 'block')) ? 'true' : undefined}
          />
          {renderFieldCompliance('spec')}
        </div>
      )}
      {scene.id === 'drama' && (
        <div className="zw-studio-field" data-testid="studio-role-fields">
          <label>{tr('双角色与声线（不同角色自动切换声线与正反打机位）', 'Two roles and voices (voice and camera side follow the speaker)')}</label>
          <div className="zw-role-row">
            <div className="zw-role-card is-a">
              <span className="zw-role-tag"><i />{tr('角色 A', 'Role A')}</span>
              <input
                data-testid="studio-role-a-input"
                type="text"
                value={form.roles.a}
                maxLength={12}
                aria-label={tr('角色 A 名称', 'Role A name')}
                onChange={(e) => updateRole('a', e.target.value)}
              />
              <small>{scene.roles[0].voiceLabel}</small>
            </div>
            <div className="zw-role-card is-b">
              <span className="zw-role-tag"><i />{tr('角色 B', 'Role B')}</span>
              <input
                data-testid="studio-role-b-input"
                type="text"
                value={form.roles.b}
                maxLength={12}
                aria-label={tr('角色 B 名称', 'Role B name')}
                onChange={(e) => updateRole('b', e.target.value)}
              />
              <small>{scene.roles[1].voiceLabel}</small>
            </div>
          </div>
        </div>
      )}
      {scene.id === 'knowledge' && (
        <div className="zw-studio-field" data-testid="studio-source-field">
          <label htmlFor="studio-source-input">{scene.sourceLabel}</label>
          <textarea
            id="studio-source-input"
            className="zw-studio-source"
            data-testid="studio-source-input"
            rows={3}
            maxLength={2000}
            value={form.sourceText}
            placeholder={scene.sourcePlaceholder}
            onChange={(e) => updateSource(e.target.value)}
          />
          <small className="zw-studio-field-hint">
            {tr('输入即自动拆成 6 镜：数字与百分比整块保留、不拆断；拆分后仍可在下方逐镜微调。', 'Pasting notes splits them into 6 shots while keeping numbers intact; you can still edit each shot below.')}
          </small>
        </div>
      )}
      <div className="zw-studio-field">
        <label>{scene.id === 'drama' ? tr('6 镜对白台词（可直接改；每镜说话人可在右侧分镜卡切换）', '6 dialogue lines (edit here; switch the speaker on each storyboard card)') : tr('6 镜口播 / 字幕台词（可直接改）', '6-shot narration and subtitle lines')}</label>
        {form.lines.map((line, i) => {
          const shotHits = hitsByShot[i + 1] || [];
          const worst = shotHits.some((h) => h.level === 'block') ? 'block' : (shotHits.length ? 'warn' : '');
          return (
            <div className={`zw-studio-line${worst ? ` is-compliance-${worst}` : ''}`} key={i} data-compliance={worst || 'ok'}>
              <span className="zw-studio-line-no">SHOT {String(i + 1).padStart(2, '0')}</span>
              <div className="zw-studio-line-body">
                <textarea
                  data-testid={`studio-line-${i + 1}`}
                  className={worst ? `is-compliance-${worst}` : undefined}
                  rows={2}
                  maxLength={80}
                  value={line}
                  onChange={(e) => updateLine(i, e.target.value)}
                  aria-label={tr(`第 ${i + 1} 镜台词`, `Shot ${i + 1} line`)}
                  aria-invalid={worst === 'block' ? 'true' : undefined}
                />
                {renderFieldCompliance(`line${i + 1}`, i + 1)}
              </div>
            </div>
          );
        })}
      </div>
      {scene.id === 'stage3d' && (
        <button type="button" className="zw-studio-btn" data-testid="studio-open-infinite-btn" onClick={() => onOpenInfiniteCanvas?.()}>
          <ZwIcon name="box" size={14} />
          {tr('进入无限画布 / Stage3D 导演台', 'Open infinite canvas / Stage3D')}
        </button>
      )}
    </aside>
  );

  const renderStoryboard = () => (
    <div className="zw-studio-panel zw-studio-storyboard" data-testid="studio-storyboard">
      <div className="zw-studio-storyboard-head">
        <b>{tr('6 镜分镜预览与单镜重做', '6-shot storyboard and single-shot redo')}</b>
        <span>
          {dynamicScene
            ? tr('画面按左侧输入实时绘制；改台词/角色后点「重做本镜」只重算这一镜（画面、配音与字幕同步）', 'Frames follow your inputs live; redo a single shot to regenerate only its frame, narration and subtitle')
            : tr('预览示意版式：改词只更新配音与字幕，不重绘画面；可重新合成成片', 'Preview layout: edits update narration and subtitles only; re-compose to rebuild the film')}
        </span>
      </div>
      <div className="zw-shot-grid">
        {form.lines.map((line, i) => {
          const shotNo = i + 1;
          const rendered = line || '';
          const isRedone = redoneShots.includes(shotNo);
          const lastRedoHit = lastRedo?.shotNo === shotNo ? lastRedo : null;
          const activeSpeaker = (form.speakers && form.speakers[i]) || 'a';
          const cardHits = hitsByShot[shotNo] || [];
          const cardWorst = cardHits.some((h) => h.level === 'block') ? 'block' : (cardHits.length ? 'warn' : '');
          const frameRec = (runState?.frames?.dynamicFrames || []).find((f) => f && f.shotNo === shotNo);
          const assetVersion = frameRec?.assetVersion || '';
          const lastAssetHit = lastAsset?.shotNo === shotNo ? lastAsset : null;
          const hasAssetHistory = (runState?.shotAssetHistory || []).some((h) => h && h.shotNo === shotNo && h.undone !== true && h.previousFrameRecord);
          return (
            <div className={`zw-shot-card${isRedone ? ' is-redone' : ''}${cardWorst ? ` is-compliance-${cardWorst}` : ''}`} key={shotNo} data-testid={`studio-shot-${shotNo}`}>
              <div className="zw-shot-thumb">
                {dynamicScene ? (
                  <LiveShotFrame html={buildSceneFrameHtml(scene.id, deferredForm, i)} testId={`studio-frame-live-${shotNo}`} />
                ) : (
                  <img src={previewThumb(scene.id, i)} alt="" loading="lazy" />
                )}
                <span className="zw-shot-no">SHOT {String(shotNo).padStart(2, '0')}</span>
                {!dynamicScene && <span className="zw-shot-preview-tag">{tr('预览示意', 'Preview')}</span>}
              </div>
              {scene.id === 'drama' && (
                <div className="zw-shot-speaker" data-testid={`studio-speaker-row-${shotNo}`} role="group" aria-label={tr(`第 ${shotNo} 镜说话人`, `Shot ${shotNo} speaker`)}>
                  {['a', 'b'].map((sid) => {
                    const roleMeta = scene.roles.find((r) => r.id === sid);
                    const active = activeSpeaker === sid;
                    return (
                      <button
                        key={sid}
                        type="button"
                        data-testid={`studio-speaker-${shotNo}-${sid}`}
                        aria-pressed={active}
                        className={`zw-speaker-btn is-${sid}${active ? ' is-active' : ''}`}
                        onClick={() => updateSpeaker(i, sid)}
                      >
                        <i />{form.roles?.[sid] || roleMeta?.nameDefault || (sid === 'a' ? '角色 A' : '角色 B')}
                        <small>{roleMeta?.voiceLabel || ''}</small>
                      </button>
                    );
                  })}
                </div>
              )}
              <textarea
                data-testid={`studio-shot-line-${shotNo}`}
                className={cardWorst ? `is-compliance-${cardWorst}` : undefined}
                rows={2}
                maxLength={80}
                value={line}
                onChange={(e) => updateLine(i, e.target.value)}
                aria-label={tr(`第 ${shotNo} 镜分镜台词`, `Shot ${shotNo} line`)}
                aria-invalid={cardWorst === 'block' ? 'true' : undefined}
              />
              {cardWorst && (
                <small className={`zw-shot-compliance-inline is-${cardWorst}`} data-testid={`studio-shot-compliance-${shotNo}`}>
                  {tr(`词库筛查命中 ${cardHits.length} 条，请在左侧台词区处理（需按证据手改的词条不会自动改写）`, `${cardHits.length} keyword-screening hit(s) in this line; evidence-dependent terms are never auto-replaced`)}
                </small>
              )}
              <div className="zw-shot-foot">
                <small>{isRedone ? tr('已局部重做', 'Redone locally') : rendered.length > 18 ? `${rendered.slice(0, 18)}…` : rendered}</small>
                <div className="zw-shot-foot-actions">
                  <button
                    type="button"
                    className="zw-studio-btn is-sm"
                    data-testid={`studio-redo-btn-${shotNo}`}
                    disabled={!composed || Boolean(busy)}
                    onClick={() => handleRedoShot(shotNo)}
                  >
                    {busy === `redo-${shotNo}` ? tr('重做中…', 'Redoing…') : tr('重做本镜', 'Redo shot')}
                  </button>
                  {dynamicScene && composed && (
                    <button
                      type="button"
                      className="zw-studio-btn is-sm"
                      data-testid={`studio-asset-btn-${shotNo}`}
                      disabled={Boolean(busy)}
                      aria-expanded={assetPanelShot === shotNo}
                      onClick={() => openAssetPanel(shotNo)}
                    >
                      {assetVersion ? tr(`替换配图 · ${assetVersion}`, `Replace image · ${assetVersion}`) : tr('替换该镜配图', 'Replace shot image')}
                    </button>
                  )}
                </div>
              </div>
              {assetVersion && (
                <small className="zw-shot-asset-badge" data-testid={`studio-asset-badge-${shotNo}`}>
                  {tr(`当前配图素材：${assetVersion}`, `Current shot asset: ${assetVersion}`)}
                </small>
              )}
              {lastAssetHit && (
                <small className="zw-studio-redo-info" data-testid={`studio-asset-info-${shotNo}`} data-asset-action={lastAssetHit.action || 'ab-apply'}>
                  {lastAssetHit.action === 'undo-asset'
                    ? tr(`本机实测 ${((lastAssetHit.elapsedMs || 0) / 1000).toFixed(1)} 秒 · 已撤销恢复上一版（${lastAssetHit.restoredVersion && lastAssetHit.restoredVersion !== 'base' ? `素材版本 ${lastAssetHit.restoredVersion}` : '原始版式帧'}）· 复用 5 镜动态帧与 6 镜配音`, `Measured ${((lastAssetHit.elapsedMs || 0) / 1000).toFixed(1)}s · reverted to ${lastAssetHit.restoredVersion && lastAssetHit.restoredVersion !== 'base' ? `asset ${lastAssetHit.restoredVersion}` : 'original frame'} · 5 frames and 6 voice tracks reused`)
                    : tr(`本机实测 ${((lastAssetHit.elapsedMs || 0) / 1000).toFixed(1)} 秒 · 素材版本 ${lastAssetHit.version || ''} · 复用 5 镜动态帧与 6 镜配音（0 次 TTS）`, `Measured ${((lastAssetHit.elapsedMs || 0) / 1000).toFixed(1)}s · asset ${lastAssetHit.version || ''} · 5 frames and 6 voice tracks reused (0 TTS calls)`)}
                </small>
              )}
              {assetPanelShot === shotNo && (
                <div className="zw-shot-asset-panel" data-testid={`studio-asset-panel-${shotNo}`}>
                  <div className="zw-shot-asset-panel-title">
                    <b>{tr(`替换第 ${shotNo} 镜配图并重新合成`, `Replace shot ${shotNo} image and recompose`)}</b>
                    <small>{tr('只重渲染本镜动态帧，其余 5 镜与全部 6 镜配音 WAV 复用；修改理由必填并写入审校账本。', 'Only this dynamic frame is re-rendered; the other 5 frames and all 6 voice tracks are reused. A reason is required and written to the review ledger.')}</small>
                  </div>
                  <label className="zw-studio-btn is-sm zw-shot-asset-file-btn">
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      data-testid={`studio-asset-file-${shotNo}`}
                      onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) handlePickAssetFile(shotNo, f); }}
                    />
                    {tr('选择本地 PNG/JPG', 'Choose local PNG/JPG')}
                  </label>
                  <div className="zw-shot-asset-ab" data-testid={`studio-asset-ab-list-${shotNo}`}>
                    {abAssetsLoading ? (
                      <small>{tr('正在查找已有 A/B 版本…', 'Looking for existing A/B versions…')}</small>
                    ) : (abAssets.length ? (
                      <>
                        <small>{tr('或接入已有 A/B 版本：', 'Or use an existing A/B version:')}</small>
                        <div className="zw-shot-asset-ab-btns">
                          {abAssets.map((a) => (
                            <button
                              key={`${a.source}-${a.version}-${a.sha256}`}
                              type="button"
                              className={`zw-studio-btn is-sm${assetPick && assetPick.path === a.file && assetPick.version === a.version ? ' is-primary' : ''}`}
                              data-testid={`studio-asset-ab-${shotNo}-${a.version}`}
                              onClick={() => chooseAbAsset(shotNo, a)}
                            >
                              {a.label || `A/B · ${a.version}`}{a.selected ? tr('（当前选中）', ' (selected)') : ''}
                            </button>
                          ))}
                        </div>
                      </>
                    ) : (
                      <small>{tr('未发现已有 A/B 版本，可直接选择本地 PNG/JPG。', 'No existing A/B versions found; choose a local PNG/JPG instead.')}</small>
                    ))}
                  </div>
                  {assetPick && (
                    <div className="zw-shot-asset-picked" data-testid={`studio-asset-picked-${shotNo}`}>
                      {tr('已选素材：', 'Selected asset: ')}<b>{assetPick.name || assetPick.version}</b>
                      <span>{assetPick.source === 'ab' ? ` · A/B ${assetPick.version}` : ` · ${assetPick.version}`}</span>
                      {assetPick.sha256 ? <small> · SHA-256 {assetPick.sha256.slice(0, 12)}…</small> : null}
                    </div>
                  )}
                  <input
                    type="text"
                    className="zw-shot-asset-reason"
                    data-testid={`studio-asset-reason-${shotNo}`}
                    maxLength={120}
                    placeholder={tr('修改理由（必填，写入审校账本）', 'Reason for the change (required)')}
                    value={assetReason}
                    onChange={(e) => setAssetReason(e.target.value)}
                    aria-label={tr(`第 ${shotNo} 镜素材修改理由`, `Shot ${shotNo} asset reason`)}
                  />
                  <div className="zw-shot-asset-actions">
                    <button
                      type="button"
                      className="zw-studio-btn is-sm is-primary"
                      data-testid={`studio-asset-apply-${shotNo}`}
                      disabled={Boolean(busy) || !assetPick || !String(assetReason || '').trim()}
                      onClick={() => handleApplyAsset(shotNo)}
                    >
                      {busy === `asset-${shotNo}` ? tr('正在回灌并重新合成…', 'Applying and recomposing…') : tr('回灌并重新合成', 'Apply and recompose')}
                    </button>
                    <button
                      type="button"
                      className="zw-studio-btn is-sm"
                      data-testid={`studio-asset-undo-${shotNo}`}
                      disabled={Boolean(busy) || !hasAssetHistory || !String(assetReason || '').trim()}
                      onClick={() => handleUndoAsset(shotNo)}
                    >
                      {busy === `undo-asset-${shotNo}` ? tr('正在撤销并恢复上一版…', 'Undoing and recomposing…') : tr('撤销恢复上一版', 'Undo to previous version')}
                    </button>
                  </div>
                  {assetError && <div className="zw-studio-error" data-testid={`studio-asset-error-${shotNo}`}>{assetError}</div>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderStudio = () => (
    <div className="zw-studio-body" data-testid="studio-workspace">
      <div className="zw-studio-hero zw-studio-hero-studio">
        <div>
          <p className="zw-studio-kicker">{tr('主画布导演台 · 3 步直出', 'Main canvas studio · 3 steps')}</p>
          <h1 className="zw-studio-h1-sub">
            {scene.index}. {scene.title} <span className="zw-studio-scene-accent">{scene.subtitle}</span>
            {dynamicScene ? <span className="zw-studio-live-badge">{tr('动态版式', 'Dynamic layout')}</span> : <span className="zw-studio-live-badge is-preview">{tr('预览版式', 'Preview layout')}</span>}
          </h1>
          <p className="zw-studio-subp">
            {tr('第 1 步已选好场景；第 2 步在左侧改词；第 3 步点合成。', 'Step 1 scene picked; step 2 edit on the left; step 3 compose.')}
          </p>
        </div>
        <div className="zw-studio-steps" data-testid="studio-steps-workspace">
          <span><b>1</b>{tr('已选场景', 'Scene picked')}</span>
          <span><b>2</b>{tr('改两句词', 'Edit lines')}</span>
          <span><b>3</b>{tr('立即合成 1080P', 'Compose 1080P')}</span>
        </div>
      </div>
      <div className="zw-studio-workspace">
        {renderForm()}
        <div className="zw-studio-stage">
          {renderStage()}
          {renderStoryboard()}
        </div>
      </div>
    </div>
  );

  return (
    <section
      className="zw-studio"
      data-testid="onboarding-studio"
      data-studio-view={view}
      data-scene-id={sceneId}
      data-run-id={stateRunId}
      data-stage={stage}
      data-modal-depth="0"
      aria-label={tr('造物一屏场景引导与主画布', 'ZaoWu one-screen scene onboarding and studio')}
    >
      {renderTopBar()}
      {drawerOpen && renderModelDrawer()}
      {view === 'gallery' ? renderGallery() : renderStudio()}
      {notice && view === 'studio' && (
        <div className="zw-studio-toast" data-testid="studio-toast" role="status">{notice}</div>
      )}
    </section>
  );
}
