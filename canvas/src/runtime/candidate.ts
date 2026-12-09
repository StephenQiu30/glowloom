import * as Y from 'yjs';
import {prepareCommands} from './commands.js';
import {conflictGroups, observeConflictGroups} from './conflicts.js';
import {AdmissionGate, digest, MAX_UPDATE_BYTES} from './admission.js';
import {canonicalJson, canonicalGraphJson} from '../document/canonical.js';
import {prepareTitle} from './metadata.js';
import {
  createCanvasDocument,
  readCanvasDocument,
  inspectCanvasDocument,
  validateCanvasTransition,
} from '../document/model.js';
import {validateCanvasRoots} from '../document/canvas-roots.js';
import {serviceSnapshot, serviceProjection} from '../document/projection.js';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const decimal = /^(0|[1-9][0-9]{0,18})$/;
const failure = (code: string) =>
  Object.assign(new Error(code), {code, definitive: true});
// The transport carries the binary as base64 together with its public projection.
// Reserve 1 MiB for bindings, the accepted delta and control envelopes.
function requireSnapshotCapacity(state: Uint8Array, projection: any) {
  if (
    state.byteLength > 8 * 1024 * 1024 ||
    Math.ceil(state.byteLength / 3) * 4 +
      Buffer.byteLength(JSON.stringify(projection)) >
      15 * 1024 * 1024
  )
    throw failure('STATE_TOO_LARGE');
}
export function decodeBinary(value: unknown, limit: number) {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(limit / 3) * 4 ||
    /[^A-Za-z0-9+/=]/.test(value)
  )
    throw failure('INVALID_UPDATE');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== value)
    throw failure('INVALID_UPDATE');
  return bytes;
}
interface DocumentEntry extends Record<string, unknown> {
  id: string;
}

interface RuntimeDocument extends DocumentEntry {
  nodes: DocumentEntry[];
  edges: DocumentEntry[];
}

interface RuntimeRequest extends Record<string, unknown> {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  document: RuntimeDocument;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDocumentEntry(value: unknown): value is DocumentEntry {
  return isRecord(value) && typeof value.id === 'string';
}

function isDocumentList(value: unknown): value is DocumentEntry[] {
  return Array.isArray(value) && value.every(isDocumentEntry);
}

function isRuntimeDocument(value: unknown): value is RuntimeDocument {
  return (
    isDocumentEntry(value) &&
    typeof value.name === 'string' &&
    typeof value.project_id === 'string' &&
    value.schema_version === 1 &&
    value.operation_version === 1 &&
    isDocumentList(value.nodes) &&
    isDocumentList(value.edges)
  );
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && decimal.test(value);
}

function validateBinding(request: unknown): asserts request is RuntimeRequest {
  if (
    !isRecord(request) ||
    !isUuid(request.documentId) ||
    !isUuid(request.epoch) ||
    !isDecimal(request.writerTerm) ||
    !isDecimal(request.commitSeq) ||
    !isDocumentEntry(request.document) ||
    request.document.id !== request.documentId
  )
    throw failure('INVALID_BINDING');
  if (!isRuntimeDocument(request.document))
    throw failure('UNSUPPORTED_SERVICE_DOCUMENT');
}
// Garbage-collected subtrees identify deleted container lifetimes in the public
// update encoding. Deleted characters within a live XmlText remain Items and
// continue to support concurrent insertion/deletion; never inspect doc.store.
function rejectDeletedTargets(state: Uint8Array, update: Uint8Array) {
  const baseline = Y.decodeUpdate(state);
  let incoming;
  try {
    incoming = Y.decodeUpdate(update);
  } catch {
    throw failure('INVALID_UPDATE');
  }
  const rangeCount = [...incoming.ds.clients.values()].reduce(
    (sum, ranges) => sum + ranges.length,
    0,
  );
  if (incoming.structs.length + rangeCount > 20000)
    throw failure('UPDATE_TOO_COMPLEX');
  const garbage = new Map(),
    removedParents = new Set();
  for (const item of baseline.structs) {
    if (item instanceof Y.GC) {
      const ranges = garbage.get(item.id.client) ?? [];
      ranges.push([item.id.clock, item.id.clock + item.length]);
      garbage.set(item.id.client, ranges);
    } else if (
      item instanceof Y.Item &&
      item.content instanceof Y.ContentDeleted
    )
      removedParents.add(`${item.id.client}:${item.id.clock}`);
  }
  const overlaps = (client: any, start: number, end: number) => {
    const ranges = garbage.get(client) ?? [];
    let low = 0,
      high = ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ranges[middle][1] <= start) low = middle + 1;
      else high = middle;
    }
    return low < ranges.length && ranges[low][0] < end;
  };
  const deleted = (id: any) =>
    id && typeof id === 'object' && overlaps(id.client, id.clock, id.clock + 1);
  const known = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(state));
  for (const item of incoming.structs) {
    const it = item as any;
    if (
      it.id.clock + it.length > (known.get(it.id.client) ?? 0) &&
      (deleted(it.parent) ||
        (it.parent &&
          typeof it.parent === 'object' &&
          removedParents.has(`${it.parent.client}:${it.parent.clock}`)) ||
        deleted(it.origin) ||
        deleted(it.rightOrigin))
    )
      throw failure('TARGET_DELETED');
  }
  // Delete sets in state-vector deltas are cumulative. Already committed
  // tombstones are idempotent, not evidence of a new stale edit. Missing clocks
  // are separately rejected by AdmissionGate.requireIntegrated.
}

/** No database, mutable room, or pre-acceptance broadcast is owned by this process. */
export async function computeCandidate(
  action: string,
  request: unknown,
  binaryUpdate?: Uint8Array,
): Promise<any> {
  validateBinding(request);
  const {documentId, epoch, writerTerm, commitSeq} = request;
  const bound = {documentId, epoch, writerTerm, commitSeq};
  if (action === 'initialize') {
    const doc = createCanvasDocument(serviceSnapshot(request.document));
    try {
      const snapshot = readCanvasDocument(doc),
        state = Y.encodeStateAsUpdate(doc);
      if (state.byteLength > 8 * 1024 * 1024) throw failure('STATE_TOO_LARGE');
      const projection = serviceProjection(snapshot, request.document);
      requireSnapshotCapacity(state, projection);
      if (canonicalJson(projection) !== canonicalJson(request.document))
        throw failure('MIGRATION_NOT_LOSSLESS');
      return {
        ...bound,
        state: Buffer.from(state).toString('base64'),
        stateHash: digest(state),
        graphHash: digest(canonicalJson(snapshot)),
        projection,
      };
    } finally {
      doc.destroy();
    }
  }
  if (action === 'commands') {
    if (!isUuid(request.updateId) || !isRuntimeDocument(request.projection))
      throw failure('INVALID_COMMAND_PROJECTION');
    const prepared = prepareCommands(
      request,
      decodeBinary(request.state, 8 * 1024 * 1024),
    );
    return {
      ...(await computeCandidate('prepare', {...request, ...prepared})),
      commandUpdate: prepared.update,
    };
  }
  if (action === 'rename') {
    if (
      !isUuid(request.updateId) ||
      typeof request.name !== 'string' ||
      request.name.trim() !== request.name ||
      !request.name.length ||
      [...request.name].length > 50
    )
      throw failure('INVALID_RENAME');
    const state = decodeBinary(request.state, 8 * 1024 * 1024);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      const before = readCanvasDocument(doc);
      if (
        canonicalJson(serviceProjection(before, request.document)) !==
        canonicalJson(request.document)
      )
        throw failure('PROJECTION_DRIFT');
      const prepared = prepareTitle({
        title: request.name,
        commandId: request.updateId,
        state: {
          epoch: request.epoch,
          modelVersion: 1,
          lifecycle: 'ACTIVE',
          commitSeq: request.commitSeq,
          checkpointSeq: request.commitSeq,
          checkpoint: request.state,
          checkpointHash: digest(state),
          graphHash: digest(canonicalGraphJson(before.graph)),
          tail: [],
        },
      });
      return await computeCandidate('prepare', {
        ...request,
        update: prepared.update,
        payloadHash: prepared.payloadHash,
      });
    } finally {
      doc.destroy();
    }
  }
  if (action !== 'prepare') throw failure('UNKNOWN_ACTION');
  const state = decodeBinary(request.state, 8 * 1024 * 1024);
  const update = binaryUpdate?.byteLength
    ? binaryUpdate
    : decodeBinary(request.update, MAX_UPDATE_BYTES);
  if (update.byteLength > MAX_UPDATE_BYTES) throw failure('INVALID_UPDATE');
  if (!isUuid(request.updateId) || digest(update) !== request.payloadHash)
    throw failure('IDENTITY_MISMATCH');
  const restorationNodes = request.restorationNodes ?? [];
  if (!isDocumentList(restorationNodes)) throw failure('INVALID_RESTORATION');
  rejectDeletedTargets(state, update);
  const baseSeq = request.guardBaseSeq;
  if (baseSeq !== undefined && !isDecimal(baseSeq))
    throw failure('INVALID_WRITE_BASE');
  let conflictTargets: ReturnType<typeof observeConflictGroups>;
  let previous: ReturnType<typeof readCanvasDocument>;
  let result,
    projectionBase = request.document;
  const gate = new AdmissionGate({
    allowedRoots: ['canvas'],
    validateRoots: validateCanvasRoots,
    inspectDocument: doc => {
      previous = readCanvasDocument(doc);
      conflictTargets = observeConflictGroups(
        doc,
        state,
        update,
        typeof baseSeq === 'string' && BigInt(baseSeq) < BigInt(commitSeq),
      );
      return inspectCanvasDocument(doc);
    },
    validateTransition: (before, doc) => {
      const transition = validateCanvasTransition(before, doc);
      if (transition)
        projectionBase = {
          ...request.document,
          nodes: [
            ...request.document.nodes,
            ...restorationNodes.filter(
              node =>
                transition.nodes.includes(node.id) &&
                !request.document.nodes.some(live => live.id === node.id),
            ),
          ],
        };
      normalizeReferenceLabels(doc, projectionBase, transition);
      normalizeNodeReferenceLabels(doc, projectionBase, transition);
      return transition;
    },
    project: readCanvasDocument,
    authorize: async () => true,
    validate: async snapshot => {
      serviceProjection(snapshot, projectionBase);
    },
    store: {
      receipt: async () => null,
      load: async () => ({
        epoch: request.epoch,
        commitSeq: request.commitSeq,
        update: state,
      }),
      commit: async (_scope, candidate) => {
        requireSnapshotCapacity(
          candidate.state,
          serviceProjection(candidate.graph, projectionBase),
        );
        const appliedUpdate = Y.diffUpdate(
          candidate.state,
          Y.encodeStateVectorFromUpdate(state),
        );
        if (appliedUpdate.byteLength > MAX_UPDATE_BYTES)
          throw failure('UPDATE_TOO_LARGE');
        result = {
          ...bound,
          updateId: request.updateId,
          payloadHash: request.payloadHash,
          state: Buffer.from(candidate.state).toString('base64'),
          stateHash: digest(candidate.state),
          graphHash: digest(canonicalJson(candidate.graph)),
          effect: candidate.effect,
          transition: candidate.transition,
          conflictGroups: conflictGroups(
            conflictTargets,
            previous,
            candidate.graph,
          ),
          appliedUpdate: Buffer.from(appliedUpdate).toString('base64'),
          projection: serviceProjection(candidate.graph, projectionBase),
        };
        return {committed: true, receipt: result};
      },
    },
  });
  await gate.submit(
    {epoch: request.epoch},
    {epoch: request.epoch, updateId: request.updateId, update},
  );
  return result;
}

// Authority is the committed DTO under Go's CAS fence, never a client's counter.
function normalizeReferenceLabels(doc: Y.Doc, base: any, transition: any) {
  const previous = new Map<
    string,
    {
      highWater: Record<string, number>;
      allocations: Record<string, {labelKind: string; ordinal: number}>;
    }
  >(base.nodes.map((n: any) => [n.id, n.config?.composer?.labelState]));
  for (const node of readCanvasDocument(doc).graph.nodes) {
    if (transition?.nodes.includes(node.id)) continue;
    if (!node.references) {
      if (!previous.has(node.id) || !previous.get(node.id)) continue;
      // Undoing the first promotion may remove the registry container marker.
      // Keep an empty registry and its accepted label tombstones in Yjs itself.
      (doc.getMap('canvas').get('nodes') as any)
        .get(node.id)
        .get('data')
        .set('referencesPresent', true);
      node.references = [];
    }
    const labels = structuredClone(
      previous.get(node.id) ?? {
        highWater: {image: 0, video: 0, audio: 0, subject: 0},
        allocations: {},
      },
    );
    for (const reference of node.references) {
      const kind = ['subject', 'canvas_subject'].includes(
        reference.source?.kind,
      )
        ? 'subject'
        : reference.mediaKind;
      if (!['image', 'video', 'audio', 'subject'].includes(kind))
        throw failure('INVALID_REFERENCE');
      const old = labels.allocations[reference.id];
      if (old && old.labelKind !== kind)
        throw failure('REFERENCE_IDENTITY_CHANGED');
      if (!old) {
        const ordinal = labels.highWater[kind]!;
        if (ordinal >= Number.MAX_SAFE_INTEGER)
          throw failure('REFERENCE_LABEL_LIMIT');
        labels.highWater[kind] = ordinal + 1;
        Object.defineProperty(labels.allocations, reference.id, {
          value: {labelKind: kind, ordinal: ordinal + 1},
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    if (canonicalJson(labels) !== canonicalJson(node.labelState ?? {}))
      (doc.getMap('canvas').get('nodes') as any)
        .get(node.id)
        .get('data')
        .set('labelState', labels);
  }
}

// Node mentions use stable source-node identities, independently of media binding
// registries. Both public editor paths receive server-assigned display numbers.
function normalizeNodeReferenceLabels(doc: Y.Doc, base: any, transition: any) {
  const graph = readCanvasDocument(doc).graph,
    byId = new Map<string, {type: string}>(
      graph.nodes.map((n: any) => [n.id, n]),
    );
  for (const target of graph.nodes) {
    // The trusted inverse owns every restored field, including legacy nodes
    // whose pre-deletion version did not yet allocate display labels.
    if (transition?.nodes.includes(target.id)) continue;
    const previous = base.nodes.find((n: any) => n.id === target.id)?.config
      ?.editor?.metadata?.referenceLabels;
    const labels: Record<string, {kind: string; ordinal: number}> =
        structuredClone(previous ?? {}),
      high: Record<string, number> = {image: 0, video: 0, audio: 0, text: 0};
    for (const value of Object.values(labels))
      high[value.kind] = Math.max(high[value.kind] ?? 0, value.ordinal);
    const sourceIDs = graph.connections
      .filter((e: any) => e.toNodeId === target.id)
      .flatMap((e: any) =>
        byId.get(e.fromNodeId)?.type === 'group'
          ? graph.nodes
              .filter((n: any) => n.parentId === e.fromNodeId)
              .map((n: any) => n.id)
          : [e.fromNodeId],
      )
      .sort();
    for (const id of sourceIDs) {
      const kind = byId.get(id)?.type;
      if (kind === undefined || !Object.hasOwn(high, kind)) continue;
      if (!Object.hasOwn(labels, id)) {
        const ordinal = high[kind]!;
        if (ordinal >= Number.MAX_SAFE_INTEGER)
          throw failure('REFERENCE_LABEL_LIMIT');
        high[kind] = ordinal + 1;
        labels[id] = {kind, ordinal: ordinal + 1};
      }
    }
    if (Object.keys(labels).length > 10000)
      throw failure('REFERENCE_LABEL_LIMIT');
    const shared: any = (doc.getMap('canvas').get('nodes') as any)?.get(
      target.id,
    );
    const labelPrefix: Record<string, string> = {
      image: '图片',
      video: '参考视频',
      audio: '参考音频',
      text: '文本',
    };
    const walk = (element: any) => {
      if (element instanceof Y.XmlElement && element.nodeName === 'mention') {
        const id = element.getAttribute('id');
        const allocation = id === undefined ? undefined : labels[id];
        if (allocation) {
          const label = labelPrefix[allocation.kind]! + allocation.ordinal;
          if (element.getAttribute('label') !== label)
            element.setAttribute('label', label);
          if (element.getAttribute('token') !== label)
            element.setAttribute('token', label);
        }
      }
      if (element instanceof Y.XmlElement || element instanceof Y.XmlFragment)
        for (const child of element.toArray()) walk(child);
    };
    if (shared?.get('body')) walk(shared.get('body'));
    if (
      (Object.keys(labels).length || target.referenceLabels) &&
      canonicalJson(labels) !== canonicalJson(target.referenceLabels ?? {})
    )
      (doc.getMap('canvas').get('nodes') as any)
        ?.get(target.id)
        ?.get('data')
        ?.set('referenceLabels', labels);
  }
}
