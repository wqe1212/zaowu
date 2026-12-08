import React, { useState, useMemo, useEffect } from 'react';
import { ZwIcon } from './Icons.jsx';
import { validateSopInputsFields } from '../hooks/useSopLibrary.js';
import {
  IMAGE_ASPECT_RATIO_OPTIONS,
  IMAGE_RESOLUTION_OPTIONS,
} from '../../shared/media-capabilities.cjs';

export const INPUT_FIELD_TYPES = [
  { value: 'text', label: '单行文本', short: '单行' },
  { value: 'textarea', label: '长文本', short: '长文' },
  { value: 'select', label: '下拉选择', short: '下拉' },
  { value: 'file', label: '本地文件', short: '文件' },
  { value: 'folder', label: '本地文件夹', short: '文件夹' },
];

const TYPE_LABEL_MAP = Object.fromEntries(INPUT_FIELD_TYPES.map((t) => [t.value, t.short]));

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractBoundInputKeysForNode(node) {
  const keys = new Set();
  if (!node || typeof node !== 'object') return keys;
  const prompt = String(node.systemPrompt || '');
  const re = /\{\{\s*inputs\.([a-zA-Z0-9_-]+)\s*\}\}/g;
  let m;
  while ((m = re.exec(prompt)) !== null) {
    if (m[1]) keys.add(m[1]);
  }
  const mappings = Array.isArray(node.inputMapping) ? node.inputMapping : [];
  mappings.forEach((item) => {
    const src = String(item?.source || '');
    const mm = /^\{\{\s*inputs\.([a-zA-Z0-9_-]+)\s*\}\}$/.exec(src.trim());
    if (mm && mm[1]) keys.add(mm[1]);
  });
  return keys;
}

export function findNodesReferencingInput(sop, inputKey) {
  const cleanKey = String(inputKey || '').trim();
  if (!sop || !cleanKey || !Array.isArray(sop.nodes)) return [];
  const re = new RegExp(`\\{\\{\\s*inputs\\.${escapeRegExp(cleanKey)}\\s*\\}\\}`);
  return sop.nodes.filter((n) => {
    if (!n) return false;
    if (re.test(String(n.systemPrompt || ''))) return true;
    const mappings = Array.isArray(n.inputMapping) ? n.inputMapping : [];
    return mappings.some((m) => re.test(String(m?.source || '')));
  });
}

function createNextFieldKey(existingFields = []) {
  const used = new Set((existingFields || []).map((f) => String(f?.key || '').trim()));
  let idx = (existingFields || []).length + 1;
  while (used.has(`field_${idx}`)) idx += 1;
  return `field_${idx}`;
}

export default function SopFormBuilderPanel({
  drawerState = 'open',
  sop,
  dirty = false,
  saving = false,
  onUpdateInputs,
  onSaveSop,
  onOpenFormPreview,
  onInspectNode,
  onClose,
}) {
  const fields = Array.isArray(sop?.inputs) ? sop.inputs : [];
  const [expandedIdx, setExpandedIdx] = useState(fields.length > 0 ? 0 : -1);

  useEffect(() => {
    if (fields.length === 0) {
      setExpandedIdx(-1);
    } else if (expandedIdx >= fields.length) {
      setExpandedIdx(fields.length - 1);
    }
  }, [fields.length, expandedIdx]);

  const validation = useMemo(() => validateSopInputsFields(fields), [fields]);

  const refsByKey = useMemo(() => {
    const map = {};
    fields.forEach((f) => {
      const k = String(f?.key || '').trim();
      if (k) map[k] = findNodesReferencingInput(sop, k);
    });
    return map;
  }, [sop, fields]);

  if (!sop) return null;

  const commitFields = (nextFields) => {
    onUpdateInputs?.(nextFields);
  };

  const handlePatchField = (idx, patch) => {
    const next = fields.map((item, i) => {
      if (i !== idx) return item;
      const merged = { ...item, ...patch };
      if (patch.type === 'select') {
        const curOpts = Array.isArray(merged.options) && merged.options.length > 0
          ? merged.options
          : ['选项一', '选项二'];
        merged.options = curOpts;
        if (!curOpts.includes(String(merged.defaultValue || ''))) {
          merged.defaultValue = curOpts[0];
        }
      } else if (patch.type && patch.type !== 'select') {
        delete merged.options;
      }
      return merged;
    });
    commitFields(next);
  };

  const handleAddField = () => {
    const nextKey = createNextFieldKey(fields);
    const newField = {
      key: nextKey,
      label: `表单项 ${fields.length + 1}`,
      type: 'text',
      placeholder: '请输入内容...',
      required: false,
      defaultValue: '',
    };
    const next = [...fields, newField];
    commitFields(next);
    setExpandedIdx(next.length - 1);
  };

  const handleRemoveField = (idx) => {
    const next = fields.filter((_, i) => i !== idx);
    commitFields(next);
    if (expandedIdx === idx) {
      setExpandedIdx(next.length > 0 ? Math.min(idx, next.length - 1) : -1);
    } else if (expandedIdx > idx) {
      setExpandedIdx(expandedIdx - 1);
    }
  };

  const handleMoveField = (idx, delta) => {
    const target = idx + delta;
    if (target < 0 || target >= fields.length) return;
    const next = [...fields];
    const [picked] = next.splice(idx, 1);
    next.splice(target, 0, picked);
    commitFields(next);
    if (expandedIdx === idx) setExpandedIdx(target);
    else if (expandedIdx === target) setExpandedIdx(idx);
  };

  const handleUpdateOption = (fieldIdx, optIdx, val) => {
    const target = fields[fieldIdx];
    if (!target) return;
    const prevOpts = Array.isArray(target.options) ? [...target.options] : [];
    const oldVal = prevOpts[optIdx];
    prevOpts[optIdx] = val;
    const patch = { options: prevOpts };
    if (target.defaultValue === oldVal) {
      patch.defaultValue = val;
    }
    handlePatchField(fieldIdx, patch);
  };

  const handleAddOption = (fieldIdx) => {
    const target = fields[fieldIdx];
    if (!target) return;
    const prevOpts = Array.isArray(target.options) ? [...target.options] : [];
    const nextOpt = `选项 ${prevOpts.length + 1}`;
    prevOpts.push(nextOpt);
    handlePatchField(fieldIdx, {
      options: prevOpts,
      ...(prevOpts.length === 1 ? { defaultValue: nextOpt } : {}),
    });
  };

  const handleRemoveOption = (fieldIdx, optIdx) => {
    const target = fields[fieldIdx];
    if (!target) return;
    const prevOpts = Array.isArray(target.options) ? [...target.options] : [];
    if (prevOpts.length <= 1) return;
    const removed = prevOpts[optIdx];
    prevOpts.splice(optIdx, 1);
    const patch = { options: prevOpts };
    if (target.defaultValue === removed) {
      patch.defaultValue = prevOpts[0] || '';
    }
    handlePatchField(fieldIdx, patch);
  };

  return (
    <aside
      className="zw-insp zw-form-builder"
      data-state={drawerState}
      aria-label="SOP 表单配置"
    >
      <div className="u-flex u-ac u-g8 u-p12-14 u-bb">
        <div className="u-minw0 u-f1">
          <div className="u-fs11 u-c3">
            员工填单参数编排 · 共 <span className="zw-num">{fields.length}</span> 项
          </div>
          <b className="u-ellipsis u-fs14 u-block">
            SOP 表单配置
          </b>
        </div>
        {dirty && <span className="zw-badge warn">未保存</span>}
        <button type="button" className="zw-ib" onClick={onClose} title="收起表单配置">
          <ZwIcon name="x" size={16} />
        </button>
      </div>

      <div className="u-f1 u-oy-auto u-p12-14 u-grid u-g10 u-ac-start">
        <div className="u-fs12 u-c3 u-lh155">
          配置一线员工填单时填写的字段；修改实时同步到当前 SOP，点击「保存」写入明文 <span className="zw-mono">.sop.json</span>。选中画布节点后可一键插入字段变量。
        </div>

        {!validation.ok && (
          <div className="zw-err-banner" role="alert">
            <ZwIcon name="triangle-alert" size={14} />
            <span className="u-f1">{validation.errors[0]}</span>
          </div>
        )}

        {fields.length === 0 ? (
          <div className="zw-fb-empty">
            <div className="u-fs13 u-fw5 u-c1">尚未配置表单字段</div>
            <div className="u-fs12 u-c3 u-lh15">
              添加表单项后，员工无需看画布即可填单直出成片；不配字段也可直接运行工作流。
            </div>
            <button type="button" className="zw-btn sm pri u-mt4" onClick={handleAddField}>
              <ZwIcon name="plus" size={13} />
              <span>新增第一个表单字段</span>
            </button>
          </div>
        ) : (
          <div className="u-grid u-g8">
            {fields.map((field, idx) => {
              const isOpen = expandedIdx === idx;
              const rowErrs = validation.fieldErrors[idx] || [];
              const hasErr = rowErrs.length > 0;
              const cleanKey = String(field.key || '').trim();
              const boundNodes = cleanKey ? (refsByKey[cleanKey] || []) : [];
              const typeShort = TYPE_LABEL_MAP[field.type] || '单行';

              return (
                <div
                  key={`field-${idx}`}
                  className={`zw-fb-card${isOpen ? ' is-open' : ''}${hasErr ? ' is-err' : ''}`}
                >
                  <div
                    className="zw-fb-card-h"
                    role="button"
                    tabIndex={0}
                    onClick={() => setExpandedIdx(isOpen ? -1 : idx)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setExpandedIdx(isOpen ? -1 : idx);
                      }
                    }}
                  >
                    <span className={`zw-chev${isOpen ? ' is-open' : ''}`}>
                      <ZwIcon name="chevron-right" size={13} />
                    </span>
                    <div className="u-minw0 u-f1">
                      <div className="u-flex u-ac u-g5">
                        <b className="u-ellipsis u-fs13">
                          {field.label || '未命名字段'}
                        </b>
                        <span className="zw-badge">{typeShort}</span>
                        {field.required && <span className="zw-badge err">必填</span>}
                      </div>
                      <div className="u-flex u-ac u-g6 u-fs11 u-c3 u-mt2">
                        <span className="zw-mono u-ellipsis">{`{{inputs.${cleanKey || '?'}}}`}</span>
                        <span className="u-shrink0">
                          {boundNodes.length > 0 ? `已绑 ${boundNodes.length} 节点` : '未绑定节点'}
                        </span>
                      </div>
                    </div>
                    <div className="u-flex u-ac u-g2" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="zw-ib zw-fb-mini-ib"
                        disabled={idx === 0}
                        title="上移字段"
                        onClick={() => handleMoveField(idx, -1)}
                      >
                        <ZwIcon name="arrow-up" size={12} />
                      </button>
                      <button
                        type="button"
                        className="zw-ib zw-fb-mini-ib"
                        disabled={idx === fields.length - 1}
                        title="下移字段"
                        onClick={() => handleMoveField(idx, 1)}
                      >
                        <ZwIcon name="arrow-down" size={12} />
                      </button>
                      <button
                        type="button"
                        className="zw-ib zw-fb-mini-ib u-cerr"
                        title="删除字段"
                        onClick={() => handleRemoveField(idx)}
                      >
                        <ZwIcon name="trash-2" size={12} />
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="zw-fb-card-b">
                      {hasErr && (
                        <div className="u-fs11 u-cerr u-lh145">
                          {rowErrs.join('；')}
                        </div>
                      )}

                      <div className="zw-fb-row2">
                        <div>
                          <label className="u-block u-fs11 u-c3 u-mb3">显示名称</label>
                          <input
                            type="text"
                            className={`zw-inp${!String(field.label || '').trim() ? ' bad' : ''}`}
                            value={field.label || ''}
                            placeholder="例如：纪实主题"
                            onChange={(e) => handlePatchField(idx, { label: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="u-block u-fs11 u-c3 u-mb3">字段键名 (key)</label>
                          <input
                            type="text"
                            className={`zw-inp zw-mono${hasErr && !String(field.key || '').trim() ? ' bad' : ''}`}
                            value={field.key || ''}
                            placeholder="例如：topic"
                            onChange={(e) => handlePatchField(idx, { key: e.target.value.replace(/\s+/g, '') })}
                          />
                        </div>
                      </div>

                      <div className="zw-fb-row2 u-ac">
                        <div>
                          <label className="u-block u-fs11 u-c3 u-mb3">字段类型</label>
                          <select
                            className="zw-sel"
                            value={field.type || 'text'}
                            onChange={(e) => handlePatchField(idx, { type: e.target.value })}
                          >
                            {INPUT_FIELD_TYPES.map((t) => (
                              <option key={t.value} value={t.value}>{t.label}</option>
                            ))}
                          </select>
                        </div>
                        <div className="u-flex u-ac u-jb u-pt10">
                          <span className="u-fs12 u-c2">是否必填</span>
                          <button
                            type="button"
                            role="switch"
                            aria-label="是否必填"
                            aria-checked={Boolean(field.required)}
                            className={`zw-sw${field.required ? '' : ' off'}`}
                            onClick={() => handlePatchField(idx, { required: !field.required })}
                          />
                        </div>
                      </div>

                      {field.type === 'select' && (
                        <div>
                          <div className="u-flex u-ac u-jb u-mb4 u-g6 u-wrap">
                            <label className="u-fs11 u-c3">下拉选项列表</label>
                            <div className="u-flex u-ac u-g4 u-wrap">
                              <button
                                type="button"
                                className="zw-btn sm ghost"
                                title="填入统一画幅比例预设"
                                onClick={() => {
                                  const ratioOpts = IMAGE_ASPECT_RATIO_OPTIONS.filter((o) => o.value !== 'match_input').map((o) => o.label);
                                  handlePatchField(idx, { options: ratioOpts, defaultValue: ratioOpts[0] });
                                }}
                              >
                                <span>填入标准画幅</span>
                              </button>
                              <button
                                type="button"
                                className="zw-btn sm ghost"
                                title="填入统一清晰度预设"
                                onClick={() => {
                                  const resOpts = [...IMAGE_RESOLUTION_OPTIONS];
                                  handlePatchField(idx, { options: resOpts, defaultValue: resOpts[0] });
                                }}
                              >
                                <span>填入清晰度</span>
                              </button>
                              <button
                                type="button"
                                className="zw-btn sm ghost"
                                onClick={() => handleAddOption(idx)}
                              >
                                <ZwIcon name="plus" size={11} />
                                <span>加选项</span>
                              </button>
                            </div>
                          </div>
                          <div className="u-grid u-g5">
                            {(Array.isArray(field.options) ? field.options : []).map((opt, optIdx) => (
                              <div key={`opt-${optIdx}`} className="u-flex u-ac u-g5">
                                <input
                                  type="text"
                                  className="zw-inp u-f1"
                                  value={opt}
                                  placeholder={`选项 ${optIdx + 1}`}
                                  onChange={(e) => handleUpdateOption(idx, optIdx, e.target.value)}
                                />
                                <button
                                  type="button"
                                  className="zw-ib zw-fb-mini-ib"
                                  disabled={(field.options || []).length <= 1}
                                  title="删除选项"
                                  onClick={() => handleRemoveOption(idx, optIdx)}
                                >
                                  <ZwIcon name="x" size={12} />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="u-block u-fs11 u-c3 u-mb3">默认值</label>
                        {field.type === 'select' ? (
                          <select
                            className="zw-sel"
                            value={field.defaultValue || (field.options || [])[0] || ''}
                            onChange={(e) => handlePatchField(idx, { defaultValue: e.target.value })}
                          >
                            {(Array.isArray(field.options) ? field.options : []).map((opt, oi) => (
                              <option key={`def-${oi}`} value={opt}>{opt || `(空选项 ${oi + 1})`}</option>
                            ))}
                          </select>
                        ) : field.type === 'textarea' ? (
                          <textarea
                            className="zw-ta"
                            rows={2}
                            value={field.defaultValue || ''}
                            placeholder="留空则默认不预填内容"
                            onChange={(e) => handlePatchField(idx, { defaultValue: e.target.value })}
                          />
                        ) : (
                          <input
                            type="text"
                            className="zw-inp"
                            value={field.defaultValue || ''}
                            placeholder="留空则默认不预填"
                            onChange={(e) => handlePatchField(idx, { defaultValue: e.target.value })}
                          />
                        )}
                      </div>

                      {field.type !== 'select' && (
                        <div>
                          <label className="u-block u-fs11 u-c3 u-mb3">占位提示 (placeholder)</label>
                          <input
                            type="text"
                            className="zw-inp"
                            value={field.placeholder || ''}
                            placeholder="引导员工填写的示例说明"
                            onChange={(e) => handlePatchField(idx, { placeholder: e.target.value })}
                          />
                        </div>
                      )}

                      <div className="zw-fb-bind">
                        <div className="u-fs11 u-c3 u-mb4">节点引用关系</div>
                        {boundNodes.length > 0 ? (
                          <div className="u-flex u-wrap u-g5">
                            {boundNodes.map((bn) => (
                              <button
                                key={bn.id}
                                type="button"
                                className="zw-badge acc zw-fb-node-chip"
                                title="点击在节点检查器中查看绑定"
                                onClick={() => onInspectNode?.(bn.id)}
                              >
                                <ZwIcon name="link" size={11} />
                                <span>{bn.title || bn.id}</span>
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="u-fs11 u-c3 u-lh145">
                            尚未被任何节点引用。选中画布节点打开检查器，即可点一下胶囊插入 <span className="zw-mono">{`{{inputs.${cleanKey || 'key'}}}`}</span>。
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="u-p10-12 u-bt u-flex u-ac u-g6 u-surf">
        <button type="button" className="zw-btn sm" onClick={handleAddField}>
          <ZwIcon name="plus" size={13} />
          <span>新增字段</span>
        </button>
        <span className="u-f1" />
        {onOpenFormPreview && (
          <button type="button" className="zw-btn sm ghost" onClick={onOpenFormPreview}>
            <ZwIcon name="list-checks" size={13} />
            <span>填单预览</span>
          </button>
        )}
        <button
          type="button"
          className="zw-btn sm pri"
          onClick={onSaveSop}
          disabled={!dirty || saving || !validation.ok}
          title={!validation.ok ? validation.errors[0] : '保存到明文 .sop.json'}
        >
          <ZwIcon name={dirty ? 'save' : 'check'} size={13} />
          <span>{saving ? '保存中…' : dirty ? '保存' : '已保存'}</span>
        </button>
      </div>
    </aside>
  );
}
