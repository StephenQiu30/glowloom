"use client";

import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { MousePointer2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  activityPriority,
  canvasActivityLabels,
  useCanvasParticipant,
  useCanvasParticipantContext,
} from "./canvas-participants";
import type { CanvasNodeData } from "./types/canvas";
import type {
  CanvasActivity,
  CanvasYjsLiveSession,
  YjsPeer,
} from "@/components/canvas/yjs-live-session";

type ParticipantContext = NonNullable<
  ReturnType<typeof useCanvasParticipantContext>
>;
type Bounds = { left: number; top: number; right: number; bottom: number };
type Cursor = {
  peer: YjsPeer;
  point: { x: number; y: number };
  anchored?: boolean;
  showLabel?: boolean;
};

const labelWidth = 240;
const labelHeight = 22;
const tagGap = 4;
const pointerWidth = 16;
const labelRow = 24;
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

type ChromeInsets = { top: number; bottom: number };

function useCursorChrome(layer: HTMLDivElement | null) {
  const [insets, setInsets] = useState<ChromeInsets>({ top: 0, bottom: 0 });
  useLayoutEffect(() => {
    const viewport = layer?.closest("[data-canvas-viewport]");
    const controls = viewport?.parentElement?.querySelector(
      "[data-canvas-controls]",
    );
    const header = controls?.querySelector("header");
    const footer = controls?.querySelector("footer");
    if (!viewport || !header || !footer) return;

    const measure = () => {
      const rect = viewport.getBoundingClientRect();
      const top = Math.max(0, header.getBoundingClientRect().bottom - rect.top);
      const bottom = Math.max(
        0,
        rect.bottom - footer.getBoundingClientRect().top,
      );
      setInsets((current) =>
        current.top === top && current.bottom === bottom
          ? current
          : { top, bottom },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [viewport, header, footer]) observer.observe(element);
    return () => observer.disconnect();
  }, [layer]);
  return insets;
}

function layoutCursorLabels(
  cursors: Cursor[],
  bounds: Bounds,
  zoom: number,
  chrome: ChromeInsets,
) {
  const width = (bounds.right - bounds.left) * zoom;
  const height = (bounds.bottom - bounds.top) * zoom;
  const maxWidth = Math.min(labelWidth, Math.max(1, width - tagGap * 2));
  const minTop = chrome.top + tagGap;
  const maxTop = height - chrome.bottom - labelHeight - tagGap;
  if (maxTop < minTop || width < labelHeight + tagGap * 2) {
    return cursors.map((cursor) => ({ ...cursor, labelPosition: undefined }));
  }
  const rowAttempts = Math.ceil((maxTop - minTop) / labelRow) * 2;
  const placed: { x: number; y: number }[] = [];
  // Fixed reading-size boxes keep layout predictable when participant names
  // arrive asynchronously. Let active editors choose the nearest rows first.
  return cursors
    .sort(
      (a, b) =>
        activityPriority(b.peer) - activityPriority(a.peer) ||
        a.peer.clientId.localeCompare(b.peer.clientId),
    )
    .map(({ peer, point, anchored, showLabel }) => {
      if (showLabel === false) return { peer, point, anchored };
      const x = (point.x - bounds.left) * zoom;
      const y = (point.y - bounds.top) * zoom;
      const onLeft =
        x + pointerWidth + tagGap + maxWidth > width - tagGap && x >= width / 2;
      const left = clamp(
        onLeft ? x - tagGap - maxWidth : x + pointerWidth + tagGap,
        tagGap,
        width - maxWidth - tagGap,
      );
      const preferred = clamp(y, minTop, maxTop);
      let top: number | undefined;
      for (let row = 0; row <= rowAttempts; row++) {
        const step = Math.ceil(row / 2) * labelRow * (row % 2 ? 1 : -1);
        const candidate = preferred + step;
        if (candidate < minTop || candidate > maxTop) continue;
        if (
          !placed.some(
            (box) =>
              Math.abs(box.x - left) < maxWidth + tagGap &&
              Math.abs(box.y - candidate) < labelRow,
          )
        ) {
          top = candidate;
          break;
        }
      }
      if (top === undefined) return { peer, point, anchored };
      placed.push({ x: left, y: top });
      const labelPosition: CSSProperties = {
        position: "absolute",
        left: left - x + (onLeft ? maxWidth : 0),
        top: top - y,
        maxWidth,
        transform: onLeft ? "translateX(-100%)" : undefined,
      };
      return { peer, point, labelPosition, anchored };
    });
}

function activityCaption(
  activity: CanvasActivity | undefined,
  nodes: ReadonlyMap<string, CanvasNodeData>,
) {
  if (!activity) return "";
  const targets = activity.nodeIds.flatMap((id) => {
    const node = nodes.get(id);
    return node ? [node.title.trim() || "未命名节点"] : [];
  });
  if (!targets.length) return "";
  const target = targets.length === 1 ? targets[0] : `${targets.length} 个节点`;
  return `${canvasActivityLabels[activity.kind]} · ${target}`;
}

function PointerLabel({
  peer,
  context,
  color,
  nodes,
  labelPosition,
}: {
  peer: YjsPeer;
  context: ParticipantContext;
  color: string;
  nodes: ReadonlyMap<string, CanvasNodeData>;
  labelPosition?: CSSProperties;
}) {
  const { name } = useCanvasParticipant(peer.actorId, context, false);
  const action = activityCaption(peer.activity, nodes);
  return (
    <div
      data-canvas-collaborator-pointer
      className="relative flex w-max items-start gap-1 text-xs"
    >
      <MousePointer2
        className="size-4 shrink-0 drop-shadow-sm"
        style={{ color, fill: color }}
      />
      {labelPosition && (
        <Badge variant="secondary" className="max-w-60" style={labelPosition}>
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: color }}
          />
          <span className="min-w-0 truncate">
            {action ? `${name} · ${action}` : name}
          </span>
        </Badge>
      )}
    </div>
  );
}

function pointerColors(context: ParticipantContext) {
  const colors = new Map<string, string>();
  const occupied = new Set<number>();
  for (const id of context.userIDs) {
    if (!context.activityByUser.get(id)?.writable) continue;
    const preferred = (Number.parseInt(id.slice(0, 8), 16) || 0) % 8;
    let index = preferred;
    while (occupied.has(index)) {
      index = (index + 1) % 8;
      if (index === preferred) break;
    }
    occupied.add(index);
    colors.set(id, `var(--canvas-presence-${index})`);
  }
  return (id: string) => colors.get(id) ?? "var(--muted-foreground)";
}

function visibleNode(node: CanvasNodeData, bounds: Bounds) {
  const { x, y } = node.position;
  return (
    x < bounds.right &&
    y < bounds.bottom &&
    x + node.width > bounds.left &&
    y + node.height > bounds.top
  );
}

function sharedActivityPosition(
  node: CanvasNodeData,
  bounds: Bounds,
  zoom: number,
  chrome: ChromeInsets,
) {
  const gap = tagGap / zoom;
  const top = bounds.top + chrome.top / zoom + gap;
  const bottom = bounds.bottom - (chrome.bottom + labelHeight) / zoom - gap;
  if (
    bottom < top ||
    node.position.y > bottom ||
    node.position.y + node.height < top
  ) {
    return;
  }

  const left = Math.max(bounds.left, node.position.x) + gap;
  const right = Math.min(bounds.right, node.position.x + node.width) - gap;
  if (right <= left) return;
  return {
    right: node.position.x + node.width - right,
    top: clamp(node.position.y + gap, top, bottom) - node.position.y,
    maxWidth: Math.min(labelWidth, (right - left) * zoom),
  };
}

function SharedNodeActivity({
  nodeID,
  actors,
  context,
  position,
  layer,
}: {
  nodeID: string;
  actors: string[];
  context: ParticipantContext;
  position: NonNullable<ReturnType<typeof sharedActivityPosition>>;
  layer: HTMLDivElement | null;
}) {
  const [first, second] = actors;
  const firstProfile = useCanvasParticipant(first, context, false);
  const secondProfile = useCanvasParticipant(second, context, false);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!layer) return;
    const frame = requestAnimationFrame(() => {
      setTarget(
        layer.parentElement?.querySelector<HTMLElement>(
          `[data-node-id="${CSS.escape(nodeID)}"]`,
        ) ?? null,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [layer, nodeID]);

  if (!target) return null;
  const { right, top, maxWidth } = position;
  // The drag preview moves the node element directly. Attach the badge to it
  // so the same transform also moves the badge.
  return createPortal(
    <Badge
      variant="secondary"
      data-canvas-shared-activity={nodeID}
      aria-hidden="true"
      className="pointer-events-none absolute z-10 origin-top-right"
      style={{
        right,
        top,
        maxWidth,
        scale: "var(--canvas-presence-screen-scale, 1)",
      }}
    >
      <span className="min-w-0 truncate">
        {firstProfile.self ? "你" : firstProfile.name}、
        {secondProfile.self ? "你" : secondProfile.name}
        {actors.length > 2 && `等 ${actors.length} 人`}
        {" · 同时操作"}
      </span>
    </Badge>,
    target,
  );
}

export function YjsPresence({
  client,
  actorID,
  scopeID,
  nodes,
  bounds,
  zoom = 1,
}: {
  client: CanvasYjsLiveSession;
  actorID: string;
  scopeID: string;
  nodes: ReadonlyMap<string, CanvasNodeData>;
  bounds: Bounds;
  zoom?: number;
}) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const chrome = useCursorChrome(layer);
  const peers = useSyncExternalStore(
    client.subscribePresence,
    client.getPresence,
    client.getPresence,
  );
  const localActivity = useSyncExternalStore(
    client.subscribePresence,
    client.getLocalActivity,
    client.getLocalActivity,
  );
  const context = useCanvasParticipantContext(actorID, scopeID, peers);
  if (!context) return null;

  const color = pointerColors(context);
  const outlines = new Map<string, { peer: YjsPeer; node: CanvasNodeData }>();
  const nodeActors = new Map<string, Set<string>>();
  const prioritized = [...context.activityByUser.values()].sort(
    (a, b) =>
      activityPriority(b) - activityPriority(a) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  const addActivity = (id: string, activity?: CanvasActivity | null) => {
    if (!activity || activity.kind === "select") return;
    for (const nodeID of activity.nodeIds) {
      const node = nodes.get(nodeID);
      if (!node || !visibleNode(node, bounds)) continue;
      const actors = nodeActors.get(nodeID) ?? new Set<string>();
      actors.add(id);
      nodeActors.set(nodeID, actors);
    }
  };
  addActivity(actorID, localActivity);
  for (const peer of prioritized) {
    if (peer.writable) addActivity(peer.actorId, peer.activity);
  }
  const sharedNodes = [...nodeActors].flatMap(([id, actors]) => {
    if (actors.size < 2) return [];
    const position = sharedActivityPosition(
      nodes.get(id)!,
      bounds,
      zoom,
      chrome,
    );
    return position
      ? [
          {
            id,
            position,
            actors: context.userIDs.filter((userID) => actors.has(userID)),
          },
        ]
      : [];
  });
  const sharedNodeIDs = new Set(sharedNodes.map(({ id }) => id));
  const hasSharedActivity = (peer: YjsPeer) =>
    peer.writable &&
    peer.activity &&
    peer.activity.kind !== "select" &&
    peer.activity.nodeIds.some((id) => sharedNodeIDs.has(id));
  const cursors = peers.flatMap<Cursor>((peer) => {
    const point = peer.cursor;
    return point &&
      point.x >= bounds.left &&
      point.x < bounds.right &&
      point.y >= bounds.top &&
      point.y < bounds.bottom
      ? [{ peer, point, showLabel: !hasSharedActivity(peer) }]
      : [];
  });
  const visibleClients = new Set(cursors.map(({ peer }) => peer.clientId));
  for (const peer of prioritized) {
    // Only the outline follows an uncommitted drag. The document, media
    // elements and local hit targets stay at their accepted coordinates.
    const activity = peer.activity;
    const preview =
      peer.writable && activity?.kind === "move"
        ? activity.positions
        : undefined;
    let first: CanvasNodeData | undefined;
    activity?.nodeIds.forEach((id, index) => {
      const original = nodes.get(id);
      if (!original) return;
      const position = preview?.[index];
      const node = position ? { ...original, position } : original;
      if (!visibleNode(node, bounds)) return;
      first ??= node;
      if (!outlines.has(id)) outlines.set(id, { peer, node });
    });
    if (
      first &&
      !visibleClients.has(peer.clientId) &&
      !hasSharedActivity(peer)
    ) {
      const { position } = first;
      cursors.push({
        peer,
        anchored: true,
        point: {
          x: clamp(position.x, bounds.left, bounds.right - pointerWidth / zoom),
          y: clamp(position.y, bounds.top, bounds.bottom - pointerWidth / zoom),
        },
      });
    }
  }

  return (
    <div
      ref={setLayer}
      className="pointer-events-none absolute inset-0 z-[70]"
      aria-hidden="true"
    >
      {[...outlines]
        .filter(([id]) => !sharedNodeIDs.has(id))
        .map(([id, { peer, node }]) => {
          const moving =
            peer.activity?.kind === "move" && peer.activity.positions;
          return (
            <div
              key={id}
              data-canvas-peer-outline={id}
              className={
                moving
                  ? "absolute top-0 left-0 rounded-lg motion-safe:transition-transform motion-safe:duration-100 motion-safe:ease-linear"
                  : "absolute top-0 left-0 rounded-lg"
              }
              style={{
                transform: `translate(${node.position.x}px, ${node.position.y}px)`,
                width: node.width,
                height: node.height,
                outlineColor: color(peer.actorId),
                outlineStyle:
                  peer.activity?.kind === "select" ? "dashed" : "solid",
                outlineWidth:
                  "calc(2px * var(--canvas-presence-screen-scale, 1))",
                outlineOffset:
                  "calc(2px * var(--canvas-presence-screen-scale, 1))",
              }}
            />
          );
        })}
      {sharedNodes.map(({ id, position, actors }) => (
        <SharedNodeActivity
          key={id}
          nodeID={id}
          actors={actors}
          context={context}
          position={position}
          layer={layer}
        />
      ))}
      {layoutCursorLabels(cursors, bounds, zoom, chrome).map(
        ({ peer, point, labelPosition, anchored }) => (
          <div
            key={peer.clientId}
            className={
              anchored
                ? "absolute origin-top-left"
                : "absolute origin-top-left motion-safe:transition-[left,top] motion-safe:duration-100 motion-safe:ease-linear"
            }
            style={{
              left: point.x,
              top: point.y,
              scale: "var(--canvas-presence-screen-scale, 1)",
            }}
          >
            <PointerLabel
              peer={peer}
              color={color(peer.actorId)}
              context={context}
              nodes={nodes}
              labelPosition={labelPosition}
            />
          </div>
        ),
      )}
    </div>
  );
}
