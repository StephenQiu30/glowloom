"use client";

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useMaybeEditor, useQuickReactor } from "tldraw";
import { canvasTool, nodeShapeId } from "./tldraw/scene";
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
type Cursor = {
  peer: YjsPeer;
  point: { x: number; y: number };
  anchor?: { target: CanvasNodeData; source: CanvasNodeData };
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

// Heading actions and generation state already occupy the strip above a card.
// Work in screen pixels so a zoomed card never scales the badge or its gutter.
function activityLabel(
  { target, source }: NonNullable<Cursor["anchor"]>,
  bounds: Bounds,
  zoom: number,
  width: number,
  maxWidth: number,
  maxTop: number,
) {
  const start = (target.position.x - bounds.left) * zoom;
  const end = start + target.width * zoom;
  const top = (target.position.y - bounds.top) * zoom;
  const bottom = top + target.height * zoom;
  const gap = tagGap * 2;
  const fitsLeft = start - gap - maxWidth >= tagGap;
  const fitsRight = end + gap + maxWidth <= width - tagGap;
  // A drag preview should leave the original card readable too.
  const towardsLeft = target.position.x < source.position.x;
  if (fitsLeft && (!fitsRight || towardsLeft))
    return { left: start - gap - maxWidth, top: top + tagGap, onLeft: true };
  if (fitsRight) return { left: end + gap, top: top + tagGap, onLeft: false };
  return {
    left: start,
    top: bottom + gap <= maxTop ? bottom + gap : top + gap,
    onLeft: false,
  };
}

// Reserve the heading and the placeholder in the card. These are screen-space
// bounds, independent of network timing, cursor movement and DOM measurement.
function taskRegions(tasks: CanvasNodeData[], bounds: Bounds, zoom: number) {
  const regions: Bounds[] = [];
  for (const node of tasks) {
    if (!visibleNode(node, bounds)) continue;
    const left = (node.position.x - bounds.left) * zoom;
    const right = left + node.width * zoom;
    const y = (node.position.y - bounds.top) * zoom;
    const center = y + (node.height * zoom) / 2;
    const half = (labelRow * zoom) / 2;
    regions.push(
      { left, right, top: y - 32, bottom: y },
      { left, right, top: center - half, bottom: center + half },
    );
  }
  return regions;
}

function layoutCursorLabels(
  cursors: Cursor[],
  bounds: Bounds,
  zoom: number,
  chrome: ChromeInsets,
  tasks: CanvasNodeData[],
) {
  const width = (bounds.right - bounds.left) * zoom;
  const height = (bounds.bottom - bounds.top) * zoom;
  const maxWidth = Math.min(labelWidth, Math.max(1, width - tagGap * 2));
  const minTop = chrome.top + tagGap;
  const maxTop = height - chrome.bottom - labelHeight - tagGap;
  if (maxTop < minTop || width < labelHeight + tagGap * 2) {
    return cursors.map(({ peer, point, anchor }) => ({
      peer,
      point,
      anchored: !!anchor,
      labelPosition: undefined,
    }));
  }
  const rowAttempts = Math.ceil((maxTop - minTop) / labelRow) * 2;
  const placed = taskRegions(tasks, bounds, zoom);
  // Fixed reading-size boxes keep layout predictable when participant names
  // arrive asynchronously. Let active editors choose the nearest rows first.
  return cursors
    .sort(
      (a, b) =>
        activityPriority(b.peer) - activityPriority(a.peer) ||
        a.peer.clientId.localeCompare(b.peer.clientId),
    )
    .map(({ peer, point, anchor, showLabel }) => {
      const anchored = !!anchor;
      if (showLabel === false) return { peer, point, anchored };
      const x = (point.x - bounds.left) * zoom;
      const y = (point.y - bounds.top) * zoom;
      const activity =
        anchor && activityLabel(anchor, bounds, zoom, width, maxWidth, maxTop);
      const onLeft =
        activity?.onLeft ??
        (x + pointerWidth + tagGap + maxWidth > width - tagGap &&
          x >= width / 2);
      const left = clamp(
        activity?.left ??
          (onLeft ? x - tagGap - maxWidth : x + pointerWidth + tagGap),
        tagGap,
        width - maxWidth - tagGap,
      );
      const preferred = clamp(activity?.top ?? y, minTop, maxTop);
      let top: number | undefined;
      for (let row = 0; row <= rowAttempts; row++) {
        const step = Math.ceil(row / 2) * labelRow * (row % 2 ? 1 : -1);
        const candidate = preferred + step;
        if (candidate < minTop || candidate > maxTop) continue;
        if (
          !placed.some(
            (box) =>
              left + maxWidth + tagGap > box.left &&
              left < box.right + tagGap &&
              candidate + labelRow > box.top &&
              candidate < box.bottom,
          )
        ) {
          top = candidate;
          break;
        }
      }
      if (top === undefined) return { peer, point, anchored };
      placed.push({
        left,
        right: left + maxWidth,
        top,
        bottom: top + labelRow,
      });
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

function PeerOutline({
  node,
  color,
  selected,
}: {
  node: CanvasNodeData;
  color: string;
  selected: boolean;
}) {
  const editor = useMaybeEditor();
  const outline = useRef<HTMLDivElement>(null);
  useQuickReactor(
    "peer outline",
    () => {
      if (!outline.current) return;
      const shape = editor?.getShape(nodeShapeId(node.id));
      const preview = editor && shape && canvasTool(editor)?.getPreview(shape);
      const point = preview?.position ?? shape ?? node.position;
      outline.current.style.transform = `translate(${point.x}px, ${point.y}px)`;
    },
    [editor, node],
  );
  return (
    <div
      ref={outline}
      data-canvas-peer-outline={node.id}
      className="absolute top-0 left-0 rounded-lg"
      style={{
        width: node.width,
        height: node.height,
        outlineColor: color,
        outlineStyle: selected ? "dashed" : "solid",
        outlineWidth: "calc(2px * var(--canvas-presence-screen-scale, 1))",
        outlineOffset: "calc(2px * var(--canvas-presence-screen-scale, 1))",
      }}
    />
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
