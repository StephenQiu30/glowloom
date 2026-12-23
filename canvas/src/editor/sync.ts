import type {CanvasStore, CanvasPresence} from './editor.js';
import type {CanvasConnector} from './room.js';
import * as Y from 'yjs';
import {
  applyCanvasChanges,
  createCanvasDocument,
  readCanvasDocument,
  readMovedNodes,
} from '../document/model.js';
import type {CanvasSnapshot} from '../../types/model.js';
import {
  CanvasSession,
  validateGraph,
  type SharedGraph,
} from './infinite-canvas/session.js';
import type {
  CanvasGraph,
  CanvasNodeData,
  CanvasNodeMetadata,
} from './infinite-canvas/schema.js';
import {positionSchema} from './infinite-canvas/schema.js';
import {createAwarenessPresence} from './presence.js';
export {createAwarenessPresence};
export {createPresenceScheduler, reconnectDelay} from './scheduling.js';
export {
  type CanvasConnector,
  type CanvasConnectionRequest,
  type CanvasRoom,
} from './room.js';

// Standalone projects use the existing Canvas Yjs structure. The marker keeps
// these generic nodes out of the Go-authorized production document protocol.
const format = 'infinite-canvas/1';
type Row = Omit<CanvasNodeData, 'metadata'> & {
  parameters: {values: CanvasNodeMetadata};
};
type Graph = {
  schemaVersion: 2;
  format: typeof format;
  nodes: Row[];
  connections: CanvasGraph['connections'];
};
function encode(
  graph: CanvasGraph,
  before?: CanvasGraph,
  source?: Graph,
): Graph {
  return {
    schemaVersion: 2,
    format,
    connections: graph.connections,
    nodes: graph.nodes.map((row, i) => {
      // Keep the exact baseline object for the existing model's fast path.
      if (before?.nodes[i] === row && source?.nodes[i]) return source.nodes[i];
      const {metadata, ...node} = row;
      return {...node, parameters: {values: metadata ?? {}}};
    }),
  };
}
/** Initialize once on the authority. Peers hydrate the same binary document. */
export function createYjsDocument(
  initial: CanvasGraph = {nodes: [], connections: []},
) {
  return createCanvasDocument({
    title: '',
    graph: encode(validateGraph(initial)),
  });
}
type Projection = {source: CanvasSnapshot<Graph>; graph: CanvasGraph};
function read(
  doc: Y.Doc,
  previous?: Projection,
  tx?: Y.Transaction,
): Projection {
  if (previous && tx) {
    const slots: number[] = [];
    const source = readMovedNodes(doc, tx, previous.source, slots);
    if (source) {
      const nodes = previous.graph.nodes.slice();
      for (const index of slots) {
        nodes[index] = {
          ...nodes[index]!,
          position: positionSchema.parse(source.graph.nodes[index]!.position),
        };
      }
      return {source, graph: {nodes, connections: previous.graph.connections}};
    }
  }
  const source = readCanvasDocument<Graph>(doc);
  const {graph} = source;
  if (graph.schemaVersion !== 2 || graph.format !== format)
    throw new Error('Not an Infinite Canvas SDK document');
  // A concurrent deletion can race with grouping or connecting. Hide orphaned
  // references in the projection without emitting repair writes from observers.
  const types = new Map(graph.nodes.map(node => [node.id, node.type]));
  const nodes = graph.nodes.map(({parameters, ...node}) => {
    const metadata = {...parameters.values};
    if (metadata.groupId && types.get(metadata.groupId) !== 'group')
      delete metadata.groupId;
    return {...node, metadata};
  });
  const pairs = new Set<string>();
  const connections = graph.connections.filter(edge => {
    if (!types.has(edge.fromNodeId) || !types.has(edge.toNodeId)) return false;
    const pair = JSON.stringify([edge.fromNodeId, edge.toNodeId]);
    if (pairs.has(pair)) return false;
    pairs.add(pair);
    return true;
  });
  return {source, graph: validateGraph({nodes, connections})};
}

/** Works with an already synchronized Y.Doc. The caller owns the provider and doc. */
export function createYjsStore(
  doc: Y.Doc,
  options: {readOnly?: boolean; onError?: (error: unknown) => void} = {},
) {
  if (doc.isDestroyed) throw new Error('Canvas store is closed');
  const initial = read(doc);
  const origin = Symbol('canvas editor');
  const manager = new Y.UndoManager(doc.getMap('canvas'), {
    trackedOrigins: new Set([origin]),
    captureTimeout: 0,
  });
  let current = initial;
  let invalid = false;
  const bridge: SharedGraph = {
    read() {
      return current.graph;
    },
    get blocked() {
      return invalid;
    },
    subscribe(listener) {
      function update(
        _bytes: Uint8Array,
        _origin: unknown,
        _doc: Y.Doc,
        tx: Y.Transaction,
      ) {
        try {
          current = read(doc, invalid ? undefined : current, tx);
          invalid = false;
        } catch (error) {
          // The provider has already applied this update. Freeze the last
          // validated snapshot until a complete, valid state arrives.
          invalid = true;
          listener();
          if (options.onError) options.onError(error);
          else console.error('Invalid Canvas update', error);
          return;
        }
        listener();
      }
      doc.on('update', update);
      return () => {
        doc.off('update', update);
        doc.off('destroy', store.dispose);
        manager.destroy();
      };
    },
    commit(before, after) {
      applyCanvasChanges(
        doc,
        // Diff against the actual wire graph. Two concurrent identical
        // edges project as one, so deleting it must also remove its twin.
        current.source,
        {title: '', graph: encode(after, before, current.source.graph)},
        origin,
      );
    },
    undo() {
      manager.undo();
    },
    redo() {
      manager.redo();
    },
    get canUndo() {
      return manager.canUndo();
    },
    get canRedo() {
      return manager.canRedo();
    },
  };
  const store = new CanvasSession(options, bridge);
  doc.on('destroy', store.dispose);
  return store;
}

export interface SyncSession<T> {
  getSnapshot(): T;
  subscribe(notify: () => void): () => void;
  start(): void;
  stop(): void;
}
export type SyncOptions = {
  roomId: string;
  actorId: string;
  writable: boolean;
  connect: CanvasConnector;
  onError?: (error: unknown) => void;
};
export type SyncState =
  | {status: 'loading'}
  | {status: 'error'; error: unknown; retry: () => void}
  | {
      status: 'ready';
      hasUnsyncedChanges?: boolean;
      connectionStatus?: 'online' | 'reconnecting';
      store: CanvasStore;
      presence: CanvasPresence | undefined;
    };

/** A single room, including reconnection and presence, usable without React. */
export function createSyncSession(
  options: SyncOptions,
): SyncSession<SyncState> {
  const {roomId, actorId, writable, connect, onError} = options;
  const listeners = new Set<() => void>();
  let snapshot: SyncState = {status: 'loading'};
  let release: (() => void) | undefined;
  function emit(next: SyncState) {
    snapshot = next;
    for (const notify of listeners) notify();
  }
  function start() {
    if (release) return;
    const controller = new AbortController();
    const {signal} = controller;
    let close: (() => void) | undefined;
    let store: ReturnType<typeof createYjsStore> | undefined;
    let presence: ReturnType<typeof createAwarenessPresence> | undefined;
    let unsubscribe: (() => void) | undefined;
    function dispose() {
      if (signal.aborted) return;
      controller.abort();
      unsubscribe?.();
      presence?.dispose();
      store?.dispose();
      close?.();
    }
    release = dispose;
    function fail(error: unknown) {
      if (signal.aborted) return;
      dispose();
      emit({
        status: 'error',
        error,
        retry() {
          if (release !== dispose) return;
          release = undefined;
          start();
        },
      });
    }
    async function open() {
      try {
        const room = await connect({roomId, actorId, signal});
        if (signal.aborted) return room.dispose?.();
        close = () => room.dispose?.();
        const canWrite = writable && !room.readOnly;
        store = createYjsStore(room.doc, {
          readOnly: !canWrite,
          ...(onError && {onError}),
        });
        if (room.awareness)
          presence = createAwarenessPresence(
            room.awareness,
            {
              actorId,
              writable: canWrite,
            },
            room.providerBatchesPresence,
          );
        const ready = {status: 'ready', store, presence} as const;
        const {connection} = room;
        if (!connection) return emit(ready);
        const publish = () => {
          if (signal.aborted) return;
          const connectionStatus = connection.status();
          if (connectionStatus === 'closed')
            fail(new Error('Canvas room closed'));
          else {
            const pending = connection.pending?.();
            if (
              snapshot.status === 'ready' &&
              snapshot.connectionStatus === connectionStatus &&
              snapshot.hasUnsyncedChanges === pending
            )
              return;
            emit({
              ...ready,
              connectionStatus,
              ...(pending !== undefined && {hasUnsyncedChanges: pending}),
            });
          }
        };
        unsubscribe = connection.subscribe(publish);
        if (signal.aborted) unsubscribe();
        else publish();
      } catch (error) {
        fail(error);
      }
    }
    if (snapshot.status !== 'loading') emit({status: 'loading'});
    if (!signal.aborted) void open();
  }
  return {
    start,
    stop() {
      const dispose = release;
      release = undefined;
      dispose?.();
      if (snapshot.status !== 'loading') emit({status: 'loading'});
    },
    getSnapshot: () => snapshot,
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}
