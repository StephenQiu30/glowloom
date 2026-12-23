import {CanvasTextBindings} from '../dist/collaboration/text-bindings.js';
import type * as Y from 'yjs';
import type {
  CanvasGraphShape,
  CanvasSnapshot,
  CanvasTextDraft,
} from './model.js';

export type CollaborationScope = {
  origin: string;
  actorKey: string;
  canvasId: string;
  sessionId: string;
  epoch: string;
};
export type CommittedState = {
  epoch: string;
  commitSeq: string;
  contentRevision: string;
  graphHash: string;
  update: string;
  bindingRevision: string;
  modelVersion: number;
  lifecycle: string;
  edit: boolean;
};
export type CanvasWriteGuard = {
  baseSeq: string;
  afterUpdateId?: string;
};
export type FrozenUpdate = {
  guard?: CanvasWriteGuard;
  reviewSeq?: string;
  epoch: string;
  sessionId: string;
  updateId: string;
  update: string;
  payloadHash: string;
};
export type CommittedUpdate = Pick<
  CommittedState,
  'epoch' | 'commitSeq' | 'contentRevision' | 'graphHash' | 'update'
> & {
  snapshot?: boolean;
  ownUpdateId?: string;
};
export type DurableReceipt = Omit<CommittedUpdate, 'update'> & {
  update?: string;
  updateId: string;
  payloadHash: string;
  effect: 'NO_CHANGE' | 'CAUSAL_CHANGE' | 'VISIBLE_CHANGE';
  snapshotId?: string;
};
export type RecoveryRecord<G extends CanvasGraphShape = CanvasGraphShape> = {
  version: 2;
  generation: number;
  scope: CollaborationScope;
  confirmed: CommittedState;
  inFlight: FrozenUpdate | null;
  acceptedReceipt: DurableReceipt | null;
  recoverySources: RecoverySource<G>[];
  recoverySelection: RecoverySelection | null;
  intents: SemanticIntent[];
  inFlightIntents: SemanticIntent[];
  automaticReplayAttempts: number;
  pending: string[];
  pendingBaseSeq?: string;
  snapshot: CanvasSnapshot<G>;
  sealed: null | {
    reason: string;
    failureReason?: string;
    snapshot: CanvasSnapshot<G>;
    inFlight: FrozenUpdate | null;
    pending: string[];
    nodeIds?: string[];
    originalOutcome?: 'COMMITTED' | 'NOT_FOUND';
    originalRejected?: boolean;
    /** A competing placement was accepted. Only the user may reapply it. */
    reviewPlacement?: true;
    originalReceipt?: DurableReceipt;
    intents?: SemanticIntent[];
    control?: ControlCommand | null;
    controlOutcome?: 'COMMITTED' | 'NOT_FOUND';
    controlReceipt?: Record<string, unknown>;
  };
  forms: Record<string, unknown>;
  textDrafts: Record<string, CanvasTextDraft>;
  control: ControlCommand | null;
  updatedAt: number;
};
export type SemanticIntent = {
  collection: 'canvas' | 'nodes' | 'connections';
  id: string;
  field: string;
  generation: number;
  originalOnly?: true;
  before: {exists: boolean; value?: unknown};
  after: {exists: boolean; value?: unknown};
  actual?: {exists: boolean; value?: unknown};
};
export type RecoverySource<G extends CanvasGraphShape = CanvasGraphShape> = {
  id: string;
  generation: number;
  scope: CollaborationScope;
  // A reviewed placement only needs its original revision. The enclosing
  // journal already owns the committed Yjs base.
  confirmed: Omit<CommittedState, 'update'> & {update?: string};
  sealed: NonNullable<RecoveryRecord<G>['sealed']>;
  forms: Record<string, unknown>;
  textDrafts: Record<string, CanvasTextDraft>;
  textGenerations: Record<string, number>;
  locations: Record<string, string>;
  lastAttempt?: Pick<
    RecoverySource<G>,
    'scope' | 'confirmed' | 'sealed' | 'forms' | 'textDrafts'
  >;
};
export type RecoverySelection = {
  sourceId: string;
  updateId: string | null;
  mappings: {
    targetKey: string;
    sourceKeys: {key: string; generation: number}[];
  }[];
  locations: Record<string, string>;
  forms?: Record<string, unknown>;
};
export type ControlCommand = {
  operation: 'DELETE' | 'CHECKPOINT' | 'RESTORE';
  status: 'SENDING' | 'UNKNOWN' | 'REJECTED';
  body: Record<string, unknown> & {commandId: string};
  receipt?: Record<string, unknown>;
};
export type SessionTransport = {
  submit(update: FrozenUpdate): Promise<DurableReceipt>;
  query(update: FrozenUpdate): Promise<DurableReceipt | null>;
  confirmedSnapshot?(receipt: DurableReceipt): Promise<CanvasSnapshot>;
};
// A position journal can rebuild the full recovery record on page reopen.
export type PositionRecord<G extends CanvasGraphShape = CanvasGraphShape> =
  Omit<RecoveryRecord<G>, 'snapshot' | 'confirmed'> & {
    confirmed: Omit<CommittedState, 'update'>;
    tail: string[];
  };
export function restorePositionRecord<G extends CanvasGraphShape>(
  base: string,
  record: PositionRecord<G>,
): RecoveryRecord<G>;
export type PatchWriter<G extends CanvasGraphShape = CanvasGraphShape> = ((
  record: PositionRecord<G>,
) => Promise<void>) & {
  /** Opt in to non-layout rows only after checking the materialized values. */
  acceptNodes?(nodes: G['nodes'][number][]): boolean;
};
export type JournalWriter<G extends CanvasGraphShape = CanvasGraphShape> = {
  put(record: RecoveryRecord<G>): Promise<void>;
  positions?(
    base: CommittedState,
    snapshot: CanvasSnapshot<G>,
  ): PatchWriter<G> | undefined;
  clear?(scope: CollaborationScope, generation: number): Promise<void>;
  close(): Promise<void>;
};
declare const preparedSnapshot: unique symbol;
export type PreparedSnapshot<G extends CanvasGraphShape> = {
  readSnapshot(): CanvasSnapshot<G>;
  readonly [preparedSnapshot]: G;
  destroy(): void;
};
export class CollaborationSession<
  G extends CanvasGraphShape = CanvasGraphShape,
> {
  static prepareSnapshot<G extends CanvasGraphShape>(
    update: string,
    resume: () => Promise<boolean>,
  ): Promise<PreparedSnapshot<G> | undefined>;
  constructor(options: {
    scope: Omit<CollaborationScope, 'epoch'>;
    initial: CommittedState;
    storage?: 'memory' | 'journal';
    allowParallelDraftWrite?: boolean;
    journal?: Pick<JournalWriter<G>, 'put' | 'clear' | 'positions'>;
    transport: SessionTransport;
    /** Attach history before a later drop is retried on a clean document. */
    onDocumentReplaced?: (session: CollaborationSession<G>) => void;
    /** A promise shares a journal write. Null defers it to the receiving batch. */
    changed?: (
      session: CollaborationSession<G>,
      protection?: Promise<boolean> | null,
      positions?: ReadonlyMap<string, {x: number; y: number}>,
      historyPositions?: ReadonlyMap<string, {x: number; y: number}>,
      mediaSizes?: ReadonlyMap<string, {width: number; height: number}>,
    ) => void;
    recovery?: RecoveryRecord<G>;
    prepared?: PreparedSnapshot<G>;
  });
  readonly scope: CollaborationScope;
  doc: Y.Doc;
  readonly confirmed: CommittedState;
  readonly head: Readonly<Omit<CommittedState, 'update'>>;
  readonly hasPendingIntent: boolean;
  readonly pendingRootMove: string | undefined;
  unconfirmedPlacements(): ReadonlyMap<string, {x: number; y: number}>;
  canMergePeerPositions(
    positions: ReadonlyMap<string, unknown>,
    field?: 'placement' | 'size',
  ): boolean;
  readonly snapshot: CanvasSnapshot<G>;
  /** Local projection token. Only the immediately preceding row edit can be read incrementally. */
  readonly projectionRevision: number;
  nodeChangesSince(
    revision: number,
  ): {slot: number; node: G['nodes'][number]}[] | undefined;
  readonly committedSnapshot: CanvasSnapshot<G>;
  readonly inFlight: FrozenUpdate | null;
  readonly acceptedReceipt: DurableReceipt | null;
  readonly recoverySources: RecoverySource<G>[];
  readonly recoverySelection: RecoverySelection | null;
  readonly automaticReplayAttempts: number;
  readonly pending: Uint8Array[];
  readonly sealed: RecoveryRecord<G>['sealed'];
  readonly forms: Record<string, unknown>;
  readonly textDrafts: Record<string, CanvasTextDraft>;
  readonly control: ControlCommand | null;
  readonly status: 'CLEAN' | 'DIRTY' | 'SAVING' | 'UNKNOWN' | 'REJECTED';
  readonly protected: boolean;
  readonly parallelSubmission: boolean;
  readonly journalError: unknown;
  readonly generation: number;
  readonly closed: boolean;
  fitMedia(
    baseSeq: string,
    sizes: ReadonlyMap<string, {width: number; height: number}>,
  ): boolean;
  /** A supplied pointer-down base protects later drops against unseen competing placements. */
  moveNodes(
    moves: ReadonlyMap<string, {x: number; y: number}>,
    baseSeq?: string,
  ): boolean;
  change(
    after: CanvasSnapshot<G>,
    before?: CanvasSnapshot<G>,
    baseSeq?: string,
  ): void;
  retainRejectedChange(
    after: CanvasSnapshot<G>,
    before: CanvasSnapshot<G>,
    reason: string,
  ): void;
  prepareReviewedChange(
    after: CanvasSnapshot<G>,
    before?: CanvasSnapshot<G>,
  ): Promise<() => void>;
  setForms(forms: Record<string, unknown>): void;
  readonly text: CanvasTextBindings;
  setTextDraft(
    nodeId: string,
    document: CanvasTextDraft | null,
    source?: G['nodes'][number],
  ): void;
  setControl(control: ControlCommand | null): void;
  applyRecovery(
    sourceId: string,
    selected: import('./recovery.js').RecoveryField[],
  ): Promise<void>;
  retainSourceText(
    scope: CollaborationScope,
    nodeId: string,
    document: CanvasTextDraft | null,
    source?: G['nodes'][number],
    sourceId?: string,
  ): boolean;
  discardRecoverySource(sourceId: string): Promise<void>;
  releaseResolvedSources(retainedIds?: string[]): boolean;
  retainDetachedText(
    record: RecoveryRecord<G>,
    nodeId: string,
    document: CanvasTextDraft | null,
    sourceNode?: G['nodes'][number],
  ): string | undefined;
  record(): RecoveryRecord<G>;
  persist(): Promise<RecoveryRecord<G>>;
  protect(): Promise<boolean>;
  archiveFor(
    initial: CommittedState,
    current: () => boolean,
    originalOutcome?: 'NOT_FOUND',
  ): Promise<RecoveryRecord<G> | undefined>;
  flush(options?: {
    automatic?: boolean;
    queryOnly?: boolean;
  }): Promise<DurableReceipt | null>;
  receive(update: CommittedUpdate, persist?: boolean): Promise<void>;
  destroy(): void;
}
