import React from 'react';
import * as Popover from '@radix-ui/react-popover';

export default function ZwPopover({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  anchorRect = null,
  children,
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  collisionPadding = 12,
  className = '',
  modal = false,
  onEscapeKeyDown,
  onInteractOutside,
}) {
  const virtualRef = React.useMemo(() => {
    if (!anchorRect) return null;
    const x = Number(anchorRect.x ?? anchorRect.left ?? 0);
    const y = Number(anchorRect.y ?? anchorRect.top ?? 0);
    const w = Number(anchorRect.width ?? 1);
    const h = Number(anchorRect.height ?? 1);
    return {
      current: {
        getBoundingClientRect: () => ({
          width: w,
          height: h,
          top: y,
          left: x,
          right: x + w,
          bottom: y + h,
          x,
          y,
          toJSON: () => ({}),
        }),
      },
    };
  }, [anchorRect]);

  return (
    <Popover.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} modal={modal}>
      {virtualRef ? <Popover.Anchor virtualRef={virtualRef} /> : null}
      {trigger ? <Popover.Trigger asChild>{trigger}</Popover.Trigger> : null}
      <Popover.Portal>
        <Popover.Content
          className={`zw-ui-popover-content ${className}`.trim()}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          avoidCollisions
          onEscapeKeyDown={(ev) => {
            ev?.stopPropagation?.();
            ev?.preventDefault?.();
            onOpenChange?.(false);
            onEscapeKeyDown?.(ev);
          }}
          onInteractOutside={onInteractOutside}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
