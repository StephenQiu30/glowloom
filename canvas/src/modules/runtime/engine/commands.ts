import * as Y from 'yjs';
import type {
  ServiceDocument,
  ServiceGraph,
} from '../../../../types/service-document.js';
import {canonicalJson, sameJson} from '../../../document/canonical.js';
import {
  applyCommandCanvasChanges,
  readCanvasDocument,
} from '../../../document/model.js';
import {
  serviceProjection,
  serviceSnapshot,
} from '../../../document/projection.js';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';
import {digest, MAX_UPDATE_BYTES} from './admission.js';

export interface CommandPrepareRequest {
  readonly epoch: string;
  readonly updateId: string;
  readonly document: ServiceDocument;
  readonly projection: ServiceDocument;
}

const fail = (code: string): RuntimeError => new RuntimeError(code, true);

// Go persists these identity-addressed collections ordered by UUID; the shared
// model retains insertion order. Order is not a business field (z_index is).
function comparableProjection(value: ServiceDocument): ServiceDocument {
  return {
    ...value,
    nodes: [...value.nodes].sort((a, b) =>
      String(a.id).localeCompare(String(b.id)),
    ),
    edges: [...value.edges].sort((a, b) =>
      String(a.id).localeCompare(String(b.id)),
    ),
  };
}

// Go supplies a domain-validated target at an exact durable prefix. This module
// applies native shared operations; it never constructs or patches opaque bytes.
export function prepareCommands(
  request: CommandPrepareRequest,
  state: Uint8Array,
): {update: string; payloadHash: string} {
  if (
    [
      'id',
      'project_id',
      'name',
      'schema_version',
      'operation_version',
      'revision',
      'kind',
      'scope',
      'permissions',
      'read_only_reason',
    ].some(
      key =>
        canonicalJson(request.projection[key] ?? null) !==
        canonicalJson(request.document[key] ?? null),
    )
  ) {
    throw fail('INVALID_COMMAND_PROJECTION');
  }
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const before = readCanvasDocument<ServiceGraph>(doc);
    if (
      canonicalJson(
        comparableProjection(serviceProjection(before, request.document)),
      ) !== canonicalJson(comparableProjection(request.document))
    ) {
      throw fail('PROJECTION_DRIFT');
    }
    const vector = Y.encodeStateVector(doc);
    const clients = Y.decodeStateVector(vector);
    const limit = 2n ** 53n - 1n;
    let identity =
      (BigInt(
        '0x' +
          digest(`canvas-command:${request.epoch}:${request.updateId}`).slice(
            0,
            14,
          ),
      ) %
        limit) +
      1n;
    for (let attempt = 0; clients.has(Number(identity)); attempt++) {
      if (attempt >= 64) throw fail('CLIENT_IDENTITY_BUDGET');
      identity = (identity % limit) + 1n;
    }
    doc.clientID = Number(identity);
    const target = serviceSnapshot(request.projection);
    // A sorted SQL read does not request changes to committed shared order.
    for (const collection of ['nodes', 'connections'] as const) {
      const beforeItems = before.graph[collection];
      const order = new Map<string, number>(
        beforeItems.map((item, index) => [item.id, index]),
      );
      if (collection === 'nodes') {
        // The locked projection already matched this Y.Doc. Round-tripping an
        // untouched row through Go can drop optional fields such as files: [],
        // making a small append rewrite every existing node's native map.
        const original = new Map(request.document.nodes.map(n => [n.id, n]));
        for (const [i, row] of request.projection.nodes.entries()) {
          const slot = order.get(String(row.id));
          if (slot !== undefined && sameJson(original.get(row.id), row))
            target.graph.nodes[i] = before.graph.nodes[slot]!;
        }
      }
      target.graph[collection].sort(
        (a, b) =>
          (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      );
    }
    applyCommandCanvasChanges(doc, before, target);
    const update = Y.encodeStateAsUpdate(doc, vector);
    if (update.byteLength > MAX_UPDATE_BYTES) throw fail('UPDATE_TOO_LARGE');
    return {
      update: Buffer.from(update).toString('base64'),
      payloadHash: digest(update),
    };
  } finally {
    doc.destroy();
  }
}
