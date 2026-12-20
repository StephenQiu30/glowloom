import {createHash} from 'node:crypto';
import * as Y from 'yjs';
import {canonicalJson} from '../../../document/canonical.js';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';

export const MAX_UPDATE_BYTES = 768 * 1024;

export const digest = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('hex');

const failure = (code: string, message = code): RuntimeError =>
  new RuntimeError(
    code,
    !['CONTENTION_LIMIT', 'STATE_TOO_LARGE'].includes(code),
    message,
  );

export interface AdmissionScope {
  readonly epoch: string;
  readonly [key: string]: unknown;
}

export interface AdmissionRequest {
  readonly epoch: string;
  readonly updateId: string;
  readonly update: Uint8Array;
}

export interface AdmissionCandidate {
  readonly updateId: string;
  readonly payloadHash: string;
  readonly update: Uint8Array;
  readonly state: Uint8Array;
  readonly graph: unknown;
  readonly graphHash: string;
  readonly effect: 'NO_CHANGE' | 'CAUSAL_CHANGE' | 'VISIBLE_CHANGE';
  readonly expectedCommitSeq: string;
  readonly baseMetadata: unknown;
  readonly transition: unknown;
}

export interface AdmissionStore {
  receipt(scope: AdmissionScope, updateId: string): Promise<unknown>;
  load(scope: AdmissionScope): Promise<{
    epoch: string;
    commitSeq: string;
    update: Uint8Array;
    metadata?: unknown;
  }>;
  commit(
    scope: AdmissionScope,
    candidate: AdmissionCandidate,
  ): Promise<{
    committed: boolean;
    replayed?: boolean;
    receipt?: unknown;
    /** Transfer ownership only after successful validation and commit. */
    retainDocument?: (doc: Y.Doc) => boolean;
  }>;
}

/** Public update decoding plus integrated clocks; no private Yjs store fields. */
function requireIntegrated(
  doc: Y.Doc,
  decoded: ReturnType<typeof Y.decodeUpdate>,
): void {
  const clocks = Y.decodeStateVector(Y.encodeStateVector(doc));
  for (const item of decoded.structs) {
    if ((clocks.get(item.id.client) ?? 0) < item.id.clock + item.length) {
      throw failure('MISSING_DEPENDENCY');
    }
  }
  // A delete-only update can have no structs and an unchanged state vector.
  for (const [client, ranges] of decoded.ds.clients) {
    for (const range of ranges) {
      if ((clocks.get(client) ?? 0) < range.clock + range.len) {
        throw failure('MISSING_DEPENDENCY');
      }
    }
  }
}

/** Admission primitive only. The durable adapter owns authorization, CAS and Outbox. */
export class AdmissionGate {
  private readonly store: AdmissionStore;
  private readonly project: (doc: Y.Doc) => unknown;
  private readonly validate: (
    candidate: unknown,
    context: {scope: AdmissionScope; previousGraph: unknown},
  ) => unknown;
  private readonly authorize: (
    scope: AdmissionScope,
  ) => boolean | Promise<boolean>;
  private readonly broadcast: (
    scope: AdmissionScope,
    result: unknown,
  ) => void | Promise<void>;
  private readonly onPublishError: (error: unknown, receipt: unknown) => void;
  private readonly maxUpdateBytes: number;
  private readonly maxStructs: number;
  private readonly maxStateBytes: number;
  private readonly maxRetries: number;
  private readonly allowedRoots: Set<string>;
  private readonly inspectDocument: ((doc: Y.Doc) => unknown) | undefined;
  private readonly validateTransition:
    ((inspection: unknown, doc: Y.Doc) => unknown) | undefined;
  private readonly validateRoots: ((doc: Y.Doc) => unknown) | undefined;

  constructor({
    store,
    project,
    validate,
    authorize,
    broadcast = async () => {},
    onPublishError = () => {},
    maxUpdateBytes = MAX_UPDATE_BYTES,
    maxStructs = 20000,
    maxStateBytes = 8 * 1024 * 1024,
    maxRetries = 4,
    allowedRoots = ['nodes', 'edges', 'text'],
    inspectDocument,
    validateTransition,
    validateRoots,
  }: {
    store: AdmissionStore;
    project: (doc: Y.Doc) => unknown;
    validate: (
      candidate: unknown,
      context: {scope: AdmissionScope; previousGraph: unknown},
    ) => unknown;
    authorize: (scope: AdmissionScope) => boolean | Promise<boolean>;
    broadcast?: (
      scope: AdmissionScope,
      result: unknown,
    ) => void | Promise<void>;
    onPublishError?: (error: unknown, receipt: unknown) => void;
    maxUpdateBytes?: number;
    maxStructs?: number;
    maxStateBytes?: number;
    maxRetries?: number;
    allowedRoots?: string[];
    inspectDocument?: (doc: Y.Doc) => unknown;
    validateTransition?: (inspection: unknown, doc: Y.Doc) => unknown;
    validateRoots?: (doc: Y.Doc) => unknown;
  }) {
    this.store = store;
    this.project = project;
    this.validate = validate;
    this.authorize = authorize;
    this.broadcast = broadcast;
    this.onPublishError = onPublishError;
    this.maxUpdateBytes = maxUpdateBytes;
    this.maxStructs = maxStructs;
    this.maxStateBytes = maxStateBytes;
    this.maxRetries = maxRetries;
    this.allowedRoots = new Set(allowedRoots);
    this.inspectDocument = inspectDocument;
    this.validateTransition = validateTransition;
    this.validateRoots = validateRoots;
  }

  async submit(
    scope: AdmissionScope,
    request: AdmissionRequest,
  ): Promise<unknown> {
    if (!(await this.authorize(scope))) throw failure('FORBIDDEN');
    if (request.epoch !== scope.epoch) throw failure('EPOCH_CHANGED');
    if (
      typeof request.updateId !== 'string' ||
      !request.updateId.length ||
      request.updateId.length > 96
    ) {
      throw failure('INVALID_IDENTITY');
    }
    if (!(request.update instanceof Uint8Array)) {
      throw failure('INVALID_UPDATE');
    }
    if (request.update.byteLength > this.maxUpdateBytes) {
      throw failure('UPDATE_TOO_LARGE');
    }
    const update = new Uint8Array(request.update);
    const payloadHash = digest(update);
    const original = await this.store.receipt(scope, request.updateId);
    if (original && typeof original === 'object') {
      const receiptHash =
        'payloadHash' in original ? original.payloadHash : undefined;
      if (receiptHash !== payloadHash) throw failure('IDENTITY_REUSE');
      return original;
    }
    let decoded: ReturnType<typeof Y.decodeUpdate>;
    try {
      decoded = Y.decodeUpdate(update);
    } catch {
      throw failure('INVALID_UPDATE');
    }
    const ranges = [...decoded.ds.clients.values()].reduce(
      (sum, values) => sum + values.length,
      0,
    );
    if (decoded.structs.length + ranges > this.maxStructs) {
      throw failure('UPDATE_TOO_COMPLEX');
    }

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      const base = await this.store.load(scope);
      if (base.epoch !== scope.epoch) throw failure('EPOCH_CHANGED');
      if (base.update.byteLength > this.maxStateBytes) {
        throw failure('STATE_TOO_LARGE');
      }
      const candidate = new Y.Doc();
      let retained = false;
      try {
        Y.applyUpdate(candidate, base.update);
        const previousState = Y.encodeStateAsUpdate(candidate);
        const inspection = this.inspectDocument?.(candidate);
        const previousGraph = canonicalJson(this.project(candidate));
        try {
          Y.applyUpdate(candidate, update);
        } catch {
          throw failure('INVALID_UPDATE');
        }
        requireIntegrated(candidate, decoded);
        if (this.validateRoots) {
          await this.validateRoots(candidate);
        } else {
          for (const name of candidate.share.keys()) {
            if (!this.allowedRoots.has(name)) throw failure('INVALID_ROOT');
          }
        }
        let transition: unknown;
        let graph: unknown;
        try {
          transition = await this.validateTransition?.(inspection, candidate);
          graph = this.project(candidate);
          await this.validate(graph, {
            scope,
            previousGraph: JSON.parse(previousGraph) as unknown,
          });
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            error.code.length > 0
          ) {
            Object.assign(error, {definitive: true});
          }
          throw error;
        }
        const state = Y.encodeStateAsUpdate(candidate);
        if (state.byteLength > this.maxStateBytes) {
          throw new RuntimeError('STATE_TOO_LARGE', true);
        }
        const graphBytes = canonicalJson(graph);
        const effect =
          digest(state) === digest(previousState)
            ? 'NO_CHANGE'
            : graphBytes === previousGraph
              ? 'CAUSAL_CHANGE'
              : 'VISIBLE_CHANGE';
        const result = await this.store.commit(scope, {
          updateId: request.updateId,
          payloadHash,
          update,
          state,
          graph,
          graphHash: digest(graphBytes),
          effect,
          expectedCommitSeq: base.commitSeq,
          baseMetadata: base.metadata,
          transition,
        });
        if (!result.committed) continue;
        if (!result.replayed && effect !== 'NO_CHANGE') {
          retained = result.retainDocument?.(candidate) ?? false;
          try {
            await this.broadcast(scope, result.receipt);
          } catch (error) {
            // The adapter committed its Outbox atomically; publish is just a hint.
            this.onPublishError(error, result.receipt);
          }
        }
        return result.receipt;
      } finally {
        if (!retained) candidate.destroy();
      }
    }
    throw failure('CONTENTION_LIMIT');
  }
}
