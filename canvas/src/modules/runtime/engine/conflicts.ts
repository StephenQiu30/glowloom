import * as Y from 'yjs';
import type {
  CanvasGraphShape,
  CanvasSnapshot,
} from '../../../../types/model.js';
import {canonicalJson} from '../../../document/canonical.js';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';

type PositionId = {client: number; clock: number};
type GroupTarget = (key: string) => string | undefined;
type JsonRecord = Record<string, unknown>;

export interface ConflictObservation {
  readonly reads: Set<string>;
  readonly writes: Set<string>;
}

const nodeGroup = (id: string, field: string): string => `node/${id}/${field}`;
const edgeGroup = (id: string): string => `edge/${id}`;
const dataGroup = (id: string, key: string): string | undefined => {
  if (key === 'title' || key === 'native' || key === 'zIndex') {
    return nodeGroup(id, key === 'zIndex' ? 'geometry' : key);
  }
  if (key.startsWith('reference:')) return nodeGroup(id, key);
  return undefined;
};
const identity = (value: PositionId): string =>
  `${value.client}:${value.clock}`;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPositionId(value: unknown): value is PositionId {
  return (
    value !== null &&
    typeof value === 'object' &&
    'client' in value &&
    'clock' in value &&
    typeof value.client === 'number' &&
    typeof value.clock === 'number'
  );
}

/** Collect actual map targets, including assignments that lose in the merged Yjs graph. */
export function observeConflictGroups(
  doc: Y.Doc,
  oldState: Uint8Array,
  incoming: Uint8Array,
  stale: boolean,
  decoded?: {
    baselineStructs?: ReturnType<typeof Y.decodeUpdate>['structs'];
    incomingDeleteClients?: ReturnType<typeof Y.decodeUpdate>['ds']['clients'];
  },
): ConflictObservation {
  const root = doc.getMap('canvas');
  const nodes = root.get('nodes') as Y.Map<Y.Map<unknown>>;
  const connections = root.get('connections') as Y.Map<Y.Map<unknown>>;
  type SharedType = Parameters<typeof Y.createRelativePositionFromTypeIndex>[0];
  const target = new Map<object, GroupTarget>();
  const targetById = new Map<string, GroupTarget>();
  const writes = new Set<string>();
  const reads = new Set<string>();

  const register = (
    map: SharedType | undefined,
    resolve: GroupTarget,
  ): void => {
    if (!map) return;
    target.set(map, resolve);
    const position = Y.createRelativePositionFromTypeIndex(map, 0).type;
    if (position) targetById.set(identity(position), resolve);
  };

  register(root, key => (key === 'title' ? 'canvas/title' : undefined));
  register(nodes, id => nodeGroup(id, 'life'));
  register(connections, edgeGroup);
  for (const [id, node] of nodes) {
    register(node, key =>
      key === 'placement' || key === 'size'
        ? nodeGroup(id, 'geometry')
        : key === 'parameters'
          ? nodeGroup(id, 'parameters')
          : undefined,
    );
    const data = node.get('data');
    if (data instanceof Y.AbstractType) {
      register(data, key => dataGroup(id, key));
    }
    const parameters = node.get('parameters');
    if (parameters instanceof Y.Map) {
      register(parameters, key =>
        key === 'config' ? nodeGroup(id, 'parameters') : undefined,
      );
      const paramValues = parameters.get('values');
      if (paramValues instanceof Y.AbstractType) {
        register(paramValues, key => nodeGroup(id, `parameter:${key}`));
      }
    }
  }
  for (const [id, edge] of connections) {
    register(edge, key => (key === 'data' ? edgeGroup(id) : undefined));
  }

  // A cumulative diff may repeat tombstones. Old map entries still carry their
  // structural address even when their content has already been collected.
  if (stale) {
    const deleted =
      decoded?.incomingDeleteClients ?? Y.decodeUpdate(incoming).ds.clients;
    if (deleted.size) {
      const structs =
        decoded?.baselineStructs ?? Y.decodeUpdate(oldState).structs;
      const mapItems = new Map<string, Y.Item>();
      for (const item of structs) {
        if (item instanceof Y.Item && item.length === 1) {
          mapItems.set(identity(item.id), item);
        }
      }

      const cache = new Map<Y.Item, string | undefined>();
      const findGroup = (start: Y.Item): string | undefined => {
        const seen: Y.Item[] = [];
        const active = new Set<Y.Item>();
        let item: Y.Item | undefined = start;
        let group: string | undefined;
        while (item) {
          if (cache.has(item)) {
            group = cache.get(item);
            break;
          }
          if (active.has(item)) break;
          active.add(item);
          seen.push(item);
          if (typeof item.parentSub === 'string') {
            const parent: unknown = item.parent;
            if (parent === 'canvas') group = target.get(root)?.(item.parentSub);
            else if (isPositionId(parent)) {
              group = targetById.get(identity(parent))?.(item.parentSub);
            }
            break;
          }
          const origin: PositionId | null = item.origin ?? item.rightOrigin;
          item = origin ? mapItems.get(identity(origin)) : undefined;
        }
        for (const visited of seen) cache.set(visited, group);
        return group;
      };

      // Process the sorted ranges by client without scanning every clock.
      const indices = new Map<number, number>();
      for (const item of structs) {
        const ranges = deleted.get(item.id.client);
        if (!ranges) continue;
        let index = indices.get(item.id.client) ?? 0;
        let range = ranges[index];
        while (range && range.clock + range.len <= item.id.clock) {
          range = ranges[++index];
        }
        indices.set(item.id.client, index);
        if (!range || item.id.clock + item.length <= range.clock) continue;
        if (item instanceof Y.GC)
          throw new RuntimeError('TARGET_DELETED', true);
        if (!(item instanceof Y.Item) || item.id.clock < range.clock) continue;
        const group = findGroup(item);
        if (group) reads.add(group);
      }
    }
  }

  doc.once('afterTransaction', (transaction: Y.Transaction) => {
    for (const [type, keys] of transaction.changed) {
      const resolve = target.get(type);
      if (!resolve) continue;
      for (const key of keys) {
        const group = typeof key === 'string' && resolve(key);
        if (group) writes.add(group);
      }
    }
  });

  return {reads, writes};
}

function mediaBinding(native: unknown): unknown[] {
  if (!isRecord(native)) return [null, null, null, null, null, null, null];
  const config = isRecord(native.config) ? native.config : undefined;
  const editor = isRecord(config?.editor) ? config.editor : undefined;
  const metadata = isRecord(editor?.metadata) ? editor.metadata : undefined;
  return [
    native.media_ref ?? null,
    native.ref_id ?? null,
    native.ref_type ?? null,
    editor?.fileReferences ?? null,
    metadata?.naturalWidth ?? null,
    metadata?.naturalHeight ?? null,
    metadata?.freeResize ?? null,
  ];
}

const nodesById = (
  snapshot: CanvasSnapshot<CanvasGraphShape>,
): Map<string, JsonRecord> =>
  new Map(
    snapshot.graph.nodes.map(node => [node.id, node as unknown as JsonRecord]),
  );

const edgesById = (
  snapshot: CanvasSnapshot<CanvasGraphShape>,
): Map<string, JsonRecord> =>
  new Map(
    snapshot.graph.connections.map(edge => [
      edge.id,
      edge as unknown as JsonRecord,
    ]),
  );

export function conflictGroups(
  {reads, writes}: ConflictObservation,
  previous: CanvasSnapshot<CanvasGraphShape>,
  next: CanvasSnapshot<CanvasGraphShape>,
): {writes: string[]; reads: string[]} {
  const before = nodesById(previous);
  const after = nodesById(next);
  for (const key of new Set([...reads, ...writes])) {
    const [kind, id, field] = key.split('/');
    if (kind !== 'node' || id === undefined || field === undefined) continue;
    // Cascading Yjs tombstones of an explicitly deleted live node carry old
    // field addresses. Its removal depends on the lifetime, not those values.
    const life = nodeGroup(id, 'life');
    if (
      field !== 'life' &&
      writes.has(life) &&
      before.has(id) &&
      !after.has(id)
    ) {
      reads.delete(key);
      writes.delete(key);
      continue;
    }
    reads.add(life);
    if (
      field === 'native' &&
      canonicalJson(mediaBinding(before.get(id)?.native)) !==
        canonicalJson(mediaBinding(after.get(id)?.native))
    ) {
      reads.add(nodeGroup(id, 'geometry'));
      writes.add(nodeGroup(id, 'media'));
    }
    if (field.startsWith('parameter:')) reads.add(nodeGroup(id, 'parameters'));
    if (field === 'geometry') {
      reads.add(nodeGroup(id, 'media'));
      for (const index of [before, after]) {
        const visited = new Set([id]);
        let parent = index.get(id)?.parentId;
        while (typeof parent === 'string' && !visited.has(parent)) {
          visited.add(parent);
          reads.add(nodeGroup(parent, 'life'));
          reads.add(nodeGroup(parent, 'geometry'));
          parent = index.get(parent)?.parentId;
        }
      }
    }
  }
  const oldEdges = edgesById(previous);
  const newEdges = edgesById(next);
  for (const key of writes) {
    if (!key.startsWith('edge/')) continue;
    const id = key.slice('edge/'.length);
    for (const edge of [oldEdges.get(id), newEdges.get(id)]) {
      if (!edge) continue;
      if (typeof edge.fromNodeId === 'string') {
        reads.add(nodeGroup(edge.fromNodeId, 'life'));
      }
      if (typeof edge.toNodeId === 'string') {
        reads.add(nodeGroup(edge.toNodeId, 'life'));
      }
    }
  }

  return {writes: [...writes].sort(), reads: [...reads].sort()};
}
