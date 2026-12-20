import * as Y from 'yjs';
import type {PositionRuntime} from './positions.js';
import type {CanvasRestoration} from '../../../../types/model.js';
import type {
  ServiceDocument,
  ServiceGraph,
} from '../../../../types/service-document.js';
import {canonicalJson} from '../../../document/canonical.js';
import {validateCanvasRoots} from '../../../document/canvas-roots.js';
import {
  createCanvasDocument,
  inspectCanvasDocument,
  readCanvasDocument,
  readMovedNodes,
  validateCanvasTransition,
} from '../../../document/model.js';
import {
  serviceProjection,
  serviceSnapshot,
} from '../../../document/projection.js';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';
import {AdmissionGate, digest, MAX_UPDATE_BYTES} from './admission.js';
import {prepareCommands} from './commands.js';
import {
  conflictGroups,
  observeConflictGroups,
  type ConflictObservation,
} from './conflicts.js';

const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const DECIMAL_PATTERN = /^(0|[1-9][0-9]{0,18})$/;
const fail = (code: string): RuntimeError => new RuntimeError(code, true);

type JsonRecord = Record<string, unknown>;

interface DocumentEntry extends JsonRecord {
  id: string;
}

interface RuntimeDocument extends ServiceDocument {
  nodes: DocumentEntry[];
  edges: DocumentEntry[];
}

interface RuntimeRequest extends JsonRecord {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  document: RuntimeDocument;
}

export interface InitializeCandidateResult {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  state: string;
  stateHash: string;
  graphHash: string;
  projection: ServiceDocument;
}

export interface PrepareCandidateResult extends InitializeCandidateResult {
  positionCheckpointId?: string;
  updateId: string;
  payloadHash: string;
  effect: 'NO_CHANGE' | 'CAUSAL_CHANGE' | 'VISIBLE_CHANGE';
  transition: CanvasRestoration | null | undefined;
  conflictGroups: {writes: string[]; reads: string[]};
  appliedUpdate: string;
}

export interface CommandsCandidateResult extends PrepareCandidateResult {
  commandUpdate: string;
}

export type CandidateResult =
  InitializeCandidateResult | PrepareCandidateResult | CommandsCandidateResult;

// The transport carries the binary as base64 together with its public projection.
// Reserve 1 MiB for bindings and control envelopes.
function requireSnapshotCapacity(
  state: Uint8Array,
  projection: unknown,
  extraBase64Bytes = 0,
): void {
  if (
    state.byteLength > 8 * 1024 * 1024 ||
    Math.ceil(state.byteLength / 3) * 4 +
      Buffer.byteLength(JSON.stringify(projection)) +
      extraBase64Bytes >
      15 * 1024 * 1024
  ) {
    throw fail('STATE_TOO_LARGE');
  }
}

function allocateServerClientId(
  seed: string,
  knownClients: ReadonlyMap<number, number>,
): number {
  const limit = 2n ** 53n - 1n;
  let id = (BigInt('0x' + digest(seed).slice(0, 14)) % limit) + 1n;
  for (let attempt = 0; knownClients.has(Number(id)); attempt++) {
    if (attempt >= 64) throw fail('CLIENT_IDENTITY_BUDGET');
    id = (id % limit) + 1n;
  }
  return Number(id);
}

export function decodeBinary(value: unknown, limit: number): Buffer {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(limit / 3) * 4 ||
    /[^A-Za-z0-9+/=]/.test(value)
  ) {
    throw fail('INVALID_UPDATE');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > limit || bytes.toString('base64') !== value) {
    throw fail('INVALID_UPDATE');
  }
  return bytes;
}

function isRecord(value: unknown): value is JsonRecord {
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
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL_PATTERN.test(value);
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
  ) {
    throw fail('INVALID_BINDING');
  }
  if (!isRuntimeDocument(request.document)) {
    throw fail('UNSUPPORTED_SERVICE_DOCUMENT');
  }
}

function isPositionRef(
  value: unknown,
): value is {client: number; clock: number} {
  return (
    isRecord(value) &&
    typeof value.client === 'number' &&
    typeof value.clock === 'number'
  );
}

interface DecodedBaselineIndex {
  readonly structs: ReturnType<typeof Y.decodeUpdate>['structs'];
  readonly garbage: Map<number, [number, number][]>;
  readonly removedParents: Set<string>;
  readonly stateVector: Uint8Array;
  readonly known: Map<number, number>;
}

const BASELINE_CACHE_MAX = 16;
// A large drag normally produces a different head every time. Do not pin
// sixteen generations of decoded rich text and bindings in the runtime.
const MAX_CACHED_STATE_BYTES = 512 * 1024;
const baselineIndexCache = new Map<string, DecodedBaselineIndex>();

function decodeBaselineIndex(
  state: Uint8Array,
  doc: Y.Doc,
): DecodedBaselineIndex {
  const key = state.byteLength <= MAX_CACHED_STATE_BYTES ? digest(state) : '';
  const cached = key && baselineIndexCache.get(key);
  if (cached) {
    // Refresh LRU order.
    baselineIndexCache.delete(key);
    baselineIndexCache.set(key, cached);
    return cached;
  }
  let baseline: ReturnType<typeof Y.decodeUpdate>;
  try {
    baseline = Y.decodeUpdate(state);
  } catch {
    throw fail('INVALID_UPDATE');
  }
  const garbage = new Map<number, [number, number][]>();
  const removedParents = new Set<string>();
  for (const item of baseline.structs) {
    if (item instanceof Y.GC) {
      const ranges = garbage.get(item.id.client) ?? [];
      ranges.push([item.id.clock, item.id.clock + item.length]);
      garbage.set(item.id.client, ranges);
    } else if (
      item instanceof Y.Item &&
      item.content instanceof Y.ContentDeleted
    ) {
      removedParents.add(`${item.id.client}:${item.id.clock}`);
    }
  }
  const stateVector = Y.encodeStateVector(doc);
  const known = Y.decodeStateVector(stateVector);
  const entry: DecodedBaselineIndex = {
    structs: baseline.structs,
    garbage,
    removedParents,
    stateVector,
    known,
  };
  if (!key) return entry;
  baselineIndexCache.set(key, entry);
  if (baselineIndexCache.size > BASELINE_CACHE_MAX) {
    const oldest = baselineIndexCache.keys().next().value;
    if (oldest !== undefined) baselineIndexCache.delete(oldest);
  }
  return entry;
}

// Garbage-collected subtrees identify deleted container lifetimes in the public
// update encoding. Deleted characters within a live XmlText remain Items and
// continue to support concurrent insertion/deletion; never inspect doc.store.
function rejectDeletedTargets(
  baseline: DecodedBaselineIndex,
  incoming: ReturnType<typeof Y.decodeUpdate>,
): void {
  const rangeCount = [...incoming.ds.clients.values()].reduce(
    (sum, ranges) => sum + ranges.length,
    0,
  );
  if (incoming.structs.length + rangeCount > 20000) {
    throw fail('UPDATE_TOO_COMPLEX');
  }
  const {garbage, removedParents, known} = baseline;
  const overlaps = (client: number, start: number, end: number): boolean => {
    const ranges = garbage.get(client) ?? [];
    let low = 0;
    let high = ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const range = ranges[middle];
      if (!range) break;
      if (range[1] <= start) low = middle + 1;
      else high = middle;
    }
    const candidate = ranges[low];
    return candidate !== undefined && candidate[0] < end;
  };
  const deleted = (id: unknown): boolean =>
    isPositionRef(id) && overlaps(id.client, id.clock, id.clock + 1);
  for (const struct of incoming.structs) {
    if (!(struct instanceof Y.Item)) continue;
    const parent: unknown = struct.parent;
    if (
      struct.id.clock + struct.length > (known.get(struct.id.client) ?? 0) &&
      (deleted(parent) ||
        (isPositionRef(parent) &&
          removedParents.has(`${parent.client}:${parent.clock}`)) ||
        deleted(struct.origin) ||
        deleted(struct.rightOrigin))
    ) {
      throw fail('TARGET_DELETED');
    }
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
  positions?: PositionRuntime,
): Promise<CandidateResult> {
  validateBinding(request);
  const {documentId, epoch, writerTerm, commitSeq} = request;
  const bound = {documentId, epoch, writerTerm, commitSeq};
  if (action === 'initialize') {
    const doc = createCanvasDocument(serviceSnapshot(request.document));
    try {
      const snapshot = readCanvasDocument<ServiceGraph>(doc);
      const state = Y.encodeStateAsUpdate(doc);
      if (state.byteLength > 8 * 1024 * 1024) throw fail('STATE_TOO_LARGE');
      const projection = serviceProjection(snapshot, request.document);
      requireSnapshotCapacity(state, projection);
      if (canonicalJson(projection) !== canonicalJson(request.document)) {
        throw fail('MIGRATION_NOT_LOSSLESS');
      }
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
    if (!isUuid(request.updateId) || !isRuntimeDocument(request.projection)) {
      throw fail('INVALID_COMMAND_PROJECTION');
    }
    const prepared = prepareCommands(
      {
        epoch: request.epoch,
        updateId: request.updateId,
        document: request.document,
        projection: request.projection,
      },
      decodeBinary(request.state, 8 * 1024 * 1024),
    );
    const preparedResult = (await computeCandidate('prepare', {
      ...request,
      ...prepared,
    })) as PrepareCandidateResult;
    requireSnapshotCapacity(
      Buffer.from(preparedResult.state, 'base64'),
      preparedResult.projection,
      preparedResult.appliedUpdate.length + prepared.update.length,
    );
    return {
      ...preparedResult,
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
    ) {
      throw fail('INVALID_RENAME');
    }
    const state = decodeBinary(request.state, 8 * 1024 * 1024);
    let update: string;
    let payloadHash: string;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      const before = readCanvasDocument<ServiceGraph>(doc);
      if (
        canonicalJson(serviceProjection(before, request.document)) !==
        canonicalJson(request.document)
      ) {
        throw fail('PROJECTION_DRIFT');
      }
      const vector = Y.encodeStateVector(doc);
      doc.clientID = allocateServerClientId(
        `canvas-title:${request.epoch}:${request.updateId}`,
        Y.decodeStateVector(vector),
      );
      doc.transact(() => {
        doc.getMap('canvas').set('title', request.name);
      });
      const bytes = Y.encodeStateAsUpdate(doc, vector);
      if (bytes.byteLength > MAX_UPDATE_BYTES) throw fail('UPDATE_TOO_LARGE');
      update = Buffer.from(bytes).toString('base64');
      payloadHash = digest(bytes);
    } finally {
      doc.destroy();
    }
    return await computeCandidate('prepare', {
      ...request,
      update,
      payloadHash,
    });
  }
  if (action !== 'prepare') throw fail('UNKNOWN_ACTION');
  const state = decodeBinary(request.state, 8 * 1024 * 1024);
  const update = binaryUpdate?.byteLength
    ? binaryUpdate
    : decodeBinary(request.update, MAX_UPDATE_BYTES);
  if (update.byteLength > MAX_UPDATE_BYTES) throw fail('INVALID_UPDATE');
  if (!isUuid(request.updateId) || digest(update) !== request.payloadHash) {
    throw fail('IDENTITY_MISMATCH');
  }
  const updateId = request.updateId;
  const payloadHash = String(request.payloadHash);
  const restorationNodes = request.restorationNodes ?? [];
  if (!isDocumentList(restorationNodes)) throw fail('INVALID_RESTORATION');
  let incomingDecoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    incomingDecoded = Y.decodeUpdate(update);
  } catch {
    throw fail('INVALID_UPDATE');
  }
  let baselineVector: Uint8Array;
  const baseSeq = request.guardBaseSeq;
  if (baseSeq !== undefined && !isDecimal(baseSeq)) {
    throw fail('INVALID_WRITE_BASE');
  }
  let conflictTargets: ConflictObservation;
  let previous: ReturnType<typeof readCanvasDocument>;
  let projection: ServiceDocument;
  let result: PrepareCandidateResult | undefined;
  let projectionBase: RuntimeDocument = request.document;
  // Only reuse a detached projection within this candidate. Any non-placement
  // transaction (including server label normalization) invalidates it.
  let snapshot: ReturnType<typeof readCanvasDocument<ServiceGraph>> | undefined;
  let translated = false;
  let stopObserving: (() => void) | undefined;
  let appliedUpdate: Uint8Array;
  const project = (doc: Y.Doc) =>
    (snapshot ??= readCanvasDocument<ServiceGraph>(doc));
  const gate = new AdmissionGate({
    allowedRoots: ['canvas'],
    validateRoots: validateCanvasRoots,
    inspectDocument: doc => {
      const baselineIndex = decodeBaselineIndex(state, doc);
      rejectDeletedTargets(baselineIndex, incomingDecoded);
      baselineVector = baselineIndex.stateVector;
      snapshot = undefined;
      translated = false;
      const observeUpdate = (
        _bytes: Uint8Array,
        _origin: unknown,
        current: Y.Doc,
        transaction: Y.Transaction,
      ) => {
        if (!snapshot) return;
        const before = snapshot;
        const slots: number[] = [];
        const moved = readMovedNodes(current, transaction, before, slots);
        // Reparenting can change the sources of a group reference. Only
        // reuse the detached projection for verified translations.
        snapshot =
          moved &&
          slots.every(
            i =>
              moved.graph.nodes[i]!.parentId ===
              before.graph.nodes[i]!.parentId,
          )
            ? moved
            : undefined;
        translated = !!snapshot;
      };
      doc.on('update', observeUpdate);
      stopObserving = () => doc.off('update', observeUpdate);
      conflictTargets = observeConflictGroups(
        doc,
        state,
        update,
        typeof baseSeq === 'string' && BigInt(baseSeq) < BigInt(commitSeq),
        {
          baselineStructs: baselineIndex.structs,
          incomingDeleteClients: incomingDecoded.ds.clients,
        },
      );
      return inspectCanvasDocument(doc);
    },
    validateTransition: (before, doc) => {
      const transition = validateCanvasTransition(before, doc);
      if (transition) {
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
      }
      doc.clientID = allocateServerClientId(
        `canvas-normalize:${request.epoch}:${updateId}`,
        Y.decodeStateVector(Y.encodeStateVector(doc)),
      );
      // A pure translation cannot allocate references. Normalizing legacy
      // edges here could add thousands of unrelated writes to one drag.
      if (transition || !translated)
        doc.transact(() => {
          // Media registries and node mentions use independent fields. Both
          // read the same input. The gate projects their writes afterwards.
          const {graph} = project(doc);
          normalizeReferenceLabels(doc, graph, projectionBase, transition);
          normalizeNodeReferenceLabels(doc, graph, projectionBase, transition);
        });
      // Encode from the integrated document before it is disposed, avoiding
      // another decode of the complete state just to extract this delta.
      appliedUpdate = Y.encodeStateAsUpdate(doc, baselineVector);
      return transition;
    },
    project,
    authorize: async () => true,
    validate: async (snapshot, context) => {
      previous = context.previousGraph as ReturnType<typeof readCanvasDocument>;
      projection = serviceProjection(
        snapshot as ReturnType<typeof readCanvasDocument<ServiceGraph>>,
        projectionBase,
      );
    },
    store: {
      receipt: async () => null,
      load: async () => ({
        epoch: request.epoch,
        commitSeq: request.commitSeq,
        update: state,
      }),
      commit: async (_scope, candidate) => {
        const graphSnapshot = candidate.graph as ReturnType<
          typeof readCanvasDocument<ServiceGraph>
        >;
        requireSnapshotCapacity(candidate.state, projection);
        if (appliedUpdate.byteLength > MAX_UPDATE_BYTES) {
          throw fail('UPDATE_TOO_LARGE');
        }
        result = {
          ...bound,
          updateId,
          payloadHash,
          state: Buffer.from(candidate.state).toString('base64'),
          stateHash: digest(candidate.state),
          graphHash: candidate.graphHash,
          effect: candidate.effect,
          transition: candidate.transition as CanvasRestoration | null,
          conflictGroups: conflictGroups(
            conflictTargets,
            previous,
            graphSnapshot,
          ),
          appliedUpdate: Buffer.from(appliedUpdate).toString('base64'),
          projection,
        };
        return {
          committed: true,
          receipt: result,
          retainDocument: doc => {
            stopObserving?.();
            const checkpointId = request.positionCheckpointId;
            if (!positions || !result || !isUuid(checkpointId)) return false;
            const head = {
              ...bound,
              checkpointId,
              commitSeq: String(BigInt(commitSeq) + 1n),
              graphHash: result.graphHash,
            };
            if (
              !positions.retainPrepared(
                head,
                doc,
                graphSnapshot,
                candidate.state.byteLength,
                result.stateHash,
              )
            )
              return false;
            result.positionCheckpointId = checkpointId;
            return true;
          },
        };
      },
    },
  });
  await gate.submit(
    {epoch: request.epoch},
    {epoch: request.epoch, updateId, update},
  );
  if (!result) throw fail('RUNTIME_UNAVAILABLE');
  return result;
}

interface ReferenceLabelState {
  highWater: Record<string, number>;
  allocations: Record<string, {labelKind: string; ordinal: number}>;
}

function readLabelState(node: DocumentEntry): ReferenceLabelState | undefined {
  const config = isRecord(node.config) ? node.config : undefined;
  const composer = isRecord(config?.composer) ? config.composer : undefined;
  const labelState = isRecord(composer?.labelState)
    ? composer.labelState
    : undefined;
  if (!labelState) return undefined;
  return labelState as unknown as ReferenceLabelState;
}

// Authority is the committed DTO under Go's CAS fence, never a client's counter.
function normalizeReferenceLabels(
  doc: Y.Doc,
  graph: ServiceGraph,
  base: RuntimeDocument,
  transition: CanvasRestoration | null,
): void {
  const previous = new Map<string, ReferenceLabelState | undefined>(
    base.nodes.map(node => [node.id, readLabelState(node)]),
  );
  const nodesMap = doc.getMap('canvas').get('nodes') as Y.Map<Y.Map<unknown>>;
  for (const node of graph.nodes) {
    if (transition?.nodes.includes(node.id)) continue;
    const sharedNode = nodesMap.get(node.id);
    const dataMap = sharedNode?.get('data') as Y.Map<unknown> | undefined;
    if (!node.references) {
      if (!previous.has(node.id) || !previous.get(node.id)) continue;
      // Undoing the first promotion may remove the registry container marker.
      // Keep an empty registry and its accepted label tombstones in Yjs itself.
      dataMap?.set('referencesPresent', true);
      node.references = [];
    }
    const labels: ReferenceLabelState = structuredClone(
      previous.get(node.id) ?? {
        highWater: {image: 0, video: 0, audio: 0, subject: 0},
        allocations: {},
      },
    );
    for (const reference of node.references) {
      const source = isRecord(reference.source) ? reference.source : undefined;
      const sourceKind =
        typeof source?.kind === 'string' ? source.kind : undefined;
      const kind =
        sourceKind === 'subject' || sourceKind === 'canvas_subject'
          ? 'subject'
          : typeof reference.mediaKind === 'string'
            ? reference.mediaKind
            : '';
      if (!['image', 'video', 'audio', 'subject'].includes(kind)) {
        throw fail('INVALID_REFERENCE');
      }
      const refId = String(reference.id);
      const old = Object.hasOwn(labels.allocations, refId)
        ? labels.allocations[refId]
        : undefined;
      if (old && old.labelKind !== kind) {
        throw fail('REFERENCE_IDENTITY_CHANGED');
      }
      if (!old) {
        const currentHigh = Object.hasOwn(labels.highWater, kind)
          ? labels.highWater[kind]
          : 0;
        const ordinal =
          typeof currentHigh === 'number' && Number.isSafeInteger(currentHigh)
            ? currentHigh
            : 0;
        if (ordinal >= Number.MAX_SAFE_INTEGER) {
          throw fail('REFERENCE_LABEL_LIMIT');
        }
        labels.highWater[kind] = ordinal + 1;
        Object.defineProperty(labels.allocations, refId, {
          value: {labelKind: kind, ordinal: ordinal + 1},
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    if (canonicalJson(labels) !== canonicalJson(node.labelState ?? {})) {
      dataMap?.set('labelState', labels);
    }
  }
}

type NodeReferenceLabels = Record<string, {kind: string; ordinal: number}>;

// Node mentions use stable source-node identities, independently of media binding
// registries. Both public editor paths receive server-assigned display numbers.
function normalizeNodeReferenceLabels(
  doc: Y.Doc,
  graph: ServiceGraph,
  base: RuntimeDocument,
  transition: CanvasRestoration | null,
): void {
  const graphNodes: ServiceGraph['nodes'][number][] = graph.nodes;
  const graphEdges: ServiceGraph['connections'][number][] = graph.connections;
  const byId = new Map(graphNodes.map(node => [node.id, node]));
  const baseById = new Map(base.nodes.map(node => [node.id, node]));
  const incomingByTarget = new Map<string, string[]>();
  for (const edge of graphEdges) {
    const list = incomingByTarget.get(edge.toNodeId);
    if (list) list.push(edge.fromNodeId);
    else incomingByTarget.set(edge.toNodeId, [edge.fromNodeId]);
  }
  const childrenByParent = new Map<string, string[]>();
  for (const node of graphNodes) {
    if (typeof node.parentId !== 'string') continue;
    const list = childrenByParent.get(node.parentId);
    if (list) list.push(node.id);
    else childrenByParent.set(node.parentId, [node.id]);
  }
  const nodesMap = doc.getMap('canvas').get('nodes') as Y.Map<Y.Map<unknown>>;
  for (const target of graphNodes) {
    // The trusted inverse owns every restored field, including legacy nodes
    // whose pre-deletion version did not yet allocate display labels.
    if (transition?.nodes.includes(target.id)) continue;
    const baseNode = baseById.get(target.id);
    const baseConfig = isRecord(baseNode?.config) ? baseNode.config : undefined;
    const baseEditor = isRecord(baseConfig?.editor)
      ? baseConfig.editor
      : undefined;
    const baseMeta = isRecord(baseEditor?.metadata)
      ? baseEditor.metadata
      : undefined;
    const previous = isRecord(baseMeta?.referenceLabels)
      ? (baseMeta.referenceLabels as NodeReferenceLabels)
      : undefined;
    const labels: NodeReferenceLabels = structuredClone(previous ?? {});
    const high: Record<string, number> = {
      image: 0,
      video: 0,
      audio: 0,
      text: 0,
    };
    for (const value of Object.values(labels)) {
      high[value.kind] = Math.max(high[value.kind] ?? 0, value.ordinal);
    }
    const sourceIds = (incomingByTarget.get(target.id) ?? [])
      .flatMap(fromNodeId =>
        byId.get(fromNodeId)?.type === 'group'
          ? (childrenByParent.get(fromNodeId) ?? [])
          : [fromNodeId],
      )
      .sort();
    for (const id of sourceIds) {
      const kind = byId.get(id)?.type;
      if (kind === undefined || !Object.hasOwn(high, kind)) continue;
      if (!Object.hasOwn(labels, id)) {
        const ordinal = high[kind]!;
        if (ordinal >= Number.MAX_SAFE_INTEGER) {
          throw fail('REFERENCE_LABEL_LIMIT');
        }
        high[kind] = ordinal + 1;
        labels[id] = {kind, ordinal: ordinal + 1};
      }
    }
    if (Object.keys(labels).length > 10000) {
      throw fail('REFERENCE_LABEL_LIMIT');
    }
    const shared = nodesMap.get(target.id);
    const labelPrefix: Record<string, string> = {
      image: '图片',
      video: '参考视频',
      audio: '参考音频',
      text: '文本',
    };
    const walk = (element: unknown): void => {
      if (element instanceof Y.XmlElement && element.nodeName === 'mention') {
        const id = element.getAttribute('id');
        const allocation =
          typeof id === 'string' && Object.hasOwn(labels, id)
            ? labels[id]
            : undefined;
        if (allocation) {
          const label = labelPrefix[allocation.kind]! + allocation.ordinal;
          if (element.getAttribute('label') !== label) {
            element.setAttribute('label', label);
          }
          if (element.getAttribute('token') !== label) {
            element.setAttribute('token', label);
          }
        }
      }
      if (element instanceof Y.XmlElement || element instanceof Y.XmlFragment) {
        for (const child of element.toArray()) walk(child);
      }
    };
    const body = shared?.get('body');
    if (body) walk(body);
    const targetRefLabels = (target as JsonRecord).referenceLabels;
    if (
      (Object.keys(labels).length || targetRefLabels) &&
      canonicalJson(labels) !== canonicalJson(targetRefLabels ?? {})
    ) {
      const dataMap = shared?.get('data');
      if (dataMap instanceof Y.Map) {
        dataMap.set('referenceLabels', labels);
      }
    }
  }
}
