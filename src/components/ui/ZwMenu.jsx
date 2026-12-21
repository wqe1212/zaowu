import React, { useMemo } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Popover from '@radix-ui/react-popover';

function renderMenuItems(items = [], onAfterSelect, isDropdown = true) {
  return items.map((item, idx) => {
    if (!item) return null;
    if (item.type === 'separator' || item.separator) {
      return isDropdown ? (
        <DropdownMenu.Separator key={item.key || `sep-${idx}`} className="zw-ui-separator" />
      ) : (
        <div key={item.key || `sep-${idx}`} className="zw-ui-separator" role="separator" />
      );
    }
    if (item.type === 'label') {
      return isDropdown ? (
        <DropdownMenu.Label key={item.key || `lbl-${idx}`} className="zw-ui-menu-label">
          {item.label}
        </DropdownMenu.Label>
      ) : (
        <div key={item.key || `lbl-${idx}`} className="zw-ui-menu-label">
          {item.label}
        </div>
      );
    }
    const dangerClass = item.danger ? 'is-danger' : '';
    const activeClass = item.active ? 'is-active' : '';
    const handleClick = (e) => {
      if (item.disabled) return;
      item.onSelect?.(e);
      item.onClick?.(e);
      onAfterSelect?.();
    };
    if (isDropdown) {
      return (
        <DropdownMenu.Item
          key={item.key || item.id || `mi-${idx}`}
          disabled={Boolean(item.disabled)}
          className={`zw-ui-menu-item ${dangerClass} ${activeClass}`.trim()}
          data-action={item.dataAction || undefined}
          onSelect={handleClick}
        >
          {item.icon ? <span className="zw-ui-menu-item-icon">{item.icon}</span> : null}
          <span className="zw-ui-menu-item-label">{item.label}</span>
          {item.shortcut ? <span className="zw-ui-menu-shortcut">{item.shortcut}</span> : null}
          {item.badge ? <span className="zw-ui-badge">{item.badge}</span> : null}
        </DropdownMenu.Item>
      );
    }
    return (
      <button
        key={item.key || item.id || `mi-${idx}`}
        type="button"
        role="menuitem"
        disabled={Boolean(item.disabled)}
        className={`zw-ui-menu-item ${dangerClass} ${activeClass}`.trim()}
        data-action={item.dataAction || undefined}
        onClick={handleClick}
      >
        {item.icon ? <span className="zw-ui-menu-item-icon">{item.icon}</span> : null}
        <span className="zw-ui-menu-item-label">{item.label}</span>
        {item.shortcut ? <span className="zw-ui-menu-shortcut">{item.shortcut}</span> : null}
        {item.badge ? <span className="zw-ui-badge">{item.badge}</span> : null}
      </button>
    );
  });
}

/**
 * 统一浮层菜单原语：
 * - 模式 A（触发器菜单）：传 trigger + items / children，走 Radix DropdownMenu + Portal；
 * - 模式 B（画布右键/坐标点菜单）：传 open + onOpenChange + anchorPoint: { x, y }，
 *   通过 Popover Virtual Anchor + Portal + avoidCollisions + collisionPadding={12} 自动翻转留在视口内。
 */
export default function ZwMenu({
  open,
  onOpenChange,
  trigger,
  anchorPoint = null,
  items = [],
  children,
  align = 'start',
  side = 'bottom',
  sideOffset = 6,
  collisionPadding = 12,
  className = '',
  modal = false,
}) {
  const virtualRef = useMemo(() => {
    if (!anchorPoint) return null;
    const x = Number(anchorPoint.x ?? 0);
    const y = Number(anchorPoint.y ?? 0);
    return {
      current: {
        getBoundingClientRect: () => ({
          width: 1,
          height: 1,
          top: y,
          left: x,
          right: x + 1,
          bottom: y + 1,
          x,
          y,
          toJSON: () => ({}),
        }),
      },
    };
  }, [anchorPoint]);

  if (anchorPoint) {
    return (
      <Popover.Root open={Boolean(open)} onOpenChange={onOpenChange} modal={modal}>
        <Popover.Anchor virtualRef={virtualRef} />
        <Popover.Portal>
          <Popover.Content
            role="menu"
            className={`zw-ui-menu-content ${className}`.trim()}
            side={side}
            align={align}
            sideOffset={2}
            collisionPadding={collisionPadding}
            avoidCollisions
          >
            {children || renderMenuItems(items, () => onOpenChange?.(false), false)}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    );
  }

  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      {trigger ? <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger> : null}
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={`zw-ui-menu-content ${className}`.trim()}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          avoidCollisions
        >
          {children || renderMenuItems(items, null, true)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
