import type { CanvasActivity, CanvasChannel } from "@glowloom/canvas";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import { canvasNodeSlots } from "@/components/canvas/lib/canvas-node-index";
import type { CanvasEditorCapacity, YjsPeer } from "./canvas-live-packet";

export interface CanvasPresenceHost {
  clientID: () => string;
  disposed: () => boolean;
  online: () => boolean;
  permitted: () => boolean;
  writable: () => boolean;
  editorCapacity: () => CanvasEditorCapacity | undefined;
  channel: () => CanvasChannel | null;
  dtoNodes: () => readonly API.NodeDTO[] | undefined;
}

/**
 * Coordinates multiplayer presence: peer snapshots, cursor/activity broadcast,
 * released-move previews, seat operations, and passive media-fit tickets.
 */
export class CanvasPresenceCoordinator {
  private peers: YjsPeer[] = [];
  private members: YjsPeer[] = [];
  private presenceListeners = new Set<() => void>();
  private mediaFitTicketValue = 0;
  private mediaFitSequence = 0;
  private operationSequence = 0;
  private cursor: { x: number; y: number } | null = null;
  private activity: CanvasActivity | null = null;
  private movePreview?: ReadonlyMap<string, CanvasNodeData["position"]>;
  private releasedMove?: CanvasActivity;
  private releaseTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly host: CanvasPresenceHost) {}

  get mediaFitTicket() {
    return this.mediaFitTicketValue;
  }

  get hasReleasedMove() {
    return !!this.releasedMove;
  }

  subscribe = (listener: () => void) => {
    this.presenceListeners.add(listener);
    return () => {
      this.presenceListeners.delete(listener);
    };
  };

  getPeers = () => this.peers;

  getLocalActivity = () => this.activity;

  private moveOrigins(activity: CanvasActivity) {
    const rows = this.host.dtoNodes();
    if (!rows || activity.kind !== "move" || !activity.positions) return;
    const slots = canvasNodeSlots(rows);
    const origins: CanvasNodeData["position"][] = [];
    for (const id of activity.nodeIds) {
      const i = slots.get(id);
      const row = i === undefined ? undefined : rows[i];
      if (!row || row.id !== id || row.x == null || row.y == null) return;
      origins.push({ x: row.x, y: row.y });
    }
    return origins;
  }

  // The cursor mailbox and ordered document stream advance independently.
  // A late sample must not bring back a ghost or block a fresh drag.
  private currentPeer = (peer: YjsPeer) => {
    const activity = peer.activity;
    if (activity?.kind !== "move" || !activity.origins) return peer;
    const current = this.moveOrigins(activity);
    return current?.every(
      (p, i) =>
        p.x === activity.origins?.[i]?.x && p.y === activity.origins?.[i]?.y,
    )
      ? peer
      : { ...peer, activity: undefined };
  };

  setMembers(members: YjsPeer[]) {
    this.members = members;
    this.refreshPeers();
  }

  refreshPeers() {
    const samples = this.host.channel()?.presence();
    this.setPeers(
      this.members.map((member) => {
        const sample = samples?.get(member.clientId);
        if (!sample || sample.actorId !== member.actorId)
          return { ...member, cursor: null };
        return {
          ...member,
          cursor: sample.cursor,
          updatedAt: sample.updatedAt,
          activity:
            member.writable || sample.activity?.kind === "select"
              ? sample.activity
              : undefined,
        };
      }),
    );
  }

  reconcilePeerOrigins() {
    if (this.peers.some((peer) => peer.activity?.origins)) {
      this.setPeers(this.peers);
    }
  }

  private setPeers(peers: YjsPeer[]) {
    const others = peers
      .filter((peer) => peer.clientId !== this.host.clientID())
      .map(this.currentPeer);
    // Seat snapshots and Awareness arrive independently and may reorder peers.
    if (!this.host.disposed() && others.length === this.peers.length) {
      const previous = new Map(this.peers.map((peer) => [peer.clientId, peer]));
      if (
        others.every((peer) => {
          const old = previous.get(peer.clientId);
          return (
            old &&
            old.actorId === peer.actorId &&
            old.cursor?.x === peer.cursor?.x &&
            old.cursor?.y === peer.cursor?.y &&
            old.joinedAt === peer.joinedAt &&
            old.updatedAt === peer.updatedAt &&
            old.activity?.kind === peer.activity?.kind &&
            old.operation?.seq === peer.operation?.seq &&
            old.writable === peer.writable
          );
        })
      )
        return;
    }
    this.peers = others;
    this.notify();
  }

  private notify() {
    for (const listener of this.presenceListeners) listener();
  }

  setCursor = (cursor: { x: number; y: number } | null) => {
    if (this.cursor?.x === cursor?.x && this.cursor?.y === cursor?.y) return;
    this.cursor = cursor;
    this.publish();
  };

  setActivity = (activity: CanvasActivity | null) => {
    const previous = this.activity;
    if (
      previous === activity ||
      (previous &&
        activity &&
        previous.kind === activity.kind &&
        previous.nodeIds.length === activity.nodeIds.length &&
        previous.nodeIds.every((id, index) => id === activity.nodeIds[index]))
    )
      return;
    this.movePreview = undefined;
    if (
      this.releasedMove &&
      (!activity ||
        (activity.kind !== "move" && activity.kind !== "select") ||
        !activity.nodeIds.some((id) => this.releasedMove!.nodeIds.includes(id)))
    )
      this.clearReleasedMove();
    this.activity = activity;
    this.notify();
    this.publish();
  };

  setMovePreview = (
    positions: ReadonlyMap<string, CanvasNodeData["position"]>,
  ) => {
    if (this.activity?.kind !== "move") return;
    this.movePreview = positions;
    this.publish();
  };

  private presenceActivity(): CanvasActivity | null {
    const activity = this.activity;
    const preview = this.movePreview;
    if (
      this.releasedMove &&
      !preview &&
      (!activity || activity.kind === "select" || activity.kind === "move")
    )
      return this.releasedMove;
    if (activity?.kind !== "move") return activity;
    if (!preview) return { kind: "select", nodeIds: activity.nodeIds };
    const positions = activity.nodeIds.map((id) => preview.get(id));
    return positions.every((point) => point !== undefined)
      ? { ...activity, positions }
      : activity;
  }

  clearReleasedMove() {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.releasedMove = undefined;
  }

  publishReleasedMove(moves: ReadonlyMap<string, CanvasNodeData["position"]>) {
    if (
      !this.host.online() ||
      !this.host.editorCapacity() ||
      !this.host.permitted() ||
      !this.host.channel()?.connected
    )
      return;
    const nodeIds = Array.from(moves.keys()).slice(0, 12);
    const positions = nodeIds.map((id) => moves.get(id)!);
    if (
      !positions.length ||
      positions.some(({ x, y }) => Math.abs(x) > 1e7 || Math.abs(y) > 1e7)
    )
      return;
    this.clearReleasedMove();
    this.movePreview = undefined;
    this.releasedMove = { kind: "move", nodeIds, positions };
    this.releaseTimer = setTimeout(() => {
      this.clearReleasedMove();
      this.publish();
    }, 5000);
    // A quick press can finish before the first throttled cursor tick.
    this.publish();
  }

  /** Coordinate only passive corrections after decoding. Explicit resize
   * and drag still use the ordinary immediate editing path. */
  requestMediaFit = (needed: boolean) => {
    if (
      !this.host.online() ||
      this.host.disposed() ||
      this.host.editorCapacity()?.mediaFit === undefined
    ) {
      this.mediaFitTicketValue = 0;
      return 0;
    }
    const request = needed && this.host.writable();
    if (request !== !!this.mediaFitTicketValue) {
      if (request)
        this.mediaFitSequence = (this.mediaFitSequence % 0xffff_ffff) + 1;
      this.mediaFitTicketValue = request ? this.mediaFitSequence : 0;
      this.sendSeat();
    }
    return this.mediaFitTicketValue;
  };

  clearMediaFitIfMatches(ticket: number | undefined) {
    if (ticket && ticket === this.mediaFitTicketValue) {
      this.mediaFitTicketValue = 0;
    }
  }

  notifyOperation = (nodeId: string) => {
    if (this.host.online() && this.host.writable())
      this.sendSeat({ nodeId, seq: ++this.operationSequence });
  };

  private sendSeat(operation?: { nodeId: string; seq: number }) {
    const channel = this.host.channel();
    if (this.host.online() && channel?.connected)
      channel.send({
        type: "yjs_presence",
        body: { mediaFit: this.mediaFitTicketValue, operation },
      });
  }

  publish() {
    const channel = this.host.channel();
    if (!this.host.online() || !channel?.connected) return;
    const activity = this.presenceActivity();
    channel.publishPresence({
      cursor: this.cursor,
      activity: activity?.positions
        ? { ...activity, origins: this.moveOrigins(activity) }
        : activity,
    });
  }

  resetOnDisconnect() {
    this.mediaFitTicketValue = 0;
    this.members = [];
    this.setPeers([]);
  }

  resetOnDispose() {
    this.mediaFitTicketValue = 0;
    this.cursor = null;
    this.activity = null;
    this.movePreview = undefined;
    this.clearReleasedMove();
  }

  clearPeersAfterDispose() {
    this.members = [];
    this.setPeers([]);
  }
}
