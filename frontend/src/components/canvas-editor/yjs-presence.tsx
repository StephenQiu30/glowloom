"use client";

import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { MousePointer2 } from "lucide-react";
import {
  activityPriority,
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
  const hasClearRow =
    height - chrome.top - chrome.bottom >= labelHeight + tagGap * 2;
  const minTop = tagGap + (hasClearRow ? chrome.top : 0);
  const maxTop =
    height - labelHeight - tagGap - (hasClearRow ? chrome.bottom : 0);
  const placed: { x: number; y: number }[] = [];
  // Fixed reading-size boxes keep layout predictable when participant names
  // arrive asynchronously. Let active editors choose the nearest rows first.
  return cursors
    .sort(
      (a, b) =>
        activityPriority(b.peer) - activityPriority(a.peer) ||
        a.peer.clientId.localeCompare(b.peer.clientId),
    )
    .map(({ peer, point, anchored }) => {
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
      let top = preferred;
      for (let row = 0; row <= 12; row++) {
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

const activityLabels: Record<CanvasActivity["kind"], string> = {
  select: "已选中",
  move: "正在移动",
  resize: "正在调整尺寸",
  edit: "正在编辑",
  connect: "正在连线",
};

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
  return `${activityLabels[activity.kind]} · ${target}`;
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
      <span
        className="w-max max-w-60 truncate rounded border border-s-2 border-border bg-popover px-1.5 py-0.5 leading-4 text-popover-foreground shadow-sm"
        style={{ borderInlineStartColor: color, ...labelPosition }}
      >
        {action ? `${name} · ${action}` : name}
      </span>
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
  const context = useCanvasParticipantContext(actorID, scopeID, peers);
  if (!context) return null;

  const color = pointerColors(context);
  const cursors = peers.flatMap<Cursor>((peer) => {
    const point = peer.cursor;
    return point &&
      point.x >= bounds.left &&
      point.x < bounds.right &&
      point.y >= bounds.top &&
      point.y < bounds.bottom
      ? [{ peer, point }]
      : [];
  });
  const visibleClients = new Set(cursors.map(({ peer }) => peer.clientId));
  const outlines = new Map<string, YjsPeer>();
  const prioritized = [...context.activityByUser.values()].sort(
    (a, b) =>
      activityPriority(b) - activityPriority(a) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  for (const peer of prioritized) {
    const targets =
      peer.activity?.nodeIds.filter((id) => {
        const node = nodes.get(id);
        return node && visibleNode(node, bounds);
      }) ?? [];
    for (const id of targets) {
      if (!outlines.has(id)) outlines.set(id, peer);
    }
    const first = targets[0];
    if (first && !visibleClients.has(peer.clientId)) {
      const { position } = nodes.get(first)!;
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
      {[...outlines].map(([id, peer]) => {
        const node = nodes.get(id)!;
        return (
          <div
            key={id}
            className="absolute rounded-lg"
            style={{
              left: node.position.x,
              top: node.position.y,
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
