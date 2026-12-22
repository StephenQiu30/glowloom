'use client';
// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/components/canvas/canvas-context-menu.tsx.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
import {useLayoutEffect, useRef, type ComponentType} from 'react';
import type {Position} from '../editor.js';
import {CommandButtons} from './default-ui.js';

export type ContextMenuProps = {
  point: Position;
  nodeId?: string | undefined;
  onClose: () => void;
};
export function DefaultContextMenu({onClose}: ContextMenuProps) {
  return <CommandButtons location="canvas.contextMenu" onClose={onClose} />;
}
const choices = '[role="menuitem"]:not([disabled])';
export function ContextMenuLayer({
  content: Content,
  offset,
  ...props
}: ContextMenuProps & {
  content: ComponentType<ContextMenuProps>;
  offset: Position;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const {onClose} = props;
  useLayoutEffect(() => {
    const el = ref.current!;
    const parent = el.parentElement!;
    el.style.left =
      Math.max(0, Math.min(offset.x, parent.clientWidth - el.offsetWidth)) +
      'px';
    el.style.top =
      Math.max(0, Math.min(offset.y, parent.clientHeight - el.offsetHeight)) +
      'px';
    (el.querySelector<HTMLElement>(choices) ?? el).focus({preventScroll: true});
    function outside(event: PointerEvent) {
      if (!el.contains(event.target as Node)) onClose();
    }
    const doc = el.ownerDocument;
    doc.addEventListener('pointerdown', outside, true);
    doc.defaultView?.addEventListener('blur', onClose);
    return () => {
      doc.removeEventListener('pointerdown', outside, true);
      doc.defaultView?.removeEventListener('blur', onClose);
    };
  }, [onClose, offset]);
  return (
    <div
      ref={ref}
      role="menu"
      aria-label="画布操作"
      tabIndex={-1}
      data-canvas-no-zoom
      onContextMenu={e => e.preventDefault()}
      onPointerDown={e => e.stopPropagation()}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) onClose();
      }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
        const items = [
          ...e.currentTarget.querySelectorAll<HTMLElement>(choices),
        ];
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(e.target as HTMLElement);
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) %
                items.length;
        items[next]?.focus();
      }}
      style={{
        position: 'absolute',
        zIndex: 20,
        display: 'flex',
        flexDirection: 'column',
        padding: 4,
        width: 'max-content',
        minWidth: 'min(148px,100%)',
        maxHeight: '100%',
        maxWidth: '100%',
        overflow: 'auto',
        boxSizing: 'border-box',
        borderRadius: 10,
        font: '13px system-ui,sans-serif',
        border: '1px solid color-mix(in srgb, CanvasText 15%, transparent)',
        background: 'Canvas',
        color: 'CanvasText',
        boxShadow: '0 4px 14px #0002',
      }}
    >
      <Content {...props} />
    </div>
  );
}
