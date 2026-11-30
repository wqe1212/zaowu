import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';

export default function CommandPalette({
  open,
  commands = [],
  projects = [],
  sessions = [],
  sops = [],
  onSelectProject,
  onSelectSession,
  onSelectSop,
  onClose,
}) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef(null);
  const { mounted, state } = usePresence(open, 160);

  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setActiveIdx(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="alertdialog"]')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  const dynamicEntries = useMemo(() => {
    const list = [];
    for (const p of Array.isArray(projects) ? projects : []) {
      list.push({
        id: `proj_${p.id}`,
        group: '项目',
        icon: 'folder',
        title: `切换项目：${p.name}`,
        keywords: `${p.name} ${p.description || ''} project`,
        run: () => onSelectProject?.(p.id),
      });
    }
    for (const s of Array.isArray(sessions) ? sessions : []) {
      list.push({
        id: `sess_${s.id}`,
        group: '对话',
        icon: 'message-square',
        title: `恢复对话：${s.title || '未命名对话'}`,
        keywords: `${s.title || ''} ${s.sopName || ''} session`,
        run: () => onSelectSession?.(s.id),
      });
    }
    for (const item of Array.isArray(sops) ? sops : []) {
      const title = item.sop?.meta?.name || item.fileName || 'SOP';
      list.push({
        id: `sop_${item.filePath}`,
        group: 'SOP 库',
        icon: 'workflow',
        title: `载入 SOP：${title}`,
        keywords: `${title} ${item.sop?.meta?.category || ''} sop workflow`,
        run: () => onSelectSop?.(item),
      });
    }
    return list;
  }, [projects, sessions, sops, onSelectProject, onSelectSession, onSelectSop]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    const all = [...commands, ...dynamicEntries];
    return all.filter((c) => `${c.title} ${c.keywords || ''} ${c.group || ''}`.toLowerCase().includes(q));
  }, [commands, dynamicEntries, query]);

  if (!mounted) return null;

  const runItem = (item) => {
    if (!item) return;
    onClose?.();
    item.run?.();
  };

  let lastGroup = '';

  return (
    <div
      className="zw-ov"
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-label="超级命令面板"
      onClick={onClose}
    >
      <div className="zw-pal" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-pal-in">
          <ZwIcon name="search" size={17} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="输入命令或搜索功能（如：暗夜模式、专家画布、新建 SOP、3D 导演台、模型中心）..."
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose?.();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter' && filtered[activeIdx]) {
                e.preventDefault();
                runItem(filtered[activeIdx]);
              }
            }}
          />
          <span className="zw-kbd">Esc</span>
        </div>

        <div className="zw-pal-l">
          {filtered.length === 0 ? (
            <div className="u-p28 u-tc u-c3 u-fs13">未找到匹配指令</div>
          ) : (
            filtered.map((item, idx) => {
              const showGroup = item.group && item.group !== lastGroup;
              if (item.group) lastGroup = item.group;
              return (
                <React.Fragment key={item.id}>
                  {showGroup && <h6>{item.group}</h6>}
                  <button
                    type="button"
                    className={idx === activeIdx ? 'hl' : ''}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => runItem(item)}
                  >
                    <ZwIcon name={item.icon || 'sparkles'} size={15} />
                    <span className="pt">{item.title}</span>
                    {item.shortcut && <span className="zw-kbd">{item.shortcut}</span>}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="zw-pal-f">
          <span><span className="zw-kbd">↑</span> <span className="zw-kbd">↓</span> 选择</span>
          <span><span className="zw-kbd">Enter</span> 执行</span>
          <span><span className="zw-kbd">Ctrl K</span> 随时唤起</span>
        </div>
      </div>
    </div>
  );
}
