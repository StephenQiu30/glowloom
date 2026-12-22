import type {SceneBox} from '../../../../types/scene.js';
import {sceneActivity, sceneIndex} from '../../../collaboration/scene.js';
import {isDeepStrictEqual} from 'node:util';
import {randomUUID} from 'node:crypto';
import {Injectable, type OnModuleDestroy} from '@nestjs/common';
import {RpcException} from '@nestjs/microservices';
import {status} from '@grpc/grpc-js';
import {Observable} from 'rxjs';
import {
  TLSocketRoom,
  type TLRecordAuthorizer,
  type WebSocketMinimal,
} from '@tldraw/sync-core';
import {
  createBindingId,
  createShapeId,
  createTLSchema,
  createUserId,
  defaultShapeSchemas,
  InstancePresenceRecordType,
  type TLBinding,
  type TLInstancePresence,
  type TLPageId,
  type TLRecord,
  type TLShape,
} from '@tldraw/tlschema';
import {T} from '@tldraw/validate';
import type {
  SceneJoin,
  SceneCommit,
  SceneRequest,
  SceneResponse,
} from '../../../generated/proto/glowloom/canvas/runtime.js';

declare module '@tldraw/tlschema' {
  interface TLGlobalShapePropsMap {
    glowloom: SceneBox;
  }
  interface TLGlobalBindingPropsMap {
    reference: Record<string, never>;
  }
}

const schema = createTLSchema({
  shapes: {
    group: defaultShapeSchemas.group,
    glowloom: {
      props: {w: T.positiveNumber, h: T.positiveNumber, kind: T.string},
    },
  },
  bindings: {reference: {props: {}}},
});
const page = 'page:page' as TLPageId;
const deny = () => null;

// Only inspect the fields that cross a trust boundary. SDK schema/version
// negotiation and the remaining message validation belong to TLSocketRoom.
type SceneFrame =
  | {type: 'connect'; lastServerClock: number; roomId?: string}
  | {type: 'ping'}
  | {
      type: 'push';
      clientClock: number;
      diff?: Record<string, unknown>;
      presence?: ['put', TLInstancePresence];
    };

function invalid(): never {
  throw new RpcException({
    code: status.INVALID_ARGUMENT,
    message: 'INVALID_SCENE_FRAME',
  });
}

// A room is a materialized view of one authorized epoch. The SDK provides
// clocks, patch batching, presence and speculative rebase. Only the Go commit
// stream may install document records; a raw SDK diff is never a permission
// to write a node, change a binding or resurrect a deleted record.
type SceneWrite = TLShape | TLBinding;
type Projection = Map<string, SceneWrite | null>;

class SceneRoom {
  // Storage clocks live for one in-memory room, even when the document
  // epoch has not changed. A different replica must send a full SDK state.
  readonly id = randomUUID();
  // The SDK authorizer runs synchronously inside its storage transaction.
  // Creates can be stamped by the authorizer. Returning the canonical record
  // makes the SDK rebase the create in one response, without briefly removing
  // a card under the pointer. Updates and deletes require an exact match.
  private approved: {session: string; writes: Projection} | undefined;
  private authorize<R extends SceneWrite>(): TLRecordAuthorizer<R, void> {
    return change => {
      const record = change.type === 'delete' ? change.prev : change.next;
      if (this.approved?.session !== change.session.sessionId) return null;
      const expected = this.approved.writes.get(record.id);
      if (expected === undefined) return null;
      if (change.type === 'create' && expected?.typeName === record.typeName)
        return expected as R;
      return isDeepStrictEqual(expected, change.next) ? record : null;
    };
  }
  readonly sdk = new TLSocketRoom<TLRecord>({
    schema,
    onSessionConnected: (room, {sessionId}) => {
      room.sendCustomMessage(sessionId, {type: 'scene_room', id: this.id});
    },
    authorizeRecord: {
      shape: this.authorize<TLShape>(),
      binding: this.authorize<TLBinding>(),
      document: deny,
      page: deny,
      asset: deny,
    },
  });
  listeners = 0;
  private sequence = -1n;

  commit(
    change: SceneCommit,
    author?: {session: string; deliver: (frame: Buffer) => void},
  ) {
    if (!/^\d{1,19}$/.test(change.sequence)) invalid();
    const next = BigInt(change.sequence);
    const frame = change.author_push;
    if (next <= this.sequence) {
      // Another subscriber materialized this revision first. Settle the
      // original client clock without reapplying any stale values.
      if (frame?.length) author?.deliver(frame);
      return;
    }
    if (!change.reset && next !== this.sequence + 1n) invalid();
    const writes: Projection = new Map();
    this.sdk.storage.transaction(tx => {
      if (change.reset) {
        for (const id of Array.from(tx.keys())) {
          if (id.startsWith('shape:') || id.startsWith('binding:'))
            writes.set(id, null);
        }
      }
      for (const id of change.removed_edges)
        writes.set(createBindingId(id), null);
      for (const id of change.removed_nodes)
        writes.set(createShapeId(id), null);
      for (const node of change.nodes) {
        if (
          !node.id ||
          !node.kind ||
          !Number.isFinite(node.x) ||
          !Number.isFinite(node.y) ||
          !Number.isFinite(node.width) ||
          !Number.isFinite(node.height) ||
          !(node.width > 0) ||
          !(node.height > 0)
        )
          invalid();
        const key = createShapeId(node.id);
        const old = change.reset ? undefined : tx.get(key);
        const before =
          old?.typeName === 'shape' && old.type === 'glowloom'
            ? old
            : undefined;
        const index = sceneIndex(node.z, node.id);
        if (
          before &&
          before.x === node.x &&
          before.y === node.y &&
          before.props.w === node.width &&
          before.props.h === node.height &&
          before.props.kind === node.kind &&
          before.index === index
        )
          continue;
        const shape: TLShape<'glowloom'> = {
          id: key,
          typeName: 'shape',
          type: 'glowloom',
          parentId: page,
          x: node.x,
          y: node.y,
          rotation: 0,
          opacity: 1,
          isLocked: false,
          index,
          props: {w: node.width, h: node.height, kind: node.kind},
          meta: {},
        };
        writes.set(key, shape);
      }
      for (const move of change.positions) {
        const key = createShapeId(move.id);
        const shape = writes.has(key) ? writes.get(key) : tx.get(key);
        if (
          shape?.typeName !== 'shape' ||
          !Number.isFinite(move.x) ||
          !Number.isFinite(move.y)
        )
          invalid();
        if (shape.x !== move.x || shape.y !== move.y)
          writes.set(key, {...shape, x: move.x, y: move.y});
      }
      for (const edge of change.edges) {
        const id = createBindingId(edge.id);
        const fromId = createShapeId(edge.source),
          toId = createShapeId(edge.target);
        const exists = (key: string) =>
          writes.has(key) ? !!writes.get(key) : !change.reset && !!tx.get(key);
        if (!exists(fromId) || !exists(toId)) invalid();
        const old = change.reset ? undefined : tx.get(id);
        if (
          old?.typeName === 'binding' &&
          old.fromId === fromId &&
          old.toId === toId
        )
          continue;
        writes.set(id, {
          typeName: 'binding',
          type: 'reference',
          id,
          fromId,
          toId,
          props: {},
          meta: {},
        });
      }
    });
    if (frame?.length && author) {
      this.approved = {session: author.session, writes};
      try {
        author.deliver(frame);
      } finally {
        this.approved = undefined;
      }
    }
    // Remote revisions, server normalizations, z-order and non-visual
    // business updates may have no equivalent originating SDK operation.
    if (writes.size)
      this.sdk.storage.transaction(tx => {
        for (const [key, record] of writes) {
          const current = tx.get(key);
          if (!record) {
            if (current) tx.delete(key);
          } else if (!current || !isDeepStrictEqual(current, record))
            tx.set(key, record);
        }
      });
    this.sequence = next;
  }
}

type Peer = {
  frame(data: Buffer): void;
  commit(change: SceneCommit): void;
  access(writable: boolean): void;
  close(): void;
};

@Injectable()
export class SceneRooms implements OnModuleDestroy {
  private readonly rooms = new Map<string, SceneRoom>();

  sync(requests: Observable<SceneRequest>): Observable<SceneResponse> {
    return new Observable(subscriber => {
      let peer: Peer | undefined;
      const input = requests.subscribe({
        next: request => {
          try {
            if (request.join && !peer) {
              peer = this.open(request.join, {
                readyState: 1,
                send: data => subscriber.next({server_json: Buffer.from(data)}),
                close: () => subscriber.complete(),
              });
            } else if (peer && request.access)
              peer.access(request.access.writable === true);
            else if (peer && request.commit) peer.commit(request.commit);
            else if (peer && request.client_json)
              peer.frame(request.client_json);
            else invalid();
          } catch (error) {
            subscriber.error(
              error instanceof RpcException
                ? error
                : new RpcException({
                    code: status.INVALID_ARGUMENT,
                    message: 'INVALID_SCENE_FRAME',
                  }),
            );
          }
        },
        error: () => subscriber.complete(),
        complete: () => subscriber.complete(),
      });
      return () => {
        input.unsubscribe();
        peer?.close();
      };
    });
  }

  private open(join: SceneJoin, socket: WebSocketMinimal): Peer {
    const {
      canvas_id: canvas,
      epoch,
      session_id: session,
      actor_id: actor,
      client_id: client,
      snapshot,
    } = join;
    if (!canvas || !epoch || !session || !actor || !client || !snapshot?.reset)
      invalid();
    const key = canvas + '/' + epoch;
    const room = this.rooms.get(key) ?? new SceneRoom();
    let writable = join.writable === true;
    let connected = false;
    let refreshAccess = false;
    const register = () => {
      room.sdk.handleSocketConnect({
        sessionId: session,
        socket,
        isReadonly: !writable,
        objectAccess: 'read',
      });
    };
    try {
      room.commit(snapshot);
    } catch (error) {
      if (!room.listeners) room.sdk.close();
      throw error;
    }
    this.rooms.set(key, room);
    room.listeners++;

    const deliver = (bytes: Buffer) => {
      if (bytes.length > 2 * 1024 * 1024) invalid();
      const message = JSON.parse(bytes.toString('utf8')) as SceneFrame;
      if (!connected && message.type !== 'connect') invalid();
      if (message.type === 'connect') {
        // The authorized document can take longer to download than the
        // SDK's 10s connect window. Track room commits during that time,
        // then start the native session only once the client is ready.
        // An editor seat may be assigned on the original authenticated
        // stream. Renew just the SDK handshake and keep its presence ID.
        if (connected && !refreshAccess) invalid();
        register();
        refreshAccess = false;
        connected = true;
        if (
          message.roomId !== room.id ||
          !Number.isSafeInteger(message.lastServerClock)
        )
          message.lastServerClock = -1;
        delete message.roomId;
      } else if (message.type === 'push') {
        if (
          !Number.isSafeInteger(message.clientClock) ||
          message.clientClock < 0
        )
          invalid();
        if (message.diff) {
          if (Array.isArray(message.diff) || typeof message.diff !== 'object')
            invalid();
          for (const [id, op] of Object.entries(message.diff)) {
            const kind = id.startsWith('shape:')
              ? 'shape'
              : id.startsWith('binding:')
                ? 'binding'
                : undefined;
            if (!kind || id.length > 160 || !Array.isArray(op)) invalid();
            if (op[0] === 'put') {
              const record = op[1] as SceneWrite | undefined;
              if (
                record?.typeName !== kind ||
                record.id !== id ||
                record.type !== (kind === 'shape' ? 'glowloom' : 'reference')
              )
                invalid();
            } else if (op[0] === 'patch') {
              const patch = op[1] as object | undefined;
              if (
                !patch ||
                typeof patch !== 'object' ||
                Array.isArray(patch) ||
                Object.keys(patch).some(
                  key =>
                    !['x', 'y', 'index', 'props', 'fromId', 'toId'].includes(
                      key,
                    ),
                )
              )
                invalid();
            } else if (op[0] !== 'remove') invalid();
          }
        }
        if (message.presence) {
          if (bytes.length > 32768 && !message.diff) invalid();
          if (message.presence[0] !== 'put') invalid();
          const state = message.presence[1];
          if (
            state?.typeName !== 'instance_presence' ||
            !Array.isArray(state.selectedShapeIds) ||
            state.selectedShapeIds
              .slice(0, 32)
              .some(
                id =>
                  typeof id !== 'string' ||
                  !id.startsWith('shape:') ||
                  id.length > 160,
              )
          )
            invalid();
          const cursor = state.cursor;
          if (
            cursor &&
            (!Number.isFinite(cursor.x) ||
              !Number.isFinite(cursor.y) ||
              Math.abs(cursor.x) > 1e7 ||
              Math.abs(cursor.y) > 1e7)
          )
            invalid();
          const activity = sceneActivity(state.meta?.activity, writable);
          const presence = InstancePresenceRecordType.create({
            id: InstancePresenceRecordType.createId(client),
            currentPageId: page,
            userId: createUserId(actor),
            userName: actor.slice(0, 8),
            selectedShapeIds: state.selectedShapeIds.slice(0, 32),
            lastActivityTimestamp: Date.now(),
            cursor: cursor
              ? {type: 'default', rotation: 0, x: cursor.x, y: cursor.y}
              : null,
            meta: activity ? {client, activity} : {client},
          });
          message.presence = ['put', presence];
        }
      } else if (message.type !== 'ping') invalid();
      room.sdk.handleSocketMessage(session, JSON.stringify(message), socket);
    };
    return {
      commit: change => room.commit(change, {session, deliver}),
      frame: deliver,
      access: next => {
        if (writable === next) return;
        writable = next;
        if (connected && !refreshAccess)
          room.sdk.sendCustomMessage(session, {type: 'scene_access', writable});
        refreshAccess = true;
      },
      close: () => {
        if (connected) room.sdk.closeSession(session);
        if (!--room.listeners) {
          this.rooms.delete(key);
          room.sdk.close();
        }
      },
    };
  }

  onModuleDestroy() {
    for (const room of this.rooms.values()) room.sdk.close();
    this.rooms.clear();
  }
}
