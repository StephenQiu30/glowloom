"use client";

import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";

import {
  PeerOutline,
  type PeerCursor,
  layoutCursorLabels,
  visibleNode,
  cursorMetrics,
} from "@glowloom/canvas/react";
import { useSceneController } from "./editor/canvas-scene";
import { MousePointer2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  ParticipantMark,
  useCanvasParticipant,
  useCanvasParticipantContext,
} from "./canvas-participants";
import {
  activityPriority,
  activityTargets,
  activityTargetName,
  canvasActivityLabels,
  type ActivityBounds as Bounds,
} from "./lib/canvas-activities";
import {
  CanvasActivityNavigation,
  type PresenceNavigation,
  type OutsideActivity,
} from "./canvas-activity-navigation";
import type { CanvasNodeData } from "./types/canvas";
import type {
  CanvasActivity,
  CanvasYjsLiveSession,
  YjsPeer,
} from "@/components/canvas/yjs-live-session";

type ParticipantContext = NonNullable<
  ReturnType<typeof useCanvasParticipantContext>
>;
type Cursor = PeerCursor<YjsPeer>;
const { labelWidth, labelHeight, tagGap, pointerWidth } = cursorMetrics;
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

// Heading actions and generation state already occupy the strip above a card.
function PointerLabel({
  peer,
  context,
  color,
  caption,
  labelPosition,
  anchored,
}: {
  peer: YjsPeer;
  context: ParticipantContext;
  color: string;
  caption?: string;
  labelPosition?: CSSProperties;
  anchored?: boolean;
}) {
  const { name } = useCanvasParticipant(peer.actorId, context, false);
  return (
    <div
      data-canvas-collaborator-pointer={anchored ? undefined : peer.clientId}
      className="relative flex w-max items-start gap-1 text-xs"
    >
      {!anchored && (
        <MousePointer2
          className="size-4 shrink-0 drop-shadow-sm"
          style={{ color, fill: color }}
        />
      )}
      {labelPosition && (
        <Badge variant="secondary" className="max-w-60" style={labelPosition}>
          <ParticipantMark color={color} />
          <span className="min-w-0 truncate">
            {caption ? `${name} · ${caption}` : name}
          </span>
        </Badge>
      )}
    </div>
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
  tasks,
  bounds,
  zoom = 1,
  writable,
  controls,
  navigate,
}: PresenceNavigation & {
  writable?: boolean;
  client: CanvasYjsLiveSession;
  actorID: string;
  scopeID: string;
  nodes: ReadonlyMap<string, CanvasNodeData>;
  tasks?: Readonly<Record<string, string>>;
  bounds: Bounds;
  zoom?: number;
}) {
  const controller = useSceneController();
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const chrome = useCursorChrome(layer);
  const taskNodes = useMemo(() => {
    const active: CanvasNodeData[] = [];
    if (tasks)
      for (const id of Object.keys(tasks)) {
        const node = nodes.get(id);
        if (node) active.push(node);
      }
    return active;
  }, [nodes, tasks]);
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
  const context = useCanvasParticipantContext(
    actorID,
    scopeID,
    peers,
    writable,
  );
  if (!context) return null;

  const { color } = context;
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
  const outside: OutsideActivity[] = [];
  const sources = new Map<string, { peer: YjsPeer; node: CanvasNodeData }>();
  const captions = new Map<string, string>();
  const cursors: Cursor[] = [];
  for (const peer of prioritized) {
    const { activity } = peer;
    if (!activity) continue;
    const targets = activityTargets(peer, nodes);
    if (!targets.length) continue;
    const active = peer.writable && activity.kind !== "select";
    let first: CanvasNodeData | undefined;
    for (const node of targets) {
      const original = nodes.get(node.id)!;
      if (
        node !== original &&
        visibleNode(original, bounds) &&
        !sources.has(node.id)
      )
        sources.set(node.id, { peer, node: original });
      if (!visibleNode(node, bounds)) continue;
      first ??= node;
      if (!outlines.has(node.id)) outlines.set(node.id, { peer, node });
    }
    if (hasSharedActivity(peer)) continue;
    if (!first) {
      if (active) outside.push({ peer, targets });
      continue;
    }
    if (
      !active &&
      peer.cursor &&
      peer.cursor.x >= bounds.left &&
      peer.cursor.x < bounds.right &&
      peer.cursor.y >= bounds.top &&
      peer.cursor.y < bounds.bottom
    )
      continue;
    captions.set(
      peer.clientId,
      `${canvasActivityLabels[activity.kind]} · ${activityTargetName(targets)}`,
    );
    cursors.push({
      peer,
      anchor: { target: first, source: nodes.get(first.id)! },
      point: {
        x: clamp(
          first.position.x,
          bounds.left,
          bounds.right - pointerWidth / zoom,
        ),
        y: clamp(
          first.position.y,
          bounds.top,
          bounds.bottom - pointerWidth / zoom,
        ),
      },
    });
  }
  for (const peer of peers) {
    const point = peer.cursor;
    if (
      point &&
      point.x >= bounds.left &&
      point.x < bounds.right &&
      point.y >= bounds.top &&
      point.y < bounds.bottom
    ) {
      cursors.push({
        peer,
        point,
        showLabel: !hasSharedActivity(peer) && !captions.has(peer.clientId),
      });
    }
  }
  return (
    <>
      <CanvasActivityNavigation
        client={client}
        context={context}
        nodes={nodes}
        bounds={bounds}
        zoom={zoom}
        chrome={chrome}
        outside={outside}
        viewport={layer?.closest<HTMLElement>("[data-canvas-viewport]") ?? null}
        controls={controls}
        navigate={navigate}
      />
      <div
        ref={setLayer}
        className="pointer-events-none absolute inset-0 z-[70]"
        aria-hidden="true"
      >
        {[...sources].map(([id, { peer, node }]) => (
          <div
            key={id}
            data-canvas-move-source={id}
            className="absolute rounded-lg opacity-60"
            style={{
              left: node.position.x,
              top: node.position.y,
              width: node.width,
              height: node.height,
              outlineColor: color(peer.actorId),
              outlineStyle: "dashed",
              outlineWidth:
                "calc(2px * var(--canvas-presence-screen-scale, 1))",
            }}
          />
        ))}
        {[...outlines]
          .filter(([id]) => !sharedNodeIDs.has(id))
          .map(([id, { peer, node }]) => (
            <PeerOutline
              key={id}
              controller={controller}
              className="rounded-lg"
              node={node}
              color={color(peer.actorId)}
              selected={peer.activity?.kind === "select"}
            />
          ))}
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
        {layoutCursorLabels(cursors, bounds, zoom, chrome, taskNodes).map(
          ({ peer, point, labelPosition, anchored }) => (
            <div
              key={peer.clientId + (anchored ? "-activity" : "-cursor")}
              data-canvas-activity-anchor={anchored || undefined}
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
                caption={anchored ? captions.get(peer.clientId) : undefined}
                anchored={anchored}
                labelPosition={labelPosition}
              />
            </div>
          ),
        )}
      </div>
    </>
  );
}
