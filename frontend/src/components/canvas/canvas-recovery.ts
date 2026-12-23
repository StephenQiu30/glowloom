import {
  archiveRecovery,
  recoveryFields,
  type CollaborationSession,
  type ServiceGraph,
  type CommittedState,
  type RecoveryField,
  type RecoveryRecord,
  type PreparedSnapshot,
} from "@glowloom/canvas";
import { canvasGraphFingerprint } from "../canvas-editor/lib/canvas-json";
type Session = CollaborationSession<ServiceGraph>;
type DraftSource = RecoveryRecord<ServiceGraph>["recoverySources"][number];

export const backgroundConflictCodes = new Set([
  "FIELD_CONFLICT",
  "WRITE_BASE_EXPIRED",
  "REVIEW_STALE",
]);
const backgroundRecoveryLimit = 3;

function canReapplyInBackground(field: RecoveryField) {
  if (field.copyRequired) return false;
  const same =
    canvasGraphFingerprint(field.current) ===
    canvasGraphFingerprint(field.after);
  if (same) return true;
  if (!field.current.exists || !field.after.exists) return false;
  // A fresh write base must never turn a rejected drop or rename into
  // permission to overwrite somebody else's change to that same field.
  if (
    canvasGraphFingerprint(field.current) !==
    canvasGraphFingerprint(field.before)
  )
    return false;
  if (field.field === "placement") {
    const parent = (cell: RecoveryField["current"]) =>
      (cell.value as { parentId?: string | null } | undefined)?.parentId ??
      null;
    return (
      parent(field.before) === parent(field.current) &&
      parent(field.current) === parent(field.after)
    );
  }
  return (
    field.field === "title" ||
    field.field === "textDocument" ||
    field.field === "zIndex" ||
    field.field === "collapsed" ||
    field.field.startsWith("value:")
  );
}

export class CanvasRecovery {
  constructor(
    private readonly host: {
      session: () => Session | null;
      writable: () => boolean;
      install: (
        state: CommittedState,
        record?: RecoveryRecord<ServiceGraph>,
        prepared?: PreparedSnapshot<ServiceGraph>,
      ) => void;
      journalError: (error: Error | null) => void;
      message: (message: string) => void;
      render: () => void;
      schedule: () => void;
    },
  ) {}
  stored?: RecoveryRecord<ServiceGraph>;
  missing = false;
  private backgroundRecoveryAttempts = new Map<string, number>();
  private preparingBackgroundRecovery = false;
  pending: CommittedState | null = null;
  switching = false;

  open(initial: CommittedState, prepared?: PreparedSnapshot<ServiceGraph>) {
    const stored = this.stored;
    this.stored = undefined;
    // Rejoin the same causal history. Start at the journal's confirmed
    // revision so receive() can detect deletions since the last save.
    if (
      stored &&
      (stored.inFlight ||
        (stored.scope.epoch === initial.epoch &&
          !stored.sealed &&
          !Object.keys(stored.textDrafts).length &&
          !Object.keys(stored.forms).length))
    ) {
      this.host.install(stored.confirmed, stored);
    } else
      this.host.install(
        initial,
        stored ? archiveRecovery(stored, initial) : undefined,
        prepared,
      );
  }
  review(session: Session | null, waitingForWrite: boolean) {
    const activeRecoveryID = session?.recoverySelection?.sourceId;
    let backgroundPending = false;
    const recovery =
      session?.recoverySources.flatMap((source) => {
        if (source.id === activeRecoveryID) return [];
        const fields = recoveryFields(source, session.snapshot);
        if (!fields.length) return [];
        if (
          !waitingForWrite &&
          this.canResumeBackground(source, session, fields)
        ) {
          backgroundPending = true;
          return [];
        }
        return [
          {
            sourceId: source.id,
            reason: source.lastAttempt?.sealed.reason ?? source.sealed.reason,
            fields,
          },
        ];
      }) ?? [];

    return { backgroundPending, recovery };
  }
  prune(session: Session | null) {
    for (const id of this.backgroundRecoveryAttempts.keys())
      if (!session?.recoverySources.some((source) => source.id === id))
        this.backgroundRecoveryAttempts.delete(id);
  }
  private canResumeBackground(
    source: DraftSource,
    session: Session,
    fields: RecoveryField[],
  ) {
    return (
      source.scope.epoch === session.head.epoch &&
      source.sealed.originalRejected === true &&
      !source.sealed.reviewPlacement &&
      backgroundConflictCodes.has(source.sealed.reason) &&
      (!source.lastAttempt ||
        backgroundConflictCodes.has(source.lastAttempt.sealed.reason)) &&
      (this.backgroundRecoveryAttempts.get(source.id) ?? 0) <
        backgroundRecoveryLimit &&
      fields.length > 0 &&
      fields.every(canReapplyInBackground)
    );
  }

  async prepare(session: Session) {
    if (
      !this.host.writable() ||
      this.pending ||
      this.host.session() !== session ||
      session.status !== "CLEAN" ||
      this.preparingBackgroundRecovery ||
      session.inFlight ||
      session.recoverySelection ||
      session.control ||
      Object.keys(session.forms).length ||
      Object.keys(session.textDrafts).length
    )
      return;
    const next = session.recoverySources
      .map((source) => ({
        source,
        fields: recoveryFields(source, session.snapshot),
      }))
      .find(({ source, fields }) =>
        this.canResumeBackground(source, session, fields),
      );
    if (!next) return;

    const id = next.source.id;
    this.preparingBackgroundRecovery = true;
    this.backgroundRecoveryAttempts.set(
      id,
      (this.backgroundRecoveryAttempts.get(id) ?? 0) + 1,
    );
    try {
      await session.applyRecovery(id, next.fields);
    } catch {
      // An intervening edit invalidated the comparison, or the private record
      // could not be protected. Keep the source intact for the next attempt.
    } finally {
      this.preparingBackgroundRecovery = false;
    }
  }

  async install(
    session: Session,
    initial: CommittedState,
    originalOutcome?: "NOT_FOUND",
  ) {
    const pending = this.pending;
    const current = () =>
      this.host.session() === session && this.pending === pending;
    const recovery = await session.archiveFor(
      initial,
      current,
      originalOutcome,
    );
    if (!recovery || !current()) return;
    if (pending === initial) this.pending = null;
    if (originalOutcome) this.host.journalError(null);
    this.missing = false;
    this.host.install(initial, recovery);
    return this.host.session();
  }
  async restore(session: Session, initial: CommittedState) {
    const adopted = await this.install(
      session,
      initial,
      this.missing ? "NOT_FOUND" : undefined,
    );
    if (!adopted || this.host.session() !== adopted) return;
    await adopted.protect();
    if (this.host.session() !== adopted) return;
    this.host.message("");
    this.host.render();
  }
  async adopt() {
    const session = this.host.session();
    const pending = this.pending;
    if (!session || !pending || this.switching) return;
    this.switching = true;
    try {
      if (session.inFlight) {
        try {
          await session.flush({ queryOnly: true });
        } catch {
          /* A durable rejection also settles the original. */
        }
      }

      const initial = this.pending;
      if (this.host.session() !== session || !initial) return;
      if (session.inFlight && !this.missing) {
        this.host.message("原版本的提交结果尚未确认，输入继续保留在本页");
        return;
      }
      await this.restore(session, initial);
    } catch (cause) {
      if (this.host.session() === session)
        this.host.message(
          cause instanceof Error ? cause.message : "版本切换需要处理",
        );
    } finally {
      this.switching = false;
      if (this.pending && this.pending !== pending) this.host.schedule();
    }
  }
  apply = async (
    sourceId: string,
    fields: RecoveryField[],
    commitSeq: string,
  ) => {
    const session = this.host.session();
    if (!session || session.head.commitSeq !== commitSeq)
      throw new Error("服务器内容已变化，请重新查看差异");
    await session.applyRecovery(sourceId, fields);
    this.host.schedule();
  };
  discard = async (sourceId: string) => {
    await this.host.session()?.discardRecoverySource(sourceId);
    this.host.render();
  };
}
