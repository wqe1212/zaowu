import React, { useMemo } from 'react';
import * as Select from '@radix-ui/react-select';
import { ChevronDown, Check } from 'lucide-react';

const EMPTY_SENTINEL = '__ZW_EMPTY_SENTINEL__';

function toRadixValue(v) {
  const s = v === undefined || v === null ? '' : String(v);
  return s === '' ? EMPTY_SENTINEL : s;
}

function fromRadixValue(v) {
  return v === EMPTY_SENTINEL ? '' : String(v);
}

function normalizeOptions(options = []) {
  if (!Array.isArray(options) || options.length === 0) return [];
  const hasGroup = options.some((item) => item && Array.isArray(item.items));
  if (hasGroup) {
    return options.map((g, idx) => ({
      type: 'group',
      key: g.id || g.group || `group-${idx}`,
      label: g.group || g.label || '',
      items: (Array.isArray(g.items) ? g.items : []).map((it) => ({
        value: toRadixValue(it.value),
        rawValue: it.value === undefined || it.value === null ? '' : String(it.value),
        label: it.label ?? String(it.value ?? ''),
        desc: it.desc || '',
        badge: it.badge || '',
        disabled: Boolean(it.disabled),
      })),
    }));
  }
  return [
    {
      type: 'flat',
      key: 'flat',
      label: '',
      items: options.map((it) => {
        if (typeof it === 'string' || typeof it === 'number') {
          const s = String(it);
          return { value: toRadixValue(s), rawValue: s, label: s, desc: '', badge: '', disabled: false };
        }
        return {
          value: toRadixValue(it?.value),
          rawValue: it?.value === undefined || it?.value === null ? '' : String(it.value),
          label: it?.label ?? String(it?.value ?? ''),
          desc: it?.desc || '',
          badge: it?.badge || '',
          disabled: Boolean(it?.disabled),
        };
      }),
    },
  ];
}

export default function ZwSelect({
  value,
  onValueChange,
  onChange,
  options = [],
  placeholder = '请选择',
  size = 'md',
  disabled = false,
  className = '',
  triggerClassName = '',
  contentClassName = '',
  ariaLabel,
  title,
  align = 'start',
  sideOffset = 4,
  id,
  name,
}) {
  const groups = useMemo(() => normalizeOptions(options), [options]);

  const currentRadixValue = useMemo(() => {
    const mapped = toRadixValue(value);
    const allItems = groups.flatMap((g) => g.items);
    if (allItems.some((it) => it.value === mapped)) return mapped;
    return undefined;
  }, [value, groups]);

  const currentItem = useMemo(() => {
    const mapped = toRadixValue(value);
    for (const g of groups) {
      const hit = g.items.find((it) => it.value === mapped);
      if (hit) return hit;
    }
    return null;
  }, [value, groups]);

  const handleChange = (nextRadix) => {
    const nextVal = fromRadixValue(nextRadix);
    if (typeof onValueChange === 'function') {
      onValueChange(nextVal);
    }
    if (typeof onChange === 'function') {
      onChange({ target: { value: nextVal, name: name || '' } });
    }
  };

  const sizeClass = size === 'xs' ? 'is-xs' : (size === 'sm' ? 'is-sm' : 'is-md');
  const displayTitle = title || currentItem?.label || placeholder;

  return (
    <Select.Root
      value={currentRadixValue}
      onValueChange={handleChange}
      disabled={disabled}
      name={name}
    >
      <Select.Trigger
        id={id}
        className={`zw-ui-select-trigger ${sizeClass} ${className} ${triggerClassName}`.trim()}
        aria-label={ariaLabel || title || placeholder}
        title={displayTitle}
      >
        <span className="zw-ui-select-value">
          <Select.Value placeholder={placeholder}>
            {currentItem ? currentItem.label : placeholder}
          </Select.Value>
        </span>
        <Select.Icon className="zw-ui-select-icon">
          <ChevronDown size={size === 'xs' ? 12 : 14} strokeWidth={1.8} />
        </Select.Icon>
      </Select.Trigger>

      <Select.Portal>
        <Select.Content
          className={`zw-ui-select-content ${contentClassName}`.trim()}
          position="popper"
          align={align}
          sideOffset={sideOffset}
          collisionPadding={12}
          avoidCollisions
        >
          <Select.Viewport className="zw-ui-select-viewport">
            {groups.map((g, gIdx) => (
              <Select.Group key={g.key} className="zw-ui-select-group">
                {g.type === 'group' && g.label ? (
                  <Select.Label className="zw-ui-select-group-label">{g.label}</Select.Label>
                ) : null}
                {g.items.map((item) => (
                  <Select.Item
                    key={`${g.key}:${item.value}`}
                    value={item.value}
                    disabled={item.disabled}
                    className="zw-ui-select-item"
                    title={item.desc ? `${item.label} - ${item.desc}` : item.label}
                  >
                    <Select.ItemIndicator className="zw-ui-select-check">
                      <Check size={13} strokeWidth={2.2} />
                    </Select.ItemIndicator>
                    <div className="zw-ui-select-item-body">
                      <div className="zw-ui-select-item-row">
                        <Select.ItemText>{item.label}</Select.ItemText>
                        {item.badge ? <span className="zw-ui-badge">{item.badge}</span> : null}
                      </div>
                      {item.desc ? <div className="zw-ui-select-item-desc">{item.desc}</div> : null}
                    </div>
                  </Select.Item>
                ))}
                {g.type === 'group' && gIdx < groups.length - 1 ? (
                  <Select.Separator className="zw-ui-separator" />
                ) : null}
              </Select.Group>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
