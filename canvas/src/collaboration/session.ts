import * as Y from 'yjs';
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
  RecoveryRecord,
  RecoverySelection,
  RecoverySource,
  SemanticIntent,
  SessionTransport,
} from '../../types/session.js';
import {
  applyCanvasChanges,
  applyRecoveredCanvasChanges,
  readCanvasDocument,
  readMovedNodes,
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

const REMOTE = Symbol('committed');
const problem = (code: string): Error => Object.assign(new Error(code), {code});
const SCOPE_KEYS = [
  'origin',
  'actorKey',
  'canvasId',
  'sessionId',
  'epoch',
] as const;

/** One optimistic document and one committed document; no unaccepted cross-tab channel. */
export class CollaborationSession<
  G extends CanvasGraphShape = CanvasGraphShape,
> {
  readonly scope: CollaborationScope;
  private readonly storage: 'journal' | 'memory';
  private readonly journal: Pick<JournalWriter<G>, 'put'>;
  private readonly allowParallelDraftWrite: boolean;
  private hasRestoredPending: boolean;
  private parallelUpdate: FrozenUpdate | null = null;
  private readonly transport: SessionTransport;
  private readonly changed: (
    session: CollaborationSession<G>,
    protection?: Promise<boolean> | null,
  ) => void;
  confirmed: CommittedState;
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
  private committed: Y.Doc;
  doc: Y.Doc;
  private observedSnapshot!: CanvasSnapshot<G>;
  private inTransaction = false;
  private confirmedGraph: CanvasSnapshot<G> | undefined;
  private echoedSubmission:
    {request: FrozenUpdate; commitSeq: string; update: string} | undefined;
  private flushing: Promise<DurableReceipt | null> | null = null;
  journalError: unknown;

  constructor({
    scope,
    initial,
    journal,
    storage = 'journal',
    allowParallelDraftWrite = false,
    transport,
    changed = () => {},
    recovery,
  }: {
    scope: Omit<CollaborationScope, 'epoch'>;
    initial: CommittedState;
    journal?: Pick<JournalWriter<G>, 'put'>;
    storage?: 'journal' | 'memory';
    allowParallelDraftWrite?: boolean;
    transport: SessionTransport;
    changed?: (
      session: CollaborationSession<G>,
      protection?: Promise<boolean> | null,
    ) => void;
    recovery?: RecoveryRecord<G> | null;
  }) {
    this.scope = Object.freeze({...scope, epoch: initial.epoch});
    if (storage !== 'memory' && !journal) throw problem('JOURNAL_REQUIRED');
    this.storage = storage;
    this.journal = journal as Pick<JournalWriter<G>, 'put'>;
    this.allowParallelDraftWrite = allowParallelDraftWrite;
    this.hasRestoredPending = !!recovery?.pending.length;
    this.transport = transport;
    this.changed = changed;
    this.confirmed = {...initial};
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
    this.committed = new Y.Doc();
    try {
      Y.applyUpdate(this.committed, decode(initial.update));
    } catch (error) {
      this.committed.destroy();
      throw error;
    }
    this.doc = this.freshDocument();
    try {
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
      this.doc.destroy();
      this.committed.destroy();
      throw error;
    }
    // The delta and its receipt can carry the same Yjs update. Invalidate
    // only when the committed document actually integrates a change.
    this.committed.on('update', (_, __, doc, tx) => {
      this.confirmedGraph =
        this.confirmedGraph && readMovedNodes(doc, tx, this.confirmedGraph);
    });
    this.watch();
  }

  freshDocument(): Y.Doc {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.committed));
    return doc;
  }

  watch(): void {
    this.observedSnapshot = readCanvasDocument<G>(this.doc);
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
      const after =
        readMovedNodes(doc, transaction, before) ?? readCanvasDocument<G>(doc);
      this.observedSnapshot = after;
      if (origin === REMOTE) return;
      this.generation++;
      if (origin === reviewedCanvasOrigin) {
        this.inFlightIntents = trackIntents(
          [],
          before,
          after,
          this.generation,
        ).map(intent => ({...intent, originalOnly: true}));
      } else {
        const baseSeq = this.editBaseSeq ?? this.confirmed.commitSeq;
        if (
          this.pendingBaseSeq === undefined ||
          BigInt(baseSeq) < BigInt(this.pendingBaseSeq)
        ) {
          this.pendingBaseSeq = baseSeq;
        }
        this.pending.push(new Uint8Array(update));
        this.intents = trackIntents(
          this.intents,
          before,
          after,
          this.generation,
        );
      }
      this.protected = false;
      if (this.status === 'CLEAN') this.status = 'DIRTY';
      this.changed(this);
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
    const {epoch, commitSeq} = this.confirmed;
    const requireBaseline = (): void => {
      if (
        this.closed ||
        this.sealed ||
        this.status !== 'CLEAN' ||
        this.inFlight ||
        this.pending.length ||
        this.generation !== generation ||
        this.confirmed.epoch !== epoch ||
        this.confirmed.commitSeq !== commitSeq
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
    const preparing =
      this.inFlight && !this.inFlight.payloadHash ? this.inFlight : null;
    const preparingBase = preparing?.guard?.baseSeq;
    const pendingBaseSeq =
      preparingBase !== undefined &&
      (this.pendingBaseSeq === undefined ||
        BigInt(preparingBase) < BigInt(this.pendingBaseSeq))
        ? preparingBase
        : this.pendingBaseSeq;
    return structuredClone({
      version: 2,
      generation: this.generation,
      scope: this.scope,
      confirmed: {
        ...this.confirmed,
      },
      inFlight: preparing ? null : this.inFlight,
      acceptedReceipt: this.acceptedReceipt,
      recoverySources: this.recoverySources,
      recoverySelection:
        preparing && this.recoverySelection
          ? {...this.recoverySelection, updateId: null}
          : this.recoverySelection,
      intents: preparing
        ? trackIntents(
            [],
            this.readCommitted(),
            applyReadableIntents(this.observedSnapshot, [
              ...this.inFlightIntents,
              ...this.intents,
            ]),
            this.generation,
          )
        : this.intents,
      inFlightIntents: preparing ? [] : this.inFlightIntents,
      automaticReplayAttempts: this.automaticReplayAttempts,
      pending: [
        ...(preparing ? [preparing.update] : []),
        ...this.pending.map(binary),
      ],
      ...(pendingBaseSeq === undefined ? {} : {pendingBaseSeq}),
      // The outer structuredClone isolates the journal from future edits.
      snapshot: this.observedSnapshot,
      sealed: this.sealed,
      forms: this.forms,
      textDrafts: this.textDrafts,
      control: this.control,
      updatedAt: Date.now(),
    });
  }

  setForms(forms: Record<string, unknown>): void {
    this.forms = structuredClone(forms);
    this.generation++;
    this.protected = false;
    this.changed(this);
  }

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
    const before = this.snapshot;
    const allocations: Record<string, string> = {};
    // A rejected creation never allocated its ID on the server. Rebuild a new
    // causal update, retaining identity only inside that same epoch.
    if (
      source.scope.epoch === this.confirmed.epoch &&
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
      await this.persist();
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
      const latest = planRecovery(
        source,
        this.snapshot,
        selected,
        plan.selection.locations,
      );
      applyRecoveredCanvasChanges(this.doc, this.snapshot, latest.snapshot);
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
      await this.persist();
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
    }
  }

  async protect(): Promise<boolean> {
    try {
      await this.persist();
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
    baseSeq = this.confirmed.commitSeq,
  ): FrozenUpdate {
    return {
      epoch: this.confirmed.epoch,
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
    if (!this.inFlight) {
      if (!this.pending.length) return null;
      this.hasRestoredPending = false;
      const pending = this.pending.splice(0);
      this.acceptedReceipt = null;
      this.inFlightIntents = structuredClone(this.intents);
      this.intents = [];
      this.automaticReplayAttempts = 0;
      const update = Y.mergeUpdates(pending);
      // Install the frozen batch before awaiting hashing; subsequent edits stay pending.
      this.inFlight = this.freezeUpdate(
        update,
        this.recoverySelection ? this.confirmed.commitSeq : undefined,
        this.pendingBaseSeq,
      );
      this.pendingBaseSeq = undefined;
      if (this.recoverySelection && !this.recoverySelection.updateId) {
        this.recoverySelection.updateId = this.inFlight.updateId;
      }
      this.inFlight.payloadHash = await hash(update);
    }
    if (this.closed) return null;
    const request = this.inFlight;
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
        receipt = await this.transport.submit(structuredClone(request));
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
      // Incremental sockets deliver a delta before its durable receipt. Only
      // skip an exact echo at the same head. The receipt must still reconcile
      // intents and retire the frozen identity, never a later pointer release.
      if (
        this.echoedSubmission?.request !== request ||
        this.echoedSubmission.commitSeq !== receipt.commitSeq ||
        update !== this.echoedSubmission.update ||
        this.confirmed.commitSeq !== receipt.commitSeq ||
        this.confirmed.contentRevision !== receipt.contentRevision ||
        this.confirmed.graphHash !== receipt.graphHash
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
      let projection: CanvasSnapshot | undefined = this.readCommitted();
      let verified = true;
      if (
        this.inFlightIntents.length &&
        BigInt(this.confirmed.commitSeq) > BigInt(receipt.commitSeq)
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

  async receive(message: CommittedUpdate, persist = true): Promise<void> {
    if (this.closed) return;
    if (message.epoch !== this.confirmed.epoch) throw problem('EPOCH_CHANGED');
    const incoming = BigInt(message.commitSeq);
    const current = BigInt(this.confirmed.commitSeq);
    if (incoming > current + 1n && !message.snapshot) {
      throw problem('RESYNC_REQUIRED');
    }
    const update = decode(message.update);
    const local = this.observedSnapshot;
    const previous = this.readCommitted();
    Y.applyUpdate(this.committed, update, REMOTE);
    const committedUpdate = binary(Y.encodeStateAsUpdate(this.committed));
    if (incoming >= current) {
      this.confirmed = {
        ...this.confirmed,
        commitSeq: message.commitSeq,
        contentRevision: message.contentRevision,
        graphHash: message.graphHash,
        update: committedUpdate,
      };
    } else {
      this.confirmed = {...this.confirmed, update: committedUpdate};
    }
    this.generation++;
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
    Y.applyUpdate(this.doc, update, REMOTE);
    this.echoedSubmission =
      !message.snapshot && this.inFlight && incoming > current
        ? {
            request: this.inFlight,
            commitSeq: message.commitSeq,
            update: message.update,
          }
        : undefined;
    this.generation++;
    // The caller owns the final write for a delta batch or a receipt. Do not
    // persist the intermediate state with the previous in-flight identity.
    const protection = persist ? this.protect() : null;
    if (protection) await protection;
    this.changed(this, protection);
  }

  destroy(): void {
    this.closed = true;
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
