'use client';
import {useRef, useLayoutEffect, type ReactNode} from 'react';
import type {CanvasProjection, LayoutNode} from '../projection.js';
export function ShapeFrame<T extends LayoutNode>({
  layer,
  id,
  controller,
  children,
}: {
  id: string;
  controller: CanvasProjection<T>;
  layer: (shape: T) => number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      controller.watch([id], () => {
        const el = ref.current;
        const body = content.current;
        if (!el || !body) return;
        const shape = controller.getNode(id);
        el.hidden = !shape;
        if (!shape) return;
        el.style.zIndex = String(layer(shape));
        const sample = controller.getPreview(shape);
        const point = sample?.position;
        el.style.transform = `matrix(1, 0, 0, 1, ${shape.position.x}, ${shape.position.y})`;
        el.style.width = `${sample?.width ?? shape.width}px`;
        el.style.height = `${sample?.height ?? shape.height}px`;
        body.toggleAttribute('data-peer-preview', Boolean(sample?.origin));
        body.style.translate = point
          ? `${point.x - shape.position.x}px ${point.y - shape.position.y}px`
          : '';
      }),
    [id, controller, layer],
  );
  return (
    <div
      ref={ref}
      data-shape-id={id}
      className="canvas-card-frame"
      style={{position: 'absolute', left: 0, top: 0, pointerEvents: 'none'}}
    >
      <div
        className="canvas-shape-content"
        style={{position: 'absolute', inset: 0, pointerEvents: 'none'}}
        ref={content}
      >
        {children}
      </div>
    </div>
  );
}
