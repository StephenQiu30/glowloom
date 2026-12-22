import { sceneActivity, type SceneActivity } from "@glowloom/canvas/scene";
import {
  atom,
  createUserId,
  InstancePresenceRecordType,
  type TLInstancePresence,
  type TLStore,
  type TLRecord,
} from "tldraw";
import {
  TLSyncClient,
  type TLPersistentClientSocket,
  type TLSocketStatusChangeEvent,
} from "@tldraw/sync";
import {
  applyLocalScene,
  type NodeShape,
  type SceneGraph,
  type Preview,
  makeSceneStore,
  nodeShapeId,
  pageId,
} from "./scene";
import type { Position } from "../types/canvas";

type Message = {
  type: string;
  presence?: unknown;
  diff?: Record<string, unknown>;
};

// The gateway limits UTF-8 bytes. Most cursor and position packets cannot
// exceed the budget even at three bytes per UTF-16 code unit.
function fitsFrame(data: string, bytes: number) {
  return (
    data.length * 3 <= bytes ||
    (data.length <= bytes && new TextEncoder().encode(data).length <= bytes)
  );
}

// Only absolute x/y assignments can be superseded before the durable save.
// A partial move must not expose an older coordinate while the SDK rebases.
function supersedes(previous: Message, latest: Message) {
  if (!previous.diff || !latest.diff) return false;
  const next = latest.diff;
  return Object.entries(previous.diff).every(([id, op]) => {
    const replacement = next[id];
    if (
      !id.startsWith("shape:") ||
      !Array.isArray(op) ||
      op[0] !== "patch" ||
      !Array.isArray(replacement) ||
      replacement[0] !== "patch"
    )
      return false;
    return Object.keys(op[1]).every(
      (key) =>
        (key === "x" || key === "y") &&
        op[1][key]?.[0] === "put" &&
        replacement[1][key]?.[0] === "put",
    );
  });
}
export type ScenePeer = {
  actor: string;
  cursor: Position | null;
  activity: SceneActivity | null;
  stamp: number;
};

// The browser has a single authenticated connection. The SDK owns its sync
// protocol, clock, optimistic diff and rebase. The host owns durable business
// commands and the reconnect journal. Never acknowledge a document push ahead
// of its corresponding durable decision or replay it in another epoch.
export class CanvasSceneSync implements TLPersistentClientSocket<
  Message,
  object
> {
  connectionStatus: "online" | "offline" | "error" = "offline";
  store = makeSceneStore();
  private client?: TLSyncClient<TLRecord, TLStore>;
  private socket?: WebSocket;
  private epoch?: string;
  private roomId?: string;
  private readPlacements?: () => ReadonlyMap<string, Position> | undefined;
  private ready = false;
  private handshake?: ReturnType<typeof setTimeout>;
  private onConnected?: () => void;
  private messages = new Set<(message: object) => void>();
  private statuses = new Set<(event: TLSocketStatusChangeEvent) => void>();
  private pending = false;
  private outbox: Message[] = [];
  private changed = false;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private latestPresence?: TLInstancePresence;
  private awaitingFrame?: () => void;
  private hasPeers = false;
  private remote = new Map<string, Preview>();
  private paintPreviews?: (points: ReadonlyMap<string, Preview>) => void;
  trackPreviews(paint: (points: ReadonlyMap<string, Preview>) => void) {
    this.paintPreviews = paint;
    paint(this.remote);
    return () => {
      if (this.paintPreviews === paint) this.paintPreviews = undefined;
    };
  }
  showPreviews(
    peers: readonly { writable?: boolean; activity?: SceneActivity }[],
  ) {
    const next = new Map<string, Preview>();
    for (const { writable, activity } of peers) {
      if (
        !writable ||
        activity?.kind !== "move" ||
        !activity.positions ||
        !activity.origins
      )
        continue;
      for (const [i, id] of activity.nodeIds.entries()) {
        const position = activity.positions[i],
          origin = activity.origins[i];
        if (position && origin && !next.has(id))
          next.set(id, { position, origin });
      }
    }
    if (!next.size && !this.remote.size) return;
    this.remote = next;
    this.paintPreviews?.(next);
  }

  edit(before: SceneGraph, next: SceneGraph) {
    if (applyLocalScene(this.store, before, next)) this.changed = true;
  }

  // TLSyncClient coalesces record changes at its own frame rate. Pair the
  // first available push with the durable operation. A background tab or
  // a business-only operation must never wait on a rendering frame.
  async submit(socket: WebSocket, update: { updateId: string; epoch: string }) {
    if (this.changed && this.ready && !this.outbox.length && !document.hidden) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.awaitingFrame = undefined;
          resolve();
        };
        const timer = setTimeout(done, 52);
        this.awaitingFrame = done;
      });
    }
    if (
      socket !== this.socket ||
      socket.readyState !== WebSocket.OPEN ||
      update.epoch !== this.epoch
    )
      throw new Error("画布会话已切换");
    const first = this.outbox[0];
    // Leave large structural changes on the normal SDK patch path. Each
    // browser frame is bounded independently of the binary command budget.
    const proposal = first?.diff ? this.withCurrentPresence(first) : undefined;
    const scene =
      proposal && fitsFrame(JSON.stringify(proposal), 640 * 1024)
        ? proposal
        : undefined;
    socket.send(
      JSON.stringify({
        type: "tldraw_commit",
        op_id: update.updateId,
        body: update,
        scene,
      }),
    );
    if (scene) this.outbox.shift();
    this.drain();
  }
  private presence = atom<TLInstancePresence | null>("canvas presence", null);
  private unsubscribe?: () => void;
  private onPeers?: (cursors: ReadonlyMap<string, ScenePeer>) => void;

  onReceiveMessage = (callback: (message: object) => void) => {
    this.messages.add(callback);
    return () => this.messages.delete(callback);
  };
  onStatusChange = (callback: (event: TLSocketStatusChangeEvent) => void) => {
    this.statuses.add(callback);
    return () => this.statuses.delete(callback);
  };
  attach(
    socket: WebSocket,
    actor: string,
    client: string,
    epoch: string,
    onPeers: (cursors: ReadonlyMap<string, ScenePeer>) => void,
    readPlacements?: () => ReadonlyMap<string, Position> | undefined,
    onConnected?: () => void,
  ) {
    if (this.socket === socket && epoch === this.epoch) return;
    if (this.epoch && this.epoch !== epoch) {
      this.stop();
      this.store = makeSceneStore();
    }
    this.epoch = epoch;
    this.onPeers = onPeers;
    this.readPlacements = readPlacements;
    this.onConnected = onConnected;
    this.socket = socket;
    this.presence.set(
      InstancePresenceRecordType.create({
        id: InstancePresenceRecordType.createId(client),
        userId: createUserId(actor),
        userName: actor.slice(0, 8),
        currentPageId: pageId,
      }),
    );
    if (!this.client) {
      const store = this.store;
      const peers = store.query.ids("instance_presence");
      this.unsubscribe = store.listen(
        () => {
          const peersByClient = new Map<string, ScenePeer>();
          for (const id of peers.get()) {
            const record = store.get(id);
            if (
              record?.typeName !== "instance_presence" ||
              typeof record.meta.client !== "string"
            )
              continue;
            peersByClient.set(record.meta.client, {
              actor: record.userId.slice("user:".length),
              cursor: record.cursor,
              activity: sceneActivity(record.meta.activity, true),
              stamp: record.lastActivityTimestamp ?? 0,
            });
          }
          this.hasPeers = peersByClient.size > 0;
          this.onPeers?.(peersByClient);
        },
        { source: "remote", scope: "presence" },
      );
      this.client = new TLSyncClient<TLRecord, TLStore>({
        store,
        socket: this,
        presence: this.presence,
        presenceMode: atom<"full">("sync cadence", "full"),
        // Keep document rebases at the collaborative rate. Standalone
        // presence is suppressed below instead of throttling ACKs to 1 Hz.
        onLoad: () => {
          this.ready = true;
        },
        onAfterConnect: (_, { isReadonly }) => {
          this.ready = true;
          clearTimeout(this.handshake);
          this.handshake = undefined;
          if (!isReadonly) this.restatePlacements(store);
          this.onConnected?.();
        },
        onCustomMessageReceived: (message: unknown) => {
          if (!message || typeof message !== "object" || !("type" in message))
            return;
          if (
            message.type === "scene_room" &&
            "id" in message &&
            typeof message.id === "string"
          )
            this.roomId = message.id;
          if (message.type === "scene_access") {
            // The gateway has already reassessed the seat. Only rejoin the
            // SDK session. The business receipt and WebSocket stay live.
            const current = this.socket;
            queueMicrotask(() => {
              if (
                !current ||
                current !== this.socket ||
                current.readyState !== WebSocket.OPEN ||
                store !== this.store
              )
                return;
              this.close();
              this.connect(current);
            });
          }
        },
        onSyncError: () => this.restart(),
      });
    }
    this.connect(socket);
  }
  private restatePlacements(store: TLStore) {
    // The last release can equal the *old* server position. The SDK
    // correctly squashes a net-zero diff, but on rejoin an intervening
    // accepted move may have changed the base. Restate only the live
    // unsubmitted destinations, without recreating removed shapes.
    const placements = this.readPlacements?.();
    if (!placements?.size) return;
    const changes: NodeShape[] = [];
    for (const [id, point] of placements) {
      const record = store.get(nodeShapeId(id));
      if (
        record?.type === "glowloom" &&
        (record.x !== point.x || record.y !== point.y)
      )
        changes.push({ ...record, x: point.x, y: point.y });
    }
    if (changes.length) {
      this.changed = true;
      store.put(changes);
    }
  }
  private connect(socket: WebSocket) {
    this.socket = socket;
    // Heartbeats and durable receipts can keep the transport alive even
    // when the room never answers. Rejoin with the pending journal intact.
    this.handshake = setTimeout(this.restart, 60_000);
    this.connectionStatus = "online";
    for (const notify of this.statuses) notify({ status: "online" });
  }
  get awaitingHandshake() {
    return this.handshake !== undefined;
  }
  get hydrated() {
    return this.ready;
  }
  updatePresence(cursor: Position | null, activity: SceneActivity | null) {
    const value = this.presence.get();
    if (!value || !this.hasPeers) return;
    const next: TLInstancePresence = {
      ...value,
      lastActivityTimestamp: Date.now(),
      cursor: cursor ? { ...cursor, type: "default", rotation: 0 } : null,
      selectedShapeIds: activity?.nodeIds.slice(0, 12).map(nodeShapeId) ?? [],
      meta: activity ? { activity } : {},
    };
    // Presence is lossy. Do not allocate a new SDK client clock for every
    // cursor sample behind a document push awaiting a durable decision.
    if (this.outbox.length) this.latestPresence = next;
    else this.presence.set(next);
  }
  settle(pending: boolean) {
    this.pending = pending;
    if (!pending) this.drain();
  }
  private withCurrentPresence(event: Message) {
    return event.presence
      ? {
          ...event,
          presence: ["put", this.latestPresence ?? this.presence.get()],
        }
      : event;
  }
  private drain() {
    if (this.drainTimer !== undefined) return;
    let budget = 4;
    while (this.outbox.length) {
      const first = this.outbox[0];
      if (first.diff && (this.pending || this.awaitingFrame)) {
        // The future absolute value remains speculative. Let the room settle
        // earlier clock(s) without a write grant, in FIFO order.
        if (this.outbox.length < 2 || !supersedes(first, this.outbox.at(-1)!))
          return;
      }
      if (budget-- === 0) {
        this.drainTimer = setTimeout(() => {
          this.drainTimer = undefined;
          this.drain();
        }, 16);
        return;
      }
      this.write(this.outbox.shift()!);
    }
    if (this.latestPresence) {
      this.presence.set(this.latestPresence);
      this.latestPresence = undefined;
    }
  }
  sendMessage = (message: Message) => {
    if (message.diff) this.changed = false;
    if (
      message.type === "push" &&
      (this.outbox.length ||
        (message.diff && (this.pending || this.awaitingFrame)))
    ) {
      if (this.outbox.length >= 256) {
        this.restart();
        return;
      }
      this.outbox.push(message);
      if (message.diff) this.awaitingFrame?.();
      this.drain();
    } else this.write(message);
  };
  private write(message: Message) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const packet = {
      type: "tldraw",
      scene_epoch: this.epoch,
      body:
        message.type === "connect"
          ? { ...message, roomId: this.roomId }
          : this.withCurrentPresence(message),
    };
    const data = JSON.stringify(packet);
    if (message.diff && !fitsFrame(data, 2 << 20)) {
      // A standalone frame has no write grant. Let the SDK discard this
      // speculative clock after the authoritative patch, without sending
      // megabytes of duplicate geometry or closing the business socket.
      packet.body = { ...packet.body, diff: {} };
      this.socket.send(JSON.stringify(packet));
    } else this.socket.send(data);
  }
  receive(data: unknown, epoch: string | undefined) {
    if (this.epoch !== epoch || !this.socket) return;
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      !("type" in data)
    )
      throw new Error("画布同步消息无效");
    for (const notify of this.messages) notify(data);
  }
  restart = () => {
    this.socket?.close();
  };
  close = () => {
    this.socket = undefined;
    clearTimeout(this.handshake);
    this.handshake = undefined;
    this.awaitingFrame?.();
    this.changed = false;
    this.hasPeers = false;
    this.showPreviews([]);
    this.outbox = [];
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    this.latestPresence = undefined;
    if (this.connectionStatus === "offline") return;
    this.connectionStatus = "offline";
    for (const notify of this.statuses) notify({ status: "offline" });
  };
  stop() {
    this.close();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.client?.close();
    this.client = undefined;
    this.onPeers = undefined;
    this.readPlacements = undefined;
    this.onConnected = undefined;
    this.ready = false;
    this.roomId = undefined;
    this.presence.set(null);
  }
}
