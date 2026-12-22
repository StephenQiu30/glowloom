'use client';
import {useLayoutEffect, useRef, useMemo} from 'react';
import type {CanvasProjection, LayoutNode, CanvasNodeData} from '../editor.js';
import {presenceColors} from '../presence.js';
import {canvasNodeIndex} from '../infinite-canvas/graph-index.js';
import {usePeers} from './provider.js';
import {layoutCursorLabels} from './cursor-layout.js';
import type {ViewportTransform} from '../viewport.js';
import {canvasViewBounds} from '../infinite-canvas/visible.js';

export function PeerOutline<T extends LayoutNode>({
  controller: editor,
  className,
  node,
  color,
  selected,
}: {
  controller: CanvasProjection<T> | null;
  className?: string;
  node: T;
  color: string;
  selected: boolean;
}) {
  const outline = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const paint = () => {
      if (!outline.current) return;
      const shape = editor?.getNode(node.id) ?? node;
      const sample = editor?.getPreview(shape);
      const point = sample?.position ?? shape.position;
      outline.current.style.width = String(sample?.width ?? shape.width) + 'px';
      outline.current.style.height =
        String(sample?.height ?? shape.height) + 'px';
      outline.current.style.transform = `translate(${point.x}px, ${point.y}px)`;
    };
    if (editor) return editor.watch([node.id], paint);
    paint();
  }, [editor, node]);
  return (
    <div
      ref={outline}
      aria-hidden
      data-canvas-peer-outline={node.id}
      className={className}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        pointerEvents: 'none',
        width: node.width,
        height: node.height,
        outlineColor: color,
        outlineStyle: selected ? 'dashed' : 'solid',
        outlineWidth: 'calc(2px * var(--canvas-presence-screen-scale, 1))',
        outlineOffset: 'calc(2px * var(--canvas-presence-screen-scale, 1))',
      }}
    />
  );
}

// Glowloom's default presence tokens. Hosts can override --canvas-presence-N.
const colors = [
  '#2857a7',
  '#8c2976',
  '#24685a',
  '#9a480d',
  '#5642aa',
  '#972f47',
  '#20677a',
  '#725c15',
];
export function PeerLayer({
  self,
  viewport,
  size,
  controller,
  nodes,
}: {
  self: string | undefined;
  viewport: ViewportTransform;
  size: {width: number; height: number} | undefined;
  controller: CanvasProjection<CanvasNodeData>;
  nodes: readonly CanvasNodeData[];
}) {
  const peers = usePeers();
  const visible = useMemo(() => canvasNodeIndex(nodes), [nodes]);
  if (!peers.length) return null;
  const participants = peers.map(peer => peer.actorId);
  if (self) participants.push(self);
  const color = presenceColors(participants, colors);
  const bounds = canvasViewBounds(viewport, size ?? {width: 0, height: 0}, 0);
  const labels = layoutCursorLabels(
    peers.flatMap(peer => {
      const point = peer.cursor;
      if (!point) return [];
      const id = peer.activity?.nodeIds[0];
      const source = id ? visible.get(id)?.node : undefined;
      const position = peer.activity?.positions?.[0] ?? source?.position;
      const anchor =
        source && position
          ? {source, target: {...source, position}}
          : undefined;
      return [{peer, point, ...(anchor && {anchor})}];
    }),
    bounds,
    viewport.k,
    {top: 0, bottom: 0},
    [],
  );
  const positions = new Map(
    labels.map(item => [item.peer.clientId, item.labelPosition]),
  );
  return (
    <div
      aria-hidden
      style={{position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 5}}
    >
      {peers.map(peer => {
        const ink = color(peer.actorId);
        const label = positions.get(peer.clientId);
        return (
          <div key={peer.clientId}>
            {peer.activity?.nodeIds.map(id => {
              const node = visible.get(id)?.node;
              return (
                node && (
                  <PeerOutline
                    key={id}
                    controller={controller}
                    node={node}
                    color={ink}
                    selected={peer.activity?.kind === 'select'}
                  />
                )
              );
            })}
            {peer.cursor && (
              <div
                data-peer-cursor={peer.clientId}
                style={{
                  position: 'absolute',
                  left: peer.cursor.x,
                  top: peer.cursor.y,
                  display: 'flex',
                  transform: 'scale(var(--canvas-presence-screen-scale, 1))',
                  transformOrigin: 'top left',
                  color: ink,
                }}
              >
                <svg
                  width="15"
                  height="18"
                  viewBox="0 0 15 18"
                  style={{flexShrink: 0}}
                >
                  <path
                    d="M1 1L14 10L8 11L5 17Z"
                    fill="currentColor"
                    stroke="Canvas"
                    strokeLinejoin="round"
                  />
                </svg>
                {(label || !size?.width) && (
                  <span
                    style={{
                      ...(label ?? {marginTop: 12}),
                      padding: '2px 7px',
                      borderRadius: 5,
                      whiteSpace: 'nowrap',
                      font: '500 12px/1.5 system-ui',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      width: 'max-content',
                      color: 'white',
                      background: ink,
                    }}
                  >
                    {peer.actorId}
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
