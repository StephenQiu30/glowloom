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
import {AdmissionGate, digest, MAX_UPDATE_BYTES} from './admission.js';
import {decodeBaselineIndex, rejectDeletedTargets} from './baseline-index.js';
import {
  type RuntimeDocument,
  allocateServerClientId,
  decodeBinary,
  isDecimal,
  isDocumentList,
  isRuntimeDocument,
  isUuid,
  requireSnapshotCapacity,
  runtimeFail,
  validateBinding,
} from './binding.js';
import {prepareCommands} from './commands.js';
import {
  conflictGroups,
  observeConflictGroups,
  type ConflictObservation,
} from './conflicts.js';
import {
  normalizeNodeReferenceLabels,
  normalizeReferenceLabels,
} from './reference-labels.js';

export {decodeBinary};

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
      if (state.byteLength > 8 * 1024 * 1024) {
        throw runtimeFail('STATE_TOO_LARGE');
      }
      const projection = serviceProjection(snapshot, request.document);
      requireSnapshotCapacity(state, projection);
      if (canonicalJson(projection) !== canonicalJson(request.document)) {
        throw runtimeFail('MIGRATION_NOT_LOSSLESS');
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
      throw runtimeFail('INVALID_COMMAND_PROJECTION');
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
      throw runtimeFail('INVALID_RENAME');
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
        throw runtimeFail('PROJECTION_DRIFT');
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
      if (bytes.byteLength > MAX_UPDATE_BYTES) {
        throw runtimeFail('UPDATE_TOO_LARGE');
      }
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
  if (action !== 'prepare') throw runtimeFail('UNKNOWN_ACTION');
  const state = decodeBinary(request.state, 8 * 1024 * 1024);
  const update = binaryUpdate?.byteLength
    ? binaryUpdate
    : decodeBinary(request.update, MAX_UPDATE_BYTES);
  if (update.byteLength > MAX_UPDATE_BYTES) throw runtimeFail('INVALID_UPDATE');
  if (!isUuid(request.updateId) || digest(update) !== request.payloadHash) {
    throw runtimeFail('IDENTITY_MISMATCH');
  }
  const updateId = request.updateId;
  const payloadHash = String(request.payloadHash);
  const restorationNodes = request.restorationNodes ?? [];
  if (!isDocumentList(restorationNodes)) {
    throw runtimeFail('INVALID_RESTORATION');
  }
  let incomingDecoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    incomingDecoded = Y.decodeUpdate(update);
  } catch {
    throw runtimeFail('INVALID_UPDATE');
  }
  let baselineVector: Uint8Array;
  const baseSeq = request.guardBaseSeq;
  if (baseSeq !== undefined && !isDecimal(baseSeq)) {
    throw runtimeFail('INVALID_WRITE_BASE');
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
          throw runtimeFail('UPDATE_TOO_LARGE');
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
  if (!result) throw runtimeFail('RUNTIME_UNAVAILABLE');
  return result;
}
