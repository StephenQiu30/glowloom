"use client";

import { useSyncExternalStore } from "react";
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
}: {
  peer: YjsPeer;
  context: ParticipantContext;
  color: string;
  nodes: ReadonlyMap<string, CanvasNodeData>;
}) {
  const { name } = useCanvasParticipant(peer.actorId, context, false);
  const action = activityCaption(peer.activity, nodes);
  return (
    <div
      data-canvas-collaborator-pointer
      className="flex w-max items-start gap-1 text-xs"
    >
      <MousePointer2
        className="size-4 shrink-0 drop-shadow-sm"
        style={{ color, fill: color }}
      />
      <span
        className="max-w-60 truncate rounded border border-s-2 border-border bg-popover px-1.5 py-0.5 text-popover-foreground shadow-sm"
        style={{ borderInlineStartColor: color }}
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
}: {
  client: CanvasYjsLiveSession;
  actorID: string;
  scopeID: string;
  nodes: ReadonlyMap<string, CanvasNodeData>;
  bounds: Bounds;
}) {
  const peers = useSyncExternalStore(
    client.subscribePresence,
    client.getPresence,
    client.getPresence,
  );
  const context = useCanvasParticipantContext(actorID, scopeID, peers);
  if (!context) return null;

  const color = pointerColors(context);
  const cursors = peers.flatMap((peer) => {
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
  const anchors = new Map<string, YjsPeer[]>();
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
      const others = anchors.get(first);
      if (others) others.push(peer);
      else anchors.set(first, [peer]);
    }
  }

  return (
    <div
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
      {[...anchors].map(([id, group]) => {
        const { position } = nodes.get(id)!;
        return (
          <div
            key={id}
            className="absolute flex origin-top-left flex-col items-start gap-1 p-1"
            style={{
              left: Math.max(position.x, bounds.left),
              top: Math.max(position.y, bounds.top),
              scale: "var(--canvas-presence-screen-scale, 1)",
            }}
          >
            {group.map((peer) => (
              <PointerLabel
                key={peer.clientId}
                peer={peer}
                color={color(peer.actorId)}
                context={context}
                nodes={nodes}
              />
            ))}
          </div>
        );
      })}
      {cursors.map(({ peer, point }) => (
        <div
          key={peer.clientId}
          className="absolute origin-top-left motion-safe:transition-[left,top] motion-safe:duration-100 motion-safe:ease-linear"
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
          />
        </div>
      ))}
    </div>
  );
}
