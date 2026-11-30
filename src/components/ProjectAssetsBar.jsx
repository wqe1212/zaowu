import React, { useEffect, useState } from 'react';
import { ZwIcon } from './Icons.jsx';

const CHAR_RE = /char|role|actor|cast|角色|人物|主角/i;
const SCENE_RE = /scene|setting|location|bg|env|场景|背景|地点|环境/i;
const REF_RE = /ref|image|img|avatar|参考|人物图|场景图|底图/i;
const BRIEF_RE = /brief|prompt|script|story|desc|概要|需求|脚本|提示|描述/i;

function pickTextKey(fields, kind) {
  const editable = fields.filter((f) => f && !['select', 'file', 'folder'].includes(f.type));
  const re = kind === 'character' ? CHAR_RE : SCENE_RE;
  const match = (fn) => editable.find(fn)?.key;
  return match((f) => re.test(`${f.key || ''} ${f.label || ''}`) && !REF_RE.test(`${f.key || ''} ${f.label || ''}`))
    || match((f) => re.test(`${f.key || ''} ${f.label || ''}`))
    || match((f) => f.type === 'textarea')
    || match((f) => BRIEF_RE.test(`${f.key || ''} ${f.label || ''}`))
    || editable[0]?.key || '';
}

function pickRefKey(fields, kind, excludeKey) {
  const re = kind === 'character' ? CHAR_RE : SCENE_RE;
  const list = fields.filter((f) => f && f.key !== excludeKey && (f.type === 'file' || REF_RE.test(`${f.key || ''} ${f.label || ''}`)));
  return (list.find((f) => re.test(`${f.key || ''} ${f.label || ''}`)) || list[0])?.key || '';
}

export default function ProjectAssetsBar({ projectId = '', sop, inputs, onInputsChange }) {
  const [assets, setAssets] = useState({ characters: [], scenes: [] });
  const [selected, setSelected] = useState({});

  useEffect(() => {
    setSelected({});
    if (!projectId) { setAssets({ characters: [], scenes: [] }); return; }
    let cancelled = false;
    Promise.resolve(window.zaowuAPI?.getProjectAssets?.(projectId)).then((res) => {
      if (cancelled) return;
      const d = res?.assets || res || {};
      const ok = (arr) => (Array.isArray(arr) ? arr.filter((x) => x?.name || x?.description) : []);
      setAssets({ characters: ok(d.characters), scenes: ok(d.scenes) });
    }).catch(() => { if (!cancelled) setAssets({ characters: [], scenes: [] }); });
    return () => { cancelled = true; };
  }, [projectId]);

  const items = [
    ...assets.characters.map((item, i) => ({ kind: 'character', key: `c:${item.id || item.name || i}`, item })),
    ...assets.scenes.map((item, i) => ({ kind: 'scene', key: `s:${item.id || item.name || i}`, item })),
  ];
  if (items.length === 0) return null;

  const toggleAsset = ({ kind, key, item }) => {
    const fields = Array.isArray(sop?.inputs) ? sop.inputs : [];
    const nextOn = !selected[key];
    setSelected((prev) => ({ ...prev, [key]: nextOn }));
    const nextInputs = { ...(inputs || {}) };
    const tag = kind === 'character' ? '角色' : '场景';
    const desc = String(item.description || item.prompt || '').trim();
    const snippet = `[${tag}] ${item.name || ''}${desc ? `：${desc}` : ''}`.trim();
    const refPath = String(item.refImagePath || item.imagePath || item.path || '').trim();
    const textKey = pickTextKey(fields, kind);
    if (textKey && snippet) {
      const rest = String(nextInputs[textKey] || '').split('\n').map((s) => s.trim()).filter((l) => l && l !== snippet);
      nextInputs[textKey] = nextOn ? [...rest, snippet].join('\n') : rest.join('\n');
    }
    const refKey = refPath ? pickRefKey(fields, kind, textKey) : '';
    if (refKey) nextInputs[refKey] = nextOn ? refPath : (nextInputs[refKey] === refPath ? '' : nextInputs[refKey]);
    onInputsChange?.(nextInputs);
  };

  return (
    <div className="u-bd u-r12 u-p10-12 u-bg u-grid u-g8">
      <div className="u-flex u-ac u-jb u-g8">
        <span className="u-flex u-ac u-g6 u-fs12 u-fw6 u-c1"><ZwIcon name="layers" size={13} /><span>从本项目资产库复用</span></span>
        <span className="zw-badge">角色 {assets.characters.length} · 场景 {assets.scenes.length}</span>
      </div>
      <div className="u-flex u-wrap u-g6">
        {items.map((entry) => {
          const on = Boolean(selected[entry.key]);
          const label = entry.item.name || (entry.kind === 'character' ? '未命名角色' : '未命名场景');
          return (
            <button key={entry.key} type="button" className={on ? 'zw-btn sm ok' : 'zw-btn sm'} title={entry.item.description || entry.item.refImagePath || label} aria-pressed={on} onClick={() => toggleAsset(entry)}>
              <ZwIcon name={on ? 'circle-check' : (entry.kind === 'character' ? 'user-round' : 'image')} size={12} />
              <span>{entry.kind === 'character' ? '角色' : '场景'} · {label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
