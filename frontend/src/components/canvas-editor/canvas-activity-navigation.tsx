"use client";

import { Typeset } from "@/components/ui/typeset";
import { useImperativeHandle, useEffect, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { YjsPeer } from "@/components/canvas/canvas-live-packet";
import {
  ParticipantMark,
  useCanvasParticipant,
  type useCanvasParticipantContext,
} from "./canvas-participants";
import {
  activityTargetName,
  activityTargets,
  canvasActivityLabels,
  activeConflict,
  outsideIndicator,
  type ActivityBounds,
  type ActivityNodes,
  type CanvasActivityControls,
} from "./lib/canvas-activities";
import { fitCanvasNodes } from "./lib/canvas-viewport";
import type { CanvasNodeData, ViewportTransform } from "./types/canvas";

type Context = NonNullable<ReturnType<typeof useCanvasParticipantContext>>;
export type PresenceNavigation = {
  controls?: Ref<CanvasActivityControls>;
  navigate?: (viewport: ViewportTransform) => boolean;
};
export type OutsideActivity = { peer: YjsPeer; targets: CanvasNodeData[] };
type Marker = OutsideActivity &
  NonNullable<ReturnType<typeof outsideIndicator>>;

function LocateActivity({
  marker,
  context,
  locate,
}: {
  marker: Marker;
  context: Context;
  locate: CanvasActivityControls["locate"];
}) {
  const { peer, targets, x, y, angle } = marker;
  const { name } = useCanvasParticipant(peer.actorId, context, false);
  const target = activityTargetName(targets);
  const action = canvasActivityLabels[peer.activity!.kind];
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="pointer-events-auto absolute max-w-36 -translate-1/2 shadow-sm max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
      data-canvas-locate
      style={{ left: x, top: y }}
      aria-label={`定位到${name}的${target}，${action}`}
      title={`${name} · ${action} · ${target}`}
      onClick={() => locate(peer.clientId)}
    >
      <ParticipantMark color={context.color(peer.actorId)} />
      <Typeset as="span" className="min-w-0 truncate">
        {name}
      </Typeset>
      <ArrowRight
        data-icon="inline-end"
        style={{ transform: `rotate(${angle}rad)` }}
      />
    </Button>
  );
}

function BusyNotice({
  peer,
  context,
  top,
}: {
  peer: YjsPeer;
  context: Context;
  top: number;
}) {
  const { name } = useCanvasParticipant(peer.actorId, context, false);
  return (
    <Badge
      variant="secondary"
      role="status"
      className="absolute left-1/2 max-w-[80%] -translate-x-1/2 shadow-sm"
      style={{ top }}
    >
      <ParticipantMark color={context.color(peer.actorId)} />
      <Typeset as="span" className="truncate">
        {name} {canvasActivityLabels[peer.activity!.kind]}，请稍后再试
      </Typeset>
    </Badge>
  );
}

export function CanvasActivityNavigation({
  client,
  context,
  nodes,
  viewport,
  bounds,
  chrome,
  zoom,
  outside,
  controls,
  navigate,
}: PresenceNavigation & {
  client: CanvasYjsLiveSession;
  context: Context;
  nodes: ActivityNodes;
  viewport: HTMLElement | null;
  bounds: ActivityBounds;
  chrome: { top: number; bottom: number };
  zoom: number;
  outside: OutsideActivity[];
}) {
  const [origin, setOrigin] = useState<ViewportTransform>();
  const [notice, setNotice] = useState<{ clientID: string }>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 2200);
    return () => clearTimeout(timer);
  }, [notice]);

  // Read the current connection at click/press time. A departing participant
  // can't move the view and a released gesture can't block a new press.
  function locate(clientID: string) {
    const peer = client.getPresence().find((p) => p.clientId === clientID);
    if (!peer || !navigate) return;
    const targets = activityTargets(peer, nodes);
    if (!targets.length) return;
    const next = fitCanvasNodes(targets, {
      width: (bounds.right - bounds.left) * zoom,
      height: (bounds.bottom - bounds.top) * zoom,
    });
    if (!navigate(next)) return;
    setOrigin(
      (saved) =>
        saved ?? { x: -bounds.left * zoom, y: -bounds.top * zoom, k: zoom },
    );
    setNotice(undefined);
  }

  useImperativeHandle(controls, () => ({
    locate,
    blocked(ids, action) {
      const holder = activeConflict(client.getPresence(), nodes, ids, action);
      if (holder) setNotice({ clientID: holder.clientId });
      return !!holder;
    },
  }));
  if (!viewport) return null;
  const peers = client.getPresence();
  const busy =
    notice &&
    peers.find(
      (peer) =>
        peer.clientId === notice.clientID &&
        peer.writable &&
        peer.activity &&
        peer.activity.kind !== "select",
    );

  const markers: Marker[] = [];
  if (navigate) {
    for (const entry of outside) {
      const point = outsideIndicator(entry.targets[0], bounds, zoom, chrome);
      if (
        !point ||
        markers.some(
          (m) => Math.abs(m.x - point.x) < 152 && Math.abs(m.y - point.y) < 48,
        )
      )
        continue;
      markers.push({ ...entry, ...point });
    }
  }
  if (!origin && !markers.length && !busy) return null;
  return createPortal(
    <div
      data-canvas-no-pan
      data-canvas-no-zoom
      data-canvas-shortcuts-ignore
      className="pointer-events-none absolute inset-0"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {markers.map((marker) => (
        <LocateActivity
          key={marker.peer.clientId}
          marker={marker}
          context={context}
          locate={locate}
        />
      ))}
      {busy && (
        <BusyNotice context={context} peer={busy} top={chrome.top + 12} />
      )}
      {origin && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="pointer-events-auto absolute left-1/2 -translate-x-1/2 shadow-sm max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
          style={{ bottom: chrome.bottom + 12 }}
          onClick={() => {
            if (navigate?.(origin)) {
              setOrigin(undefined);
              viewport.focus({ preventScroll: true });
            }
          }}
        >
          <Undo2 data-icon="inline-start" />
          返回原视图
        </Button>
      )}
    </div>,
    viewport,
  );
}
