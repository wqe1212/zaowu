import React, { useMemo, useState, useRef, useEffect } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { ChevronDown, Check, Search, X } from 'lucide-react';

function normalizeGroups(groups = []) {
  if (!Array.isArray(groups)) return [];
  return groups
    .map((g, idx) => ({
      id: g.id || g.label || `grp-${idx}`,
      label: g.label || g.group || '',
      subtitle: g.subtitle || '',
      badge: g.badge || '',
      items: (Array.isArray(g.items) ? g.items : []).map((it) => ({
        value: String(it.value ?? ''),
        label: String(it.label ?? it.modelId ?? it.value ?? ''),
        modelId: String(it.modelId ?? it.value ?? ''),
        providerName: String(it.providerName ?? g.label ?? ''),
        badges: Array.isArray(it.badges) ? it.badges.filter(Boolean) : [],
        desc: String(it.desc ?? ''),
        disabled: Boolean(it.disabled),
      })),
    }))
    .filter((g) => g.items.length > 0);
}

export default function ZwModelPicker({
  value = '',
  onValueChange,
  onChange,
  groups = [],
  placeholder = '选择模型',
  searchPlaceholder = '搜索模型 ID、渠道或 4K 能力...',
  emptyText = '暂无匹配模型',
  size = 'md',
  className = '',
  triggerClassName = '',
  disabled = false,
  ariaLabel,
  title,
  align = 'start',
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const normalized = useMemo(() => normalizeGroups(groups), [groups]);

  const selectedItem = useMemo(() => {
    const valStr = String(value ?? '');
    for (const g of normalized) {
      const hit = g.items.find((it) => it.value === valStr || it.modelId === valStr);
      if (hit) return hit;
    }
    return null;
  }, [normalized, value]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return normalized;
    const tokens = q.split(/\s+/).filter(Boolean);
    return normalized
      .map((g) => ({
        ...g,
        items: g.items.filter((it) => {
          const hay = `${it.label} ${it.modelId} ${it.providerName} ${it.badges.join(' ')} ${it.desc}`.toLowerCase();
          return tokens.every((tk) => hay.includes(tk));
        }),
      }))
      .filter((g) => g.items.length > 0);
  }, [normalized, query]);

  const flatItems = useMemo(
    () => filteredGroups.flatMap((g) => g.items.filter((it) => !it.disabled)),
    [filteredGroups],
  );

  useEffect(() => {
    if (open) {
      setQuery('');
      const idx = flatItems.findIndex((it) => it.value === String(value ?? ''));
      setActiveIdx(idx >= 0 ? idx : 0);
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (activeIdx >= flatItems.length) {
      setActiveIdx(0);
    }
  }, [flatItems.length, activeIdx]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector('[data-active="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIdx, open]);

  const commitSelection = (item) => {
    if (!item || item.disabled) return;
    if (typeof onValueChange === 'function') onValueChange(item.value, item);
    if (typeof onChange === 'function') onChange({ target: { value: item.value } }, item);
    setOpen(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatItems.length > 0) setActiveIdx((prev) => (prev + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatItems.length > 0) setActiveIdx((prev) => (prev - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (flatItems[activeIdx]) commitSelection(flatItems[activeIdx]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  const sizeClass = size === 'xs' ? 'is-xs' : (size === 'sm' ? 'is-sm' : 'is-md');
  const displayLabel = selectedItem ? selectedItem.label : (String(value || '').trim() || placeholder);
  const displayTitle = title || (selectedItem ? `${selectedItem.label} (${selectedItem.modelId})` : displayLabel);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild disabled={disabled}>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label={ariaLabel || title || placeholder}
          title={displayTitle}
          disabled={disabled}
          className={`zw-ui-select-trigger zw-ui-model-trigger ${sizeClass} ${className} ${triggerClassName}`.trim()}
        >
          <span className="zw-ui-select-value">
            <span className={selectedItem ? 'zw-ui-model-trigger-label' : 'zw-ui-select-placeholder'}>
              {displayLabel}
            </span>
          </span>
          {selectedItem && selectedItem.badges.length > 0 ? (
            <span className="zw-ui-model-trigger-badge">{selectedItem.badges[0]}</span>
          ) : null}
          <span className="zw-ui-select-icon">
            <ChevronDown size={size === 'xs' ? 12 : 14} strokeWidth={1.8} />
          </span>
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className="zw-ui-model-popover"
          align={align}
          sideOffset={6}
          collisionPadding={12}
          avoidCollisions
          onKeyDown={handleKeyDown}
        >
          <div className="zw-ui-model-search">
            <Search size={13} className="zw-ui-model-search-icon" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIdx(0);
              }}
              placeholder={searchPlaceholder}
              className="zw-ui-model-search-input"
              aria-label={searchPlaceholder}
            />
            {query ? (
              <button
                type="button"
                className="zw-ui-model-search-clear"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="清空搜索"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          <div ref={listRef} role="listbox" className="zw-ui-model-list">
            {filteredGroups.length === 0 ? (
              <div className="zw-ui-model-empty">{emptyText}</div>
            ) : (
              filteredGroups.map((g, gIdx) => (
                <div key={g.id} className="zw-ui-model-group">
                  {g.label ? (
                    <div className="zw-ui-model-group-hd">
                      <span className="zw-ui-model-group-title">{g.label}</span>
                      {g.badge ? <span className="zw-ui-badge">{g.badge}</span> : null}
                    </div>
                  ) : null}
                  {g.items.map((it) => {
                    const isSelected = it.value === String(value ?? '');
                    const flatIndex = flatItems.findIndex((f) => f.value === it.value);
                    const isActive = flatIndex >= 0 && flatIndex === activeIdx;
                    return (
                      <button
                        key={`${g.id}:${it.value}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-active={isActive ? 'true' : 'false'}
                        data-selected={isSelected ? 'true' : 'false'}
                        disabled={it.disabled}
                        title={it.desc ? `${it.label} (${it.modelId}) - ${it.desc}` : `${it.label} (${it.modelId})`}
                        className="zw-ui-model-item"
                        onMouseEnter={() => {
                          if (flatIndex >= 0) setActiveIdx(flatIndex);
                        }}
                        onClick={() => commitSelection(it)}
                      >
                        <span className="zw-ui-model-check">
                          {isSelected ? <Check size={13} strokeWidth={2.2} /> : null}
                        </span>
                        <div className="zw-ui-model-item-main">
                          <div className="zw-ui-model-item-top">
                            <span className="zw-ui-model-item-label">{it.label}</span>
                            {it.badges.length > 0 ? (
                              <span className="zw-ui-model-badges">
                                {it.badges.slice(0, 3).map((b) => (
                                  <span key={b} className="zw-ui-badge">{b}</span>
                                ))}
                              </span>
                            ) : null}
                          </div>
                          {it.desc ? <div className="zw-ui-model-item-desc">{it.desc}</div> : null}
                        </div>
                      </button>
                    );
                  })}
                  {gIdx < filteredGroups.length - 1 ? <div className="zw-ui-separator" /> : null}
                </div>
              ))
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
