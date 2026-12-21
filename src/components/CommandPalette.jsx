import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';
import { useI18n } from '../hooks/useI18n.js';

const RECENT_STORAGE_KEY = 'zw.palette.recent.v1';
const MAX_RECENT_ITEMS = 5;

function loadRecentIds() {
  try {
    const raw = window.localStorage?.getItem(RECENT_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string').slice(0, MAX_RECENT_ITEMS) : [];
  } catch {
    return [];
  }
}

function saveRecentId(id) {
  if (!id) return;
  try {
    const next = [id, ...loadRecentIds().filter((x) => x !== id)].slice(0, MAX_RECENT_ITEMS);
    window.localStorage?.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 忽略隐私模式或存储受限错误
  }
}

function scoreMatch(haystack, query) {
  const hay = String(haystack || '').toLowerCase();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return 1;
  const tokens = q.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const tk of tokens) {
    const directIdx = hay.indexOf(tk);
    if (directIdx >= 0) {
      score += directIdx === 0 ? 120 : (80 - Math.min(40, directIdx));
      continue;
    }
    // 子序列模糊匹配（支持跨字/英文缩写快速定位）
    let ti = 0;
    let gap = 0;
    for (let hi = 0; hi < hay.length && ti < tk.length; hi += 1) {
      if (hay[hi] === tk[ti]) {
        ti += 1;
      } else if (ti > 0) {
        gap += 1;
      }
    }
    if (ti === tk.length) {
      score += Math.max(10, 45 - Math.min(35, gap));
    } else {
      return 0;
    }
  }
  return score;
}

function renderHighlightedTitle(text, query) {
  const src = String(text || '');
  const q = String(query || '').trim();
  if (!q) return src;
  const tokens = q.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return src;
  const escaped = tokens.map((tk) => tk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'ig');
  const parts = src.split(re);
  if (parts.length <= 1) return src;
  return parts.map((part, idx) => (
    idx % 2 === 1
      ? <mark key={idx} className="zw-pal-hl">{part}</mark>
      : <React.Fragment key={idx}>{part}</React.Fragment>
  ));
}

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
  language = 'zh-CN',
}) {
  const { t } = useI18n(language);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [recentIds, setRecentIds] = useState(() => loadRecentIds());
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const itemRefs = useRef([]);
  const { mounted, state } = usePresence(open, 160);

  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setActiveIdx(0);
    setRecentIds(loadRecentIds());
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
        group: t('palette.group.projects'),
        icon: 'folder',
        title: t('palette.switchProject', { name: p.name }),
        keywords: `${p.name} ${p.description || ''} project xiangmu`,
        run: () => onSelectProject?.(p.id),
      });
    }
    for (const s of Array.isArray(sessions) ? sessions : []) {
      list.push({
        id: `sess_${s.id}`,
        group: t('palette.group.sessions'),
        icon: 'message-square',
        title: t('palette.restoreSession', { title: s.title || t('palette.untitledSession') }),
        keywords: `${s.title || ''} ${s.sopName || ''} session duihua`,
        run: () => onSelectSession?.(s.id),
      });
    }
    for (const item of Array.isArray(sops) ? sops : []) {
      const title = item.sop?.meta?.name || item.fileName || 'SOP';
      list.push({
        id: `sop_${item.filePath}`,
        group: t('palette.group.sops'),
        icon: 'workflow',
        title: t('palette.loadSop', { title }),
        keywords: `${title} ${item.sop?.meta?.category || ''} sop workflow gongzuoliu`,
        run: () => onSelectSop?.(item),
      });
    }
    return list;
  }, [projects, sessions, sops, onSelectProject, onSelectSession, onSelectSop, t]);

  const allEntries = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const entry of [...(Array.isArray(commands) ? commands : []), ...dynamicEntries]) {
      if (!entry?.id || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
    }
    return out;
  }, [commands, dynamicEntries]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) {
      const entryById = new Map(allEntries.map((e) => [e.id, e]));
      const recentGroupLabel = language === 'en-US' ? 'Recent' : '最近使用';
      const recents = recentIds
        .map((id) => entryById.get(id))
        .filter(Boolean)
        .map((it) => ({ ...it, id: `recent__${it.id}`, originId: it.id, group: recentGroupLabel }));

      // 空查询时同样预览前几条项目 / 历史会话 / SOP，让用户一眼感知可检索范围
      const projPreview = dynamicEntries.filter((d) => d.id.startsWith('proj_')).slice(0, 3);
      const sessPreview = dynamicEntries.filter((d) => d.id.startsWith('sess_')).slice(0, 3);
      const sopPreview = dynamicEntries.filter((d) => d.id.startsWith('sop_')).slice(0, 4);
      return [...recents, ...(Array.isArray(commands) ? commands : []), ...projPreview, ...sessPreview, ...sopPreview];
    }

    const scored = [];
    for (const entry of allEntries) {
      const titleScore = scoreMatch(entry.title, q);
      const fullScore = scoreMatch(`${entry.title} ${entry.keywords || ''} ${entry.group || ''}`, q);
      const best = Math.max(titleScore * 1.4, fullScore);
      if (best > 0) {
        scored.push({ entry, score: best });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.entry);
  }, [allEntries, commands, dynamicEntries, query, recentIds, language]);

  useEffect(() => {
    if (activeIdx >= filtered.length) {
      setActiveIdx(0);
    }
  }, [filtered.length, activeIdx]);

  useEffect(() => {
    if (!open) return;
    const el = itemRefs.current[activeIdx];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIdx, open, filtered]);

  const runItem = useCallback((item) => {
    if (!item) return;
    saveRecentId(item.originId || item.id);
    setRecentIds(loadRecentIds());
    onClose?.();
    item.run?.();
  }, [onClose]);

  if (!mounted) return null;

  let lastGroup = '';

  return (
    <div
      className="zw-ov is-palette"
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-label={t('palette.aria')}
      onClick={onClose}
    >
      <div className="zw-pal" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-pal-in">
          <ZwIcon name="search" size={17} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder={t('palette.placeholder')}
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

        <div ref={listRef} className="zw-pal-l" role="listbox" aria-label={t('palette.aria')}>
          {filtered.length === 0 ? (
            <div className="u-p28 u-tc u-c3 u-fs13">{t('palette.noResults')}</div>
          ) : (
            filtered.map((item, idx) => {
              const showGroup = item.group && item.group !== lastGroup;
              if (item.group) lastGroup = item.group;
              return (
                <React.Fragment key={item.id}>
                  {showGroup && <h6>{item.group}</h6>}
                  <button
                    ref={(el) => { itemRefs.current[idx] = el; }}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    className={idx === activeIdx ? 'hl' : ''}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => runItem(item)}
                  >
                    <ZwIcon name={item.icon || 'sparkles'} size={15} />
                    <span className="pt">{renderHighlightedTitle(item.title, query)}</span>
                    {item.shortcut && <span className="zw-kbd">{item.shortcut}</span>}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="zw-pal-f">
          <span><span className="zw-kbd">↑</span> <span className="zw-kbd">↓</span> {t('palette.select')}</span>
          <span><span className="zw-kbd">Enter</span> {t('palette.run')}</span>
          <span><span className="zw-kbd">Ctrl K</span> {t('palette.invoke')}</span>
        </div>
      </div>
    </div>
  );
}
