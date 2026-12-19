import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  emptyRunState,
  computeAutoLayoutPositions,
  buildDefaultInputs,
  extractNodeCardPreview,
  toFlowNodes,
  toFlowEdges,
} from '../app/flow-helpers.js';

export const SOP_DRAFT_STORAGE_PREFIX = 'zaowu:sop-form-draft:';

// 启动段瘦身（工单 47）：与 @xyflow/system addEdge 的判定与返回值逐条一致（输入始终带 id/source/target、无 options），
// 本地实现可让首屏主包不再为这一个纯函数拉入整套 @xyflow/react（改由专家画布/无限画布懒加载块携带）。
function addEdge(edgeParams, edges) {
  const list = Array.isArray(edges) ? edges : [];
  if (!edgeParams || !edgeParams.source || !edgeParams.target) return list;
  const edge = { ...edgeParams };
  const exists = list.some((el) => (
    el.source === edge.source && el.target === edge.target
    && (el.sourceHandle === edge.sourceHandle || (!el.sourceHandle && !edge.sourceHandle))
    && (el.targetHandle === edge.targetHandle || (!el.targetHandle && !edge.targetHandle))
  ));
  if (exists) return list;
  if (edge.sourceHandle === null) delete edge.sourceHandle;
  if (edge.targetHandle === null) delete edge.targetHandle;
  return list.concat(edge);
}

function resolveBrowserStorage(customStorage) {
  if (customStorage) return customStorage;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {}
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch {}
  return null;
}

export function getSopDraftStorageKey(sop) {
  const id = String(sop?.meta?.id || sop?.meta?.name || '').trim();
  return id ? `${SOP_DRAFT_STORAGE_PREFIX}${id}` : '';
}

export function mergeInputsWithSchema(fields = [], prevValues = {}) {
  const schema = Array.isArray(fields) ? fields : [];
  const safePrev = prevValues && typeof prevValues === 'object' ? prevValues : {};
  const next = {};
  schema.forEach((f) => {
    if (!f || !f.key) return;
    const hasPrev = Object.prototype.hasOwnProperty.call(safePrev, f.key) && safePrev[f.key] !== undefined && safePrev[f.key] !== null;
    if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0) {
      if (hasPrev && f.options.includes(String(safePrev[f.key]))) {
        next[f.key] = String(safePrev[f.key]);
      } else if (f.defaultValue && f.options.includes(String(f.defaultValue))) {
        next[f.key] = String(f.defaultValue);
      } else {
        next[f.key] = String(f.options[0]);
      }
      return;
    }
    if (hasPrev) {
      next[f.key] = String(safePrev[f.key]);
    } else {
      next[f.key] = f.defaultValue !== undefined && f.defaultValue !== null ? String(f.defaultValue) : '';
    }
  });
  return next;
}

export function loadSopDraft(sop, customStorage = null) {
  const defaults = buildDefaultInputs(sop);
  const storage = resolveBrowserStorage(customStorage);
  const key = getSopDraftStorageKey(sop);
  if (!storage || !key) return defaults;
  try {
    const raw = storage.getItem(key);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const fields = Array.isArray(sop?.inputs) ? sop.inputs : [];
    const merged = { ...defaults };
    fields.forEach((f) => {
      if (!f || !f.key) return;
      if (!Object.prototype.hasOwnProperty.call(parsed, f.key)) return;
      const val = parsed[f.key];
      if (val === undefined || val === null) return;
      const strVal = String(val);
      if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0 && !f.options.includes(strVal)) {
        return;
      }
      merged[f.key] = strVal;
    });
    return merged;
  } catch {
    return defaults;
  }
}

export function saveSopDraft(sop, values, customStorage = null) {
  const storage = resolveBrowserStorage(customStorage);
  const key = getSopDraftStorageKey(sop);
  if (!storage || !key || !values || typeof values !== 'object') return false;
  try {
    const fields = Array.isArray(sop?.inputs) ? sop.inputs : [];
    const payload = {};
    fields.forEach((f) => {
      if (!f || !f.key) return;
      if (Object.prototype.hasOwnProperty.call(values, f.key)) {
        payload[f.key] = values[f.key] ?? '';
      }
    });
    storage.setItem(key, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearSopDraft(sop, customStorage = null) {
  const storage = resolveBrowserStorage(customStorage);
  const key = getSopDraftStorageKey(sop);
  if (storage && key) {
    try {
      storage.removeItem(key);
    } catch {}
  }
  return buildDefaultInputs(sop);
}

export function validateSopInputsFields(fields = []) {
  const list = Array.isArray(fields) ? fields : [];
  const errors = [];
  const fieldErrors = {};
  const seenKeys = new Map();

  list.forEach((f, idx) => {
    const rowErrs = [];
    const key = String(f?.key || '').trim();
    const label = String(f?.label || '').trim();
    if (!key) {
      rowErrs.push('字段键名不能为空');
    } else if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(key)) {
      rowErrs.push('键名仅支持字母、数字、下划线或短横线，且需以字母或下划线开头');
    } else if (seenKeys.has(key)) {
      rowErrs.push(`键名「${key}」与第 ${seenKeys.get(key) + 1} 项重复`);
    } else {
      seenKeys.set(key, idx);
    }
    if (!label) {
      rowErrs.push('显示名称不能为空');
    }
    if (f?.type === 'select') {
      const rawOpts = Array.isArray(f.options) ? f.options : [];
      const opts = rawOpts.map((o) => String(o || '').trim()).filter(Boolean);
      if (opts.length === 0) {
        rowErrs.push('下拉类型至少需要 1 个有效选项');
      } else if (rawOpts.some((o) => !String(o || '').trim())) {
        rowErrs.push('下拉选项不能包含空白项');
      }
    }
    if (rowErrs.length > 0) {
      fieldErrors[idx] = rowErrs;
      errors.push(`第 ${idx + 1} 项：${rowErrs.join('；')}`);
    }
  });

  return { ok: errors.length === 0, errors, fieldErrors };
}

export function useSopLibrary({
  hasElectron,
  slots,
  ideLayout,
  runState,
  setRunState,
  startRunRef,
  refreshAllRef,
  toggleLeftCanvas,
  setActiveCanvasTarget,
  setFormOpen,
  showToast,
}) {
  const [workflowItems, setWorkflowItems] = useState([]);
  const [activePath, setActivePath] = useState('');
  const [activeSop, setActiveSop] = useState(null);
  const [sopInputs, setSopInputs] = useState({});
  const [flowNodes, setFlowNodes] = useState([]);
  const [flowEdges, setFlowEdges] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const activeSopRef = useRef(activeSop);
  activeSopRef.current = activeSop;
  const workflowItemsRef = useRef(workflowItems);
  workflowItemsRef.current = workflowItems;
  const runStateRef = useRef(runState);
  runStateRef.current = runState;
  const applyPatchedSopRef = useRef(null);

  const handleQuickRerunNode = useCallback((nodeId) => {
    if (startRunRef.current) startRunRef.current(nodeId);
  }, [startRunRef]);

  const clearActiveSop = useCallback(() => {
    setActivePath('');
    setActiveSop(null);
    setSopInputs({});
    setFlowNodes([]);
    setFlowEdges([]);
    setSelectedNodeId('');
    setDirty(false);
  }, []);

  const selectWorkflowItem = useCallback((item, currentSlots, options = {}) => {
    if (!item) return null;
    setActivePath(item.filePath);
    const curRun = runStateRef.current;
    const hasActiveRun = curRun?.status === 'running' || curRun?.status === 'waiting_review';
    const targetSopId = item?.ok && item?.sop?.meta?.id ? String(item.sop.meta.id) : '';
    const curRunSopId = curRun?.sopId ? String(curRun.sopId) : '';
    // 只有仍停留在同一个 SOP 时才保留运行态；切换到别的模板必须清空，否则旧节点状态/输出会套到新画布。
    const sameAsRunning = Boolean(targetSopId && curRunSopId && targetSopId === curRunSopId);
    const keepRunState = (Boolean(options?.preserveRunningState) || hasActiveRun) && sameAsRunning;
    const resetRun = emptyRunState();
    if (!keepRunState) {
      setRunState(resetRun);
    }
    if (item.ok && item.sop) {
      const cloned = JSON.parse(JSON.stringify(item.sop));
      const nextInputs = options?.ignoreDraft ? buildDefaultInputs(cloned) : loadSopDraft(cloned);
      const isSameRunningSop = keepRunState && curRun?.sopId && curRun.sopId === cloned.meta?.id;
      const effectiveRun = isSameRunningSop ? curRun : resetRun;
      setActiveSop(cloned);
      setSopInputs(nextInputs);
      setFlowNodes(toFlowNodes(cloned, currentSlots || {}, effectiveRun, handleQuickRerunNode));
      setFlowEdges(toFlowEdges(cloned, effectiveRun));
      setSelectedNodeId('');
      setDirty(false);
      return { sop: cloned, inputs: nextInputs };
    }
    setActiveSop(null);
    setSopInputs({});
    setFlowNodes([]);
    setFlowEdges([]);
    setSelectedNodeId('');
    setDirty(false);
    return null;
  }, [handleQuickRerunNode, setRunState]);

  const updateSopInputs = useCallback((nextInputsOrUpdater) => {
    const curSop = activeSopRef.current;
    if (!curSop) return;
    const curList = Array.isArray(curSop.inputs) ? curSop.inputs : [];
    const rawNext = typeof nextInputsOrUpdater === 'function'
      ? nextInputsOrUpdater(curList)
      : nextInputsOrUpdater;
    const resolvedInputs = Array.isArray(rawNext) ? rawNext : curList;
    const nextSop = { ...curSop, inputs: resolvedInputs };
    activeSopRef.current = nextSop;
    setActiveSop(nextSop);
    setSopInputs((prevVals) => mergeInputsWithSchema(resolvedInputs, prevVals));
    setDirty(true);
  }, []);

  const saveCurrentSopDraft = useCallback((values, sopOverride = null) => {
    const target = sopOverride || activeSopRef.current;
    if (!target) return false;
    return saveSopDraft(target, values);
  }, []);

  const resetSopInputsToDefault = useCallback((sopOverride = null) => {
    const target = sopOverride || activeSopRef.current;
    if (!target) return {};
    const defaults = clearSopDraft(target);
    setSopInputs(defaults);
    showToast?.('已重置为该 SOP 的默认参数', 'info');
    return defaults;
  }, [showToast]);

  // 同步节点状态、边动态高亮与缩略图预览到 ReactFlow
  useEffect(() => {
    if (!activeSop) return;
    const isWorkflowRunning = runState.status === 'running' || runState.status === 'waiting_review';
    setFlowNodes((prev) => prev.map((fn) => {
      const out = runState.nodeOutputs?.[fn.id];
      const prevOut = extractNodeCardPreview(out);
      return {
        ...fn,
        data: {
          ...fn.data,
          boundModel: fn.data.slot && fn.data.slot !== 'none' ? slots?.[fn.data.slot] || '' : '',
          runStatus: runState.nodeStates?.[fn.id] || '',
          hasOutput: Boolean(out),
          previewThumb: prevOut.thumb,
          previewCaption: prevOut.caption,
          isWorkflowRunning,
          onQuickRerun: handleQuickRerunNode,
        },
      };
    }));
    setFlowEdges(toFlowEdges(activeSop, runState));
  }, [activeSop, slots, runState, handleQuickRerunNode]);

  const activeItem = useMemo(() => workflowItems.find((i) => i.filePath === activePath) || null, [workflowItems, activePath]);
  const selectedNodeIndex = useMemo(() => (activeSop?.nodes || []).findIndex((n) => n.id === selectedNodeId), [activeSop, selectedNodeId]);
  const selectedNode = useMemo(() => (selectedNodeIndex >= 0 ? activeSop.nodes[selectedNodeIndex] : null), [activeSop, selectedNodeIndex]);

  const onNodesChange = useCallback((changes) => {
    setFlowNodes((nds) => (typeof changes?.applyTo === 'function' ? changes.applyTo(nds) : nds));
    const list = typeof changes?.toArray === 'function' ? changes.toArray() : (Array.isArray(changes) ? changes : []);
    const moved = list.some((c) => c.type === 'position' && c.dragging === false);
    const removed = list.some((c) => c.type === 'remove');
    if (moved || removed) {
      setActiveSop((prev) => {
        if (!prev) return prev;
        let nextNodes = prev.nodes;
        if (removed) {
          const rmIds = new Set(list.filter((c) => c.type === 'remove').map((c) => c.id));
          nextNodes = nextNodes.filter((n) => !rmIds.has(n.id));
        }
        nextNodes = nextNodes.map((n) => {
          const ch = list.find((c) => c.type === 'position' && c.id === n.id && c.position);
          return ch ? { ...n, position: { x: Math.round(ch.position.x), y: Math.round(ch.position.y) } } : n;
        });
        const validSet = new Set(nextNodes.map((n) => n.id));
        const nextEdges = (prev.edges || []).filter((e) => validSet.has(e.source) && validSet.has(e.target));
        return { ...prev, nodes: nextNodes, edges: nextEdges };
      });
      setDirty(true);
    }
  }, []);

  const onEdgesChange = useCallback((changes) => {
    setFlowEdges((eds) => (typeof changes?.applyTo === 'function' ? changes.applyTo(eds) : eds));
    const list = typeof changes?.toArray === 'function' ? changes.toArray() : (Array.isArray(changes) ? changes : []);
    const removedIds = new Set(list.filter((c) => c.type === 'remove').map((c) => c.id));
    if (removedIds.size > 0) {
      setActiveSop((prev) => (prev ? { ...prev, edges: (prev.edges || []).filter((e) => !removedIds.has(e.id)) } : prev));
      setDirty(true);
    }
  }, []);

  const onConnect = useCallback((connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target) return;
    const srcNode = activeSop?.nodes?.find((n) => n.id === connection.source);
    const tgtNode = activeSop?.nodes?.find((n) => n.id === connection.target);
    const isBackward = (tgtNode?.position?.x || 0) < (srcNode?.position?.x || 0) - 40;
    const edgeId = `e_${connection.source}_${connection.target}_${Date.now().toString(36)}`;
    const newEdge = {
      id: edgeId,
      source: connection.source,
      target: connection.target,
      label: isBackward ? '打回重做线' : '',
      edgeType: isBackward ? 'reject' : 'flow',
      ...(isBackward ? { maxRetries: 3 } : {}),
    };
    setFlowEdges((eds) => addEdge({
      ...newEdge,
      type: 'smoothstep',
      animated: isBackward,
      pathOptions: { borderRadius: 16, offset: 24 },
      style: isBackward
        ? { stroke: 'var(--rf-edge-reject)', strokeWidth: 2, strokeDasharray: '6 4' }
        : { stroke: 'var(--rf-edge)', strokeWidth: 1.75 },
    }, eds));
    setActiveSop((prev) => (prev ? { ...prev, edges: [...(prev.edges || []), newEdge] } : prev));
    setDirty(true);
  }, [activeSop?.nodes]);

  const handleChangeNode = useCallback((updatedNode) => {
    setActiveSop((prev) => (prev
      ? { ...prev, nodes: prev.nodes.map((n) => (n.id === updatedNode.id ? updatedNode : n)) }
      : prev));
    setFlowNodes((prev) => prev.map((fn) => (fn.id === updatedNode.id
      ? {
          ...fn,
          data: {
            ...updatedNode,
            boundModel: updatedNode.slot && updatedNode.slot !== 'none' ? slots?.[updatedNode.slot] || '' : '',
            runStatus: runState.nodeStates?.[updatedNode.id] || '',
            hasOutput: Boolean(runState.nodeOutputs?.[updatedNode.id]),
          },
        }
      : fn)));
    setDirty(true);
  }, [slots, runState.nodeStates, runState.nodeOutputs]);

  const handleAddNode = useCallback((preset = {}) => {
    if (!activeSop) return;
    const idx = activeSop.nodes.length + 1;
    const id = `n${idx}_${Date.now().toString(36).slice(-4)}`;
    const last = activeSop.nodes[activeSop.nodes.length - 1];
    const pos = preset.position
      ? { x: Math.round(preset.position.x), y: Math.round(preset.position.y) }
      : (last ? { x: (last.position?.x || 100) + 300, y: last.position?.y || 120 } : { x: 100, y: 120 });

    const kind = preset.kind || 'llm';
    const slotMap = { llm: 'llm', image: 'image', video: 'video', tts: 'tts' };
    const roleLabel = preset.roleLabel || '编导协同环节';
    const titlePrefix = String(idx).padStart(2, '0');
    const newNode = {
      id,
      title: `${titlePrefix} ${preset.title || roleLabel}`,
      kind,
      roleLabel,
      slot: slotMap[kind] || 'none',
      position: pos,
      systemPrompt: preset.systemPrompt || '写下这个岗位在这个环节具体负责什么，需要怎么处理上一步的内容...',
      inputMapping: [],
      outputSchema: [{ key: 'result', label: '环节输出成果', type: 'string' }],
      requiresReview: kind === 'review',
    };
    setActiveSop({ ...activeSop, nodes: [...activeSop.nodes, newNode] });
    setFlowNodes((prev) => [
      ...prev,
      {
        id,
        type: 'sopNode',
        position: pos,
        data: { ...newNode, boundModel: newNode.slot !== 'none' ? slots?.[newNode.slot] || '' : '', onQuickRerun: handleQuickRerunNode },
      },
    ]);
    setSelectedNodeId(id);
    setDirty(true);
    showToast(`已新建「${newNode.title}」`, 'ok');
  }, [activeSop, slots, handleQuickRerunNode, showToast]);

  const handleDuplicateNode = useCallback((nodeId) => {
    if (!activeSop) return;
    const src = activeSop.nodes.find((n) => n.id === nodeId);
    if (!src) return;
    const idx = activeSop.nodes.length + 1;
    const id = `n${idx}_${Date.now().toString(36).slice(-4)}`;
    const pos = { x: (src.position?.x || 100) + 45, y: (src.position?.y || 100) + 110 };
    const clone = { ...JSON.parse(JSON.stringify(src)), id, title: `${src.title} (副本)`, position: pos };
    setActiveSop({ ...activeSop, nodes: [...activeSop.nodes, clone] });
    setFlowNodes((prev) => [
      ...prev,
      { id, type: 'sopNode', position: pos, data: { ...clone, boundModel: clone.slot !== 'none' ? slots?.[clone.slot] || '' : '', onQuickRerun: handleQuickRerunNode } },
    ]);
    setSelectedNodeId(id);
    setDirty(true);
    showToast(`已复制「${src.title}」`, 'ok');
  }, [activeSop, slots, handleQuickRerunNode, showToast]);

  const handleDeleteNode = useCallback((nodeId) => {
    if (!activeSop) return;
    const target = activeSop.nodes.find((n) => n.id === nodeId);
    const nextNodes = activeSop.nodes.filter((n) => n.id !== nodeId);
    const nextEdges = (activeSop.edges || []).filter((e) => e.source !== nodeId && e.target !== nodeId);
    setActiveSop({ ...activeSop, nodes: nextNodes, edges: nextEdges });
    setFlowNodes((prev) => prev.filter((fn) => fn.id !== nodeId));
    setFlowEdges((prev) => prev.filter((fe) => fe.source !== nodeId && fe.target !== nodeId));
    if (selectedNodeId === nodeId) setSelectedNodeId('');
    setDirty(true);
    if (target) showToast(`已删除环节「${target.title}」`, 'info');
  }, [activeSop, selectedNodeId, showToast]);

  const handleAutoLayout = useCallback(() => {
    if (!activeSop) return;
    const posMap = computeAutoLayoutPositions(activeSop);
    const nextNodes = activeSop.nodes.map((n) => (posMap[n.id] ? { ...n, position: posMap[n.id] } : n));
    setActiveSop({ ...activeSop, nodes: nextNodes });
    setFlowNodes((prev) => prev.map((fn) => (posMap[fn.id] ? { ...fn, position: posMap[fn.id] } : fn)));
    setDirty(true);
    showToast('已按环节连线自动排齐画布布局', 'ok');
  }, [activeSop, showToast]);

  const handleToggleEdgeType = useCallback((edgeId) => {
    if (!activeSop) return;
    const nextEdges = (activeSop.edges || []).map((e) => {
      if (e.id !== edgeId) return e;
      const toReject = e.edgeType !== 'reject';
      return {
        ...e,
        edgeType: toReject ? 'reject' : 'flow',
        label: toReject ? '打回重做线' : (e.label === '打回重做线' || e.label === '↩ 驳回重做' ? '' : e.label),
        ...(toReject ? { maxRetries: e.maxRetries || 3 } : {}),
      };
    });
    const nextSop = { ...activeSop, edges: nextEdges };
    setActiveSop(nextSop);
    setFlowEdges(toFlowEdges(nextSop, runState));
    setDirty(true);
  }, [activeSop, runState]);

  const handleDeleteEdge = useCallback((edgeId) => {
    if (!activeSop) return;
    const nextEdges = (activeSop.edges || []).filter((e) => e.id !== edgeId);
    const nextSop = { ...activeSop, edges: nextEdges };
    setActiveSop(nextSop);
    setFlowEdges(toFlowEdges(nextSop, runState));
    setDirty(true);
  }, [activeSop, runState]);

  const handleSaveSop = useCallback(async () => {
    const targetSop = activeSopRef.current || activeSop;
    if (!targetSop || !window.zaowuAPI) return;
    const inputCheck = validateSopInputsFields(targetSop.inputs || []);
    if (!inputCheck.ok) {
      showToast(`表单字段配置有误：${inputCheck.errors[0]}`, 'err');
      return;
    }
    // 画布内容尚未绑定路径，或不是从当前文件来的（例如 Agent 刚写入一份新蓝图）时不能覆盖当前文件，改为另存为新文件
    const fileSop = activePath ? workflowItemsRef.current.find((item) => item.filePath === activePath)?.sop : null;
    const isOtherWorkflow = !activePath || (Boolean(fileSop?.meta?.id) && fileSop.meta.id !== targetSop.meta?.id);
    setSaving(true);
    try {
      const res = isOtherWorkflow
        ? await window.zaowuAPI.cloneSop({ sop: targetSop, newName: targetSop.meta?.name || '未命名工作流' })
        : await window.zaowuAPI.saveSop({ filePath: activePath, sop: targetSop, estimatedCost: targetSop.meta?.estimatedCost ?? null });
      if (!res.ok) {
        showToast(`保存失败：${(res.errors || []).join('；')}`, 'err');
        return;
      }
      setDirty(false);
      await refreshAllRef.current?.(isOtherWorkflow ? res.filePath : activePath, !isOtherWorkflow);
      showToast(
        isOtherWorkflow
          ? `已保存为工作流文件 ${res.fileName || ''}（明文 .sop.json）`
          : '已保存至工作流文件（明文 .sop.json）',
        'ok',
      );
    } finally {
      setSaving(false);
    }
  }, [activeSop, activePath, refreshAllRef, showToast]);

  const handleCloneSop = useCallback(async () => {
    if (!activeSop) return;
    const res = await window.zaowuAPI.cloneSop({
      sop: activeSop,
      newName: `${activeSop.meta?.name || '工作流'}（自定义副本）`,
    });
    if (!res.ok) {
      showToast(`另存失败：${(res.errors || []).join('；')}`, 'err');
      return;
    }
    await refreshAllRef.current?.(res.filePath);
    showToast(`已创建副本 ${res.fileName}`, 'ok');
  }, [activeSop, refreshAllRef, showToast]);

  const handleImportSop = useCallback(async () => {
    const res = await window.zaowuAPI.importSopFile();
    if (res.canceled) return;
    if (!res.ok) {
      showToast(`导入校验失败：${(res.errors || []).join('；')}`, 'err');
      return;
    }
    await refreshAllRef.current?.(res.filePath);
    showToast(`已导入：${res.sop?.meta?.name || res.fileName}`, 'ok');
  }, [refreshAllRef, showToast]);

  const handleExportSop = useCallback(async () => {
    if (!activeSop) return;
    const res = await window.zaowuAPI.exportSopFile({ sop: activeSop });
    if (res.canceled) return;
    if (!res.ok) {
      showToast(`导出失败：${(res.errors || []).join('；')}`, 'err');
      return;
    }
    showToast('已导出 SOP 胶囊文件', 'ok');
  }, [activeSop, showToast]);

  const handleCreateBlankSop = useCallback(async ({ name, category }) => {
    const res = await window.zaowuAPI.createBlankSop({ name, category });
    if (res?.filePath) {
      await refreshAllRef.current?.(res.filePath);
      toggleLeftCanvas(true);
      showToast(`已新建自定义空白工作流「${res.sop?.meta?.name}」`, 'ok');
    }
  }, [refreshAllRef, toggleLeftCanvas, showToast]);

  const handleImportSopUrl = useCallback(async (url) => {
    try {
      const res = await window.zaowuAPI.installMarketplaceSop({ url });
      if (res?.filePath) {
        await refreshAllRef.current?.(res.filePath);
        toggleLeftCanvas(true);
        showToast(`已从链接导入「${res.sop?.meta?.name}」`, 'ok');
      }
    } catch (err) {
      showToast(`导入失败：${err.message}`, 'err');
    }
  }, [refreshAllRef, toggleLeftCanvas, showToast]);

  const handleShareSop = useCallback(async (sop) => {
    const res = await window.zaowuAPI?.getSopShareUrl?.({ sop });
    if (res?.url) {
      window.zaowuAPI.openExternal(res.url);
      showToast('已打开 GitHub SOP 社区投稿单（免服务器零成本提交）', 'ok');
    }
  }, [showToast]);

  const handleDeleteSop = useCallback(async (item) => {
    if (!hasElectron || !item?.filePath || !window.zaowuAPI?.deleteSop) return;
    const label = item.sop?.meta?.name || item.fileName || 'SOP 工作流';
    const res = await window.zaowuAPI.deleteSop({ filePath: item.filePath });
    if (!res?.ok) {
      showToast(`删除失败：${res?.error || '无法删除'}`, 'err');
      return;
    }
    const deletedActive = activePath === item.filePath;
    await refreshAllRef.current?.('', !deletedActive);
    showToast(`已删除工作流「${label}」`, 'info');
  }, [hasElectron, activePath, refreshAllRef, showToast]);

  const handleAutoFixSop = useCallback((brokenItem) => {
    if (!brokenItem?.sop) return;
    const fixed = JSON.parse(JSON.stringify(brokenItem.sop));
    fixed.meta = fixed.meta || { id: 'fixed', name: brokenItem.fileName };
    fixed.nodes = (fixed.nodes || []).map((n, i) => ({
      id: n.id || `n${i + 1}`,
      title: n.title || `环节 ${i + 1}`,
      kind: n.kind || 'llm',
      roleLabel: n.roleLabel || '执行岗位',
      slot: n.slot || (n.kind === 'image' ? 'image' : n.kind === 'video' ? 'video' : n.kind === 'tts' ? 'tts' : n.kind === 'llm' ? 'llm' : 'none'),
      position: n.position || { x: 80 + i * 310, y: 120 },
      systemPrompt: n.systemPrompt || '处理上一步输出内容',
      inputMapping: Array.isArray(n.inputMapping) ? n.inputMapping : [],
      outputSchema: Array.isArray(n.outputSchema) && n.outputSchema.length > 0 ? n.outputSchema : [{ key: 'result', label: '产出', type: 'string' }],
      requiresReview: Boolean(n.requiresReview),
    }));
    const validIds = new Set(fixed.nodes.map((n) => n.id));
    fixed.edges = (fixed.edges || []).filter((e) => validIds.has(e.source) && validIds.has(e.target));
    setActivePath(brokenItem.filePath);
    setActiveSop(fixed);
    setSopInputs(buildDefaultInputs(fixed));
    setFlowNodes(toFlowNodes(fixed, slots, emptyRunState(), handleQuickRerunNode));
    setFlowEdges(toFlowEdges(fixed, emptyRunState()));
    setDirty(true);
    showToast('已自动补全异常环节字段，请检查后点击保存', 'ok');
  }, [slots, handleQuickRerunNode, showToast]);

  const handleApplyBlueprint = useCallback((blueprint, options = {}) => {
    if (!blueprint || !Array.isArray(blueprint.nodes)) return null;
    const persistedPath = String(options?.persistedFilePath || '').trim();
    const cloned = JSON.parse(JSON.stringify(blueprint));
    const resetRun = emptyRunState();
    setRunState(resetRun);
    setActiveSop(cloned);
    setSopInputs(buildDefaultInputs(cloned));
    setFlowNodes(toFlowNodes(cloned, slots, resetRun, handleQuickRerunNode));
    setFlowEdges(toFlowEdges(cloned, resetRun));
    setSelectedNodeId('');
    if (persistedPath) {
      setActivePath(persistedPath);
      setDirty(false);
    } else {
      setDirty(true);
    }
    setActiveCanvasTarget('expert');
    if (ideLayout.autoSlideCanvas !== false) toggleLeftCanvas(true);
    showToast(`已将「${cloned.meta?.name || '新工作流'}」${persistedPath ? '保存并载入专家画布' : '写入专家画布'}`, 'ok');
    return cloned;
  }, [slots, handleQuickRerunNode, ideLayout.autoSlideCanvas, toggleLeftCanvas, setRunState, setActiveCanvasTarget, showToast]);

  const handleApplyPatchedSop = useCallback((patchedSop, options = {}) => {
    if (!patchedSop || !Array.isArray(patchedSop.nodes)) return null;
    const persistedPath = String(options?.persistedFilePath || '').trim();
    const cloned = JSON.parse(JSON.stringify(patchedSop));
    setActiveSop(cloned);
    setFlowNodes(toFlowNodes(cloned, slots, runState, handleQuickRerunNode));
    setFlowEdges(toFlowEdges(cloned, runState));
    if (persistedPath) {
      setActivePath(persistedPath);
      setDirty(false);
    } else {
      setDirty(true);
    }
    if (!options.silent) {
      setActiveCanvasTarget('expert');
      if (ideLayout.autoSlideCanvas !== false) toggleLeftCanvas(true);
      showToast(`已增量更新「${cloned.meta?.name || '当前工作流'}」（保留未改动与锁定节点）`, 'ok');
    }
    return cloned;
  }, [slots, runState, handleQuickRerunNode, ideLayout.autoSlideCanvas, toggleLeftCanvas, setActiveCanvasTarget, showToast]);
  applyPatchedSopRef.current = handleApplyPatchedSop;

  const handleSaveWorkflowAsSop = useCallback(async (wf) => {
    if (!wf || !Array.isArray(wf.nodes) || !window.zaowuAPI?.cloneSop) return;
    const res = await window.zaowuAPI.cloneSop({ sop: wf, newName: wf.meta?.name || 'Agent 规划工作流' });
    if (!res?.ok) {
      showToast(`保存失败：${(res?.errors || []).join('；')}`, 'err');
      return;
    }
    await refreshAllRef.current?.(res.filePath, true);
    setActiveCanvasTarget('expert');
    toggleLeftCanvas(true);
    showToast(`已将「${res.sop?.meta?.name || '工作流'}」保存为本地 SOP 文件 ${res.fileName || ''}`, 'ok');
  }, [refreshAllRef, toggleLeftCanvas, setActiveCanvasTarget, showToast]);

  const handleUseSharedSop = useCallback((sharedSop) => {
    if (!sharedSop) return;
    const cloned = JSON.parse(JSON.stringify(sharedSop));
    const resetRun = emptyRunState();
    setRunState(resetRun);
    setActiveSop(cloned);
    setSopInputs(loadSopDraft(cloned));
    setFlowNodes(toFlowNodes(cloned, slots, resetRun, handleQuickRerunNode));
    setFlowEdges(toFlowEdges(cloned, resetRun));
    setSelectedNodeId('');
    setFormOpen(true);
    showToast(`已载入团队共享 SOP「${cloned.meta?.name}」，填写参数即可发起`, 'ok');
  }, [slots, handleQuickRerunNode, setRunState, setFormOpen, showToast]);

  return {
    workflowItems,
    setWorkflowItems,
    workflowItemsRef,
    activePath,
    setActivePath,
    activeSop,
    setActiveSop,
    activeSopRef,
    sopInputs,
    setSopInputs,
    flowNodes,
    setFlowNodes,
    flowEdges,
    setFlowEdges,
    selectedNodeId,
    setSelectedNodeId,
    dirty,
    setDirty,
    saving,
    activeItem,
    selectedNodeIndex,
    selectedNode,
    applyPatchedSopRef,
    handleQuickRerunNode,
    clearActiveSop,
    selectWorkflowItem,
    updateSopInputs,
    saveCurrentSopDraft,
    resetSopInputsToDefault,
    onNodesChange,
    onEdgesChange,
    onConnect,
    handleChangeNode,
    handleAddNode,
    handleDuplicateNode,
    handleDeleteNode,
    handleAutoLayout,
    handleToggleEdgeType,
    handleDeleteEdge,
    handleSaveSop,
    handleCloneSop,
    handleImportSop,
    handleExportSop,
    handleCreateBlankSop,
    handleImportSopUrl,
    handleShareSop,
    handleDeleteSop,
    handleAutoFixSop,
    handleApplyBlueprint,
    handleApplyPatchedSop,
    handleSaveWorkflowAsSop,
    handleUseSharedSop,
  };
}
