import { CanvasAccess } from "./canvas-access";
import { CanvasRecovery, backgroundConflictCodes } from "./canvas-recovery";
import {
  isAccessRevocation,
  readPacket,
  revisionString,
  packetWritePermission,
  type CanvasEditorCapacity,
  type YjsPeer,
  type State,
  type SceneOpening,
  type YjsDeltaBatch,
  type YjsVersion,
  type Packet,
} from "./canvas-live-packet";
import {
  CanvasChannel,
  CanvasCommitQueue,
  type CanvasActivity,
  CanvasRequests,
  type CanvasProviderFactory,
  CollaborationSession,
  type CommittedState,
  type PreparedSnapshot,
  type DurableReceipt,
  type FrozenUpdate,
  type RecoveryField,
  canvasUndoManager,
  canvasHistoryFrame,
  recordCanvasHistory,
  applyCanvasHistory,
  serviceSnapshot,
  serviceProjection,
  type ServiceGraph,
} from "@glowloom/canvas";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";
import {
  applyCanvasNodeResize,
  canvasNodeResizeRect,
  nodeHasResizeGeometry,
  type CanvasResizeRect,
} from "@/components/canvas-editor/lib/canvas-node-resize.ts";
import { getNodeResizeRatio } from "@/components/canvas-editor/lib/node-registry.ts";
import {
  openCanvasPendingJournal,
  prepareCanvasPendingJournal,
  type CanvasPendingJournal,
  type CanvasPendingJournalFactory,
} from "@/components/canvas-editor/lib/canvas-yjs-pending-journal.ts";

import type * as Y from "yjs";

import { getRequestContext, notifyScopeDenied } from "@/lib/request";
import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json.ts";
import { canvasCapacityIssue } from "@/components/canvas-editor/lib/canvas-graph-commit.ts";

import {
  serviceDocumentFromEditor,
  serviceGraph,
} from "@/components/canvas/service-graph";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { appendCanvasDerivedImages } from "@/components/canvas-editor/lib/canvas-image-derivation.ts";
import {
  canvasContentReference,
  canvasContentReferenceIdentity,
} from "@/components/canvas-editor/lib/canvas-media-continuity.ts";
import { readProjectImageBytes } from "@/components/canvas/lib/canvas-file-preview";
import {
  canvasNodeSlots,
  replaceNodeRows,
} from "@/components/canvas/lib/canvas-node-index";
import { nodeEdit } from "@/components/canvas/lib/canvas-node-projection";
import type {
  BeginCanvasImageDerivation,
  CanvasMediaFitChange,
  CanvasWriteBaseline,
} from "@/components/canvas-editor/types/canvas-document-integration.ts";
import { type PromptDraft } from "@/components/generation/prompt-document";
import {
  CanvasProjection,
  type Positions,
  type MediaSizes,
  fitEditorNode,
  moveDTO,
  moveSnapshotNodes,
  mergePositions,
  mergeProjection,
  asShared,
  historyNodeFingerprint,
  sameEditorRow,
} from "./lib/canvas-projection";
import {
  CanvasInputs,
  type RetainedCanvasInput,
} from "../canvas-editor/nodes/canvas-inputs";
import { DirectorEdits } from "../canvas-editor/director/director-edits";
import { TimelineEdits } from "../canvas-editor/timeline/timeline-edits";
import { CanvasMediaUploads, localSource } from "./publish-media";

type VersionReadRequest =
  | { type: "yjs_history"; body: { before: string } }
  | { type: "yjs_version"; body: { id: string } };

export type YjsView = {
  localPersistence:
    "CHECKING" | "PENDING" | "PROTECTED" | "UNAVAILABLE" | "MEMORY";
  recoveryRemaining: number;
  inputDrafts: Record<string, RetainedCanvasInput>;
  document: CanvasEditorState | null;
  dto: API.DocumentDTO | null;
  connected: boolean;
  writable: boolean;
  dirty: boolean;
  unsafeToLeave: boolean;
  migration: boolean;
  editorCapacity?: CanvasEditorCapacity;
  preparing?: boolean;
  openingMove?: boolean;
  openingCount?: number;
  message: string;
  phase: string;
  recovery: { sourceId: string; reason: string; fields: RecoveryField[] }[];
  canUndo: boolean;
  canRedo: boolean;
};
const problem = (code: string, definitive = false) =>
  Object.assign(new Error(code), { code, definitive });
type Session = CollaborationSession<ServiceGraph>;
type PreparedView = {
  graph: CanvasEditorState;
  projected: API.DocumentDTO;
  snapshot: ReturnType<typeof serviceSnapshot>;
};

// Yield only during a large, clean first join. Small rooms and every delta
// stay synchronous. A hidden tab must not block the socket waiting for rAF.
async function yieldDuringOpen() {
  const scheduler = (
    globalThis as typeof globalThis & {
      scheduler?: { yield?: () => Promise<void> };
    }
  ).scheduler;
  if (scheduler?.yield) await scheduler.yield();
  else await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** One page-memory Y.Doc queue and one socket. Heartbeats resolve immutable originals. */
export class CanvasYjsLiveSession {
  clientID: string = crypto.randomUUID();
  private readonly requestContext = getRequestContext();
  private journal: CanvasPendingJournal | null = null;
  private journalError: Error | null = null;

  private journalLifecycle = 0;
  private journalReady = false;
  private channel: CanvasChannel | null = null;
  private session: CollaborationSession<ServiceGraph> | null = null;
  private opening?: SceneOpening & { moves: Positions[] };
  private readonly savedRevision = {
    canvasID: () => this.config.canvasID,
    waitForSaved: (check: () => void) => this.waitForSaved(check),
    confirmed: (dto: API.DocumentDTO) => this.confirmedRevision(dto),
  };
  private readonly nodeEdits = {
    document: () => this.view.document,
    editable: (state: CanvasEditorState) =>
      this.canAccept(state) && !this.inputs.editing(),
    commit: (state: CanvasEditorState) => this.change(state, true),
  };
  readonly inputs = new CanvasInputs({
    ...this.savedRevision,
    view: () => this.view,
    session: () => this.session,
    disposed: () => this.disposed,
    gesture: () => !!this.gesture,
    canAccept: (state) => this.canAccept(state),
    changeOneNode: (state, id) => this.changeOneNode(state, id),
    emit: (patch) => this.emit(patch),
  });
  readonly director = new DirectorEdits({
    ...this.nodeEdits,
    epoch: () => this.getDocumentEpoch(),
  });
  readonly timeline = new TimelineEdits({
    ...this.nodeEdits,
    ...this.savedRevision,
    doc: () => this.session?.doc,
    applyHistory: (manager, direction) => this.applyHistory(manager, direction),
  });
  private confirmedRevision(dto: API.DocumentDTO): boolean {
    const session = this.session;
    return !(
      this.disposed ||
      !this.view.writable ||
      !this.access.online ||
      this.inputs.editing() ||
      this.inputs.hasUnsubmitted() ||
      this.view.dirty ||
      this.commits.busy ||
      session?.status !== "CLEAN" ||
      session.inFlight ||
      this.dto?.revision !== dto.revision ||
      session.head.contentRevision !== dto.revision
    );
  }

  private undoManager: Y.UndoManager | null = null;

  private dto: API.DocumentDTO | null = null;
  private readonly projection: CanvasProjection = new CanvasProjection(
    () => ({
      view: this.view,
      dto: this.dto,
      activity: this.activity,
      gesture: this.gesture,
      draftArchivePending: this.draftArchivePending,
      media: this.media,
      config: this.config,
    }),
    (patch) => this.emit(patch),
  );
  private draftWriteBase?: CanvasWriteBaseline;
  private guardedResize = false;
  private draftArchivePending = false;

  private draftResizeNodeIds: readonly string[] = [];
  private gesture = false;
  private committingMove = false;

  private disposed = false;
  private closingDraftProtection?: "PENDING" | "UNAVAILABLE";

  private interruptedAt?: number;
  private lastFrameAt?: number;
  private closeReason: "peer_close" | "watchdog" | "access_expired" =
    "peer_close";
  private lastGap = 0;

  private peers: YjsPeer[] = [];
  private presenceListeners = new Set<() => void>();
  private mediaFitTicket = 0;
  private mediaFitSequence = 0;
  private operationSequence = 0;
  private cursor: { x: number; y: number } | null = null;
  private activity: CanvasActivity | null = null;
  private movePreview?: ReadonlyMap<string, CanvasNodeData["position"]>;
  private releasedMove?: CanvasActivity;
  private releaseTimer?: ReturnType<typeof setTimeout>;
  subscribePresence = (listener: () => void) => {
    this.presenceListeners.add(listener);
    return () => {
      this.presenceListeners.delete(listener);
    };
  };
  getPresence = () => this.peers;
  getLocalActivity = () => this.activity;
  private moveOrigins(activity: CanvasActivity) {
    const rows = this.dto?.nodes;
    if (!rows || activity.kind !== "move" || !activity.positions) return;
    const slots = canvasNodeSlots(rows);
    const origins: CanvasNodeData["position"][] = [];
    for (const id of activity.nodeIds) {
      const i = slots.get(id);
      const row = i === undefined ? undefined : rows[i];
      if (!row || row.id !== id || row.x == null || row.y == null) return;
      origins.push({ x: row.x, y: row.y });
    }
    return origins;
  }
  // The cursor mailbox and ordered document stream advance independently.
  // A late sample must not bring back a ghost or block a fresh drag.
  private currentPeer = (peer: YjsPeer) => {
    const activity = peer.activity;
    if (activity?.kind !== "move" || !activity.origins) return peer;
    const current = this.moveOrigins(activity);
    return current?.every(
      (p, i) =>
        p.x === activity.origins?.[i]?.x && p.y === activity.origins?.[i]?.y,
    )
      ? peer
      : { ...peer, activity: undefined };
  };
  private members: YjsPeer[] = [];
  private refreshPeers() {
    const samples = this.channel?.presence();
    this.setPeers(
      this.members.map((member) => {
        const sample = samples?.get(member.clientId);
        if (!sample || sample.actorId !== member.actorId)
          return { ...member, cursor: null };
        return {
          ...member,
          cursor: sample.cursor,
          updatedAt: sample.updatedAt,
          activity:
            member.writable || sample.activity?.kind === "select"
              ? sample.activity
              : undefined,
        };
      }),
    );
  }
  private setPeers(peers: YjsPeer[]) {
    const others = peers
      .filter((peer) => peer.clientId !== this.clientID)
      .map(this.currentPeer);
    // Seat snapshots and Awareness arrive independently and may reorder peers.
    if (!this.disposed && others.length === this.peers.length) {
      const previous = new Map(this.peers.map((peer) => [peer.clientId, peer]));
      if (
        others.every((peer) => {
          const old = previous.get(peer.clientId);
          return (
            old &&
            old.actorId === peer.actorId &&
            old.cursor?.x === peer.cursor?.x &&
            old.cursor?.y === peer.cursor?.y &&
            old.joinedAt === peer.joinedAt &&
            old.updatedAt === peer.updatedAt &&
            old.activity?.kind === peer.activity?.kind &&
            old.operation?.seq === peer.operation?.seq &&
            old.writable === peer.writable
          );
        })
      )
        return;
    }
    this.peers = others;
    this.notifyPresence();
  }
  private notifyPresence() {
    for (const listener of this.presenceListeners) listener();
  }
  setCursor = (cursor: { x: number; y: number } | null) => {
    if (this.cursor?.x === cursor?.x && this.cursor?.y === cursor?.y) return;
    this.cursor = cursor;
    this.publishPresence();
  };
  setActivity = (activity: CanvasActivity | null) => {
    const previous = this.activity;
    if (
      previous === activity ||
      (previous &&
        activity &&
        previous.kind === activity.kind &&
        previous.nodeIds.length === activity.nodeIds.length &&
        previous.nodeIds.every((id, index) => id === activity.nodeIds[index]))
    )
      return;
    this.movePreview = undefined;
    if (
      this.releasedMove &&
      (!activity ||
        (activity.kind !== "move" && activity.kind !== "select") ||
        !activity.nodeIds.some((id) => this.releasedMove!.nodeIds.includes(id)))
    )
      this.clearReleasedMove();
    this.activity = activity;
    this.notifyPresence();
    this.publishPresence();
  };
  setMovePreview = (
    positions: ReadonlyMap<string, CanvasNodeData["position"]>,
  ) => {
    if (this.activity?.kind !== "move") return;
    this.movePreview = positions;
    this.publishPresence();
  };
  private presenceActivity(): CanvasActivity | null {
    const activity = this.activity;
    const preview = this.movePreview;
    if (
      this.releasedMove &&
      !preview &&
      (!activity || activity.kind === "select" || activity.kind === "move")
    )
      return this.releasedMove;
    if (activity?.kind !== "move") return activity;
    if (!preview) return { kind: "select", nodeIds: activity.nodeIds };
    const positions = activity.nodeIds.map((id) => preview.get(id));
    return positions.every((point) => point !== undefined)
      ? { ...activity, positions }
      : activity;
  }
  private clearReleasedMove() {
    clearTimeout(this.releaseTimer);
    this.releaseTimer = undefined;
    this.releasedMove = undefined;
  }
  private publishReleasedMove(
    moves: ReadonlyMap<string, CanvasNodeData["position"]>,
  ) {
    if (
      !this.access.online ||
      !this.view.editorCapacity ||
      !this.access.permitted ||
      !this.channel?.connected
    )
      return;
    const nodeIds = Array.from(moves.keys()).slice(0, 12);
    const positions = nodeIds.map((id) => moves.get(id)!);
    if (
      !positions.length ||
      positions.some(({ x, y }) => Math.abs(x) > 1e7 || Math.abs(y) > 1e7)
    )
      return;
    this.clearReleasedMove();
    this.movePreview = undefined;
    this.releasedMove = { kind: "move", nodeIds, positions };
    this.releaseTimer = setTimeout(() => {
      this.clearReleasedMove();
      this.publishPresence();
    }, 5000);
    // A quick press can finish before the first throttled cursor tick.
    this.publishPresence();
  }
  /** Coordinate only passive corrections after decoding. Explicit resize
   * and drag still use the ordinary immediate editing path. */
  requestMediaFit = (needed: boolean) => {
    if (
      !this.access.online ||
      this.disposed ||
      this.view.editorCapacity?.mediaFit === undefined
    ) {
      this.mediaFitTicket = 0;
      return 0;
    }
    const request = needed && this.view.writable;
    if (request !== !!this.mediaFitTicket) {
      if (request)
        this.mediaFitSequence = (this.mediaFitSequence % 0xffff_ffff) + 1;
      this.mediaFitTicket = request ? this.mediaFitSequence : 0;
      this.sendSeat();
    }
    return this.mediaFitTicket;
  };
  notifyOperation = (nodeId: string) => {
    if (this.access.online && this.view.writable)
      this.sendSeat({ nodeId, seq: ++this.operationSequence });
  };
  private sendSeat(operation?: { nodeId: string; seq: number }) {
    if (this.access.online && this.channel?.connected)
      this.channel.send({
        type: "yjs_presence",
        body: { mediaFit: this.mediaFitTicket, operation },
      });
  }
  private publishPresence() {
    if (!this.access.online || !this.channel?.connected) return;
    const activity = this.presenceActivity();
    this.channel.publishPresence({
      cursor: this.cursor,
      activity: activity?.positions
        ? { ...activity, origins: this.moveOrigins(activity) }
        : activity,
    });
  }
  fitMedia = (changes: readonly CanvasMediaFitChange[]) => {
    const session = this.session;
    const graph = this.view.document;
    const base = this.projection.renderedWriteBase;
    const ticket = this.view.editorCapacity?.mediaFit;
    if (
      !session ||
      !graph ||
      !this.access.online ||
      !this.view.writable ||
      this.view.dirty ||
      this.view.unsafeToLeave ||
      this.gesture ||
      this.recovery.pending ||
      this.dto !== this.view.dto ||
      !base ||
      base.epoch !== session.head.epoch ||
      (ticket !== undefined && (!ticket || ticket !== this.mediaFitTicket))
    )
      return false;
    const nodes = graph.nodes.slice();
    const sizes = new Map<string, { width: number; height: number }>();
    for (const { index, before, after } of changes) {
      const current = graph.nodes[index];
      if (
        !current ||
        !sameEditorRow(current, before) ||
        current.metadata?.freeResize ||
        !canvasContentReference(current) ||
        current.id !== after.id ||
        canvasContentReferenceIdentity(current) !==
          canvasContentReferenceIdentity(after)
      )
        return false;
      // A floating-point fit can exceed the original by a rounding error.
      const size = {
        width: Math.min(current.width, after.width),
        height: Math.min(current.height, after.height),
      };
      nodes[index] = fitEditorNode(current, size);
      sizes.set(current.id, size);
    }
    return (
      this.canAccept({ ...graph, nodes }) &&
      session.fitMedia(base.commitSeq, sizes)
    );
  };
  private baselineTimer?: ReturnType<typeof setTimeout>;
  private readonly versionReads = new CanvasRequests<Packet>();
  private readonly writes = new CanvasRequests<DurableReceipt | null>();

  private listeners = new Set<() => void>();
  readonly media = new CanvasMediaUploads(
    () => this.config.projectID,
    (apply) => {
      if (!this.disposed && this.projection.draft)
        this.projection.draft = apply(this.projection.draft);
    },
    () => {
      if (!this.disposed) this.retryDraft();
    },
  );

  private view: YjsView = {
    localPersistence: "CHECKING",
    recoveryRemaining: 0,
    inputDrafts: {},
    document: null,
    dto: null,
    connected: false,
    writable: false,
    dirty: false,
    unsafeToLeave: false,
    migration: false,
    message: "",
    phase: "正在连接",
    recovery: [],
    canUndo: false,
    canRedo: false,
  };
  constructor(
    private config: {
      canvasID: string;
      projectID: string;
      actorID: string;
      scopeID: string;
      csrf: () => string | null;
      renew: (signal: AbortSignal) => Promise<void>;
      provider?: CanvasProviderFactory;
      openingViewport?: () =>
        | {
            x: number;
            y: number;
            width: number;
            height: number;
            saved: boolean;
          }
        | undefined;
      /** Dependency seam for isolated transport tests; production defaults to IndexedDB. */
      recoveryJournal?: CanvasPendingJournalFactory | false;
    },
  ) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.view;

  /** Capture alongside async intent; compare again before writing into this document. */
  getDocumentEpoch = (): string | null =>
    this.disposed ||
    !this.view.document ||
    this.recovery.pending ||
    this.recovery.switching
      ? null
      : (this.session?.head.epoch ?? null);

  /** A result can be read only while its original canvas can still accept it. */
  beginResultRead(checkTarget?: () => void, ownerSignal?: AbortSignal) {
    const epoch = this.getDocumentEpoch();
    const controller = new AbortController();
    const local = ownerSignal
      ? AbortSignal.any([controller.signal, ownerSignal])
      : controller.signal;
    const { signal } = this.requestContext.withSignal(local);
    const check = () => {
      signal.throwIfAborted();
      const view = this.getSnapshot();
      if (
        !epoch ||
        this.getDocumentEpoch() !== epoch ||
        !view.writable ||
        view.migration
      )
        throw problem("画布已变化或当前不可编辑，请重新确认采用");
      checkTarget?.();
    };
    check();
    const unsubscribe = this.subscribe(() => {
      try {
        check();
      } catch (error) {
        controller.abort(error);
      }
    });
    return {
      signal,
      check,
      release() {
        unsubscribe();
        controller.abort();
      },
    };
  }

  waitForSaved = async (
    check?: () => void,
    signal?: AbortSignal,
    options?: { waitForGesture?: boolean },
  ): Promise<API.DocumentDTO> => {
    return (await this.waitForSavedSnapshot(check, signal, undefined, options))
      .document;
  };

  waitForSavedSnapshot = (
    check: () => void = () => {},
    signal?: AbortSignal,
    matches?: (document: API.DocumentDTO) => boolean,
    options?: { waitForGesture?: boolean },
  ): Promise<{ document: API.DocumentDTO; graphHash: string }> => {
    const canceled = () =>
      Object.assign(new Error("画布保存确认已取消"), { name: "AbortError" });
    if (signal?.aborted) return Promise.reject(canceled());
    return new Promise((resolve, reject) => {
      let finished = false;
      let requestedRevision = "";
      const originalSession = this.session;
      const originalEpoch = originalSession?.head.epoch;
      let unsubscribe: () => void = () => {};
      const timer = setTimeout(
        () => finish(problem("保存尚未确认，请稍后重试")),
        15000,
      );
      const finish = (
        result: Error | { document: API.DocumentDTO; graphHash: string },
      ) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener("abort", cancel);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      const cancel = () => finish(canceled());
      const inspect = () => {
        try {
          check();
          if (finished) return;
          const session = this.session;
          // The second press of a double-click may overlap the generator's initial read.
          // Recheck on release under the same session, timeout and cancellation guards.
          if (
            options?.waitForGesture &&
            this.gesture &&
            session === originalSession &&
            !this.disposed &&
            this.access.online &&
            session?.head.epoch === originalEpoch
          )
            return;
          if (matches && session?.status === "REJECTED")
            throw problem("画布保存未获接受，请检查画布状态");
          if (
            this.disposed ||
            session !== originalSession ||
            session?.head.epoch !== originalEpoch ||
            !this.access.online ||
            !this.channel?.connected ||
            !this.view.writable ||
            !session ||
            this.recovery.pending ||
            this.recovery.switching ||
            (!matches &&
              (this.inputs.editing() ||
                this.inputs.hasUnsubmitted() ||
                Object.keys(this.view.inputDrafts).length ||
                this.media.pending ||
                this.media.failed ||
                Object.keys(session.textDrafts).length ||
                session.status === "UNKNOWN"))
          )
            throw problem(
              matches
                ? "画布连接尚未恢复，保存待确认"
                : "请先完成或恢复当前画布编辑，再开始生成",
            );
          if (
            session.inFlight ||
            this.commits.busy ||
            (!matches && session.status !== "CLEAN")
          )
            return;
          const { contentRevision, graphHash } = session.head;
          if (this.dto && this.dto.revision === contentRevision) {
            if (!matches || matches(this.dto))
              finish({ document: structuredClone(this.dto), graphHash });
            else if (!session.pending.length)
              throw problem("画布保存结果尚未确认");
          } else if (requestedRevision !== contentRevision) {
            requestedRevision = contentRevision;
            this.requestBaseline();
          }
        } catch (error) {
          finish(error instanceof Error ? error : problem("保存确认失败"));
        }
      };
      signal?.addEventListener("abort", cancel, { once: true });
      unsubscribe = this.subscribe(inspect);
      inspect();
      if (!finished) this.commits.schedule();
    });
  };

  private emit(patch: Partial<YjsView> = {}) {
    const session = this.session;
    if (
      this.releasedMove &&
      (!this.access.online ||
        !this.access.permitted ||
        !session ||
        session.sealed ||
        (!session.inFlight && !session.pending.length))
    ) {
      this.clearReleasedMove();
      if (this.access.online) this.publishPresence();
    }
    const inputDrafts = this.inputs.drafts();
    const activeRecoveryID = session?.recoverySelection?.sourceId;

    const { backgroundPending, recovery } = this.recovery.review(
      session,
      this.access.online && !this.access.permitted,
    );
    const hasLocalMedia = this.media.hasLocalMedia(this.projection.draft);
    const dirty =
      !!this.opening?.moves.length ||
      (!!session &&
        (session.status !== "CLEAN" ||
          !!session.inFlight ||
          !!session.sealed)) ||
      backgroundPending ||
      !!activeRecoveryID ||
      hasLocalMedia ||
      this.media.pending > 0 ||
      this.media.failed > 0 ||
      this.draftArchivePending ||
      this.gesture ||
      Object.keys(inputDrafts).length > 0;
    const changedRows = patch.dto && patch.dto.nodes !== this.view.dto?.nodes;
    this.view = {
      ...this.view,
      preparing: !!this.opening,
      openingMove: !!this.opening?.movable && this.access.online,
      openingCount: this.opening?.count,
      unsafeToLeave:
        !!this.closingDraftProtection ||
        this.gesture ||
        this.draftArchivePending ||
        hasLocalMedia ||
        this.media.pending > 0 ||
        this.media.failed > 0 ||
        ((dirty || recovery.length > 0) &&
          (!this.journal || !session?.protected || !!session.journalError)),
      recoveryRemaining: this.journal?.remaining ?? 0,
      localPersistence:
        this.closingDraftProtection ??
        (this.config.recoveryJournal === false
          ? "MEMORY"
          : this.journalError || session?.journalError
            ? "UNAVAILABLE"
            : session?.protected
              ? "PROTECTED"
              : this.journal
                ? "PENDING"
                : "CHECKING"),
      inputDrafts,
      connected: this.access.online,
      writable:
        this.access.permitted &&
        !this.recovery.pending &&
        !session?.sealed &&
        session?.status !== "REJECTED",
      dirty,
      recovery,
      canUndo: !!this.undoManager?.canUndo(),
      canRedo: !!this.undoManager?.canRedo(),
      phase:
        this.closingDraftProtection === "UNAVAILABLE" ||
        (this.config.recoveryJournal !== false &&
          (dirty || recovery.length > 0 || !!session?.control) &&
          (this.journalError || session?.journalError))
          ? "本机草稿保存失败，请勿关闭页面"
          : this.media.pending
            ? "素材上传中"
            : this.media.failed
              ? "素材待重试"
              : this.gesture
                ? "正在编辑，尚未保存"
                : session?.status === "UNKNOWN"
                  ? "保存结果未确认"
                  : this.draftArchivePending
                    ? "本页草稿等待归档"
                    : dirty
                      ? "等待保存确认"
                      : this.access.online
                        ? "已保存"
                        : "连接中断",
      ...patch,
    };
    if (changedRows && this.peers.some((peer) => peer.activity?.origins))
      this.setPeers(this.peers);
    this.inputs.refresh();
    for (const listener of this.listeners) listener();
  }
  private changed = (
    session: CollaborationSession<ServiceGraph>,
    protection?: Promise<boolean> | null,
    positions?: Positions,
    historyPositions?: Positions,
    mediaSizes?: MediaSizes,
  ) => {
    if (this.disposed || session !== this.session) return;
    const released = session.releaseResolvedSources();
    const movedByHistory =
      historyPositions &&
      this.projection.renderHistoryPositions(session, historyPositions);
    const fitted =
      mediaSizes &&
      this.projection.renderMediaSizes(
        session,
        mediaSizes,
        protection === undefined,
      );
    this.recovery.prune(session);
    if (this.config.recoveryJournal !== false) {
      // A new edit needs its own record. Save notifications share the write
      // started by the session, and incoming batches persist at their boundary.
      const generation = session.generation;
      const savePending = () => {
        // An online move freezes in the next microtask. Let the frozen batch
        // own the journal write instead of cloning the graph twice. If hashing
        // stalls or drain is blocked, still protect the pending generation.
        if (
          (!this.committingMove && !movedByHistory && !fitted) ||
          !this.access.online ||
          !this.access.permitted ||
          this.commits.busy ||
          session.inFlight ||
          session.sealed ||
          released
        )
          return session.protect();
        return new Promise<void>((resolve) => setTimeout(resolve, 16)).then(
          () => {
            if (
              this.disposed ||
              this.session !== session ||
              session.generation !== generation
            )
              return false;
            return session.protect();
          },
        );
      };
      const write =
        released || protection === undefined ? savePending() : protection;
      void write?.then(() => {
        if (!this.disposed && this.session === session) this.emit();
      });
    }
    if (
      !this.committingMove &&
      !movedByHistory &&
      !fitted &&
      !(positions && this.projection.renderPeerPositions(session, positions))
    )
      this.render();
    this.projection.canReusePlacement = false;
    this.commits.schedule();
  };

  private render({
    message,
    refreshEditor,
  }: { message?: string; refreshEditor?: boolean } = {}) {
    if (!this.session || !this.dto) return;
    const feedback = message === undefined ? undefined : { message };
    const sealed = this.session.sealed;
    // Wait for the same-epoch archive before replacing the optimistic graph.
    // This avoids a rollback flash on edits that are about to be replayed.
    if (
      this.access.online &&
      this.view.document &&
      sealed?.originalRejected &&
      backgroundConflictCodes.has(sealed.reason)
    ) {
      this.emit(feedback);
      return;
    }
    this.projection.render(this.session, this.dto, refreshEditor, feedback);
  }
  start() {
    this.disposed = false;
    this.closingDraftProtection = undefined;
    this.access.start();
    this.journalReady = this.config.recoveryJournal === false;
    if (this.journalReady) this.connect();
    else void this.prepareJournal();
  }
  private async prepareJournal() {
    const lifecycle = ++this.journalLifecycle;
    const isCurrent = () =>
      !this.disposed && lifecycle === this.journalLifecycle;
    try {
      await prepareCanvasPendingJournal(
        {
          origin: location.origin,
          actorID: this.config.actorID,
          scopeID: this.config.scopeID,
          projectID: this.config.projectID,
          canvasID: this.config.canvasID,
        },
        this.config.recoveryJournal || openCanvasPendingJournal,
        (journal) => {
          if (!isCurrent()) return false;
          this.journal = journal;
          this.clientID = journal.sessionId;
          this.recovery.stored = journal.record;
          this.journalError = null;
          return true;
        },
      );
    } catch (error) {
      if (!isCurrent()) return;
      this.journalError =
        error instanceof Error ? error : problem("本机草稿存储不可用");
    }
    if (!isCurrent()) return;
    this.journalReady = true;
    this.connect();
  }

  private readonly access: CanvasAccess = new CanvasAccess({
    renew: (signal) => this.config.renew(signal),
    active: () => !!this.channel?.active,
    connect: () => this.connect(),
    revoked: () => this.stop("access_revoked"),
    message: (message) => this.emit({ message }),
    suspend: () => {
      if (this.opening?.movable) {
        this.opening.movable = false;
        this.emit();
      }
      this.requestMediaFit(false);
      if (this.view.writable || this.view.connected !== this.access.online)
        this.emit();
    },
    disconnect: () => {
      this.clearBaselineRequest();
      const old = this.channel;
      this.channel = null;
      old?.close();

      const cause = problem("正在重新确认原提交");
      this.writes.cancel(cause);
      this.versionReads.cancel(cause);
    },
  });

  private connect() {
    if (this.disposed || this.access.renewing || !this.journalReady) return;
    const url = new URL(
      `/api/canvases/${this.config.canvasID}/live`,
      location.origin,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const join = () => {
      const head = this.session?.head;
      const resume =
        !this.recovery.pending &&
        head &&
        head.contentRevision === this.dto?.revision
          ? {
              epoch: head.epoch,
              commitSeq: head.commitSeq,
              revision: head.contentRevision,
              graphHash: head.graphHash,
            }
          : undefined;
      return JSON.stringify({
        type: "join",
        protocol_version: 5,
        client_id: this.clientID,
        scope_id: this.config.scopeID,
        csrf_token: this.config.csrf(),
        body:
          !this.session &&
          !this.recovery.stored &&
          !this.opening &&
          this.config.openingViewport
            ? { viewport: this.config.openingViewport() }
            : undefined,
        resume,
        ...(this.interruptedAt !== undefined
          ? {
              recovery: {
                reason: this.closeReason,
                elapsed_ms: Math.round(performance.now() - this.interruptedAt),
                last_frame_age_ms: this.lastGap,
                pending:
                  (this.session?.pending.length ?? 0) +
                  (this.session?.inFlight ? 1 : 0),
              },
            }
          : {}),
      });
    };

    const channel = new CanvasChannel({
      url: url.href,
      roomId: this.config.canvasID,
      token: join,
      provider: this.config.provider,
      timeoutMs: 20_000,
      onTimeout: () => {
        this.closeReason = "watchdog";
      },
      onAuthenticationFailed: (reason) => {
        try {
          const error = readPacket(reason);
          if (error.type === "error") {
            if (error.status === 413) this.access.capacityExceeded();
            this.receiveError(error);
          }
        } catch {
          this.emit({ message: "协作服务暂时不可用" });
        }
      },
      onPresence: () => {
        if (this.access.online) this.refreshPeers();
      },
      onError: (cause) =>
        this.emit({
          message: cause instanceof Error ? cause.message : "协作消息无效",
        }),
      onMessage: (payload) => {
        this.lastFrameAt = performance.now();
        const packet = readPacket(payload);
        if (
          packet.actor_id !== undefined &&
          packet.actor_id !== "00000000-0000-0000-0000-000000000000" &&
          packet.actor_id !== this.config.actorID
        )
          throw problem("账号已变更");
        // Browser WebSockets only expose a message once it has arrived
        // in full. Bound the exemption to the next large authorized frame.
        if (packet.type === "yjs_loading") {
          channel.expectMessage(150_000);
          if (
            channel.connected &&
            packet.actor_id === this.config.actorID &&
            packet.opening
          )
            this.showOpening(packet.opening);
          return;
        }

        // A failed initial snapshot is followed by an immediate close. Read
        // the terminal frame even when the browser is already closing. A
        // rejected edit or version read must keep its own recovery path.
        if (
          packet.type === "error" &&
          packet.status === 413 &&
          packet.code === "canvas_capacity_exceeded" &&
          !packet.op_id &&
          !this.view.document
        ) {
          this.access.capacityExceeded();
          this.receiveError(packet);
          channel.close();
          return;
        }
        if (!channel.connected) return;
        if (isAccessRevocation(packet)) {
          this.receiveError(packet);
          return;
        }
        const mayWriteAtArrival = this.access.observe(
          packetWritePermission(packet, this.config),
        );
        return async (isOpen: () => boolean) => {
          if (this.channel !== channel || this.disposed) return;
          if (
            !isOpen() &&
            [
              "heartbeat",
              "yjs_snapshot",
              "yjs_resume",
              "yjs_delta",
              "yjs_migration_required",
              "yjs_presence",
            ].includes(packet.type)
          )
            return;
          const mayWrite = () => isOpen() && mayWriteAtArrival();
          const state = packet.yjs_state;
          if (
            packet.type === "yjs_snapshot" &&
            state &&
            state.state.length >= 1024 * 1024 &&
            !this.session &&
            !this.recovery.stored &&
            (!this.view.document || !!this.opening)
          ) {
            this.emit({ preparing: true, message: "" });
            const resume = async () => {
              await yieldDuringOpen();
              return isOpen();
            };
            const prepared =
              await CollaborationSession.prepareSnapshot<ServiceGraph>(
                state.state,
                resume,
              );
            if (!prepared) return;
            try {
              const view = await this.prepareView(
                prepared,
                state.document,
                resume,
              );
              // Access restrictions arriving between stages take precedence.
              // No later frame may overtake this snapshot.
              if (view && isOpen())
                await this.receive(packet, mayWrite(), prepared, view);
            } finally {
              prepared.destroy();
            }
            return;
          }
          await this.receive(packet, mayWrite());
        };
      },
      onDisconnect: () => {
        this.noteInterruption();
        this.access.disconnected();
        this.mediaFitTicket = 0;
        this.clearBaselineRequest();
        this.members = [];
        this.setPeers([]);
        const cause = problem("连接中断，原提交等待查证");
        this.writes.cancel(cause);
        channel.afterMessages(() => {
          if (this.channel === channel && !this.access.online)
            this.versionReads.cancel(cause);
        });
        this.emit(
          !this.view.document && !this.view.message
            ? {
                editorCapacity: undefined,
                message: "连接已中断，正在尝试重新连接。",
              }
            : { editorCapacity: undefined },
        );
      },
      onRetire: () => {
        if (this.channel === channel) this.access.scheduleRenewal();
      },
    });
    this.channel = channel;
  }
  private noteInterruption() {
    if (this.interruptedAt !== undefined) return;
    this.interruptedAt = performance.now();
    this.lastGap = Math.round(
      this.interruptedAt - (this.lastFrameAt ?? this.interruptedAt),
    );
  }

  private makeSession(
    initial: CommittedState,
    recovery?: ReturnType<CollaborationSession<ServiceGraph>["record"]>,
    prepared?: PreparedSnapshot<ServiceGraph>,
  ) {
    // Replacing a rejected/deleted editor ends its gesture. Its readable
    // composition has already been archived; it must not block recovery saves.
    this.gesture = false;
    this.timeline.resetHistory();
    this.undoManager?.destroy();
    this.projection.current = undefined;
    this.session?.destroy();
    const journal = this.journal;
    this.session = new CollaborationSession<ServiceGraph>({
      scope: {
        origin: location.origin,
        actorKey: `USER:${this.config.actorID}`,
        canvasId: this.config.canvasID,
        sessionId: this.clientID,
      },
      initial,
      storage: this.config.recoveryJournal === false ? "memory" : "journal",
      allowParallelDraftWrite: this.config.recoveryJournal !== false,
      journal: {
        ...(journal?.clear && { clear: journal.clear.bind(journal) }),
        ...(journal?.positions && {
          positions: journal.positions.bind(journal),
        }),
        put: async (record) => {
          if (!journal)
            throw this.journalError ?? problem("本机草稿存储不可用");
          await journal.put(record);
        },
      },
      transport: {
        submit: async (update) => {
          const active = this.session;
          if (
            !active ||
            this.disposed ||
            active.inFlight?.updateId !== update.updateId
          )
            throw problem("原提交会话已变化");
          if (
            this.config.recoveryJournal !== false &&
            !active.parallelSubmission &&
            !active.protected &&
            !(await active.protect())
          )
            throw problem("本机草稿保存失败，请勿关闭页面");
          if (this.disposed || this.session !== active)
            throw problem("原提交会话已关闭");
          if (!this.access.permitted || this.recovery.pending || active.sealed)
            throw problem("画布编辑权限或版本已变化");
          const receipt = await this.rpc("yjs_submit", update);
          if (!receipt) throw problem("缺少保存回执");
          return receipt;
        },
        query: async (update) => {
          const receipt = await this.rpc("yjs_resolve", update);
          if ((this.recovery.pending || this.session?.sealed) && !receipt)
            this.recovery.missing = true;
          return receipt;
        },
        confirmedSnapshot: (receipt) => this.confirmedSnapshot(receipt),
      },
      changed: this.changed,
      onDocumentReplaced: (session) => {
        if (this.session !== session || this.disposed) return;
        // Attach undo to the authorized base before a newer pointer drop is
        // recreated. The rejected location must never appear in history.

        this.timeline.resetHistory();
        this.undoManager?.destroy();
        this.bindHistory(session);
      },
      recovery,
      prepared,
    });
    this.bindHistory(this.session);
  }
  private bindHistory(session: Session) {
    this.undoManager = canvasUndoManager(session.doc);
    this.undoManager.captureTransaction = () => !this.timeline.editing;
  }
  private receiveError(packet: Packet) {
    const id = packet.op_id;
    const versionRead = id && this.versionReads.has(id);
    if (packet.code === "invalid_presence" && !packet.op_id) return;
    const message = packet.code ?? "协作暂不可用";
    if (versionRead && (packet.status ?? 503) >= 500) {
      // A transient version read failure leaves an unrelated save pending.
      this.emit({ message });
      return;
    }
    if (versionRead)
      this.versionReads.reject(id, problem(packet.code ?? "Control rejected"));
    if (isAccessRevocation(packet)) {
      this.stop("access_revoked");
      return;
    }
    if (packet.status === 401) {
      this.closeReason = "access_expired";
      this.noteInterruption();
      this.access.renewAccess();
      return;
    }
    if (versionRead) this.emit();
    else {
      this.writes.cancel(problem(message));
      this.emit({ message });
    }
  }

  // Build a complete view in private before adopting a cold snapshot. A
  // restored draft or live delta must still go through the regular projection.
  private async prepareView(
    prepared: PreparedSnapshot<ServiceGraph>,
    document: API.DocumentDTO,
    resume: () => Promise<boolean>,
  ): Promise<PreparedView | undefined> {
    const snapshot = prepared.readSnapshot();
    if (!(await resume())) return;
    const projected = serviceProjection(
      snapshot,
      asShared(document),
    ) as unknown as API.DocumentDTO;
    if (!(await resume())) return;
    const graph = serviceGraph(
      projected,
      this.config.canvasID,
      this.config.projectID,
    );
    this.projection.serializeRows(graph.nodes);
    this.projection.serializeRows(graph.connections);
    if (!(await resume())) return;
    return { graph, projected, snapshot };
  }

  private installView(session: Session, view: PreparedView, moves: Positions) {
    const { doc, head } = session;
    const { graph, projected, snapshot } = view;
    const moved = moves.size > 0;
    this.projection.renderedWriteBase = {
      epoch: head.epoch,
      commitSeq: head.commitSeq,
    };
    this.projection.rendered = moved
      ? { ...projected, nodes: moveDTO(projected.nodes!, moves) }
      : projected;
    this.projection.current = {
      doc,
      revision: session.projectionRevision,
      snapshot: moved ? moveSnapshotNodes(snapshot, moves) : snapshot,
      draft: this.projection.draft,
    };

    this.emit({
      document: moved ? this.projection.moveEditorNodes(graph, moves) : graph,
      dto: this.dto,
    });
  }

  private async receive(
    packet: Packet,
    writePermission: boolean,
    prepared?: PreparedSnapshot<ServiceGraph>,
    view?: PreparedView,
  ) {
    if (packet.type === "error") {
      this.receiveError(packet);
      return;
    }
    if (packet.type === "yjs_presence") {
      this.members = packet.presence ?? [];
      this.refreshPeers();
      const capacity = packet.editor_capacity;
      const previous = this.view.editorCapacity;
      if (
        capacity &&
        (capacity.count !== previous?.count ||
          capacity.limit !== previous?.limit ||
          capacity.waiting !== previous?.waiting ||
          capacity.mediaFit !== previous?.mediaFit)
      ) {
        if (
          previous?.mediaFit &&
          previous.mediaFit === this.mediaFitTicket &&
          !capacity.mediaFit
        )
          this.mediaFitTicket = 0;
        this.emit({ editorCapacity: capacity });
        if (!previous) this.publishPresence();
      }
      return;
    }
    if (
      (packet.type === "yjs_history" || packet.type === "yjs_version") &&
      packet.op_id &&
      this.versionReads.resolve(packet.op_id, packet)
    ) {
      this.emit();
      return;
    }
    if (packet.type === "yjs_migration_required") {
      const state = packet.yjs_state!;
      this.dto = state.document;
      this.access.connected(writePermission);
      this.emit({
        migration: true,
        dto: state.document,
        document: serviceGraph(
          state.document,
          this.config.canvasID,
          this.config.projectID,
        ),
        writable: false,
        phase: "待启用多人协作",
      });
      return;
    }
    if (packet.type === "yjs_resume" || packet.type === "yjs_snapshot") {
      this.clearBaselineRequest();
      this.access.connected(writePermission);
      this.interruptedAt = undefined;
      this.closeReason = "peer_close";
    }
    if (packet.type === "yjs_resume") {
      if (!packet.yjs_delta!.updates.length && this.dto && packet.permissions) {
        this.dto = {
          ...this.dto,
          permissions: { ...packet.permissions, write: writePermission },
        };
        this.emit({ dto: this.dto });
      }
      await this.receiveDeltas(packet.yjs_delta!, writePermission);
      return;
    }
    if (packet.type === "yjs_snapshot") {
      const state = packet.yjs_state!;
      this.dto = state.document;
      const initial: CommittedState = {
        epoch: state.epoch,
        commitSeq: state.commitSeq,
        contentRevision: state.document.revision!,
        graphHash: state.graphHash,
        update: state.state,
        bindingRevision: state.document.revision!,
        modelVersion: 1,
        lifecycle: "ACTIVE",
        edit: this.access.permitted,
      };
      this.session?.text.capture();
      // A clean join installs these exact bytes into both Y.Docs in the
      // constructor. Replaying them here decodes the whole canvas twice more.
      // Restored drafts and subsequent snapshots still require integration.
      const freshJoin = !this.session && !this.recovery.stored;
      if (!this.session) {
        this.recovery.open(initial, prepared);
      }
      const session = this.session!;
      if (session.head.epoch !== state.epoch) {
        this.recovery.pending = initial;
        this.emit({ message: "画布版本已切换，正在查证原提交并保留本页输入" });
        this.commits.schedule();
        return;
      }
      if (!freshJoin) {
        await session.receive(
          { ...initial, snapshot: true },
          !session.parallelSubmission,
        );
      }
      // Only the authorized full snapshot can become a write baseline.
      // Replay every release before publishing the full graph, including
      // drops made while the two replicas were decoding between frames.
      const moved = new Map<string, CanvasNodeData["position"]>();
      const skipped = this.finishOpening(
        session,
        state,
        writePermission && freshJoin,
        moved,
      );
      if (freshJoin && view && !this.projection.draft && !this.gesture)
        this.installView(session, view, moved);
      await this.finishStateUpdate(session, initial);
      if (skipped)
        this.emit({ message: "画布版本或权限已变化，加载期间的移动未保存" });
      return;
    }
    if (packet.type === "yjs_delta") {
      await this.receiveDeltas(packet.yjs_delta!, writePermission);
      return;
    }
    if (packet.type === "heartbeat") {
      const changed =
        !this.access.online || this.access.permitted !== writePermission;
      this.access.connected(writePermission);
      if (changed) this.emit();
      // An idle heartbeat only renews access. Unknown receipts and recovery
      // work still need the heartbeat even when permissions did not change.
      const session = this.session;
      if (
        this.recovery.pending ||
        session?.inFlight ||
        session?.pending.length ||
        session?.recoverySources.length
      )
        this.commits.schedule();
      return;
    }
    if (packet.type === "yjs_ack" || packet.type === "yjs_not_found") {
      const id = packet.op_id;
      if (!id || !this.writes.has(id)) return;
      const receipt = packet.yjs_receipt;
      if (receipt?.status === "rejected")
        this.writes.reject(
          id,
          Object.assign(problem(receipt.code ?? "提交被拒绝", true), {
            originalOutcome: "REJECTED",
            receipt,
          }),
        );
      else this.writes.resolve(id, receipt ?? null);
    }
  }
  private clearBaselineRequest() {
    clearTimeout(this.baselineTimer);
    this.baselineTimer = undefined;
  }
  // Gap recovery, rejected edits and projection reads need the same authorized baseline.
  private requestBaseline() {
    const channel = this.channel;
    if (this.baselineTimer !== undefined || !channel?.connected) return;
    this.baselineTimer = setTimeout(() => {
      this.baselineTimer = undefined;
      if (this.channel === channel && channel.connected)
        channel.send({ type: "sync" });
    }, 5000);
    channel.send({ type: "sync" });
  }
  private async receiveDeltas(batch: YjsDeltaBatch, writePermission: boolean) {
    const session = this.session;
    const previous = this.dto;
    if (
      !session ||
      !previous ||
      session.head.epoch !== batch.epoch ||
      session.head.commitSeq !== batch.fromSeq ||
      session.head.contentRevision !== previous.revision
    ) {
      this.requestBaseline();
      return;
    }

    let seq = BigInt(batch.fromSeq);
    let dto = previous;
    // Validate and stage the whole range before changing the first row.
    const projections: API.DocumentDTO[] = [];
    const patches: (typeof this.projection.nodeDelta)[] = [];
    for (const update of batch.updates) {
      seq += BigInt(1);
      const { document, positions, removedNodes, removedEdges } = update;
      if (
        BigInt(update.commitSeq) !== seq ||
        update.fromRevision !== dto.revision ||
        (positions &&
          BigInt(document.revision) !== BigInt(update.fromRevision) + BigInt(1))
      ) {
        this.requestBaseline();
        return;
      }
      const before = dto;
      const patch =
        !positions &&
        dto.nodes &&
        !removedNodes?.length &&
        !removedEdges?.length &&
        !document.edges.length &&
        dto.name === document.name &&
        dto.schema_version === document.schema_version &&
        dto.operation_version === document.operation_version &&
        document.nodes.length <= 32
          ? replaceNodeRows(dto.nodes, document.nodes)
          : undefined;
      const nodes = positions
        ? mergePositions(dto.nodes, positions)
        : (patch ?? mergeProjection(dto.nodes, document.nodes, removedNodes));
      if (!nodes) {
        this.requestBaseline();
        return;
      }
      dto = {
        ...document,
        nodes,
        edges: mergeProjection(dto.edges, document.edges, removedEdges),
      };
      projections.push(dto);
      patches.push(
        patch ? { before, after: dto, rows: document.nodes } : undefined,
      );
    }

    this.access.permitted = writePermission;
    this.session?.text.capture();
    for (const [index, update] of batch.updates.entries()) {
      this.dto = projections[index];
      this.projection.nodeDelta = patches[index];
      const { document } = update;
      await session.receive(
        {
          epoch: batch.epoch,
          commitSeq: update.commitSeq,
          contentRevision: document.revision,
          graphHash: update.graphHash,
          update: update.update,
        },
        false,
      );
      this.projection.nodeDelta = undefined;
      if (this.disposed || this.session !== session) return;
    }
    await this.finishStateUpdate(session);
  }

  private async finishStateUpdate(
    session: CollaborationSession<ServiceGraph>,
    committed?: CommittedState,
  ) {
    if (this.disposed || this.session !== session) return;
    if (session.status === "REJECTED" && !session.inFlight) {
      const adopted = await this.recovery.install(
        session,
        committed ?? session.confirmed,
      );
      if (!adopted || this.disposed || this.session !== adopted) return;
    }
    const current = this.session;
    if (current) {
      // Exclude only resolved, non-replayable intents. In particular an
      // unconfirmed original or a later human edit must survive the handoff.
      if (current.status === "CLEAN" && !current.inFlight)
        current.releaseResolvedSources();
      await this.recovery.prepare(current);
    }
    if (this.disposed || this.session !== current) return;
    this.emit({ migration: false, message: "" });
    if (this.config.recoveryJournal !== false && !current?.parallelSubmission)
      await current?.protect();
    if (this.disposed || this.session !== current) return;
    this.render();
    this.commits.schedule();
  }

  readonly recovery: CanvasRecovery = new CanvasRecovery({
    session: () => (this.disposed ? null : this.session),
    writable: () =>
      this.access.online &&
      this.access.permitted &&
      !this.gesture &&
      !this.disposed,
    install: (initial, record, prepared) =>
      this.makeSession(initial, record, prepared),
    journalError: (error) => {
      this.journalError = error;
    },
    message: (message) => this.emit({ message }),
    render: () => this.render(),
    schedule: () => this.commits.schedule(),
  });
  private rpc(
    type: string,
    update: FrozenUpdate,
  ): Promise<DurableReceipt | null> {
    const channel = this.channel;
    if (!this.access.online || !channel?.connected)
      return Promise.reject(problem("画布离线，修改保留在本页"));
    if (this.writes.size) return Promise.reject(problem("原提交尚未确认"));
    return this.writes.request(
      update.updateId,
      () => channel.send({ type, op_id: update.updateId, body: update }),
      12000,
      () => problem("回执超时，等待心跳查证"),
    );
  }
  private readonly commits: CanvasCommitQueue<ServiceGraph> =
    new CanvasCommitQueue<ServiceGraph>({
      state: () => ({
        session: this.disposed ? null : this.session,
        online: this.access.online,
        writable: this.access.permitted,
        paused: this.gesture,
        replacing: !!this.recovery.pending,
      }),
      replace: () => this.recovery.adopt(),
      idle: (session) => this.recovery.prepare(session),
      accepted: (session) => {
        this.emit({ message: "" });
        if (session.sealed) this.requestBaseline();
      },
      failed: async (session, cause) => {
        if (this.recovery.missing) {
          try {
            await this.recovery.restore(
              session,
              this.recovery.pending ?? session.confirmed,
            );
          } catch (error) {
            this.journalError =
              error instanceof Error ? error : problem("本机草稿归档失败");
          }

          return;
        }
        // Durable rejections are archived as part of synchronization. The
        // editor can continue with the authoritative graph and private drafts.
        const retrying =
          !this.access.online ||
          (cause instanceof Error &&
            cause.message === "回执超时，等待心跳查证");
        if (session.sealed) this.requestBaseline();
        else if (!retrying)
          this.emit({
            message: cause instanceof Error ? cause.message : "保存尚未确认",
          });
      },
      render: () => this.render(),
    });

  canAccept = (state: CanvasEditorState) =>
    this.opening
      ? this.canMoveOpening(state)
      : !!this.session &&
        this.view.writable &&
        this.session.pending.length < 128 &&
        !canvasCapacityIssue(state.nodes.length, state.connections.length) &&
        this.projection.fits(state, this.view.document);

  /** Connection gestures must publish their complete graph, never the upload-ready subset. */
  canAcceptConnectionGraph = (state: CanvasEditorState): boolean => {
    if (
      !this.projection.rendered ||
      this.session?.status === "UNKNOWN" ||
      this.session?.inFlight ||
      !this.canAccept(state)
    )
      return false;
    try {
      for (const node of state.nodes) {
        this.media.connectionNode(node);
        const config = node.serviceData?.config;
        const composers = [config?.composer, config?.draft?.composer] as (
          PromptDraft | undefined
        )[];
        if (
          composers.some((composer) =>
            composer?.references?.some(
              (reference) => reference.source?.kind === "pending_upload",
            ),
          )
        )
          return false;
      }
      // Run the same full projection as change(), before the editor publishes it.
      serviceDocumentFromEditor(this.projection.rendered, state);
      return true;
    } catch {
      return false;
    }
  };
  // Automatic delivery and explicit adoption share a single write path.
  // Text belongs to the live XmlFragment, never to a projected graph field.
  hasPendingCanvasEdit = () =>
    this.gesture ||
    this.session?.status !== "CLEAN" ||
    !!this.session?.inFlight;
  applyNodeResult = (state: CanvasEditorState, nodeID: string) => {
    const graph = this.view.document;
    const slot = graph ? canvasNodeSlots(graph.nodes).get(nodeID) : undefined;
    const session = this.session;
    if (
      !session ||
      !graph ||
      slot === undefined ||
      !this.canAccept(state) ||
      !this.access.online ||
      this.view.migration ||
      this.inputs.editing() ||
      session.status !== "CLEAN" ||
      session.sealed ||
      this.projection.renderedWriteBase?.commitSeq !== session.head.commitSeq ||
      state.nodes[slot]?.id !== nodeID ||
      state.nodes[slot].type !== graph.nodes[slot].type
    )
      throw problem("画布正在编辑，生成结果已保留在历史记录");
    const node = state.nodes[slot];
    if (node.type !== "text") {
      this.changeOneNode(state, nodeID);
      return;
    }
    this.inputs.applyResult(
      nodeID,
      node,
      session,
      this.undoManager,
      !!this.draftArchivePending,
    );
  };
  // The preface has no journal, content version or write authority. Only a
  // root translation may enter this page-local queue. A complete document
  // and the normal server checks are still required for any durable write.
  private showOpening(data: SceneOpening) {
    if (
      this.session ||
      this.recovery.stored ||
      this.view.document ||
      !data.epoch ||
      !revisionString(data.commitSeq) ||
      !data.graphHash ||
      !Number.isSafeInteger(data.count) ||
      data.document?.id !== this.config.canvasID ||
      data.document.project_id !== this.config.projectID ||
      data.document.permissions?.read !== true ||
      !data.document.nodes?.length ||
      data.document.nodes.length > 64 ||
      data.count <= data.document.nodes.length
    )
      return;
    let document: CanvasEditorState;
    try {
      document = serviceGraph(
        data.document,
        this.config.canvasID,
        this.config.projectID,
      );
    } catch {
      // Some node types need references outside the visible region.
      // Fall back to the full snapshot without closing a valid socket.
      return;
    }
    this.access.connected(false);
    this.opening = {
      ...data,
      movable:
        data.movable === true &&
        data.document.permissions?.write === true &&
        !data.document.read_only_reason,
      moves: [],
    };
    this.projection.renderedWriteBase = {
      epoch: data.epoch,
      commitSeq: data.commitSeq,
    };
    this.emit({ document, dto: data.document, message: "" });
  }

  private canMoveOpening(state: CanvasEditorState) {
    const graph = this.view.document;
    return (
      !!this.opening &&
      this.opening.moves.length < 128 &&
      this.view.openingMove === true &&
      !!graph &&
      state.connections === graph.connections &&
      state.nodes.length === graph.nodes.length &&
      state.nodes.every(
        (node, i) =>
          sameEditorRow(graph.nodes[i], node, true) &&
          Number.isFinite(node.position.x) &&
          Number.isFinite(node.position.y),
      )
    );
  }

  private finishOpening(
    session: Session,
    state: State,
    writable: boolean,
    applied: Map<string, CanvasNodeData["position"]>,
  ) {
    const opening = this.opening;
    if (!opening) return false;
    this.opening = undefined;
    if (!opening.moves.length) return false;
    if (
      !writable ||
      !opening.movable ||
      opening.epoch !== state.epoch ||
      opening.commitSeq !== state.commitSeq ||
      opening.graphHash !== state.graphHash ||
      opening.document.revision !== state.document.revision
    )
      return true;
    this.committingMove = true;
    try {
      for (const moves of opening.moves) {
        this.undoManager?.stopCapturing();
        if (!session.moveNodes(moves, opening.commitSeq)) return true;
        for (const [id, point] of moves) applied.set(id, point);
      }
    } finally {
      this.committingMove = false;
      this.undoManager?.stopCapturing();
    }
    return false;
  }

  getWriteBase = () => this.projection.renderedWriteBase;
  change = (
    state: CanvasEditorState,
    stable: boolean,
    resizeNodeIds: readonly string[] = [],
    writeBase?: CanvasWriteBaseline,
    movedNodeIds?: ReadonlySet<string>,
  ) => {
    const graph = this.view.document;
    if (this.opening) {
      if (
        stable &&
        !resizeNodeIds.length &&
        movedNodeIds?.size &&
        graph &&
        this.canMoveOpening(state)
      ) {
        const moves = new Map<string, CanvasNodeData["position"]>();
        for (const [i, node] of state.nodes.entries()) {
          const old = graph.nodes[i].position;
          if (old.x === node.position.x && old.y === node.position.y) continue;
          if (!movedNodeIds.has(node.id)) return;
          moves.set(node.id, { ...node.position });
        }
        if (moves.size) {
          this.opening.moves.push(moves);
          this.emit({ document: state });
        }
      }
      return;
    }
    if (
      !resizeNodeIds.length &&
      !movedNodeIds?.size &&
      graph &&
      state.nodes !== graph.nodes &&
      state.connections === graph.connections &&
      state.nodes.length === graph.nodes.length &&
      state.nodes.every((row, index) => sameEditorRow(graph.nodes[index], row))
    ) {
      state = { ...state, nodes: graph.nodes };
    }
    if (stable && !resizeNodeIds.length) {
      if (
        state.nodes === graph?.nodes &&
        state.connections === graph.connections &&
        this.finishUnchangedGesture(graph)
      )
        return;
      if (movedNodeIds?.size && this.commitMove(state, movedNodeIds, writeBase))
        return;
    }
    const generation = this.session?.generation;
    this.applyEditorChange(
      state,
      stable,
      this.projection.rendered,
      resizeNodeIds,
      writeBase ??
        (this.gesture
          ? this.draftWriteBase
          : this.projection.renderedWriteBase),
      writeBase !== undefined && resizeNodeIds.length > 0,
    );
    // A drop into a group or a concurrent content update takes the full
    // projection path. Announce the actual resulting positions there too.
    if (
      stable &&
      movedNodeIds?.size &&
      this.session?.generation !== generation &&
      this.session?.pending.length &&
      this.view.document
    )
      this.publishReleasedMove(
        new Map(
          this.view.document.nodes
            .filter((node) => movedNodeIds.has(node.id))
            .map((node) => [node.id, node.position]),
        ),
      );
  };

  private finishUnchangedGesture(graph: CanvasEditorState) {
    if (!this.gesture) return true;
    if (
      !this.projection.draft ||
      this.projection.current?.draft !== this.projection.draft ||
      this.projection.draft.nodes !== graph.nodes ||
      this.projection.draft.connections !== graph.connections
    )
      return false;
    this.gesture = false;
    this.render();
    this.commits.schedule();
    return true;
  }

  private changeOneNode(state: CanvasEditorState, nodeID: string) {
    const projection = this.projection.current;
    const { session } = this;
    const { rendered, renderedWriteBase } = this.projection;
    const graph = this.view.document;
    const slot = graph ? canvasNodeSlots(graph.nodes).get(nodeID) : undefined;
    if (
      !session ||
      !graph ||
      slot === undefined ||
      !rendered ||
      !projection ||
      projection.doc !== session.doc ||
      projection.revision !== session.projectionRevision ||
      this.gesture ||
      this.draftArchivePending ||
      this.media.hasLocalMedia(this.projection.draft) ||
      this.media.pending ||
      projection.draft !== this.projection.draft ||
      this.view.dto !== this.dto ||
      renderedWriteBase?.epoch !== session.head.epoch ||
      state.connections !== graph.connections ||
      state.nodes.length !== graph.nodes.length ||
      state.nodes[slot]?.id !== nodeID ||
      localSource(state.nodes[slot]) ||
      !state.nodes.every((node, i) => i === slot || graph.nodes[i] === node) ||
      !this.canAccept(state)
    )
      return this.change(state, true);
    const edit = nodeEdit(projection.snapshot, rendered, state, slot);
    if (!edit) return this.change(state, true);
    session.change(edit.after, edit.before, renderedWriteBase.commitSeq);
  }

  /** Pointer release may race a previous acknowledgement. Only an isolated
   * position change can bypass the full editor → service conversion. */
  private commitMove(
    state: CanvasEditorState,
    ids: ReadonlySet<string>,
    base?: CanvasWriteBaseline,
  ) {
    const session = this.session;
    const graph = this.view.document;
    const projection = this.projection.current;
    if (
      !session ||
      !graph ||
      !this.projection.rendered ||
      !projection ||
      projection.doc !== session.doc ||
      projection.draft === undefined ||
      (this.gesture
        ? this.projection.draft?.nodes !== graph.nodes ||
          this.projection.draft.connections !== graph.connections
        : projection.draft !== this.projection.draft) ||
      this.view.dto !== this.dto ||
      this.draftArchivePending ||
      (base && base.epoch !== session.head.epoch) ||
      state.connections !== graph.connections ||
      state.nodes.length !== graph.nodes.length ||
      !this.canAccept(state)
    )
      return false;
    const moves = new Map<string, CanvasNodeData["position"]>();
    for (let i = 0; i < state.nodes.length; i++) {
      const node = state.nodes[i];
      const original = graph.nodes[i];
      if (node === original) continue;
      // Group entry, media publication or any other concurrent editor change
      // still needs the regular projection and its domain checks.
      if (!sameEditorRow(original, node, ids.has(node.id))) return false;
      if (node.position === original.position) continue;
      const { x, y } = node.position;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      if (x !== original.position.x || y !== original.position.y)
        moves.set(node.id, { x, y });
    }
    // A round trip may produce fresh position objects. Only skip after
    // comparing every other field with the latest live graph above.
    if (!moves.size) return this.finishUnchangedGesture(graph);
    const before = projection.snapshot;
    const after = moveSnapshotNodes(before, moves);
    // Capture-phase pointer activation can report the unmodified document
    // as an unfinished gesture before the node acquires pointer capture.
    this.gesture = false;
    this.committingMove = true;
    try {
      if (!session.moveNodes(moves, base?.commitSeq))
        session.change(after, before, base?.commitSeq);
    } finally {
      this.committingMove = false;
      this.undoManager?.stopCapturing();
    }
    // Keep both projections at the same optimistic position until the next
    // authoritative delta. Never replace a pending move with an older DTO.
    this.projection.rendered = {
      ...this.projection.rendered,
      nodes: moveDTO(this.projection.rendered.nodes!, moves),
    };
    const document = this.projection.moveEditorNodes(graph, moves);
    this.projection.draftBase = this.projection.rendered;
    this.draftWriteBase = base;
    projection.snapshot = after;
    projection.revision = session.projectionRevision;
    projection.draft = this.projection.draft = document;
    this.publishReleasedMove(moves);
    this.emit({ document });
    return true;
  }

  /** Stage the whole operation outside the shared document until every image has a receipt. */
  beginImageDerivation: BeginCanvasImageDerivation = (source, dialogSignal) => {
    const session = this.session;
    const epoch = this.getDocumentEpoch();
    const identity = canvasContentReferenceIdentity(source);
    const sourceURL = localSource(source);

    const { signal } = this.requestContext.withSignal(dialogSignal);
    const requireCurrentSession = () => {
      signal.throwIfAborted();
      const graph = this.view.document;
      if (
        !epoch ||
        this.session !== session ||
        this.getDocumentEpoch() !== epoch ||
        !graph
      )
        throw problem("画布权限或版本已变化，请重新打开图片工具");
      return graph;
    };
    const requireSource = (graph: CanvasEditorState) => {
      const node = graph.nodes.find((item) => item.id === source.id);
      if (
        node?.type !== "image" ||
        !identity ||
        canvasContentReferenceIdentity(node) !== identity
      )
        throw problem("来源图片已变化，请重新打开图片工具");
      return node;
    };
    const currentGraph = () => {
      const graph = requireCurrentSession();
      if (!this.view.writable) throw problem("画布当前无法接收派生图片");
      const node = requireSource(graph);
      if (sourceURL && sourceURL !== localSource(node))
        throw problem("来源图片已变化，请重新打开图片工具");
      this.media.connectionNode(node);
      return graph;
    };
    currentGraph();
    const readSource = () => {
      const node = requireSource(currentGraph());
      const reference = canvasContentReference(node);
      const stored = node.serviceData?.config?.editor?.files?.find(
        (file) => file.purpose === "CONTENT",
      );
      if (
        !reference?.fileId ||
        (stored
          ? !stored.version ||
            stored.fileId !== reference.fileId ||
            stored.version !== reference.version
          : node.serviceData?.media_ref?.asset_id !== reference.fileId)
      )
        throw problem("来源图片尚未确认，请重新选择");
      const request = this.beginResultRead(currentGraph, signal);
      request.signal.addEventListener("abort", request.release, { once: true });
      return {
        signal: request.signal,
        bytes: readProjectImageBytes(
          this.config.projectID,
          reference.fileId,
          stored?.version,
          request.signal,
        ),
      };
    };
    const upload = this.media.imageBatch(signal, currentGraph, this.subscribe);
    const submit: ReturnType<BeginCanvasImageDerivation>["submit"] = async (
      images,
    ) => {
      const uploaded = await upload(images);
      // Do not place a derived edit behind an older, independently accepted write.
      if (session?.inFlight || session?.pending.length || this.commits.busy)
        await this.waitForSavedSnapshot(
          currentGraph,
          signal,
          () =>
            !session?.inFlight &&
            !session?.pending.length &&
            !this.commits.busy,
        );
      currentGraph();
      const dto = this.dto;
      if (
        !session ||
        !dto ||
        dto.revision !== session.head.contentRevision ||
        this.gesture
      )
        throw problem("画布正在编辑，请稍后重试");
      const base = serviceProjection(
        session.committedSnapshot,
        asShared(dto),
      ) as unknown as API.DocumentDTO;
      const current = serviceGraph(
        base,
        this.config.canvasID,
        this.config.projectID,
      );
      requireSource(current);
      const existingIDs = new Set(current.nodes.map((node) => node.id));
      const candidate = appendCanvasDerivedImages(
        current,
        source.id,
        uploaded.map((node) => {
          if (
            existingIDs.has(node.id) ||
            !node.documentData?.fileReferences?.some(
              (ref) => ref.purpose === "CONTENT",
            )
          )
            throw problem("派生图片的素材身份无效");
          const metadata = { ...node.metadata };
          delete metadata.content;
          return { ...node, metadata };
        }),
      );
      if (!this.canAccept(candidate))
        throw problem("画布当前无法接收派生图片，请稍后重试");
      const after = serviceSnapshot(
        asShared(serviceDocumentFromEditor(base, candidate)),
      );
      const admit = await session.prepareReviewedChange(
        after,
        serviceSnapshot(asShared(base)),
      );
      currentGraph();
      if (this.gesture) throw problem("画布正在编辑，请稍后重试");
      recordCanvasHistory(
        this.undoManager!,
        this.session!.snapshot,
        after,
        admit,
      );
      this.render();
      this.commits.schedule();
      const derivedIDs = new Set(images.map((image) => image.id));
      const originEdgeIDs = candidate.connections
        .filter(
          (edge) =>
            edge.fromNodeId === source.id && derivedIDs.has(edge.toNodeId),
        )
        .map((edge) => edge.id);
      return async () => {
        await this.waitForSavedSnapshot(
          requireCurrentSession,
          signal,
          (saved) => {
            const savedNodes = new Map(
              saved.nodes?.map((node) => [node.id, node]),
            );
            const savedEdges = new Set(saved.edges?.map((edge) => edge.id));
            return (
              uploaded.every(
                (image) =>
                  savedNodes.get(image.id)?.media_ref?.asset_id ===
                  image.documentData?.fileReferences?.find(
                    (ref) => ref.purpose === "CONTENT",
                  )?.fileId,
              ) && originEdgeIDs.every((id) => savedEdges.has(id))
            );
          },
        );
      };
    };
    return { signal, readSource, submit };
  };

  private commitEditorChange(
    state: CanvasEditorState,
    base: API.DocumentDTO,
    writeBase?: CanvasWriteBaseline,
  ) {
    const session = this.session!;
    const after = serviceDocumentFromEditor(base, state);
    const snapshot = serviceSnapshot(asShared(after));
    const previous = serviceSnapshot(asShared(base));
    if (writeBase && writeBase.epoch !== session.head.epoch) {
      session.retainRejectedChange(snapshot, previous, "EPOCH_CHANGED");
      return after;
    }
    try {
      recordCanvasHistory(
        this.undoManager!,
        this.session!.snapshot,
        snapshot,
        () => session.change(snapshot, previous, writeBase?.commitSeq),
      );
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "TARGET_DELETED")
        throw error;
      session.retainRejectedChange(snapshot, previous, "TARGET_DELETED");
    }
    return after;
  }

  private retryDraft() {
    if (this.projection.draft)
      this.applyEditorChange(
        this.projection.draft,
        !this.gesture,
        this.projection.draftBase ?? this.projection.rendered,
        this.draftResizeNodeIds,
        this.draftWriteBase,
        this.guardedResize,
      );
  }
  private applyEditorChange(
    state: CanvasEditorState,
    stable: boolean,
    base: API.DocumentDTO | null,
    resizeNodeIds: readonly string[],
    writeBase?: CanvasWriteBaseline,
    guardedResize = false,
  ) {
    if (!this.session || !base) return;
    if (!this.canAccept(state)) {
      if (stable && this.gesture) {
        this.gesture = false;
        this.projection.draftBase ??= base;
        this.render({ refreshEditor: true });
        this.commits.schedule();
      }
      return;
    }
    // A capture-phase press guards editing before the drag begins.
    // Keep its exact, unmodified graph eligible for incremental updates.
    if (
      !stable &&
      !resizeNodeIds.length &&
      !this.draftArchivePending &&
      this.projection.current?.draft === this.projection.draft &&
      state.nodes === this.view.document?.nodes &&
      state.connections === this.view.document.connections
    )
      this.projection.current.draft = state;
    this.projection.draft = state;
    this.projection.draftBase = base;
    this.draftWriteBase = writeBase;
    this.guardedResize = guardedResize;
    this.draftResizeNodeIds = resizeNodeIds;
    this.gesture = !stable;
    if (!stable) {
      this.emit();
      return;
    }
    const blocked = this.media.sync(state, this.access.online);
    const baseline =
      blocked.size || (resizeNodeIds.length && !guardedResize)
        ? serviceGraph(base, this.config.canvasID, this.config.projectID).nodes
        : [];
    const nodes = state.nodes.flatMap((node) =>
      blocked.has(node.id)
        ? baseline.filter((old) => old.id === node.id)
        : [node],
    );
    const ids = new Set(nodes.map((node) => node.id));
    const ready = {
      ...state,
      nodes,
      connections: state.connections.filter(
        (edge) => ids.has(edge.fromNodeId) && ids.has(edge.toNodeId),
      ),
    };
    const staleResizes = new Map<string, CanvasResizeRect>();
    try {
      if (resizeNodeIds.length && !guardedResize) {
        const before = this.session.snapshot;
        const latest = serviceGraph(
          serviceProjection(
            before,
            asShared(this.dto ?? base),
          ) as unknown as API.DocumentDTO,
          this.config.canvasID,
          this.config.projectID,
        );
        for (const nodeId of resizeNodeIds) {
          const initial = baseline.find((node) => node.id === nodeId);
          if (!initial) continue;
          const target = latest.nodes.find((node) => node.id === nodeId);
          const rect = canvasNodeResizeRect(initial);
          if (
            !target ||
            initial.type !== target.type ||
            !nodeHasResizeGeometry(target, rect) ||
            !Object.is(getNodeResizeRatio(target), getNodeResizeRatio(initial))
          )
            staleResizes.set(nodeId, rect);
        }
      }
      if (staleResizes.size) {
        const discardStaleResize = (node: CanvasNodeData) => {
          const rect = staleResizes.get(node.id);
          return rect ? applyCanvasNodeResize(node, rect) : node;
        };
        ready.nodes = ready.nodes.map(discardStaleResize);
        this.projection.draft = {
          ...state,
          nodes: state.nodes.map(discardStaleResize),
        };
        this.draftResizeNodeIds = resizeNodeIds.filter(
          (id) => !staleResizes.has(id),
        );
      }
      const after = this.commitEditorChange(ready, base, writeBase);
      // Later media completion replays only changes omitted from the submitted graph.
      this.projection.draftBase = after;
      this.draftArchivePending = false;
      this.draftResizeNodeIds = this.draftResizeNodeIds.filter((id) =>
        blocked.has(id),
      );
    } catch (cause) {
      if (cause instanceof Error && cause.message === "RECOVERY_SOURCE_BUDGET")
        this.draftArchivePending = true;
      // Retry the explicit differences from the original projection. Using the
      // refreshed view would turn unrelated remote edits into stale local writes.
      this.render({
        refreshEditor: true,
        message: cause instanceof Error ? cause.message : "修改需要恢复",
      });
      this.commits.schedule();
      return;
    }
    this.render(
      staleResizes.size
        ? { refreshEditor: true, message: "节点尺寸或比例已更新，请重新调整" }
        : undefined,
    );
    this.commits.schedule();
  }

  rename = (name: string, writeBase?: CanvasWriteBaseline) => {
    const value = name.trim();
    if (
      !this.view.writable ||
      !this.session ||
      !value ||
      [...value].length > 128
    )
      throw problem("名称需为1至128个字符");
    const before = this.session.snapshot;
    const after = { ...before, title: value };
    if (writeBase && writeBase.epoch !== this.session.head.epoch)
      this.session.retainRejectedChange(after, before, "EPOCH_CHANGED");
    else this.session.change(after, before, writeBase?.commitSeq);
    this.commits.schedule();
  };

  get contentRevision() {
    return this.session?.head.contentRevision;
  }
  get commitSeq() {
    return this.session?.head.commitSeq ?? "0";
  }

  history = (direction: "undo" | "redo") => {
    this.applyHistory(this.undoManager, direction);
  };
  private applyHistory(
    manager: Y.UndoManager | null,
    direction: "undo" | "redo",
  ) {
    if (!this.view.writable || !manager || !this.session) return;
    const frame = canvasHistoryFrame<ServiceGraph>(manager, direction);
    if (frame) {
      const from = direction === "undo" ? frame.after : frame.before,
        to = direction === "undo" ? frame.before : frame.after;
      const retained = new Set(to.graph.nodes.map((node) => node.id));
      const removing = new Set(
        from.graph.nodes
          .filter((node) => !retained.has(node.id))
          .map((node) => node.id),
      );
      const currentGraph = this.session.snapshot.graph;
      const knownEdges = new Set(from.graph.connections.map((edge) => edge.id));
      const parents = new Map(
        (from.graph.nodes as ServiceGraph["nodes"][number][]).map((node) => [
          node.id,
          node.parentId,
        ]),
      );
      const foreignDependency =
        (
          currentGraph.connections as ServiceGraph["connections"][number][]
        ).some(
          (edge) =>
            !knownEdges.has(edge.id) &&
            (removing.has(edge.fromNodeId) || removing.has(edge.toNodeId)),
        ) ||
        (currentGraph.nodes as ServiceGraph["nodes"][number][]).some(
          (node) =>
            node.parentId &&
            removing.has(node.parentId) &&
            !removing.has(node.id) &&
            parents.get(node.id) !== node.parentId,
        );
      if (foreignDependency) {
        this.emit({
          message: "该对象已有其他编辑，无法单独撤销创建。协作者的内容已保留",
        });
        return;
      }
      for (const collection of ["nodes", "connections"] as const) {
        const fingerprint = (item: unknown) =>
          collection === "nodes"
            ? historyNodeFingerprint(item as ServiceGraph["nodes"][number])
            : canvasGraphFingerprint(item);
        const previous = new Map(
          from.graph[collection].map((item) => [item.id, item]),
        );
        const target = new Map(
          to.graph[collection].map((item) => [item.id, item]),
        );
        const current = new Map(
          currentGraph[collection].map((item) => [item.id, item]),
        );
        if (
          [...previous].some(
            ([id, item]) =>
              !target.has(id) &&
              current.has(id) &&
              fingerprint(current.get(id)!) !== fingerprint(item),
          )
        ) {
          this.emit({
            message: "该对象已有其他编辑，无法单独撤销创建。协作者的内容已保留",
          });
          return;
        }
      }
    }
    applyCanvasHistory(this.session.doc, manager, direction, {
      epoch: this.session.head.epoch,
      commitSeq: this.session.head.commitSeq,
    });

    this.render();
    this.commits.schedule();
  }
  private requestVersionRead(request: VersionReadRequest): Promise<Packet> {
    const channel = this.channel;
    if (!this.access.online || !channel?.connected)
      return Promise.reject(problem("Canvas is disconnected"));
    const id = crypto.randomUUID();
    const read = this.versionReads.request(
      id,
      () => channel.send({ ...request, op_id: id }),
      12000,
      () => problem("Request timed out"),
    );
    this.emit();
    return read;
  }
  async versions(before = "0"): Promise<YjsVersion[]> {
    const result = await this.requestVersionRead({
      type: "yjs_history",
      body: { before },
    });
    return result.yjs_versions ?? [];
  }
  async version(id: string): Promise<API.DocumentDTO> {
    const result = await this.requestVersionRead({
      type: "yjs_version",
      body: { id },
    });
    if (!result.document) throw problem("Version unavailable");
    return result.document;
  }
  private async confirmedSnapshot(receipt: DurableReceipt) {
    // A later snapshot may overtake the original ACK. Only the immutable
    // accepted revision can prove whether its single-value intent prevailed.
    if (!/^(0|[1-9]\d*)$/.test(receipt.contentRevision))
      throw problem("原提交版本无效");
    const revision = BigInt(receipt.contentRevision);
    if (revision >= BigInt("9223372036854775807"))
      throw problem("原提交历史版本暂不可查证");
    const versions = await this.versions(String(revision + BigInt(1)));
    const original = versions.find(
      (version) =>
        version.epoch === receipt.epoch &&
        version.revision === receipt.contentRevision,
    );
    if (!original) throw problem("原提交历史版本不可用");
    const document = await this.version(original.id);
    if (
      document.id !== this.config.canvasID ||
      document.project_id !== this.config.projectID ||
      document.revision !== receipt.contentRevision
    )
      throw problem("原提交历史版本身份不符");
    return serviceSnapshot(asShared(document));
  }
  retry = () => {
    if (!this.view.document) this.emit({ message: "", phase: "正在连接" });
    if (this.access.retryCapacity()) return;
    this.media.clearErrors();
    this.retryDraft();
    if (!this.access.online) this.access.resume();
    else this.commits.schedule();
  };
  stop(reason?: "access_revoked") {
    if (this.disposed) return;
    this.opening = undefined;
    if (reason === "access_revoked") {
      this.dto = null;
      this.projection.draft = null;
      this.projection.rendered = null;
      this.projection.renderedWriteBase = undefined;
      this.projection.draftBase = null;
      this.draftWriteBase = undefined;
      this.guardedResize = false;
      this.draftArchivePending = false;
      this.draftResizeNodeIds = [];
    }
    let captureFailed = false;
    try {
      this.session?.text.capture();
    } catch {
      captureFailed = true;
    }
    if (this.inputs.dispose()) captureFailed = true;
    const session = this.session,
      journal = this.journal;
    let needsProtection = false;
    if (
      session &&
      !session.protected &&
      this.config.recoveryJournal !== false
    ) {
      try {
        needsProtection = session.hasPendingIntent;
      } catch {
        captureFailed = true;
      }
    }
    if (captureFailed || (needsProtection && !journal))
      this.closingDraftProtection = "UNAVAILABLE";
    else if (needsProtection) this.closingDraftProtection = "PENDING";
    const lifecycle = ++this.journalLifecycle;
    const completeProtection = (saved: boolean) => {
      if (
        this.journalLifecycle !== lifecycle ||
        this.closingDraftProtection !== "PENDING"
      )
        return;
      this.closingDraftProtection = saved ? undefined : "UNAVAILABLE";
      this.emit();
    };
    if (journal)
      void (async () => {
        const protection = session?.protect();
        await journal.close(protection);
        return (await protection) === true;
      })().then(completeProtection, () => completeProtection(false));
    this.journal = null;
    this.journalReady = false;
    this.disposed = true;
    this.mediaFitTicket = 0;
    this.cursor = null;
    this.activity = null;
    this.movePreview = undefined;
    this.clearReleasedMove();
    this.versionReads.cancel(problem("Canvas closed"));
    this.access.stop();
    this.clearBaselineRequest();

    this.channel?.close();
    this.channel = null;
    this.writes.cancel(problem("页面已关闭"));
    this.media.dispose();
    this.timeline.resetHistory();
    this.undoManager?.destroy();
    this.projection.current = undefined;
    this.session?.destroy();
    this.session = null;
    this.recovery.pending = null;

    this.emit(
      reason === "access_revoked"
        ? {
            document: null,
            dto: null,
            inputDrafts: {},
            editorCapacity: undefined,
            message: "画布访问权限已失效",
          }
        : { editorCapacity: undefined },
    );
    this.members = [];
    this.setPeers([]);
    // A removed membership is also a scope change. A retired socket must
    // never refresh the destination of a newer space or account switch.
    if (reason === "access_revoked" && this.requestContext.isCurrent())
      notifyScopeDenied();
  }
}
