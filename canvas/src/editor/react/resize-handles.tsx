'use client';
import type {CSSProperties, PointerEvent} from 'react';
import {
  type CanvasResizeHandle,
  type CanvasNodeData,
  canvasNodeResizeRect,
  resizeCanvasNode,
  toShape,
  type Editor,
} from '../editor.js';
const resizeHandles: {
  handle: CanvasResizeHandle;
  label: string;
  cursor: string;
}[] = [
  {
    handle: 'top-left',
    label: '左上角',
    cursor: 'nwse-resize',
  },
  {
    handle: 'top',
    label: '上边',
    cursor: 'ns-resize',
  },
  {
    handle: 'top-right',
    label: '右上角',
    cursor: 'nesw-resize',
  },
  {
    handle: 'right',
    label: '右边',
    cursor: 'ew-resize',
  },
  {
    handle: 'bottom-right',
    label: '右下角',
    cursor: 'nwse-resize',
  },
  {
    handle: 'bottom',
    label: '下边',
    cursor: 'ns-resize',
  },
  {
    handle: 'bottom-left',
    label: '左下角',
    cursor: 'nesw-resize',
  },
  {
    handle: 'left',
    label: '左边',
    cursor: 'ew-resize',
  },
];
export function resizeHandleLayout(scale: number) {
  const unit = 1 / Math.max(scale, 0.01);
  return resizeHandles.map(({handle, label, cursor}) => {
    const corner = handle.includes('-');
    const horizontal = handle === 'top' || handle === 'bottom';
    const position: CSSProperties = corner
      ? {
          [handle.includes('left') ? 'left' : 'right']: -16 * unit,
          [handle.includes('top') ? 'top' : 'bottom']: -16 * unit,
          width: 24 * unit,
          height: 24 * unit,
        }
      : horizontal
        ? {
            left: 12 * unit,
            right: 12 * unit,
            [handle]: -9 * unit,
            width: 'auto',
            height: 10 * unit,
          }
        : {
            top: 12 * unit,
            bottom: 12 * unit,
            [handle]: -9 * unit,
            width: 10 * unit,
            height: 'auto',
          };
    return {handle, label, cursor, position};
  });
}

// Hold the initial node geometry for the whole gesture. Read the aspect
// policy once, just as the upstream CanvasNode resize handler does.
export function startResize(
  editor: Editor,
  node: CanvasNodeData,
  handle: CanvasResizeHandle,
) {
  const definition = editor.plugins.nodes.getNodeDefinition(node.type);
  const ratio = definition?.keepAspectRatio?.(toShape(node))
    ? node.width / node.height
    : undefined;
  const min = definition?.minSize;
  const minimum = {
    width: Math.min(node.width, min?.width ?? 220),
    height: Math.min(node.height, min?.height ?? 160),
  };
  return {node, initial: canvasNodeResizeRect(node), handle, ratio, minimum};
}
export function resizedRect(
  gesture: ReturnType<typeof startResize>,
  dx: number,
  dy: number,
) {
  const {initial, handle, ratio, minimum} = gesture;
  return resizeCanvasNode(initial, handle, dx, dy, ratio, minimum);
}
export function ShapeResizeHandles({
  node,
  scale,
  editor,
  onPress,
}: {
  node: CanvasNodeData;
  scale: number;
  editor: Editor;
  onPress: (
    event: PointerEvent<HTMLButtonElement>,
    node: CanvasNodeData,
    handle: CanvasResizeHandle,
  ) => void;
}) {
  const unit = 1 / scale;
  return resizeHandleLayout(scale).map(({handle, label, cursor, position}) => (
    <button
      type="button"
      key={handle}
      aria-label={'调整节点大小：' + label}
      data-canvas-no-pan
      data-canvas-resize-handle={handle}
      style={{
        position: 'absolute',
        ...position,
        cursor,
        padding: 0,
        background: 'transparent',
        border: 0,
        display: 'grid',
        placeItems: 'center',
        zIndex: 5,
        touchAction: 'none',
      }}
      onPointerDown={event => onPress(event, node, handle)}
      onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        const step = event.shiftKey ? 10 : 1;
        const dx =
          event.key === 'ArrowLeft'
            ? -step
            : event.key === 'ArrowRight'
              ? step
              : 0;
        const dy =
          event.key === 'ArrowUp'
            ? -step
            : event.key === 'ArrowDown'
              ? step
              : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        const next = resizedRect(startResize(editor, node, handle), dx, dy);
        if (next.width !== node.width || next.height !== node.height)
          editor.updateShape(node.id, next);
      }}
    >
      {handle.includes('-') && (
        <span
          aria-hidden
          style={{
            pointerEvents: 'none',
            width: 8 * unit,
            height: 8 * unit,
            borderRadius: 2 * unit,
            border: String(1.5 * unit) + 'px solid Highlight',
            background: 'Canvas',
            boxSizing: 'border-box',
            translate:
              (handle.includes('left') ? 4 * unit : -4 * unit) +
              'px ' +
              (handle.includes('top') ? 4 * unit : -4 * unit) +
              'px',
          }}
        />
      )}
    </button>
  ));
}
