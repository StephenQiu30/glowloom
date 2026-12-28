import {CanvasTextBindings} from './text-bindings.js';
import * as Y from 'yjs';
import {readAppendedNodes} from '../document/reader.js';
import type {
  CanvasGraphShape,
  CanvasRestoration,
  CanvasSnapshot,
  CanvasTextDraft,
} from '../../types/model.js';
import type {RecoveryField} from '../../types/recovery.js';
import type {
  CollaborationScope,
  CommittedState,
  CommittedUpdate,
  ControlCommand,
  DurableReceipt,
  FrozenUpdate,
  JournalWriter,
  PatchWriter,
  PositionRecord,
  RecoveryRecord,
  RecoverySelection,
  RecoverySource,
  SemanticIntent,
  SessionTransport,
} from '../../types/session.js';
import {
  applyCanvasChanges,
  applyMediaSizes,
  applyNodePositions,
  applyRecoveredCanvasChanges,
  mediaFitOrigin,
  readCanvasDocument,
  readContentNodes,
  readLayoutNodes,
  reviewedCanvasOrigin,
} from '../document/model.js';
import {
  base64 as binary,
  sha256 as hash,
  unbase64 as decode,
} from '../protocol/binary.js';
import {
  acknowledgeIntents,
  applyReadableIntents,
  trackIntents,
} from './intents.js';
import {
  archiveRecovery,
  planRecovery,
  recoveryFields,
  settleRecovery,
} from './recovery.js';

type MediaSizes = ReadonlyMap<string, {width: number; height: number}>;
type RootDrop = {
  id: string;
  position: {x: number; y: number};
  capturedBase: string | undefined;
};
type LayoutField = 'placement' | 'size';
const layoutField = (tx: Y.Transaction) =>
  tx.changed.values().next().value?.has('size') ? 'size' : 'placement';

const REMOTE = Symbol('committed');
const maxPositionTail = 128;
const maxFoldedBytes = 256 * 1024;
const maxFoldedBase64 = Math.ceil(maxFoldedBytes / 3) * 4;
const problem = (code: string): Error => Object.assign(new Error(code), {code});
const SCOPE_KEYS = [
  'origin',
  'actorKey',
  'canvasId',
  'sessionId',
  'epoch',
] as const;

// A staged join owns both replicas until the synchronous constructor adopts
// them. Never expose a half-loaded document to observers or the draft journal.
const takeReplicas = Symbol('takeReplicas');
type PreparedSnapshot<G extends CanvasGraphShape> = {
  readSnapshot(): CanvasSnapshot<G>;
  [takeReplicas](update: string): {
    committed: Y.Doc;
    doc: Y.Doc;
    snapshot: CanvasSnapshot<G>;
  };
  destroy(): void;
};

/** One optimistic document and one committed document; no unaccepted cross-tab channel. */
export class CollaborationSession<
  G extends CanvasGraphShape = CanvasGraphShape,
> {
  readonly scope: CollaborationScope;
  private readonly storage: 'journal' | 'memory';
  private readonly journal: Pick<
    JournalWriter<G>,
    'put' | 'clear' | 'positions'
  >;
  private readonly allowParallelDraftWrite: boolean;
  private hasRestoredPending: boolean;
  private parallelUpdate: FrozenUpdate | null = null;
  private readonly transport: SessionTransport;
  private readonly changed: (
    session: CollaborationSession<G>,
    protection?: Promise<boolean> | null,
    positions?: ReadonlyMap<string, {x: number; y: number}>,
    historyPositions?: ReadonlyMap<string, {x: number; y: number}>,
    mediaSizes?: MediaSizes,
  ) => void;
  private current: Omit<CommittedState, 'update'>;
  private encoded: CommittedState | undefined;
  get head(): Readonly<Omit<CommittedState, 'update'>> {
    return this.current;
  }
  // Most delta consumers need only revision metadata. Materialize the full
  // binary lazily for recovery, never while applying an ordinary peer move.
  get confirmed(): CommittedState {
    return (this.encoded ??= {
      ...this.current,
      update: binary(Y.encodeStateAsUpdate(this.committed)),
    });
  }
  pending: Uint8Array[];
  private pendingBaseSeq: string | undefined;
  private editBaseSeq: string | undefined;
  private lastAcceptedUpdate: string | undefined;
  inFlight: FrozenUpdate | null;
  acceptedReceipt: DurableReceipt | null;
  recoverySources: RecoverySource<G>[];
  recoverySelection: RecoverySelection | null;
  private intents: SemanticIntent[];
  private inFlightIntents: SemanticIntent[];
  automaticReplayAttempts: number;
  sealed: RecoveryRecord<G>['sealed'];
  forms: Record<string, unknown>;
  textDrafts: Record<string, CanvasTextDraft>;
  control: ControlCommand | null;
  status: 'CLEAN' | 'DIRTY' | 'SAVING' | 'UNKNOWN' | 'REJECTED';
  protected: boolean;
  closed: boolean;
  generation: number;
  private persistence: Promise<void>;
  private refreshPositionLog = false;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private positionLog:
    | {
        put: PatchWriter<G>;
        tail: string[];
        baseVector: Uint8Array;
      }
    | undefined;
  private committed: Y.Doc;
  doc: Y.Doc;
  private observedSnapshot!: CanvasSnapshot<G>;
  private revision = 0;
  private contentSlots: number[] | undefined;
  private receivedLayout:
    | {
        field: 'size' | 'placement';
        before: CanvasSnapshot<G>;
        after: CanvasSnapshot<G>;
        slots: readonly number[];
      }
    | undefined;
  private inTransaction = false;
  private confirmedGraph: CanvasSnapshot<G> | undefined;
  // These proofs live only in this session. A restored queue or a snapshot
  // must use ordinary recovery, even if its visible result looks identical.
  // A proof only for a contiguous batch of pointer drops on one ungrouped
  // node. An undo, form edit, restore, grouping or mixed batch invalidates it.
  private dropping: RootDrop | undefined;
  private pendingDrop: RootDrop | undefined;
  private pendingPositions: Map<string, RootDrop['position']> | undefined;
  // A drag back to the start leaves Yjs clocks but no semantic intent.
  // Preserve its touched ID for incremental journaling and disjoint peer
  // merges only. Never fabricate a conflict/replay intent for a net no-op.
  private readonly frozenDropIds = new WeakMap<FrozenUpdate, string>();
  private readonly onDocumentReplaced?: (
    session: CollaborationSession<G>,
  ) => void;
  private localLayout: {bytes: Uint8Array; field: LayoutField} | undefined;
  private committedLayout: {from: string; field: LayoutField} | undefined;
  private submittingLayout: LayoutField | undefined;
  private echoedSubmission:
    | {
        request: FrozenUpdate;
        commitSeq: string;
        contentRevision: string;
        graphHash: string;
        update: string;
        projection: CanvasSnapshot<G> | undefined;
      }
    | undefined;
  private flushing: Promise<DurableReceipt | null> | null = null;
  journalError: unknown;

  /** Only for a fresh join. The host can paint, cancel, or revoke access
   * between stages. Recovery still replays onto its own confirmed base. */
  static async prepareSnapshot<G extends CanvasGraphShape>(
    update: string,
    resume: () => Promise<boolean>,
  ): Promise<PreparedSnapshot<G> | undefined> {
    if (!(await resume())) return;
    const bytes = decode(update);
    const committed = new Y.Doc();
    const doc = new Y.Doc();
    let owned = true;
    const destroy = (): undefined => {
      if (!owned) return;
      owned = false;
      committed.destroy();
      doc.destroy();
    };
    try {
      Y.applyUpdate(committed, bytes);
      if (!(await resume())) return destroy();
      Y.applyUpdate(doc, new Uint8Array(bytes));
      if (!(await resume())) return destroy();
      const snapshot = readCanvasDocument<G>(doc);
      if (!(await resume())) return destroy();
      return {
        // Build the initial editor projection between frames without exposing
        // either mutable replica, or letting the view mutate the write base.
        readSnapshot() {
          if (!owned) throw problem('INVALID_SNAPSHOT');
          return structuredClone(snapshot);
        },
        [takeReplicas](expected) {
          if (!owned || expected !== update) throw problem('INVALID_SNAPSHOT');
          owned = false;
          return {committed, doc, snapshot};
        },
        destroy,
      };
    } catch (error) {
      destroy();
      throw error;
    }
  }

  constructor({
    scope,
    initial,
    journal,
    storage = 'journal',
    allowParallelDraftWrite = false,
    transport,
    changed = () => {},
    onDocumentReplaced,
    recovery,
    prepared,
  }: {
    scope: Omit<CollaborationScope, 'epoch'>;
    initial: CommittedState;
    journal?: Pick<JournalWriter<G>, 'put' | 'clear' | 'positions'>;
    storage?: 'journal' | 'memory';
    allowParallelDraftWrite?: boolean;
    transport: SessionTransport;
    onDocumentReplaced?: (session: CollaborationSession<G>) => void;
    changed?: (
      session: CollaborationSession<G>,
      protection?: Promise<boolean> | null,
      positions?: ReadonlyMap<string, {x: number; y: number}>,
      historyPositions?: ReadonlyMap<string, {x: number; y: number}>,
      mediaSizes?: MediaSizes,
    ) => void;
    recovery?: RecoveryRecord<G> | null;
    prepared?: PreparedSnapshot<G>;
  }) {
    this.scope = Object.freeze({...scope, epoch: initial.epoch});
    if (storage !== 'memory' && !journal) throw problem('JOURNAL_REQUIRED');
    this.storage = storage;
    this.journal = journal as Pick<
      JournalWriter<G>,
      'put' | 'clear' | 'positions'
    >;
    this.allowParallelDraftWrite = allowParallelDraftWrite;
    this.hasRestoredPending = !!recovery?.pending.length;
    this.transport = transport;
    this.changed = changed;
    if (onDocumentReplaced) this.onDocumentReplaced = onDocumentReplaced;
    const {update, ...head} = initial;
    this.current = head;
    this.encoded = {...head, update};
    this.pending = [];
    this.inFlight = null;
    this.acceptedReceipt = structuredClone(recovery?.acceptedReceipt ?? null);
    this.recoverySources = structuredClone(recovery?.recoverySources ?? []);
    this.recoverySelection = structuredClone(
      recovery?.recoverySelection ?? null,
    );
    this.intents = structuredClone(recovery?.intents ?? []);
    this.inFlightIntents = structuredClone(recovery?.inFlightIntents ?? []);
    this.automaticReplayAttempts = recovery?.automaticReplayAttempts ?? 0;
    this.sealed = null;
    this.forms = recovery?.forms ?? {};
    this.textDrafts = recovery?.textDrafts ?? {};
    this.control = recovery?.control ?? null;
    this.status = 'CLEAN';
    this.protected = false;
    this.closed = false;
    this.generation = recovery?.generation ?? 0;
    this.persistence = Promise.resolve();
    const loaded = recovery
      ? undefined
      : prepared?.[takeReplicas](initial.update);
    this.committed = loaded?.committed ?? new Y.Doc();
    this.doc = loaded?.doc ?? new Y.Doc();
    try {
      // Both documents start from the same authoritative bytes. Keep the
      // buffers independent without re-encoding a whole document on join.
      if (!loaded) {
        const initialBytes = decode(initial.update);
        Y.applyUpdate(this.committed, initialBytes);
        Y.applyUpdate(this.doc, new Uint8Array(initialBytes));
      }
      if (recovery) {
        if (
          recovery.version !== 2 ||
          SCOPE_KEYS.some(key => recovery.scope[key] !== this.scope[key]) ||
          recovery.confirmed.epoch !== initial.epoch
        ) {
          throw problem('RECOVERY_SCOPE_CHANGED');
        }
        this.inFlight = recovery.inFlight;
        this.pending = recovery.pending.map(decode);
        if (this.pending.length) {
          this.pendingBaseSeq =
            recovery.pendingBaseSeq ?? recovery.confirmed.commitSeq;
        }
        this.lastAcceptedUpdate = this.acceptedReceipt?.updateId;
        this.sealed = recovery.sealed;
        if (this.recoverySelection && !this.inFlight && !this.pending.length) {
          this.recoverySelection = null;
        }
        if (this.sealed?.originalRejected) this.inFlight = null;
        if (this.inFlight && !this.sealed) {
          Y.applyUpdate(this.doc, decode(this.inFlight.update));
        }
        if (!this.sealed) {
          for (const update of this.pending) Y.applyUpdate(this.doc, update);
        }
        this.status = this.sealed
          ? this.inFlight
            ? 'UNKNOWN'
            : 'REJECTED'
          : this.inFlight
            ? 'UNKNOWN'
            : this.pending.length || Object.keys(this.textDrafts).length
              ? 'DIRTY'
              : 'CLEAN';
      }
    } catch (error) {
      this.text.clear();
      this.doc.destroy();
      this.committed.destroy();
      throw error;
    }
    // The delta and its receipt can carry the same Yjs update. Invalidate
    // only when the committed document actually integrates a change.
    this.committed.on('update', (_, __, doc, tx) => {
      const before = this.confirmedGraph;
      const field = layoutField(tx);
      const slots: number[] = [];
      const next = before && readLayoutNodes(doc, tx, before, field, slots);
      this.confirmedGraph =
        next ?? (before && this.readContent(doc, tx, before, slots, true));
      if (
        !before ||
        !next ||
        (field === 'placement' && !movedPositions(before, next, slots))
      )
        this.committedLayout = undefined;
      else if (this.committedLayout?.field !== field)
        this.committedLayout = {field, from: this.current.commitSeq};
    });
    this.watch(loaded?.snapshot);
    // Row updates are copy-on-write. Recovery can replay unconfirmed
    // local inputs, in which case its projection must remain separate.
    if (!recovery) this.confirmedGraph = this.observedSnapshot;
    if (this.storage === 'journal' && this.journal.positions) {
      this.refreshPositionLog = true;
      if (!recovery) this.resetPositionLog();
    }
  }

  private resetPositionLog() {
    if (!this.journal.positions || this.closed || this.hasPendingIntent) return;
    if (!this.observedSnapshot.graph.nodes.length) return;
    const put = this.journal.positions({...this.confirmed}, this.snapshot);
    if (put)
      this.positionLog = {
        put,
        tail: [],
        baseVector: Y.encodeStateVector(this.committed),
      };
    else this.refreshPositionLog = false;
  }

  private readContent(
    doc: Y.Doc,
    tx: Y.Transaction,
    before: CanvasSnapshot<G>,
    slots: number[],
    remote: boolean,
  ) {
    const after =
      readContentNodes(doc, tx, before, slots) ??
      (remote ? readAppendedNodes(doc, tx, before, slots) : undefined);
    if (after && this.positionLog) {
      const put = this.positionLog.put;
      // A binary delta alone cannot prove that the resulting JSON is safe
      // to persist. Validate confirmed and optimistic rows separately.
      if (
        !put.acceptNodes?.(
          structuredClone(slots.map(i => after.graph.nodes[i]!)),
        )
      )
        this.positionLog = undefined;
    }
    return after;
  }

  get projectionRevision() {
    return this.revision;
  }

  nodeChangesSince(
    revision: number,
  ): {slot: number; node: G['nodes'][number]}[] | undefined {
    if (revision === this.revision) return [];
    if (revision !== this.revision - 1 || !this.contentSlots) return;
    return this.contentSlots.map(slot => ({
      slot,
      node: structuredClone(this.observedSnapshot.graph.nodes[slot]!),
    }));
  }

  freshDocument(): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.committed));
    return doc;
  }

  watch(initial?: CanvasSnapshot<G>): void {
    this.observedSnapshot = initial ?? readCanvasDocument<G>(this.doc);
    this.revision++;
    this.contentSlots = undefined;
    this.inTransaction = false;
    this.doc.on('beforeAllTransactions', () => {
      this.inTransaction = true;
    });
    this.doc.on('afterAllTransactions', () => {
      this.inTransaction = false;
    });
    this.doc.on('update', (update, origin, doc, transaction) => {
      if (this.closed) return;
      const before = this.observedSnapshot;
      const slots: number[] = [];
      const field = layoutField(transaction);
      const layout = readLayoutNodes(doc, transaction, before, field, slots);
      const content =
        !layout &&
        this.readContent(doc, transaction, before, slots, origin === REMOTE);
      const after = layout || content || readCanvasDocument<G>(doc);
      this.observedSnapshot = after;
      this.revision++;
      this.contentSlots = content ? slots : undefined;
      if (!layout && !content) this.positionLog = undefined;
      if (origin === REMOTE) {
        if (layout) this.receivedLayout = {before, after, slots, field};
        return;
      }
      this.generation++;
      if (origin === reviewedCanvasOrigin) {
        this.inFlightIntents = trackIntents(
          [],
          before,
          after,
          this.generation,
        ).map(intent => ({...intent, originalOnly: true}));
      } else {
        const baseSeq = this.editBaseSeq ?? this.current.commitSeq;
        if (
          this.pendingBaseSeq === undefined ||
          BigInt(baseSeq) < BigInt(this.pendingBaseSeq)
        ) {
          this.pendingBaseSeq = baseSeq;
        }
        const bytes = new Uint8Array(update);
        const drop = this.dropping;
        const placements =
          layout && field === 'placement' && origin === 'local-canvas'
            ? movedPositions(before, after, slots)
            : undefined;
        if (!this.pending.length || !placements)
          this.pendingPositions = placements;
        else if (this.pendingPositions)
          for (const [id, p] of placements) this.pendingPositions.set(id, p);
        this.pendingDrop =
          drop &&
          (!this.pending.length || this.pendingDrop?.id === drop.id) &&
          placements?.has(drop.id)
            ? drop
            : undefined;
        this.pending.push(bytes);
        this.localLayout =
          layout &&
          this.pending.length === 1 &&
          (field === 'placement' ? placements : origin === mediaFitOrigin)
            ? {bytes, field}
            : undefined;
        this.intents = trackIntents(
          this.intents,
          before,
          after,
          this.generation,
          layout ? {field, slots} : content ? {slots} : undefined,
        );
        // A decode is repeatable from the current reference. Keep the
        // immutable original until its outcome is known, but never replay
        // an obsolete size over a newer placement, asset or manual resize.
        if (origin === mediaFitOrigin)
          for (const intent of this.intents)
            if (
              intent.generation === this.generation &&
              intent.collection === 'nodes' &&
              intent.field === 'size'
            )
              intent.originalOnly = true;
      }
      this.protected = false;
      if (this.status === 'CLEAN') this.status = 'DIRTY';
      // Undo may skip a superseded change. Only use coordinates actually
      // emitted by the local Yjs transaction, never a desired stack value.
      if (layout && field === 'placement' && origin instanceof Y.UndoManager)
        this.changed(
          this,
          undefined,
          undefined,
          movedPositions(before, after, slots),
        );
      else if (layout && field === 'size' && origin === mediaFitOrigin)
        this.changed(
          this,
          undefined,
          undefined,
          undefined,
          fittedSizes(after, slots),
        );
      else this.changed(this);
    });
  }

  get snapshot(): CanvasSnapshot<G> {
    // An observer invoked from a live Yjs transaction must see its latest
    // writes, even before the update event. Outside it we already have a
    // complete immutable projection. Keep caller mutations isolated.
    return this.inTransaction || !this.observedSnapshot
      ? readCanvasDocument<G>(this.doc)
      : structuredClone(this.observedSnapshot);
  }

  private readCommitted(): CanvasSnapshot<G> {
    return (this.confirmedGraph ??= readCanvasDocument<G>(this.committed));
  }

  get committedSnapshot(): CanvasSnapshot<G> {
    return structuredClone(this.readCommitted());
  }

  get parallelSubmission(): boolean {
    return (
      this.parallelUpdate !== null &&
      this.inFlight === this.parallelUpdate &&
      !this.sealed
    );
  }

  fitMedia(
    baseSeq: string,
    sizes: ReadonlyMap<string, {width: number; height: number}>,
  ): boolean {
    if (
      this.closed ||
      this.status !== 'CLEAN' ||
      this.hasPendingIntent ||
      baseSeq !== this.current.commitSeq
    )
      return false;
    return applyMediaSizes(this.doc, sizes);
  }

  moveNodes(
    moves: ReadonlyMap<string, {x: number; y: number}>,
    baseSeq?: string,
  ): boolean {
    if (this.closed || this.sealed || this.status === 'REJECTED')
      throw problem('RECOVERY_REQUIRED');
    this.editBaseSeq = baseSeq;
    const entry = moves.size === 1 ? moves.entries().next().value : undefined;
    this.dropping = entry
      ? {id: entry[0], position: {...entry[1]}, capturedBase: baseSeq}
      : undefined;
    try {
      return applyNodePositions(this.doc, moves);
    } finally {
      this.dropping = undefined;
      this.editBaseSeq = undefined;
    }
  }

  change(
    after: CanvasSnapshot<G>,
    before = this.snapshot,
    baseSeq?: string,
  ): void {
    if (this.closed || this.sealed || this.status === 'REJECTED') {
      throw problem('RECOVERY_REQUIRED');
    }
    this.editBaseSeq = baseSeq;
    try {
      applyCanvasChanges(this.doc, before, after);
    } finally {
      this.editBaseSeq = undefined;
    }
  }

  retainRejectedChange(
    after: CanvasSnapshot<G>,
    before: CanvasSnapshot<G>,
    reason: string,
  ): void {
    if (this.closed || this.sealed) throw problem('RECOVERY_REQUIRED');
    if (this.recoverySources.length >= 16) {
      throw problem('RECOVERY_SOURCE_BUDGET');
    }
    const intents = trackIntents([], before, after, this.generation + 1);
    if (!intents.length) return;
    this.generation++;
    this.recoverySources.push({
      id: crypto.randomUUID(),
      generation: this.generation,
      scope: this.scope,
      confirmed: structuredClone(this.confirmed),
      sealed: {
        reason,
        snapshot: structuredClone(after),
        inFlight: null,
        pending: [],
        intents,
      },
      forms: {},
      textDrafts: {},
      textGenerations: {},
      locations: {},
    });
    this.protected = false;
    this.changed(this);
  }

  /** Prepare an isolated delta so the journal first sees it with its final hash and fence. */
  async prepareReviewedChange(
    after: CanvasSnapshot<G>,
    before = this.snapshot,
  ): Promise<() => void> {
    const {generation} = this;
    const {epoch, commitSeq} = this.current;
    const requireBaseline = (): void => {
      if (
        this.closed ||
        this.sealed ||
        this.status !== 'CLEAN' ||
        this.inFlight ||
        this.pending.length ||
        this.generation !== generation ||
        this.current.epoch !== epoch ||
        this.current.commitSeq !== commitSeq
      ) {
        throw problem('REVIEW_STALE');
      }
    };
    requireBaseline();
    const preview = this.freshDocument();
    const updates: Uint8Array[] = [];
    try {
      preview.once('update', (update: Uint8Array) => updates.push(update));
      applyCanvasChanges(preview, before, after);
    } finally {
      preview.destroy();
    }
    const [update] = updates;
    if (!update) throw problem('REVIEW_CHANGE_EMPTY');
    const request = this.freezeUpdate(update, commitSeq);
    request.payloadHash = await hash(update);
    return () => {
      requireBaseline();
      this.inFlight = request;
      this.acceptedReceipt = null;
      this.automaticReplayAttempts = 0;
      Y.applyUpdate(this.doc, update, reviewedCanvasOrigin);
    };
  }

  record(): RecoveryRecord<G> {
    return structuredClone({
      ...this.recordFields(),
      confirmed: this.confirmed,
      snapshot: this.observedSnapshot,
    });
  }

  private recordFields(): Omit<RecoveryRecord<G>, 'confirmed' | 'snapshot'> {
    const preparing =
      this.inFlight && !this.inFlight.payloadHash ? this.inFlight : null;
    const preparingBase = preparing?.guard?.baseSeq;
    const pendingBaseSeq =
      preparingBase !== undefined &&
      (this.pendingBaseSeq === undefined ||
        BigInt(preparingBase) < BigInt(this.pendingBaseSeq))
        ? preparingBase
        : this.pendingBaseSeq;
    let intents = this.intents;
    if (preparing) {
      const all = [...this.inFlightIntents, ...this.intents];
      intents = trackIntents(
        [],
        this.readCommitted(),
        applyReadableIntents(this.observedSnapshot, all),
        this.generation,
      );
      // Before the digest exists we persist one pending batch. Rebuilding
      // the semantic intent must retain which size was automatic. A later
      // manual resize, even of the same asset, supersedes that distinction.
      const sizes = new Map(
        all
          .filter(i => i.collection === 'nodes' && i.field === 'size')
          .map(i => [i.id, i.originalOnly]),
      );
      for (const intent of intents)
        if (
          intent.collection === 'nodes' &&
          intent.field === 'size' &&
          sizes.get(intent.id)
        )
          intent.originalOnly = true;
    }
    return {
      version: 2,
      generation: this.generation,
      scope: this.scope,

      inFlight: preparing ? null : this.inFlight,
      acceptedReceipt: this.acceptedReceipt,
      recoverySources: this.recoverySources,
      recoverySelection:
        preparing && this.recoverySelection
          ? {...this.recoverySelection, updateId: null}
          : this.recoverySelection,
      intents,
      inFlightIntents: preparing ? [] : this.inFlightIntents,
      automaticReplayAttempts: this.automaticReplayAttempts,
      pending: [
        ...(preparing ? [preparing.update] : []),
        ...this.pending.map(binary),
      ],
      ...(pendingBaseSeq === undefined ? {} : {pendingBaseSeq}),
      sealed: this.sealed,
      forms: this.forms,
      textDrafts: this.textDrafts,
      control: this.control,
      updatedAt: Date.now(),
    };
  }

  setForms(forms: Record<string, unknown>): void {
    this.forms = structuredClone(forms);
    this.generation++;
    this.protected = false;
    this.changed(this);
  }

  readonly text = new CanvasTextBindings(this);
  setTextDraft(
    nodeId: string,
    document: CanvasTextDraft | null,
    source?: G['nodes'][number],
  ): void {
    if (this.closed) return;
    const snapshot = this.snapshot;
    const exists = snapshot.graph.nodes.some(node => node.id === nodeId);
    if (!document && !exists && !Object.hasOwn(this.textDrafts, nodeId)) return;
    if (
      JSON.stringify(this.textDrafts[nodeId] ?? null) ===
      JSON.stringify(document)
    ) {
      return;
    }
    if (document) this.textDrafts[nodeId] = structuredClone(document);
    else delete this.textDrafts[nodeId];
    if (!exists && document) {
      this.sealed ??= {
        reason: 'REMOTE_DELETED',
        snapshot,
        inFlight: this.inFlight,
        pending: this.pending.map(binary),
        nodeIds: [nodeId],
      };
      const readable = this.sealed.snapshot.graph.nodes;
      const old = readable.findIndex(node => node.id === nodeId);
      const node = old >= 0 ? readable[old] : source;
      if (node) {
        const retained = {
          ...structuredClone(node),
          textDocument: structuredClone(document),
        };
        if (old >= 0) readable[old] = retained;
        else readable.push(retained);
      }
      if (!this.inFlight) this.status = 'REJECTED';
    } else if (this.status === 'CLEAN' && document) {
      this.status = 'DIRTY';
    } else if (
      this.status === 'DIRTY' &&
      !this.pending.length &&
      !this.inFlight &&
      !Object.keys(this.textDrafts).length
    ) {
      this.status = 'CLEAN';
    }
    this.generation++;
    this.protected = false;
    this.changed(this);
  }

  async persist(): Promise<RecoveryRecord<G>> {
    const generation = this.generation;
    const record = this.record();
    const write = this.persistence
      .catch(() => undefined)
      .then(() =>
        this.storage === 'memory' ? undefined : this.journal.put(record),
      );
    this.persistence = write;
    await write;
    if (!this.closed && generation === this.generation) this.protected = true;
    return record;
  }

  setControl(control: ControlCommand | null): void {
    this.control = structuredClone(control);
    this.generation++;
    this.protected = false;
    this.changed(this);
  }

  async applyRecovery(
    sourceId: string,
    selected: RecoveryField[],
  ): Promise<void> {
    if (
      this.closed ||
      this.sealed ||
      this.status !== 'CLEAN' ||
      this.control ||
      this.recoverySelection ||
      Object.keys(this.forms).length ||
      Object.keys(this.textDrafts).length
    ) {
      throw problem('RECOVERY_REQUIRED');
    }
    const source = this.recoverySources.find(value => value.id === sourceId);
    if (!source) throw problem('RECOVERY_SOURCE_MISSING');
    const field = selected[0];
    const target =
      source.sealed.reviewPlacement &&
      selected.length === 1 &&
      field?.field === 'placement' &&
      !field.copyRequired &&
      field.targetId === field.id
        ? field.id
        : undefined;
    const baseline = () =>
      target ? nodeBaseline(this.observedSnapshot, target) : this.snapshot;
    const before = baseline();
    const allocations: Record<string, string> = {};
    // A rejected creation never allocated its ID on the server. Rebuild a new
    // causal update, retaining identity only inside that same epoch.
    if (
      source.scope.epoch === this.current.epoch &&
      source.sealed.originalRejected === true
    ) {
      for (const intent of source.sealed.intents ?? []) {
        if (
          intent.field !== 'entity' ||
          intent.before.exists ||
          !intent.after.exists ||
          (intent.collection !== 'nodes' &&
            intent.collection !== 'connections') ||
          before.graph[intent.collection].some(
            entity => entity.id === intent.id,
          )
        ) {
          continue;
        }
        allocations[
          intent.collection === 'connections'
            ? `connection:${intent.id}`
            : intent.id
        ] = intent.id;
      }
    }
    const plan = planRecovery(source, before, selected, allocations);
    this.recoverySelection = {...plan.selection, forms: plan.forms};
    this.generation++;
    try {
      if (!(await this.protect())) throw this.journalError;
    } catch (error) {
      this.recoverySelection = null;
      throw error;
    }
    // Recheck the reviewed fields and the local queue after asynchronous
    // protection so a background retry cannot absorb a new local transaction.
    try {
      if (
        this.closed ||
        this.status !== 'CLEAN' ||
        this.inFlight ||
        this.pending.length ||
        this.control ||
        this.sealed
      ) {
        throw problem('RECOVERY_REVIEW_CHANGED');
      }
      const current = baseline();
      const latest = planRecovery(
        source,
        current,
        selected,
        plan.selection.locations,
      );
      if (target) {
        const moves = movedPositions(
          current,
          {
            ...current,
            graph: {...current.graph, nodes: latest.snapshot.graph.nodes},
          },
          [0],
        );
        if (
          !moves ||
          !moves.has(target) ||
          !applyNodePositions(this.doc, moves)
        )
          throw problem('RECOVERY_REVIEW_CHANGED');
      } else {
        applyRecoveredCanvasChanges(this.doc, current, latest.snapshot);
      }
    } catch (error) {
      this.recoverySelection = null;
      await this.protect();
      throw error;
    }
    if (!this.pending.length) {
      this.forms = {...this.forms, ...plan.forms};
      this.recoverySources = settleRecovery(
        this.recoverySources,
        this.recoverySelection,
        [],
        true,
      );
      this.recoverySelection = null;
      this.generation++;
    }
    if (!(await this.protect())) throw this.journalError;
    this.changed(this);
  }

  retainSourceText(
    scope: CollaborationScope,
    nodeId: string,
    document: CanvasTextDraft | null,
    sourceNode?: G['nodes'][number],
    sourceId?: string,
  ): boolean {
    if (this.closed || !document) return false;
    const source = this.recoverySources.find(
      value =>
        (!sourceId || value.id === sourceId) &&
        SCOPE_KEYS.every(key => value.scope[key] === scope[key]),
    );
    if (!source) return false;
    if (
      JSON.stringify(source.textDrafts[nodeId]) === JSON.stringify(document)
    ) {
      return true;
    }
    source.textDrafts[nodeId] = structuredClone(document);
    source.textGenerations ??= {};
    source.textGenerations[nodeId] = ++this.generation;
    if (
      !source.sealed.snapshot.graph.nodes.some(node => node.id === nodeId) &&
      sourceNode
    ) {
      source.sealed.snapshot.graph.nodes.push(structuredClone(sourceNode));
    }
    this.protected = false;
    this.changed(this);
    return true;
  }

  retainDetachedText(
    record: RecoveryRecord<G>,
    nodeId: string,
    document: CanvasTextDraft | null,
    sourceNode?: G['nodes'][number],
  ): string | undefined {
    if (
      this.closed ||
      !document ||
      record.inFlight ||
      record.control ||
      !(['origin', 'actorKey', 'canvasId'] as const).every(
        key => record.scope[key] === this.scope[key],
      )
    ) {
      return undefined;
    }
    const existing = this.recoverySources.find(source =>
      SCOPE_KEYS.every(key => source.scope[key] === record.scope[key]),
    );
    if (existing) {
      this.retainSourceText(
        record.scope,
        nodeId,
        document,
        sourceNode,
        existing.id,
      );
      return existing.id;
    }
    if (this.recoverySources.length >= 16) return undefined;
    const detached = structuredClone(record);
    detached.recoverySources = [];
    detached.recoverySelection = null;
    detached.textDrafts[nodeId] = structuredClone(document);
    if (
      sourceNode &&
      !detached.snapshot.graph.nodes.some(node => node.id === nodeId)
    ) {
      detached.snapshot.graph.nodes.push(structuredClone(sourceNode));
    }
    const source = archiveRecovery(detached, this.confirmed).recoverySources[0];
    if (!source) return undefined;
    source.textGenerations[nodeId] = ++this.generation;
    this.recoverySources.push(source);
    this.protected = false;
    this.changed(this);
    return source.id;
  }

  async discardRecoverySource(sourceId: string): Promise<void> {
    if (this.closed || this.recoverySelection?.sourceId === sourceId) {
      throw problem('ORIGINAL_UNCONFIRMED');
    }
    const previous = this.recoverySources;
    this.recoverySources = previous.filter(value => value.id !== sourceId);
    this.generation++;
    try {
      if (!(await this.protect())) throw this.journalError;
    } catch (error) {
      this.recoverySources = previous;
      throw error;
    }
    this.changed(this);
  }

  releaseResolvedSources(retainedIds: string[] = []): boolean {
    const retained = new Set(retainedIds);
    const next = this.recoverySources.filter(
      source =>
        retained.has(source.id) ||
        this.recoverySelection?.sourceId === source.id ||
        recoveryFields(source, source.sealed.snapshot).length,
    );
    if (next.length === this.recoverySources.length) return false;
    this.recoverySources = next;
    this.generation++;
    this.protected = false;
    return true;
  }

  /** Preserve edits made while a replacement baseline is being journaled. */
  async archiveFor(
    initial: CommittedState,
    current: () => boolean,
    originalOutcome?: 'NOT_FOUND',
  ): Promise<RecoveryRecord<G> | undefined> {
    this.text.capture();
    while (!this.closed && current()) {
      const record = this.record();
      if (originalOutcome) {
        record.sealed = {
          ...(record.sealed ?? {
            reason: 'ORIGINAL_NOT_FOUND',
            snapshot: record.snapshot,
            inFlight: record.inFlight,
            pending: record.pending,
            intents: [...record.inFlightIntents, ...record.intents],
          }),
          originalOutcome,
        };
        record.inFlight = null;
        record.acceptedReceipt = null;
      }
      const recovery = archiveRecovery(record, initial);

      if (this.storage === 'journal') await this.journal.put(recovery);
      if (this.closed || !current()) return;
      this.text.capture();
      if (record.generation === this.generation && !this.closed && current())
        return recovery;
    }
  }

  async flush(
    options: {automatic?: boolean; queryOnly?: boolean} = {},
  ): Promise<DurableReceipt | null> {
    if (this.flushing) return this.flushing;
    const operation = this.send(options);
    this.flushing = operation;
    try {
      return await operation;
    } finally {
      this.flushing = null;
      this.parallelUpdate = null;
      this.submittingLayout = undefined;
    }
  }

  get hasPendingIntent(): boolean {
    return !!(
      this.inFlight ||
      this.sealed ||
      this.control ||
      this.pending.length ||
      this.intents.length ||
      this.inFlightIntents.length ||
      this.recoverySources.length ||
      this.recoverySelection ||
      this.acceptedReceipt ||
      Object.keys(this.forms).length ||
      Object.keys(this.textDrafts).length
    );
  }

  // The SDK can legitimately squash a round trip into an empty net diff.
  // Only an unsubmitted batch of explicit, ungrouped moves can restate its
  // absolute destination after reconnect. Never infer this from a snapshot.
  unconfirmedPlacements(): ReadonlyMap<string, RootDrop['position']> {
    if (
      !this.pending.length ||
      !this.pendingPositions ||
      this.closed ||
      this.sealed ||
      this.status === 'REJECTED'
    )
      return new Map();
    return structuredClone(this.pendingPositions);
  }

  private onlyNodeIntents(): boolean {
    return (
      !this.sealed &&
      !this.control &&
      !this.acceptedReceipt &&
      !this.recoverySources.length &&
      !this.recoverySelection &&
      !Object.keys(this.forms).length &&
      !Object.keys(this.textDrafts).length &&
      (!!(this.inFlightIntents.length || this.intents.length) ||
        (!!(this.pending.length || this.inFlight) &&
          (!this.pending.length || !!this.pendingDrop) &&
          (!this.inFlight || this.frozenDropIds.has(this.inFlight)))) &&
      [...this.inFlightIntents, ...this.intents].every(
        i => i.collection === 'nodes' && i.field !== 'entity',
      )
    );
  }

  private onlyLayoutIntents(
    other?: ReadonlyMap<string, unknown>,
    field?: LayoutField,
  ): boolean {
    return (
      this.onlyNodeIntents() &&
      [...this.inFlightIntents, ...this.intents].every(
        i =>
          (i.field === 'placement' || i.field === 'size') &&
          (!other?.has(i.id) ||
            (field === 'size' && i.field === 'placement') ||
            (field === 'placement' &&
              i.field === 'size' &&
              i.originalOnly === true)),
      )
    );
  }

  // Another writer can move a different node while our receipt is pending.
  // The local optimistic position remains part of the rendered document.
  canMergePeerPositions(
    positions: ReadonlyMap<string, unknown>,
    field: LayoutField = 'placement',
  ): boolean {
    if (this.status === 'CLEAN') return !this.hasPendingIntent;
    const original = this.inFlight && this.frozenDropIds.get(this.inFlight);
    if (
      field === 'placement' &&
      ((this.pending.length &&
        this.pendingPositions &&
        [...positions.keys()].some(id => this.pendingPositions!.has(id))) ||
        (original && positions.has(original)))
    )
      return false;
    // A lost ACK also leaves the confirmed base intact. Only this live
    // page can prove which placements the immutable request touched.
    const resolvingDrop =
      this.status === 'UNKNOWN' &&
      field === 'placement' &&
      !!original &&
      (!this.pending.length || !!this.pendingPositions);
    return (
      (this.status === 'DIRTY' || this.status === 'SAVING' || resolvingDrop) &&
      this.onlyLayoutIntents(positions, field)
    );
  }

  private journalWrite(): (() => Promise<void>) | undefined {
    const journal = this.journal;
    if (!this.hasPendingIntent) {
      if (this.storage === 'memory') return async () => {};
      if (journal?.clear) {
        // A full edit or a long burst invalidates the shared base. Replace it
        // only after a quiet period, never in the release/ACK event.
        if (this.refreshPositionLog && !this.positionLog && !this.closed) {
          clearTimeout(this.refreshTimer);
          this.refreshTimer = setTimeout(() => this.resetPositionLog(), 400);
        }
        const generation = this.generation;
        return () => journal.clear!(this.scope, generation);
      }
    }
    const log = this.positionLog;
    const review =
      this.recoverySources.length === 1 &&
      this.recoverySources[0]?.sealed.reviewPlacement &&
      !this.control &&
      !this.sealed &&
      !this.acceptedReceipt &&
      !Object.keys(this.forms).length &&
      !Object.keys(this.textDrafts).length &&
      [...this.intents, ...this.inFlightIntents].every(
        i => i.field === 'placement',
      );
    if (
      !log ||
      (!review && !this.inFlight && !this.pending.length) ||
      (this.inFlight && this.inFlight.update.length > 12000) ||
      this.pending.length +
        (this.inFlight && !this.inFlight.payloadHash ? 1 : 0) >
        128 ||
      this.pending.some(delta => delta.byteLength > 8192) ||
      (!review && !this.onlyNodeIntents())
    )
      return;
    const patch = structuredClone({
      ...this.recordFields(),
      confirmed: this.current,
      tail: log.tail,
    });
    return () => log.put(patch);
  }

  async protect(): Promise<boolean> {
    try {
      const write = this.journalWrite();
      if (write) {
        const generation = this.generation;
        const pending = this.persistence.catch(() => undefined).then(write);
        this.persistence = pending;
        await pending;
        if (!this.closed && generation === this.generation)
          this.protected = true;
      } else await this.persist();
      this.journalError = null;
      return true;
    } catch (error) {
      this.protected = false;
      this.journalError = error;
      return false;
    }
  }

  private freezeUpdate(
    update: Uint8Array,
    reviewSeq?: string,
    baseSeq = this.current.commitSeq,
  ): FrozenUpdate {
    return {
      epoch: this.current.epoch,
      sessionId: this.scope.sessionId,
      updateId: crypto.randomUUID(),
      update: binary(update),
      payloadHash: '',
      guard: {
        baseSeq,
        ...(this.lastAcceptedUpdate
          ? {afterUpdateId: this.lastAcceptedUpdate}
          : {}),
      },
      ...(reviewSeq === undefined ? {} : {reviewSeq}),
    };
  }

  // A competing drop can arrive between two releases. Hold the local
  // destination only while both batches prove the same root translation.
  get pendingRootMove(): string | undefined {
    const intent = this.inFlightIntents[0];
    const guard = this.inFlight?.guard;
    if (
      this.submittingLayout === 'placement' &&
      guard &&
      (!this.pending.length ||
        (this.pendingDrop?.id === intent?.id &&
          this.intents.every(
            i => i.field === 'placement' && i.id === intent?.id,
          ))) &&
      this.inFlightIntents.length === 1 &&
      intent?.field === 'placement' &&
      this.onlyLayoutIntents() &&
      this.committedLayout?.field === 'placement' &&
      BigInt(this.committedLayout.from) <= BigInt(guard.baseSeq) &&
      BigInt(guard.baseSeq) < BigInt(this.current.commitSeq)
    )
      return intent.id;
    return undefined;
  }

  // A root translation and an automatic fit touch different Y.Map keys,
  // but intentionally share the server's geometry guard. After an explicit
  // rejection, a contiguous run of just the other key proves that all
  // original targets, preimages, file bindings and parents still match.
  // Reuse their exact Yjs items in ONE new request against the observed head.
  // The authority rechecks everything, including races after this check.
  private confirmedLayoutConflict(
    error: unknown,
    request: FrozenUpdate,
    field: LayoutField | undefined,
  ) {
    if (
      !field ||
      !request.guard ||
      request.reviewSeq !== undefined ||
      this.sealed ||
      this.closed ||
      this.inFlight !== request ||
      !this.committedLayout ||
      (this.committedLayout.field === field && !this.pendingRootMove) ||
      BigInt(this.committedLayout.from) > BigInt(request.guard.baseSeq) ||
      BigInt(request.guard.baseSeq) >= BigInt(this.current.commitSeq) ||
      !this.onlyLayoutIntents() ||
      !this.inFlightIntents.length ||
      !this.inFlightIntents.every(
        i =>
          i.field === field &&
          (field === 'size' ? i.originalOnly === true : !i.originalOnly),
      ) ||
      !this.intents.every(i => i.field === 'placement')
    )
      return false;
    const rejected = error as {
      definitive?: boolean;
      originalOutcome?: string;
      receipt?: DurableReceipt & {status: string; code?: string};
    };
    const receipt = rejected?.receipt;
    return (
      rejected?.definitive === true &&
      rejected.originalOutcome === 'REJECTED' &&
      receipt?.status === 'rejected' &&
      receipt.code === 'FIELD_CONFLICT' &&
      receipt.updateId === request.updateId &&
      receipt.payloadHash === request.payloadHash &&
      receipt.epoch === request.epoch &&
      receipt.epoch === this.current.epoch &&
      receipt.commitSeq === this.current.commitSeq &&
      receipt.contentRevision === this.current.contentRevision &&
      receipt.graphHash === this.current.graphHash
    );
  }

  async send({
    automatic = false,
    queryOnly = false,
  }: {
    automatic?: boolean;
    queryOnly?: boolean;
  } = {}): Promise<DurableReceipt | null> {
    if (this.closed || this.status === 'REJECTED') {
      throw problem('RECOVERY_REQUIRED');
    }
    if (Object.keys(this.textDrafts).length && !this.inFlight) {
      throw problem('UNAPPLIED_TEXT');
    }
    const unknown = this.status === 'UNKNOWN';
    const fresh = !this.inFlight && !this.hasRestoredPending;
    const layout =
      fresh && this.pendingDrop
        ? 'placement'
        : fresh &&
            this.pending.length === 1 &&
            this.localLayout?.bytes === this.pending[0]
          ? this.localLayout?.field
          : undefined;
    if (!this.inFlight) {
      if (!this.pending.length) return null;
      this.hasRestoredPending = false;
      const pending = this.pending.splice(0);
      const drop = fresh && this.pendingDrop;
      this.pendingDrop = undefined;
      this.pendingPositions = undefined;
      this.localLayout = undefined;
      this.acceptedReceipt = null;
      this.inFlightIntents = structuredClone(this.intents);
      this.intents = [];
      this.automaticReplayAttempts = 0;
      const update = Y.mergeUpdates(pending);
      // Install the frozen batch before awaiting hashing; subsequent edits stay pending.
      this.inFlight = this.freezeUpdate(
        update,
        this.recoverySelection ? this.current.commitSeq : undefined,
        this.pendingBaseSeq,
      );
      if (drop) this.frozenDropIds.set(this.inFlight, drop.id);
      this.pendingBaseSeq = undefined;
      if (this.recoverySelection && !this.recoverySelection.updateId) {
        this.recoverySelection.updateId = this.inFlight.updateId;
      }
      this.inFlight.payloadHash = await hash(update);
    }
    if (this.closed) return null;
    let request = this.inFlight;
    this.submittingLayout = layout;
    const parallel =
      this.allowParallelDraftWrite &&
      fresh &&
      !unknown &&
      !queryOnly &&
      !this.sealed &&
      !this.recoverySelection;
    if (parallel) {
      // An older journal write may contain the same edits without the frozen identity.
      this.generation++;
      this.protected = false;
    }
    // A fresh edit already has its pending journal write. Enqueue the
    // frozen-identity write in the same turn without cloning the whole
    // graph in front of WebSocket.send. Recovery and replays still wait.
    const protection = parallel
      ? Promise.resolve().then(() => this.protect())
      : this.protect();
    if (!parallel && !(await protection) && this.recoverySelection) {
      throw problem('RECOVERY_UNPROTECTED');
    }
    if (this.closed) return null;
    if (parallel) this.parallelUpdate = request;
    this.status = 'SAVING';
    this.changed(this, protection);
    let acknowledged = false;
    let phase: 'QUERY' | 'SUBMIT' = unknown ? 'QUERY' : 'SUBMIT';
    try {
      let receipt = this.acceptedReceipt;
      if (unknown && !receipt) {
        for (const delay of automatic ? [0, 1000, 2000] : [0]) {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay));
          if (this.closed) return null;
          receipt = await this.transport.query(request);
          if (receipt) break;
        }
      }
      if (!receipt) {
        if (this.sealed || queryOnly) throw problem('ORIGINAL_UNCONFIRMED');
        if (unknown && automatic) {
          if (this.automaticReplayAttempts >= 2) throw problem('REPLAY_BUDGET');
          this.automaticReplayAttempts++;
          this.generation++;
          this.protected = false;
          if (!(await this.protect())) throw problem('RECOVERY_UNPROTECTED');
          if (this.closed) return null;
        }
        phase = 'SUBMIT';
        try {
          receipt = await this.transport.submit(structuredClone(request));
        } catch (error) {
          if (!this.confirmedLayoutConflict(error, request, layout))
            throw error;
          const target = this.pendingRootMove;
          if (target) {
            // The verified peer head already contains the winning position.
            // A rejected local Yjs clock must never leak into a later edit.
            // Keep only the losing node for review, reusing the same room,
            // committed document and durable journal base.
            const confirmed = this.readCommitted();
            const snapshot = nodeBaseline(confirmed, target);
            if (!snapshot.graph.nodes.length) throw error;
            const later = this.pending.length ? this.pendingDrop : undefined;
            // A later absolute command can be rebuilt. A gesture bound to
            // the old screen must keep its guard, even after multiple drops.
            // Retain the first preimage and only the final desired position.
            const review =
              later?.capturedBase !== undefined &&
              BigInt(later.capturedBase) < BigInt(this.current.commitSeq);
            const intents = review
              ? this.inFlightIntents.map(intent => ({
                  ...intent,
                  generation: this.generation,
                  after: {exists: true, value: {position: later.position}},
                }))
              : this.inFlightIntents;
            const doc = this.freshDocument();
            const {unapplied} = acknowledgeIntents([], intents, snapshot);
            this.generation++;
            this.recoverySources =
              (!later || review) && unapplied.length
                ? [
                    {
                      id: crypto.randomUUID(),
                      scope: this.scope,
                      generation: this.generation,
                      confirmed: {...this.current},
                      sealed: {
                        reason: 'FIELD_CONFLICT',
                        originalRejected: true,
                        reviewPlacement: true,
                        snapshot: applyReadableIntents(snapshot, intents),
                        intents,
                        inFlight: request,
                        pending: [],
                      },
                      forms: {},
                      textDrafts: {},
                      textGenerations: {},
                      locations: {},
                    },
                  ]
                : [];
            this.inFlight = null;
            this.inFlightIntents = [];
            this.submittingLayout = undefined;
            this.echoedSubmission = undefined;
            this.parallelUpdate = null;
            this.status = 'CLEAN';
            this.protected = false;
            this.text.clear();
            this.doc.destroy();
            this.doc = doc;
            this.watch(confirmed);
            this.onDocumentReplaced?.(this);
            if (later) {
              // The rejected Yjs items are causal predecessors of all the
              // old pending bytes. Only an unguarded or fresh command
              // can be recreated on the verified head.
              this.intents = [];
              this.pending = [];
              this.pendingDrop = undefined;
              this.localLayout = undefined;
              this.pendingBaseSeq = undefined;
              this.lastAcceptedUpdate = undefined;
              this.pendingPositions = undefined;
              if (!review)
                this.moveNodes(
                  new Map([[target, later.position]]),
                  this.current.commitSeq,
                );
            }
            const protection = this.protect();
            this.changed(this, protection);
            await protection;
            return null;
          }
          request = {
            ...request,
            updateId: crypto.randomUUID(),
            guard: {baseSeq: this.current.commitSeq},
          };
          this.inFlight = request;
          this.submittingLayout = undefined;
          this.echoedSubmission = undefined;
          this.parallelUpdate = null;
          this.generation++;
          this.protected = false;
          if (this.closed) return null;
          const write = this.protect();
          this.changed(this, write);
          if (!(await write)) throw problem('RECOVERY_UNPROTECTED');
          if (this.closed) return null;
          if (this.sealed) throw problem('ORIGINAL_UNCONFIRMED');
          receipt = await this.transport.submit(structuredClone(request));
        }
      }
      if (this.closed) return null;
      if (
        receipt.updateId !== request.updateId ||
        receipt.epoch !== request.epoch ||
        receipt.payloadHash !== request.payloadHash
      ) {
        throw problem('INVALID_RECEIPT');
      }
      const update = receipt.update ?? request.update;
      // A bounded resume may also contain later peer edits. Only the exact
      // causal update, sequence, revision and hash can prove this receipt.
      const echo = this.echoedSubmission;
      const verifiedEcho =
        echo?.request === request &&
        echo.commitSeq === receipt.commitSeq &&
        echo.update === update &&
        echo.contentRevision === receipt.contentRevision &&
        echo.graphHash === receipt.graphHash;
      const prefix = verifiedEcho ? echo.projection : undefined;
      if (
        !verifiedEcho ||
        (!prefix && this.current.commitSeq !== receipt.commitSeq)
      ) {
        await this.receive({...receipt, update}, false);
      }
      this.echoedSubmission = undefined;
      acknowledged = true;
      this.acceptedReceipt = structuredClone(receipt);
      this.lastAcceptedUpdate = receipt.updateId;
      const restoration = this.pendingRestoration();
      if (
        restoration &&
        restoration.epoch === receipt.epoch &&
        BigInt(restoration.sourceCommitSeq) + 1n === BigInt(receipt.commitSeq)
      ) {
        // Only this exact original receipt can prove a single accepted causal predecessor.
        this.doc.transact(
          () =>
            this.doc.getMap('canvas').set('restoration', {
              ...restoration,
              sourceCommitSeq: receipt.commitSeq,
            }),
          'local-restoration',
        );
      }
      let projection: CanvasSnapshot | undefined =
        prefix ?? this.readCommitted();
      let verified = true;
      if (
        !prefix &&
        this.inFlightIntents.length &&
        BigInt(this.current.commitSeq) > BigInt(receipt.commitSeq)
      ) {
        try {
          projection = await this.transport.confirmedSnapshot?.(receipt);
          if (!projection) verified = false;
        } catch {
          verified = false;
        }
        if (this.closed) return receipt;
      }
      if (this.inFlight === request) this.inFlight = null;
      this.acceptedReceipt = null;
      const meaning =
        verified && projection
          ? acknowledgeIntents(this.intents, this.inFlightIntents, projection)
          : {
              pending: structuredClone(this.intents),
              unapplied: structuredClone(this.inFlightIntents),
            };
      this.intents = meaning.pending;
      this.inFlightIntents = [];
      if (this.recoverySelection?.updateId === request.updateId) {
        const selection = this.recoverySelection;
        this.recoverySources = settleRecovery(
          this.recoverySources,
          selection,
          meaning.unapplied,
          verified,
        );
        if (verified) {
          const unresolved = new Set(
            meaning.unapplied.map(value =>
              JSON.stringify([value.collection, value.id, value.field]),
            ),
          );
          const appliedForms = Object.fromEntries(
            Object.entries(selection.forms ?? {}).filter(
              ([id]) =>
                !unresolved.has(JSON.stringify(['nodes', id, 'entity'])),
            ),
          );
          this.forms = {...this.forms, ...appliedForms};
        }
        const selectedKeys = new Set(
          selection.mappings.map(value => value.targetKey),
        );
        // A losing explicit recovery stays in its source; it is never rebased and submitted again automatically.
        meaning.unapplied = meaning.unapplied.filter(
          value =>
            !selectedKeys.has(
              JSON.stringify([value.collection, value.id, value.field]),
            ),
        );
        this.recoverySelection = null;
      }
      if (meaning.unapplied.length) {
        const retained = [...meaning.unapplied, ...meaning.pending];
        this.sealed ??= {
          reason: verified ? 'UNAPPLIED_FIELDS' : 'INTENT_PROOF_UNAVAILABLE',
          snapshot: applyReadableIntents(this.snapshot, retained),
          inFlight: null,
          pending: this.pending.map(binary),
        };
        this.sealed.intents = retained;
      }
      if (this.sealed) {
        this.sealed.originalOutcome = 'COMMITTED';
        this.sealed.originalReceipt = structuredClone(receipt);
      }
      this.status = this.sealed
        ? 'REJECTED'
        : this.pending.length || Object.keys(this.textDrafts).length
          ? 'DIRTY'
          : 'CLEAN';
      this.generation++;
      this.protected = false;
      if (parallel && !this.sealed) {
        this.changed(this, this.protect());
        return receipt;
      }
      await this.protect();
      if (this.sealed && this.protected) {
        this.text.clear();
        this.doc.destroy();
        this.doc = this.freshDocument();
        this.pending = [];
        this.pendingBaseSeq = undefined;
        this.intents = [];
        this.watch();
        await this.protect();
      }
      this.changed(this);
      return receipt;
    } catch (error) {
      if (this.closed) throw error;
      if (acknowledged) {
        this.changed(this);
        throw error;
      }
      const rejection = error as {
        definitive?: boolean;
        code?: string;
        originalOutcome?: string;
      };
      if (
        rejection.definitive &&
        (phase === 'SUBMIT' || rejection.originalOutcome === 'REJECTED')
      ) {
        // Persist the entire dependent chain before discarding its CRDT client identity.
        this.sealed ??= {
          reason: rejection.code ?? 'REJECTED_UPDATE',
          snapshot: applyReadableIntents(this.snapshot, [
            ...this.inFlightIntents,
            ...this.intents,
          ]),
          intents: structuredClone([...this.inFlightIntents, ...this.intents]),
          inFlight: this.inFlight,
          pending: this.pending.map(binary),
        };
        this.sealed.failureReason = rejection.code ?? 'REJECTED_UPDATE';
        this.sealed.originalRejected =
          !unknown || rejection.originalOutcome === 'REJECTED';
        this.status = this.sealed.originalRejected ? 'REJECTED' : 'UNKNOWN';
        if (await this.protect()) {
          this.text.clear();
          this.doc.destroy();
          this.doc = this.freshDocument();
          this.pending = [];
          this.pendingBaseSeq = undefined;
          this.intents = [];
          this.inFlightIntents = [];
          if (this.sealed.originalRejected) this.inFlight = null;
          this.watch();
        }
      } else {
        this.status = 'UNKNOWN';
      }
      this.changed(this);
      throw error;
    }
  }

  private async preserveDeletedNodes(
    local: CanvasSnapshot<G>,
    previous: CanvasSnapshot<G>,
  ): Promise<boolean> {
    const alive = new Set(
      this.readCommitted().graph.nodes.map(node => node.id),
    );
    const previousNodes = new Map(
      previous.graph.nodes.map(node => [node.id, node]),
    );
    const restoration = this.pendingRestoration();
    const privateIntents = [...this.inFlightIntents, ...this.intents];
    const privateNodes = new Set(
      privateIntents
        .filter(
          intent =>
            intent.collection === 'nodes' &&
            (intent.field !== 'entity' || intent.after.exists),
        )
        .map(intent => intent.id),
    );
    const lost = local.graph.nodes.filter(
      node =>
        previousNodes.has(node.id) &&
        !alive.has(node.id) &&
        !restoration?.nodes.includes(node.id) &&
        (this.textDrafts[node.id] ||
          privateNodes.has(node.id) ||
          JSON.stringify(previousNodes.get(node.id)) !== JSON.stringify(node)),
    );
    if (lost.length) {
      const readable = applyReadableIntents(local, privateIntents);
      this.sealed ??= {
        reason: 'REMOTE_DELETED',
        snapshot: {
          ...readable,
          graph: {
            ...readable.graph,
            nodes: readable.graph.nodes.map(node =>
              this.textDrafts[node.id]
                ? {
                    ...node,
                    textDocument: structuredClone(this.textDrafts[node.id]),
                  }
                : node,
            ),
          },
        },
        intents: structuredClone(privateIntents),
        inFlight: this.inFlight,
        pending: this.pending.map(binary),
        nodeIds: lost.map(node => node.id),
      };
      if (!this.inFlight) this.status = 'REJECTED';
      // Keep the readable preimage before Yjs is allowed to GC a deleted shared subtree.
      await this.protect();
    }
    return lost.length > 0;
  }

  async receive(message: CommittedUpdate, persist = true): Promise<void> {
    if (this.closed) return;
    if (message.epoch !== this.current.epoch) throw problem('EPOCH_CHANGED');
    const incoming = BigInt(message.commitSeq);
    const current = BigInt(this.current.commitSeq);
    if (incoming > current + 1n && !message.snapshot) {
      throw problem('RESYNC_REQUIRED');
    }
    const update = decode(message.update);
    const local = this.observedSnapshot;
    const previous = this.readCommitted();
    Y.applyUpdate(this.committed, update, REMOTE);
    if (
      message.snapshot ||
      incoming !== current + 1n ||
      previous === this.confirmedGraph ||
      this.committed.store.pendingStructs ||
      this.committed.store.pendingDs
    )
      this.committedLayout = undefined;
    if (this.positionLog && previous !== this.confirmedGraph) {
      // Extend an immutable base only with complete, checked node edits.
      const log = this.positionLog;
      const appended =
        this.confirmedGraph &&
        this.confirmedGraph.graph.nodes.length > previous.graph.nodes.length;
      if (
        !this.confirmedGraph ||
        message.snapshot ||
        update.length > (appended ? maxFoldedBytes : 8192) ||
        incoming !== current + 1n ||
        this.committed.store.pendingStructs ||
        this.committed.store.pendingDs
      ) {
        this.positionLog = undefined;
      } else if (
        log.tail.length >= maxPositionTail ||
        (update.length > 8192 && log.tail.length)
      ) {
        // Only the first entry may be larger than a regular position delta.
        // Continuous drags may never leave an idle window for a new Blob.
        // Fold only the confirmed clocks since its creation. Pending local
        // changes and the exact in-flight request stay separate.
        const folded = Y.encodeStateAsUpdate(this.committed, log.baseVector);
        if (folded.byteLength > maxFoldedBytes) this.positionLog = undefined;
        else log.tail = [binary(folded)];
      } else log.tail.push(message.update);
    }
    this.encoded = undefined;
    if (incoming >= current) {
      this.current = {
        ...this.current,
        commitSeq: message.commitSeq,
        contentRevision: message.contentRevision,
        graphHash: message.graphHash,
      };
    }
    this.generation++;
    // Only a structural change invalidates the placement index. A
    // duplicate ACK or a translation cannot remove a local subtree.
    const lost =
      !this.confirmedGraph &&
      (await this.preserveDeletedNodes(local, previous));
    Y.applyUpdate(this.doc, update, REMOTE);
    const layout = this.receivedLayout;
    this.receivedLayout = undefined;
    if (message.snapshot) this.echoedSubmission = undefined;
    else if (
      this.inFlight &&
      incoming === current + 1n &&
      !this.committed.store.pendingStructs &&
      !this.committed.store.pendingDs
    ) {
      // The server can normalize the submitted bytes. The author-only id
      // locates a possible prefix, never an acknowledgement. flush still
      // checks the canonical bytes, sequence, revision and graph hash.
      const exactMove =
        this.frozenDropIds.has(this.inFlight) &&
        (message.ownUpdateId !== undefined
          ? message.ownUpdateId === this.inFlight.updateId
          : message.update === this.inFlight.update);
      if (exactMove || !this.echoedSubmission?.projection)
        this.echoedSubmission = {
          request: this.inFlight,
          commitSeq: message.commitSeq,
          contentRevision: message.contentRevision,
          graphHash: message.graphHash,
          update: message.update,
          // Confirmed rows are copy-on-write. Keep at most one reference to
          // the approved graph, without decoding or cloning the full scene.
          projection: exactMove ? this.confirmedGraph : undefined,
        };
    }
    this.generation++;
    // The caller owns the final write for a delta batch or a receipt. Do not
    // persist the intermediate state with the previous in-flight identity.
    const protection = persist ? this.protect() : null;
    if (protection) await protection;
    if (
      layout?.before === local &&
      layout.after === this.observedSnapshot &&
      !message.snapshot &&
      !lost
    ) {
      if (layout.field === 'size')
        this.changed(
          this,
          protection,
          undefined,
          undefined,
          fittedSizes(layout.after, layout.slots),
        );
      else
        this.changed(
          this,
          protection,
          movedPositions(local, layout.after, layout.slots),
        );
    } else this.changed(this, protection);
  }

  destroy(): void {
    this.closed = true;
    clearTimeout(this.refreshTimer);
    this.positionLog = undefined;
    this.text.clear();
    this.doc.destroy();
    this.committed.destroy();
  }

  pendingRestoration(): CanvasRestoration | null {
    const current = this.doc
      .getMap<CanvasRestoration>('canvas')
      .get('restoration');
    const committed = this.committed
      .getMap<CanvasRestoration>('canvas')
      .get('restoration');
    return current && current.id !== committed?.id ? current : null;
  }
}

// Never publish references to the mutable Yjs document or to the baseline.
function fittedSizes(
  after: CanvasSnapshot,
  slots: readonly number[],
): MediaSizes {
  const sizes = new Map<string, {width: number; height: number}>();
  for (const i of slots) {
    const node = after.graph.nodes[i]! as {
      id: string;
      width: number;
      height: number;
    };
    sizes.set(node.id, {width: node.width, height: node.height});
  }
  return sizes;
}

// Only a proven placement may use this observer.
// Never expose live snapshot objects, even to a position-only observer.
function nodeBaseline<G extends CanvasGraphShape>(
  current: CanvasSnapshot<G>,
  id: string,
): CanvasSnapshot<G> {
  const node = current.graph.nodes.find(n => n.id === id);
  return {
    title: current.title,
    graph: {...current.graph, nodes: node ? [node] : [], connections: []},
  };
}

function movedPositions(
  before: CanvasSnapshot,
  after: CanvasSnapshot,
  slots: readonly number[],
) {
  if (before.graph.connections !== after.graph.connections) return;
  const moves = new Map<string, {x: number; y: number}>();
  for (const i of slots) {
    const node = after.graph.nodes[i]!;
    const old = before.graph.nodes[i];
    if (old === node) continue;
    if (
      !old ||
      old.id !== node.id ||
      ('parentId' in old &&
        old.parentId !== undefined &&
        old.parentId !== null) ||
      ('parentId' in node &&
        node.parentId !== undefined &&
        node.parentId !== null)
    )
      return;
    const position = 'position' in node ? node.position : undefined;
    if (
      !position ||
      typeof position !== 'object' ||
      !('x' in position) ||
      !('y' in position) ||
      typeof position.x !== 'number' ||
      typeof position.y !== 'number'
    )
      return;
    moves.set(node.id, {x: position.x, y: position.y});
  }
  return moves.size ? moves : undefined;
}

// Rebuild the same frozen, detached recovery record only after an interrupted
// session. Preserve its request identity and never resubmit during decoding.
export function restorePositionRecord<G extends CanvasGraphShape>(
  base: string,
  record: PositionRecord<G>,
): RecoveryRecord<G> {
  const {tail, confirmed, ...rest} = record;
  if (
    !Array.isArray(rest.pending) ||
    (!rest.inFlight &&
      !rest.pending.length &&
      !(
        rest.recoverySources?.length === 1 &&
        rest.recoverySources[0]?.sealed?.reviewPlacement
      )) ||
    !Array.isArray(tail) ||
    tail.length > maxPositionTail ||
    rest.pending.length > maxPositionTail ||
    base.length > 12 * 1024 * 1024 ||
    (rest.inFlight && rest.inFlight.update.length > 12000) ||
    [...tail, ...rest.pending].some(
      (delta, i) =>
        typeof delta !== 'string' ||
        !delta ||
        delta.length > (i === 0 && tail.length ? maxFoldedBase64 : 12000),
    )
  )
    throw problem('INVALID_POSITION_RECORD');
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, decode(base));
    for (const delta of tail) Y.applyUpdate(doc, decode(delta));
    const update = tail.length ? binary(Y.encodeStateAsUpdate(doc)) : base;
    if (rest.inFlight) Y.applyUpdate(doc, decode(rest.inFlight.update));
    for (const delta of rest.pending) Y.applyUpdate(doc, decode(delta));
    return {
      ...rest,
      confirmed: {...confirmed, update},
      snapshot: readCanvasDocument<G>(doc),
    };
  } finally {
    doc.destroy();
  }
}
