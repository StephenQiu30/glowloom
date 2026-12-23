import { openHocuspocusChannel } from "@glowloom/canvas/sync/hocuspocus";
import { createPresenceScheduler, reconnectDelay } from "@glowloom/canvas/sync";
import { readCanvasSnapshot } from "@glowloom/canvas/snapshot";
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
import { reconcileTimelineConnections } from "@/components/canvas-editor/lib/canvas-timeline-connections.ts";
import {
  CollaborationSession,
  type CommittedState,
  type PreparedSnapshot,
  type DurableReceipt,
  type FrozenUpdate,
  type RecoveryRecord,
} from "@glowloom/canvas/session";
import {
  archiveRecovery,
  recoveryFields,
  type RecoveryField,
} from "@glowloom/canvas/recovery";
import {
  nodeTextBinding,
  canvasUndoManager,
  applyCanvasHistory,
  type NodeTextBinding,
  type CanvasTextDraft,
} from "@glowloom/canvas/model";
import {
  serviceSnapshot,
  serviceProjection,
  type ServiceDocument,
  type ServiceGraph,
} from "@glowloom/canvas/service-document";
import type * as Y from "yjs";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import { richTextSchema } from "@glowloom/canvas/rich-text";
import type { Transaction } from "@tiptap/pm/state";
import { DOMParser as PromptDOMParser } from "@tiptap/pm/model";
import type { ComposerSession } from "@/components/generation/composer-session";
import {
  getRequestContext,
  notifyScopeDenied,
  RequestError,
} from "@/lib/request";
import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json.ts";
import { canvasCapacityIssue } from "@/components/canvas-editor/lib/canvas-graph-commit.ts";
import { directorFingerprint } from "@/components/canvas-editor/director/director-model.ts";
import { validateDirectorDocument } from "@/components/canvas-editor/director/director-workspaces.ts";
import {
  readTimeline,
  type Timeline,
} from "@/components/canvas-editor/timeline/timeline-model.ts";
import { serviceDocumentFromEditor, serviceGraph } from "./service-graph";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";
import { publishCanvasMedia, type CanvasMediaReceipt } from "./publish-media";
import { appendCanvasDerivedImages } from "@/components/canvas-editor/lib/canvas-image-derivation.ts";
import {
  canvasContentReference,
  canvasContentReferenceIdentity,
} from "@/components/canvas-editor/lib/canvas-media-continuity.ts";
import { readProjectImageBytes } from "./lib/canvas-file-preview";
import {
  canvasNodeSlots,
  copyForPlacement,
  replaceNodeRows,
  sharesPlacementIndex,
} from "./lib/canvas-node-index";
import { nodeEdit, projectChangedNodes } from "./lib/canvas-node-projection";
import type {
  BeginCanvasImageDerivation,
  CanvasMediaFitChange,
  CanvasWriteBaseline,
} from "@/components/canvas-editor/types/canvas-document-integration.ts";
import {
  validatePromptDraft,
  emptyPromptDraft,
  type PromptDraft,
} from "@/components/generation/prompt-document";

type State = {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  state: string;
  graphHash: string;
  document: API.DocumentDTO;
};
export type CanvasActivity = {
  kind: "select" | "move" | "resize" | "edit" | "connect";
  nodeIds: string[];
  positions?: CanvasNodeData["position"][];
  /** Confirmed coordinates for the same ids, never an authorization. */
  origins?: CanvasNodeData["position"][];
};
export type CanvasEditorCapacity = {
  count: number;
  limit: number;
  waiting: boolean;
  /** Absent on older servers. Nonzero echoes the requesting page's turn. */
  mediaFit?: number;
  operationHints?: boolean;
  moveOrigins?: boolean;
};
export type YjsPeer = {
  actorId: string;
  clientId: string;
  cursor: { x: number; y: number } | null;
  updatedAt: string;
  joinedAt?: string;
  writable?: boolean;
  activity?: CanvasActivity;
  operation?: { nodeId: string; seq: number };
};
type YjsVersion = {
  id: string;
  epoch: string;
  revision: string;
  createdAt: string;
  reason: string;
};
type VersionReadRequest =
  | { type: "yjs_history"; body: { before: string } }
  | { type: "yjs_version"; body: { id: string } };
type PositionDelta = {
  id: string;
  before: { x: number; y: number };
  after: { x: number; y: number };
};
type YjsDelta = {
  positions?: PositionDelta[];
  commitSeq: string;
  fromRevision: string;
  graphHash: string;
  update: string;
  document: API.DocumentDTO & {
    revision: string;
    nodes: API.NodeDTO[];
    edges: API.Edge[];
  };
  removedNodes?: string[];
  removedEdges?: string[];
};
type YjsDeltaBatch = {
  epoch: string;
  fromSeq: string;
  updates: YjsDelta[];
};
type SceneOpening = Pick<
  State,
  "epoch" | "commitSeq" | "graphHash" | "document"
> & {
  count: number;
  movable: boolean;
};
type Packet = {
  opening?: SceneOpening;
  yjs_delta?: YjsDeltaBatch;
  presence?: YjsPeer[];
  move_preview?: boolean;
  editor_capacity?: CanvasEditorCapacity;
  yjs_versions?: YjsVersion[];
  document?: API.DocumentDTO;
  type: string;
  yjs_state?: State;
  yjs_receipt?: DurableReceipt & { status: string; code?: string };
  actor_id?: string;
  op_id?: string;
  permissions?: API.Permissions;
  status?: number;
  code?: string;
};
export type RetainedCanvasInput = {
  draft: PromptDraft;
  baseline: PromptDraft | null;
  reason: string;
};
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
type DraftSource = RecoveryRecord<ServiceGraph>["recoverySources"][number];

const backgroundConflictCodes = new Set([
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

const isAccessRevocation = (packet: Packet) =>
  packet.type === "error" && (packet.status === 403 || packet.status === 404);
function readPacket(data: unknown): Packet {
  const value: unknown =
    data instanceof ArrayBuffer
      ? readCanvasSnapshot(new Uint8Array(data))
      : JSON.parse(String(data));
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw problem("协作消息无效");
  const packet = value as Record<string, unknown>;
  if (
    typeof packet.type !== "string" ||
    !packet.type ||
    [packet.actor_id, packet.op_id, packet.code].some(
      (field) => field !== undefined && typeof field !== "string",
    ) ||
    (packet.status !== undefined && !Number.isInteger(packet.status))
  )
    throw problem("协作消息无效");
  return packet as Packet;
}
function revisionString(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,18})$/.test(value);
}

type Positions = ReadonlyMap<string, CanvasNodeData["position"]>;
type MediaSize = { width: number; height: number };
type MediaSizes = ReadonlyMap<string, MediaSize>;

function fitEditorNode(node: CanvasNodeData, size: MediaSize): CanvasNodeData {
  return {
    ...node,
    ...size,
    ...(node.serviceData && { serviceData: { ...node.serviceData, ...size } }),
    ...(node.documentData && {
      documentData: { ...node.documentData, ...size },
    }),
  };
}

function fitRows<T extends { id?: string }>(
  rows: T[],
  sizes: MediaSizes,
  fit: (row: T, size: MediaSize) => T,
) {
  const slots = canvasNodeSlots(rows);
  const nodes = rows.slice();
  for (const [id, size] of sizes) {
    const i = slots.get(id);
    if (i === undefined || rows[i].id !== id) return;
    nodes[i] = fit(rows[i], size);
  }
  return nodes;
}

function moveRows<T extends { id?: string }>(
  rows: readonly T[],
  moves: Positions,
  update: (node: T, position: CanvasNodeData["position"]) => T,
) {
  const { slots, copy: next } = copyForPlacement(rows);
  for (const [id, position] of moves) {
    const i = slots.get(id);
    if (i !== undefined) next[i] = update(rows[i], position);
  }
  return next;
}

function moveDTO(rows: API.NodeDTO[], moves: Positions) {
  return moveRows(rows, moves, (row, position) => ({ ...row, ...position }));
}

function moveSnapshotNodes(
  before: ReturnType<typeof serviceSnapshot>,
  moves: Positions,
) {
  return {
    ...before,
    graph: {
      ...before.graph,
      nodes: moveRows(
        before.graph.nodes as ServiceGraph["nodes"][number][],
        moves,
        (node, position) => ({ ...node, position }),
      ),
    },
  };
}
// A placement patch is relative to one exact DTO revision. Preserve all
// other fields and row identities. Any stale preimage requires a resync.
function mergePositions(
  current: API.NodeDTO[] | undefined,
  changes: PositionDelta[],
) {
  if (!current || !changes.length) return;
  const { slots, copy: nodes } = copyForPlacement(current);
  if (slots.size !== current.length) return;
  for (const change of changes) {
    const index = slots.get(change.id);
    if (index === undefined || nodes[index] !== current[index]) return;
    const node = current[index];
    if (
      node.id !== change.id ||
      node.parent_id ||
      node.x !== change.before.x ||
      node.y !== change.before.y
    )
      return;
    nodes[index] = { ...node, x: change.after.x, y: change.after.y };
  }
  return nodes;
}
function mergeProjection<T extends { id?: string }>(
  current: T[] | undefined,
  changed: T[],
  removed: string[] = [],
): T[] {
  if (changed.length === 0 && removed.length === 0) return current ?? [];
  const byID = new Map((current ?? []).map((item) => [item.id!, item]));
  for (const id of removed) byID.delete(id);
  for (const item of changed) byID.set(item.id!, item);
  return [...byID.values()].sort((a, b) =>
    a.id! < b.id! ? -1 : a.id! > b.id! ? 1 : 0,
  );
}

const asShared = (document: API.DocumentDTO) =>
  document as unknown as ServiceDocument;

// A size delta must agree with the observed Yjs change or the already
// rendered fit. A new asset, parent, input or edge requires full projection.
function sameLayoutProjection(
  previous: API.DocumentDTO | null,
  next: API.DocumentDTO,
  fit?: (id: string) => { width?: number; height?: number } | undefined,
) {
  const nodes = next.nodes;
  return (
    !!previous?.nodes &&
    !!nodes &&
    previous.id === next.id &&
    previous.name === next.name &&
    previous.project_id === next.project_id &&
    previous.schema_version === next.schema_version &&
    previous.operation_version === next.operation_version &&
    previous.edges === next.edges &&
    previous.nodes.length === nodes.length &&
    (previous.nodes === nodes ||
      sharesPlacementIndex(previous.nodes, nodes) ||
      previous.nodes.every((old, index) => {
        const node = nodes[index];
        if (node === old) return true;
        if (!node.id || node.id !== old.id) return false;
        if (old.width !== node.width || old.height !== node.height) {
          const size = fit?.(node.id);
          return (
            !!size &&
            size.width === node.width &&
            size.height === node.height &&
            (node.node_type === "image" || node.node_type === "video") &&
            canvasGraphFingerprint({
              ...old,
              width: node.width,
              height: node.height,
            }) === canvasGraphFingerprint(node)
          );
        }
        return (
          canvasGraphFingerprint({ ...old, x: node.x, y: node.y }) ===
          canvasGraphFingerprint(node)
        );
      }))
  );
}
// Display ordinals and mention labels are allocated by the authority on accept.
// Compare author-owned content so that this bookkeeping does not block undo.
function historyNodeFingerprint(node: ServiceGraph["nodes"][number]) {
  const value = structuredClone(node) as Record<string, unknown>;
  delete value.referenceLabels;
  delete value.labelState;
  const normalize = (part: {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: unknown[];
  }) => {
    if (part.type === "mention" && part.attrs?.id) {
      delete part.attrs.label;
      delete part.attrs.token;
    }
    part.content?.forEach((child) =>
      normalize(child as Parameters<typeof normalize>[0]),
    );
  };
  if (node.textDocument)
    normalize((value.textDocument as typeof node.textDocument).content);
  return canvasGraphFingerprint(value);
}
const inputFingerprint = (draft: API.CanvasDraft | undefined) =>
  canvasGraphFingerprint(
    draft
      ? {
          composer: draft.composer ?? null,
          prompt: draft.prompt ?? "",
          negative_prompt: draft.negative_prompt ?? "",
          aspect_ratio: draft.aspect_ratio ?? "",
          candidate_count: draft.candidate_count ?? 0,
        }
      : null,
  );
const timelineFingerprint = (value: API.TimelineConfig | undefined) => {
  if (!value) return canvasGraphFingerprint(null);
  return canvasGraphFingerprint({
    ...value,
    imported_assets: [
      ...new Set([
        ...(value.imported_assets ?? []),
        ...(value.clips ?? []).flatMap((clip) =>
          clip.asset_id ? [clip.asset_id] : [],
        ),
      ]),
    ],
    clips: value.clips?.map((clip) => ({
      ...clip,
      asset_id: clip.asset_id ?? null,
      node_id: clip.node_id ?? null,
      source_duration_ms: clip.source_duration_ms ?? null,
      crop: clip.crop ?? null,
    })),
  });
};
const composerFingerprint = (draft: unknown) =>
  canvasGraphFingerprint(draft ?? null);
const readableInput = (composer: ComposerSession) => {
  const draft = composer.snapshot().draft;
  if (!composer.composing || composer.editor.isDestroyed) return draft;
  try {
    // IME can update the visible DOM before ProseMirror emits its transaction.
    draft.document = PromptDOMParser.fromSchema(composer.editor.schema)
      .parse(composer.editor.view.dom, { preserveWhitespace: "full" })
      .toJSON();
    validatePromptDraft(draft);
    return draft;
  } catch {
    return composer.snapshot().draft;
  }
};
const localSource = (node: CanvasEditorState["nodes"][number]) =>
  ["image", "video", "audio"].includes(node.type) &&
  /^(blob:|data:)/.test(node.metadata?.content ?? "")
    ? node.metadata!.content
    : undefined;

const previewFields = new Set([
  "content",
  "status",
  "images",
  "primaryImageId",
  "naturalWidth",
  "naturalHeight",
]);

// Signed URLs and decoded dimensions live only in the editor. A different
// reference, upload, free-resize flag or business field still needs projection.
function sameEditorRow(
  before: CanvasNodeData,
  node: CanvasNodeData,
  moving = false,
) {
  if (node === before) return true;
  if (Object.keys(node).length !== Object.keys(before).length) return false;
  for (const key of Object.keys(node) as (keyof CanvasNodeData)[]) {
    if (!Object.hasOwn(before, key)) return false;
    if (node[key] === before[key] || (moving && key === "position")) continue;
    if (
      key !== "metadata" ||
      !["image", "video", "audio"].includes(node.type) ||
      !canvasContentReference(node) ||
      localSource(node) ||
      localSource(before)
    )
      return false;
    const prev = before.metadata,
      next = node.metadata;
    for (const field of new Set([
      ...Object.keys(prev ?? {}),
      ...Object.keys(next ?? {}),
    ])) {
      const name = field as keyof NonNullable<CanvasNodeData["metadata"]>;
      if (!previewFields.has(field) && prev?.[name] !== next?.[name])
        return false;
    }
  }
  return true;
}

/** One page-memory Y.Doc queue and one socket. Heartbeats resolve immutable originals. */
export class CanvasYjsLiveSession {
  clientID: string = crypto.randomUUID();
  private readonly requestContext = getRequestContext();
  private journal: CanvasPendingJournal | null = null;
  private journalError: Error | null = null;
  private storedRecovery?: RecoveryRecord<ServiceGraph>;
  private sealedOriginalMissing = false;
  private journalLifecycle = 0;
  private journalReady = false;
  private socket: WebSocket | ReturnType<typeof openHocuspocusChannel> | null =
    null;
  private session: CollaborationSession<ServiceGraph> | null = null;
  private opening?: SceneOpening & { moves: Positions[] };
  private inputGuards = new Map<string, () => boolean>();
  private inputBindings = new Map<
    string,
    {
      composer: ComposerSession;
      baseline: PromptDraft | null;
      cleanEditor: string;
      applying: boolean;
      conflict: boolean;
      cleanup: () => void;
    }
  >();
  private refreshingInputs = false;
  private draftReaders = new Map<
    string,
    {
      session: CollaborationSession<ServiceGraph>;
      read: () => CanvasTextDraft | null;
    }
  >();
  private undoManager: Y.UndoManager | null = null;
  private timelineUndoManagers = new Map<string, Y.UndoManager>();
  private editingTimeline: string | null = null;
  private destroyTimelineHistory() {
    for (const manager of this.timelineUndoManagers.values()) manager.destroy();
    this.timelineUndoManagers.clear();
    this.editingTimeline = null;
  }
  private timelineUndoManager(nodeID: string) {
    let manager = this.timelineUndoManagers.get(nodeID);
    if (!manager && this.session) {
      manager = canvasUndoManager(this.session.doc);
      const owned = manager;
      manager.captureTransaction = (transaction) =>
        this.editingTimeline === nodeID || transaction.origin === owned;
      this.timelineUndoManagers.set(nodeID, manager);
    }
    return manager;
  }
  timelineHistoryState = (nodeID: string) => {
    const manager = this.timelineUndoManagers.get(nodeID);
    return { canUndo: !!manager?.canUndo(), canRedo: !!manager?.canRedo() };
  };
  timelineHistory = (nodeID: string, direction: "undo" | "redo") => {
    if (
      !this.view.document?.nodes.some(
        (node) => node.id === nodeID && node.type === "timeline",
      )
    )
      return;
    this.applyHistory(this.timelineUndoManagers.get(nodeID) ?? null, direction);
  };
  private historyFrame: {
    before: ReturnType<typeof serviceSnapshot>;
    after: ReturnType<typeof serviceSnapshot>;
  } | null = null;
  private dto: API.DocumentDTO | null = null;
  private rendered: API.DocumentDTO | null = null;
  private projection?: {
    doc: Y.Doc;
    revision: number;
    snapshot: ReturnType<typeof serviceSnapshot>;
    draft: CanvasEditorState | null | undefined;
  };
  private nodeDelta?: {
    before: API.DocumentDTO;
    after: API.DocumentDTO;
    rows: API.NodeDTO[];
  };
  private canReusePlacement = false;
  private invalidateProjection = (transaction: Y.Transaction) => {
    if (transaction.changed.size && this.projection?.doc === transaction.doc) {
      this.canReusePlacement =
        this.projection.draft !== undefined &&
        this.projection.draft === this.draft;
      this.projection.draft = undefined;
    }
  };
  private draft: CanvasEditorState | null = null;
  private draftBase: API.DocumentDTO | null = null;
  private renderedWriteBase?: CanvasWriteBaseline;
  private draftWriteBase?: CanvasWriteBaseline;
  private guardedResize = false;
  private deltaResyncRequested = false;
  private draftArchivePending = false;
  private backgroundRecoveryAttempts = new Map<string, number>();
  private preparingBackgroundRecovery = false;
  private draftResizeNodeIds: readonly string[] = [];
  private gesture = false;
  private committingMove = false;
  private online = false;
  private permitted = false;
  private disposed = false;
  private closingDraftProtection?: "PENDING" | "UNAVAILABLE";
  private failures = 0;
  private interruptedAt?: number;
  private lastFrameAt?: number;
  private closeReason:
    "peer_close" | "watchdog" | "socket_error" | "access_expired" =
    "peer_close";
  private lastGap = 0;

  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private joinOverCapacity = false;
  private deadline?: ReturnType<typeof setTimeout>;
  private peers: YjsPeer[] = [];
  private presenceListeners = new Set<() => void>();
  private readonly presenceScheduler = createPresenceScheduler(() =>
    this.sendPresence(),
  );
  private mediaFitTicket = 0;
  private mediaFitSequence = 0;
  private operationSequence = 0;
  private operationHint?: { nodeId: string; seq: number; until: number };
  private cursor: { x: number; y: number } | null = null;
  private activity: CanvasActivity | null = null;
  private supportsMovePreview = false;
  private movePreview?: ReadonlyMap<string, CanvasNodeData["position"]>;
  private releasedMove?: CanvasActivity;
  private releaseTimer?: ReturnType<typeof setTimeout>;
  private lastReleaseSentAt = -Infinity;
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
  private setPeers(peers: YjsPeer[]) {
    const others = peers
      .filter((peer) => peer.clientId !== this.clientID)
      .map(this.currentPeer);
    // Room snapshots also echo our own cursor. The server stamps each
    // changed cursor/activity and can enumerate the same room in any order.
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
    this.schedulePresence();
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
    const endPreview = !!this.movePreview;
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
    if (
      endPreview ||
      previous?.kind === "resize" ||
      previous?.kind === "edit" ||
      activity?.kind === "resize" ||
      activity?.kind === "edit"
    )
      this.prioritizePresence();
    else this.schedulePresence();
  };
  setMovePreview = (
    positions: ReadonlyMap<string, CanvasNodeData["position"]>,
  ) => {
    if (!this.supportsMovePreview || this.activity?.kind !== "move") return;
    const first = !this.movePreview;
    this.movePreview = positions;
    if (first) this.prioritizePresence();
    else this.schedulePresence();
  };
  // Coalesce the first real motion in this turn. Later frames use the
  // ordinary cursor cadence. A same-turn release still supersedes both.
  private prioritizePresence() {
    this.presenceScheduler.cancel();
    this.schedulePresence(0);
  }
  private presenceActivity(): CanvasActivity | null {
    const activity = this.activity;
    const preview = this.movePreview;
    if (
      this.supportsMovePreview &&
      this.releasedMove &&
      !preview &&
      (!activity || activity.kind === "select" || activity.kind === "move")
    )
      return this.releasedMove;
    if (!this.supportsMovePreview || activity?.kind !== "move") return activity;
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
      !this.supportsMovePreview ||
      !this.online ||
      !this.view.editorCapacity ||
      !this.permitted ||
      this.socket?.readyState !== WebSocket.OPEN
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
      this.schedulePresence();
    }, 5000);
    // A quick press can finish before the first throttled cursor tick.
    // Keep this volatile outline until the corresponding edit settles.
    this.presenceScheduler.cancel();
    // During rapid re-grabs only the last preview can survive the server's
    // 80 ms mailbox. This rate limit never delays the durable Yjs queue.
    const wait = this.lastReleaseSentAt + 80 - performance.now();
    if (wait > 0) this.schedulePresence(Math.ceil(wait));
    else this.sendPresence();
  }
  /** Coordinate only passive corrections after decoding. Explicit resize
   * and drag still use the ordinary immediate editing path. */
  requestMediaFit = (needed: boolean) => {
    if (
      !this.online ||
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
      this.schedulePresence(0);
    }
    return this.mediaFitTicket;
  };
  notifyOperation = (nodeId: string) => {
    if (
      !this.online ||
      !this.view.writable ||
      !this.view.editorCapacity?.operationHints
    )
      return;
    // A subsequent pointer event can replace the whole message in the
    // server's one-slot mailbox. Carry the hint through that short burst.
    this.operationHint = {
      nodeId,
      seq: ++this.operationSequence,
      until: performance.now() + 500,
    };
    this.prioritizePresence();
  };
  private sendPresence() {
    if (this.online && this.socket?.readyState === WebSocket.OPEN) {
      const hint = this.operationHint;
      const operation =
        hint &&
        this.view.writable &&
        this.view.editorCapacity?.operationHints &&
        performance.now() < hint.until
          ? { nodeId: hint.nodeId, seq: hint.seq }
          : undefined;
      const activity = this.presenceActivity();
      if (activity && activity === this.releasedMove)
        this.lastReleaseSentAt = performance.now();
      this.socket.send(
        JSON.stringify({
          type: "yjs_presence",
          body: this.view.editorCapacity
            ? {
                cursor: this.cursor,
                activity:
                  activity?.positions && this.view.editorCapacity.moveOrigins
                    ? { ...activity, origins: this.moveOrigins(activity) }
                    : activity,
                operation,
                ...(this.mediaFitTicket && { mediaFit: this.mediaFitTicket }),
              }
            : { cursor: this.cursor },
        }),
      );
    }
  }
  fitMedia = (changes: readonly CanvasMediaFitChange[]) => {
    const session = this.session;
    const graph = this.view.document;
    const base = this.renderedWriteBase;
    const ticket = this.view.editorCapacity?.mediaFit;
    if (
      !session ||
      !graph ||
      !this.online ||
      !this.view.writable ||
      this.view.dirty ||
      this.view.unsafeToLeave ||
      this.gesture ||
      this.epochPending ||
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
  private schedulePresence(delay = 100) {
    if (!this.disposed) this.presenceScheduler.schedule(delay);
  }
  private deltaResyncTimer?: ReturnType<typeof setTimeout>;
  private versionReads = new Map<
    string,
    {
      resolve: (packet: Packet) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private pendingRPC?: {
    id: string;
    resolve: (receipt: DurableReceipt | null) => void;
    reject: (cause: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };
  private incoming: Promise<void> = Promise.resolve();
  private draining = false;
  private epochPending: CommittedState | null = null;
  private switchingEpoch = false;
  private scheduled = false;
  private listeners = new Set<() => void>();
  private receipts = new Map<string, CanvasMediaReceipt>();
  private uploads = new Map<
    string,
    { source: string; abort: AbortController }
  >();
  private uploadErrors = new Map<string, string>();
  private renewal: AbortController | null = null;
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
      socket?: (url: string) => WebSocket;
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
  registerInputGuard = (nodeID: string, guard: () => boolean) => {
    this.inputGuards.set(nodeID, guard);
    return () => {
      if (this.inputGuards.get(nodeID) === guard)
        this.inputGuards.delete(nodeID);
    };
  };
  readInputDraft = (nodeID: string): RetainedCanvasInput | null => {
    const form = this.session?.forms[nodeID] as
      { canvasInput?: RetainedCanvasInput } | undefined;
    return structuredClone(
      this.session
        ? (form?.canvasInput ?? null)
        : (this.view.inputDrafts[nodeID] ?? null),
    );
  };
  retainInputDraft = (
    nodeID: string,
    input: PromptDraft,
    baseline: PromptDraft | null = null,
    reason = "生成输入尚未同步",
  ) => {
    if (this.disposed) return;
    validatePromptDraft(input);
    const retained = {
      draft: structuredClone(input),
      baseline: structuredClone(baseline),
      reason,
    };
    if (
      composerFingerprint(this.readInputDraft(nodeID)) ===
      composerFingerprint(retained)
    )
      return;
    if (this.session && !this.session.closed) {
      const previous = this.session.forms[nodeID];
      this.session.setForms({
        ...this.session.forms,
        [nodeID]: {
          ...(previous && typeof previous === "object" ? previous : {}),
          canvasInput: retained,
        },
      });
    } else
      this.emit({
        inputDrafts: { ...this.view.inputDrafts, [nodeID]: retained },
      });
  };
  private clearInputDraft(nodeID: string) {
    if (!this.session || !this.readInputDraft(nodeID)) return;
    const forms = { ...this.session.forms };
    const form = { ...(forms[nodeID] as Record<string, unknown> | undefined) };
    delete form.canvasInput;
    if (Object.keys(form).length) forms[nodeID] = form;
    else delete forms[nodeID];
    this.session.setForms(forms);
  }
  /** Explicit conflict resolution; no automatic replay over a collaborator's input. */
  resolveInputDraft = (nodeID: string, choice: "server" | "local") => {
    const retained = this.readInputDraft(nodeID);
    if (!retained) return true;
    const binding = this.inputBindings.get(nodeID);
    if (binding?.composer.composing) throw problem("请先结束输入法编辑");
    const authoritative = this.view.document?.nodes.find(
      (node) => node.id === nodeID,
    )?.serviceData?.config?.draft?.composer as PromptDraft | undefined;
    if (!authoritative) throw problem("节点已删除或不可访问，本页草稿继续保留");
    const input = choice === "server" ? authoritative : retained.draft;
    if (
      choice === "local" &&
      (!this.view.writable ||
        !this.view.document ||
        !this.canAccept(this.view.document))
    )
      throw problem("当前无法重新提交，本页草稿继续保留");
    if (binding) {
      if (binding.composer.editor.isDestroyed)
        throw problem("请重新打开生成输入");
      const doc = binding.composer.editor.schema.nodeFromJSON(input.document);
      const tr = binding.composer.editor.state.tr.replaceWith(
        0,
        binding.composer.editor.state.doc.content.size,
        doc.content,
      );
      binding.applying = true;
      try {
        if (!binding.composer.applyAuthoritative(input, tr))
          throw problem("输入仍在编辑，本页草稿继续保留");
        binding.baseline = structuredClone(authoritative);
        binding.cleanEditor = composerFingerprint(input);
        binding.conflict = false;
      } finally {
        binding.applying = false;
      }
    }
    if (choice === "local") return this.changeInput(nodeID, input);
    this.clearInputDraft(nodeID);
    return true;
  };
  private inputEditing() {
    return (
      this.gesture ||
      [...this.inputGuards.values()].some((guard) => !guard()) ||
      [...this.draftReaders.values()].some(
        (entry) => entry.session === this.session && entry.read() !== null,
      )
    );
  }
  private hasUnsubmittedInput() {
    return [...this.inputBindings.values()].some((binding) => {
      if (binding.composer.editor.isDestroyed) return false;
      return (
        composerFingerprint(readableInput(binding.composer)) !==
        binding.cleanEditor
      );
    });
  }
  changeInput = (
    nodeID: string,
    input: PromptDraft,
    materializeEmpty = false,
  ) => {
    validatePromptDraft(input);
    const binding = this.inputBindings.get(nodeID);
    if (binding?.applying) return true;
    const graph = this.view.document;
    const node = graph?.nodes.find((item) => item.id === nodeID);
    // Boot emits the initial snapshot even in read-only mode. It is not an edit.
    if (
      !this.readInputDraft(nodeID) &&
      node?.serviceData &&
      composerFingerprint(
        node.serviceData.config?.draft?.composer ??
          (materializeEmpty ? null : emptyPromptDraft()),
      ) === composerFingerprint(input)
    )
      return true;
    if (
      binding?.conflict ||
      this.inputEditing() ||
      !graph ||
      !node?.serviceData ||
      !this.canAccept(graph)
    ) {
      this.retainInputDraft(
        nodeID,
        input,
        binding?.baseline ?? null,
        binding?.conflict
          ? "其他协作者已修改生成输入，请先处理本页草稿"
          : "生成输入当前不可提交，已保留本页草稿",
      );
      return false;
    }
    if (
      composerFingerprint(node.serviceData.config?.draft?.composer) ===
      composerFingerprint(input)
    ) {
      this.clearInputDraft(nodeID);
      return true;
    }
    this.changeOneNode(
      {
        ...graph,
        nodes: graph.nodes.map((item) =>
          item.id !== nodeID
            ? item
            : {
                ...item,
                serviceData: {
                  ...item.serviceData!,
                  config: {
                    ...item.serviceData!.config,
                    draft: {
                      composer: structuredClone(
                        input,
                      ) as unknown as API.PromptDraft,
                      prompt: "",
                      negative_prompt: "",
                      aspect_ratio: "",
                      candidate_count: 0,
                    },
                  },
                },
              },
        ),
      },
      nodeID,
    );
    const current = this.view.document?.nodes.find((item) => item.id === nodeID)
      ?.serviceData?.config?.draft?.composer;
    if (composerFingerprint(current) !== composerFingerprint(input)) {
      this.retainInputDraft(
        nodeID,
        input,
        binding?.baseline ?? null,
        "生成输入未能写入画布，已保留本页草稿",
      );
      return false;
    }
    if (binding) {
      binding.baseline = structuredClone(input);
      binding.cleanEditor = composerFingerprint(input);
    }
    this.clearInputDraft(nodeID);
    return true;
  };
  bindInputComposer = (
    nodeID: string,
    composer: ComposerSession,
    serverDraft?: PromptDraft | null,
  ) => {
    if (this.disposed) return () => {};
    this.inputBindings.get(nodeID)?.cleanup();
    const boundNode = this.view.document?.nodes.find(
      (node) => node.id === nodeID,
    );
    const baseline =
      (serverDraft === undefined
        ? boundNode?.serviceData?.config?.draft?.composer
        : serverDraft) ?? (boundNode ? emptyPromptDraft() : null);
    if (baseline) validatePromptDraft(baseline);
    const binding = {
      composer,
      baseline: structuredClone(baseline ?? null),
      cleanEditor: composerFingerprint(readableInput(composer)),
      applying: false,
      conflict: !!this.readInputDraft(nodeID),
      cleanup: () => {},
    };
    const unregister = this.registerInputGuard(
      nodeID,
      () =>
        !composer.editor.isDestroyed &&
        !composer.composing &&
        !composer.pendingTarget &&
        !composer
          .snapshot()
          .draft.references.some((reference) =>
            composer.referencePending(reference.id),
          ) &&
        !binding.conflict,
    );
    const protect = () => {
      if (binding.applying || composer.editor.isDestroyed) return;
      const draft = readableInput(composer);
      // A clean editor disappearing during undo has no unsaved input to retain.
      if (
        !composer.composing &&
        composerFingerprint(draft) === binding.cleanEditor
      )
        return;
      if (composer.composing || binding.conflict)
        this.retainInputDraft(
          nodeID,
          draft,
          binding.baseline,
          binding.conflict
            ? "其他协作者已修改生成输入，请先处理本页草稿"
            : "输入法编辑尚未结束",
        );
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      const previous = transaction.getMeta("composer-display-defaults");
      if (previous && composerFingerprint(previous) === binding.cleanEditor)
        binding.cleanEditor = composerFingerprint(readableInput(composer));
      protect();
    };
    composer.editor.on("transaction", onTransaction);
    composer.editor.view.dom.addEventListener("input", protect);
    composer.editor.view.dom.addEventListener("compositionstart", protect);
    composer.editor.view.dom.addEventListener("compositionend", protect);
    binding.cleanup = () => {
      if (this.inputBindings.get(nodeID) !== binding) return;
      this.inputBindings.delete(nodeID);
      try {
        if (
          !composer.editor.isDestroyed &&
          composerFingerprint(readableInput(composer)) !== binding.cleanEditor
        )
          this.retainInputDraft(
            nodeID,
            readableInput(composer),
            binding.baseline,
            "生成输入尚未同步，已保留本页草稿",
          );
        protect();
      } finally {
        unregister();
        composer.editor.off("transaction", onTransaction);
        if (!composer.editor.isDestroyed) {
          composer.editor.view.dom.removeEventListener("input", protect);
          composer.editor.view.dom.removeEventListener(
            "compositionstart",
            protect,
          );
          composer.editor.view.dom.removeEventListener(
            "compositionend",
            protect,
          );
        }
      }
    };
    this.inputBindings.set(nodeID, binding);
    this.refreshInputBindings();
    return binding.cleanup;
  };
  private refreshInputBindings() {
    if (this.refreshingInputs) return;
    this.refreshingInputs = true;
    try {
      for (const [nodeID, binding] of this.inputBindings) {
        const { composer } = binding;
        if (binding.applying || composer.editor.isDestroyed) continue;
        const boundNode = this.view.document?.nodes.find(
          (node) => node.id === nodeID,
        );
        const next =
          boundNode?.serviceData?.config?.draft?.composer ??
          (boundNode ? emptyPromptDraft() : null);
        if (next) validatePromptDraft(next);
        const current = readableInput(composer);
        if (!next) {
          if (
            composer.composing ||
            composerFingerprint(current) !== binding.cleanEditor
          )
            this.retainInputDraft(
              nodeID,
              current,
              binding.baseline,
              "节点已删除或不可访问，生成输入已保留",
            );
          binding.conflict = true;
          continue;
        }
        if (composerFingerprint(next) === composerFingerprint(current)) {
          binding.baseline = structuredClone(next);
          binding.cleanEditor = composerFingerprint(current);
          if (!composer.composing && !binding.conflict)
            this.clearInputDraft(nodeID);
          continue;
        }
        if (composerFingerprint(next) === composerFingerprint(binding.baseline))
          continue;
        if (
          composer.composing ||
          binding.conflict ||
          composerFingerprint(current) !== binding.cleanEditor
        ) {
          binding.conflict = true;
          this.retainInputDraft(
            nodeID,
            current,
            binding.baseline,
            "其他协作者已修改生成输入，请先处理本页草稿",
          );
          continue;
        }
        const doc = composer.editor.schema.nodeFromJSON(next.document);
        const tr = composer.editor.state.tr.replaceWith(
          0,
          composer.editor.state.doc.content.size,
          doc.content,
        );
        binding.applying = true;
        try {
          if (composer.applyAuthoritative(next, tr)) {
            binding.baseline = structuredClone(next);
            binding.cleanEditor = composerFingerprint(next);
          }
        } finally {
          binding.applying = false;
        }
      }
    } finally {
      this.refreshingInputs = false;
    }
  }

  /** A quote may only consume an acknowledged input, never a local projection. */
  prepareInput = async (nodeID: string): Promise<API.InputSource> => {
    const initial = this.view.document?.nodes.find(
      (node) => node.id === nodeID,
    );
    if (!initial || !["text", "image", "video", "audio"].includes(initial.type))
      throw problem("此节点不支持生成");
    if (!initial.serviceData?.config?.draft?.composer)
      throw problem("请先完成生成输入的初始化");
    if (this.readInputDraft(nodeID))
      throw problem("请先处理本页保留的生成输入");
    if (
      initial.serviceData.config.draft.composer.references?.some(
        (reference) => reference.source?.kind === "pending_upload",
      )
    )
      throw problem("参考素材尚未上传完成，请完成或移除后再生成");
    const input = inputFingerprint(
      this.view.document?.nodes.find((node) => node.id === nodeID)?.serviceData
        ?.config?.draft,
    );
    const session = this.session;
    const epoch = session?.head.epoch;
    const checkInput = () => {
      if (this.session !== session || session?.head.epoch !== epoch)
        throw problem("画布版本已切换，请重新检查生成输入");
      const current = this.view.document?.nodes.find(
        (node) => node.id === nodeID,
      );
      if (
        !current ||
        inputFingerprint(current.serviceData?.config?.draft) !== input
      )
        throw problem("生成输入已变化，请重新提交");
    };
    const dto = await this.waitForSaved(checkInput);
    // Resolution of a promise yields to other input handlers before this resumes.
    checkInput();
    if (
      this.disposed ||
      !this.view.writable ||
      !this.online ||
      this.inputEditing() ||
      this.hasUnsubmittedInput() ||
      this.view.dirty ||
      this.draining ||
      session?.status !== "CLEAN" ||
      session.inFlight ||
      this.dto?.revision !== dto.revision ||
      session.head.contentRevision !== dto.revision
    )
      throw problem("画布已变化，请重新检查生成输入");
    const node = dto.nodes?.find((item) => item.id === nodeID);
    const canvasRevision = Number(dto.revision);
    if (
      !Number.isSafeInteger(canvasRevision) ||
      canvasRevision < 1 ||
      !Number.isSafeInteger(node?.input_revision) ||
      node!.input_revision! < 1 ||
      inputFingerprint(node?.config?.draft) !== input
    )
      throw problem("生成输入的保存版本尚未确认");
    return {
      kind: "canvas_input",
      canvas_id: this.config.canvasID,
      node_id: nodeID,
      canvas_revision: canvasRevision,
      input_revision: node!.input_revision!,
    };
  };

  /** Capture alongside async intent; compare again before writing into this document. */
  getDocumentEpoch = (): string | null =>
    this.disposed ||
    !this.view.document ||
    this.epochPending ||
    this.switchingEpoch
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

  private retainedDirectorEdits = new Map<string, API.DirectorConfig>();
  retainedDirector = (nodeID: string) => {
    const draft = this.retainedDirectorEdits.get(nodeID);
    return draft ? structuredClone(draft) : null;
  };
  retainDirector = (nodeID: string, draft: API.DirectorConfig) => {
    this.retainedDirectorEdits.set(nodeID, validateDirectorDocument(draft));
  };
  discardRetainedDirector = (nodeID: string) => {
    this.retainedDirectorEdits.delete(nodeID);
  };
  changeDirector = (
    nodeID: string,
    input: API.DirectorConfig,
    expected: API.DirectorConfig,
    epoch: string | null,
  ) => {
    const director = validateDirectorDocument(input);
    try {
      const graph = this.view.document,
        node = graph?.nodes.find((item) => item.id === nodeID);
      if (
        !epoch ||
        this.getDocumentEpoch() !== epoch ||
        !graph ||
        node?.type !== "director" ||
        !node.serviceData?.config?.director ||
        !this.canAccept(graph) ||
        this.inputEditing()
      )
        throw problem("导演场景当前不可编辑或已恢复到其他版本");
      if (
        directorFingerprint(node.serviceData.config.director) !==
        directorFingerprint(expected)
      )
        throw problem("导演场景已由其他协作者修改，请检查后重试");
      if (directorFingerprint(director) !== directorFingerprint(expected)) {
        this.change(
          {
            ...graph,
            nodes: graph.nodes.map((item) =>
              item.id !== nodeID
                ? item
                : {
                    ...item,
                    serviceData: {
                      ...item.serviceData!,
                      config: { ...item.serviceData!.config, director },
                    },
                  },
            ),
          },
          true,
        );
        if (
          directorFingerprint(
            this.view.document?.nodes.find((item) => item.id === nodeID)
              ?.serviceData?.config?.director,
          ) !== directorFingerprint(director)
        )
          throw problem("导演场景未能写入，请检查保存状态");
      }
      this.retainedDirectorEdits.delete(nodeID);
    } catch (error) {
      this.retainedDirectorEdits.set(nodeID, director);
      throw error;
    }
  };

  private retainedTimelineEdits = new Map<string, Timeline>();
  retainedTimeline = (nodeID: string) => {
    const value = this.retainedTimelineEdits.get(nodeID);
    return value ? structuredClone(value) : null;
  };
  discardRetainedTimeline = (nodeID: string) => {
    this.retainedTimelineEdits.delete(nodeID);
  };
  changeTimeline = (nodeID: string, input: Timeline, expected: Timeline) => {
    const timeline = readTimeline(input);
    try {
      const graph = this.view.document;
      const node = graph?.nodes.find((item) => item.id === nodeID);
      if (
        !graph ||
        node?.type !== "timeline" ||
        !node?.serviceData?.config?.timeline ||
        !this.canAccept(graph) ||
        this.inputEditing()
      )
        throw problem("时间线当前不可编辑，请结束其他编辑或恢复连接权限");
      if (
        timelineFingerprint(node.serviceData.config.timeline) !==
        timelineFingerprint(expected)
      )
        throw problem("时间线已由其他协作者修改，请检查最新内容后重试");
      if (timelineFingerprint(timeline) === timelineFingerprint(expected)) {
        this.retainedTimelineEdits.delete(nodeID);
        return;
      }
      const manager = this.timelineUndoManager(nodeID);
      manager?.stopCapturing();
      this.editingTimeline = nodeID;
      try {
        this.change(
          reconcileTimelineConnections({
            ...graph,
            nodes: graph.nodes.map((item) =>
              item.id !== nodeID
                ? item
                : {
                    ...item,
                    serviceData: {
                      ...item.serviceData!,
                      config: { ...item.serviceData!.config, timeline },
                    },
                  },
            ),
          }),
          true,
        );
      } finally {
        this.editingTimeline = null;
        manager?.stopCapturing();
      }
      if (
        timelineFingerprint(
          this.view.document?.nodes.find((item) => item.id === nodeID)
            ?.serviceData?.config?.timeline,
        ) !== timelineFingerprint(timeline)
      )
        throw problem("时间线未能写入，请检查保存状态");
      this.retainedTimelineEdits.delete(nodeID);
    } catch (cause) {
      // Keep rejected intent in the canvas session so closing the workspace does not lose it.
      this.retainedTimelineEdits.set(nodeID, timeline);
      throw cause;
    }
  };
  prepareTimeline = async (
    nodeID: string,
  ): Promise<
    Required<
      Pick<API.MediatoolCreateInput, "canvas_id" | "node_id" | "revision">
    >
  > => {
    if (this.retainedTimelineEdits.has(nodeID))
      throw problem("请先处理保留的时间线编辑");
    const current = this.view.document?.nodes.find((node) => node.id === nodeID)
      ?.serviceData?.config?.timeline;
    const timeline = readTimeline(current);
    if (!timeline.clips.length) throw problem("请先添加素材");
    const fingerprint = timelineFingerprint(current);
    const check = () => {
      if (this.retainedTimelineEdits.has(nodeID))
        throw problem("请先处理保留的时间线编辑");
      if (
        timelineFingerprint(
          this.view.document?.nodes.find((node) => node.id === nodeID)
            ?.serviceData?.config?.timeline,
        ) !== fingerprint
      )
        throw problem("时间线已变化，请重新导出");
    };
    const dto = await this.waitForSaved(check);
    check();
    const revision = Number(dto.revision);
    if (
      this.disposed ||
      !this.view.writable ||
      !this.online ||
      this.view.dirty ||
      this.draining ||
      this.inputEditing() ||
      this.hasUnsubmittedInput() ||
      this.session?.status !== "CLEAN" ||
      this.session.inFlight ||
      this.dto?.revision !== dto.revision ||
      this.session.head.contentRevision !== dto.revision ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      timelineFingerprint(
        dto.nodes?.find((node) => node.id === nodeID)?.config?.timeline,
      ) !== fingerprint
    )
      throw problem("时间线的保存版本尚未确认");
    return { canvas_id: this.config.canvasID, node_id: nodeID, revision };
  };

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
            this.online &&
            session?.head.epoch === originalEpoch
          )
            return;
          if (matches && session?.status === "REJECTED")
            throw problem("画布保存未获接受，请检查画布状态");
          if (
            this.disposed ||
            session !== originalSession ||
            session?.head.epoch !== originalEpoch ||
            !this.online ||
            this.socket?.readyState !== WebSocket.OPEN ||
            !this.view.writable ||
            !session ||
            this.epochPending ||
            this.switchingEpoch ||
            (!matches &&
              (this.inputEditing() ||
                this.hasUnsubmittedInput() ||
                Object.keys(this.view.inputDrafts).length ||
                this.uploads.size ||
                this.uploadErrors.size ||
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
            this.draining ||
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
            this.socket?.send(JSON.stringify({ type: "sync" }));
          }
        } catch (error) {
          finish(error instanceof Error ? error : problem("保存确认失败"));
        }
      };
      signal?.addEventListener("abort", cancel, { once: true });
      unsubscribe = this.subscribe(inspect);
      inspect();
      if (!finished) this.schedule();
    });
  };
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

  private async prepareBackgroundRecovery(session: Session) {
    if (
      !this.online ||
      !this.permitted ||
      this.disposed ||
      this.epochPending ||
      this.session !== session ||
      session.status !== "CLEAN" ||
      this.gesture ||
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

  private readonly nodesWithoutLocalMedia = new WeakSet<CanvasNodeData[]>();

  private hasLocalMedia() {
    const nodes = this.draft?.nodes;
    if (!nodes || this.nodesWithoutLocalMedia.has(nodes)) return false;
    // Receipts can change without an editor update. Only cache immutable
    // rows with no local sources, never an upload's approval status.
    let local = false;
    for (const node of nodes) {
      const source = localSource(node);
      if (!source) continue;
      local = true;
      if (this.receipts.get(node.id)?.source !== source) return true;
    }
    if (!local) this.nodesWithoutLocalMedia.add(nodes);
    return false;
  }

  private emit(patch: Partial<YjsView> = {}) {
    const session = this.session;
    if (
      this.releasedMove &&
      (!this.online ||
        !this.permitted ||
        !session ||
        session.sealed ||
        (!session.inFlight && !session.pending.length))
    ) {
      this.clearReleasedMove();
      if (this.online) this.schedulePresence();
    }
    const inputDrafts = session
      ? Object.fromEntries(
          Object.entries(session.forms).flatMap(([id, value]) => {
            const input = (
              value as { canvasInput?: RetainedCanvasInput } | undefined
            )?.canvasInput;
            return input ? [[id, structuredClone(input)]] : [];
          }),
        )
      : this.view.inputDrafts;
    const activeRecoveryID = session?.recoverySelection?.sourceId;
    const waitingForWrite = this.online && !this.permitted;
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
    const hasLocalMedia = this.hasLocalMedia();
    const dirty =
      !!this.opening?.moves.length ||
      (!!session &&
        (session.status !== "CLEAN" ||
          !!session.inFlight ||
          !!session.sealed)) ||
      backgroundPending ||
      !!activeRecoveryID ||
      hasLocalMedia ||
      this.uploads.size > 0 ||
      this.uploadErrors.size > 0 ||
      this.draftArchivePending ||
      this.gesture ||
      Object.keys(inputDrafts).length > 0;
    const changedRows = patch.dto && patch.dto.nodes !== this.view.dto?.nodes;
    this.view = {
      ...this.view,
      preparing: !!this.opening,
      openingMove: !!this.opening?.movable && this.online,
      openingCount: this.opening?.count,
      unsafeToLeave:
        !!this.closingDraftProtection ||
        this.gesture ||
        this.draftArchivePending ||
        hasLocalMedia ||
        this.uploads.size > 0 ||
        this.uploadErrors.size > 0 ||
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
      connected: this.online,
      writable:
        this.permitted &&
        !this.epochPending &&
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
          : this.uploads.size
            ? "素材上传中"
            : this.uploadErrors.size
              ? "素材待重试"
              : this.gesture
                ? "正在编辑，尚未保存"
                : session?.status === "UNKNOWN"
                  ? "保存结果未确认"
                  : this.draftArchivePending
                    ? "本页草稿等待归档"
                    : dirty
                      ? "等待保存确认"
                      : this.online
                        ? "已保存"
                        : "连接中断",
      ...patch,
    };
    if (changedRows && this.peers.some((peer) => peer.activity?.origins))
      this.setPeers(this.peers);
    this.refreshInputBindings();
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
      this.renderHistoryPositions(session, historyPositions);
    const fitted =
      mediaSizes &&
      this.renderMediaSizes(session, mediaSizes, protection === undefined);
    for (const id of this.backgroundRecoveryAttempts.keys())
      if (!session?.recoverySources.some((source) => source.id === id))
        this.backgroundRecoveryAttempts.delete(id);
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
          !this.online ||
          !this.permitted ||
          this.draining ||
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
      !(positions && this.renderPeerPositions(session, positions))
    )
      this.render();
    this.canReusePlacement = false;
    this.schedule();
  };
  // Local media fits are emitted synchronously by fitMedia. Incoming ones
  // also need a matching authorized projection for every affected row.
  private renderMediaSizes(
    session: CollaborationSession<ServiceGraph>,
    sizes: MediaSizes,
    local: boolean,
  ) {
    const projection = this.projection,
      graph = this.view.document;
    const dto = this.dto,
      previous = this.view.dto;
    if (
      !this.canReusePlacement ||
      !graph ||
      !dto?.nodes ||
      !previous?.nodes ||
      !projection ||
      projection.doc !== session.doc ||
      !this.rendered?.nodes ||
      !sizes.size ||
      sizes.size > 100 ||
      this.draftArchivePending ||
      (this.gesture &&
        (local ||
          this.activity?.kind !== "move" ||
          this.draft?.nodes !== graph.nodes ||
          this.draft.connections !== graph.connections))
    )
      return false;
    if (local) {
      if (previous !== dto) return false;
    } else {
      if (
        previous === dto ||
        !session.canMergePeerPositions(sizes, "size") ||
        !sameLayoutProjection(previous, dto, (id) => sizes.get(id))
      )
        return false;
      let count = 0;
      for (let i = 0; i < dto.nodes.length; i++) {
        const row = dto.nodes[i],
          old = previous.nodes[i];
        if (row === old) continue;
        const size = sizes.get(row.id!);
        if (
          !size ||
          size.width !== row.width ||
          size.height !== row.height ||
          old.x !== row.x ||
          old.y !== row.y
        )
          return false;
        count++;
      }
      if (count !== sizes.size) return false;
    }
    const slots = canvasNodeSlots(graph.nodes);
    for (const id of sizes.keys()) {
      const index = slots.get(id);
      const node = index === undefined ? undefined : graph.nodes[index];
      if (
        !node ||
        node.metadata?.freeResize ||
        localSource(node) ||
        !canvasContentReference(node)
      )
        return false;
    }
    const snapshot = projection.snapshot;
    const nodes = fitRows(graph.nodes, sizes, fitEditorNode);
    const rendered = fitRows(this.rendered.nodes, sizes, (node, size) => ({
      ...node,
      ...size,
    }));
    const projected = fitRows(
      snapshot.graph.nodes as ServiceGraph["nodes"][number][],
      sizes,
      (node, size) => ({ ...node, ...size }),
    );
    if (!nodes || !rendered || !projected) return false;
    this.arrayPayloadBytes(nodes, graph.nodes);
    if (this.nodesWithoutLocalMedia.has(graph.nodes))
      this.nodesWithoutLocalMedia.add(nodes);
    const document = { ...graph, nodes };
    this.rendered = { ...dto, nodes: rendered };
    projection.snapshot = {
      ...snapshot,
      graph: { ...snapshot.graph, nodes: projected },
    };
    projection.revision = session.projectionRevision;
    if (this.gesture) {
      this.draft = document;
      this.draftBase = this.rendered;
    }
    projection.draft = this.draft;
    this.renderedWriteBase = {
      epoch: session.head.epoch,
      commitSeq: session.head.commitSeq,
    };
    this.emit({ document, dto });
    return true;
  }

  private renderHistoryPositions(
    session: CollaborationSession<ServiceGraph>,
    positions: Positions,
  ) {
    const graph = this.view.document;
    const projection = this.projection;
    if (
      !this.canReusePlacement ||
      !projection ||
      projection.doc !== session.doc ||
      this.gesture ||
      !graph ||
      !this.rendered ||
      this.view.dto !== this.dto ||
      (this.draft &&
        (this.draft.nodes !== graph.nodes ||
          this.draft.connections !== graph.connections))
    )
      return false;
    this.rendered = {
      ...this.rendered,
      nodes: moveDTO(this.rendered.nodes!, positions),
    };
    projection.snapshot = moveSnapshotNodes(projection.snapshot, positions);
    projection.revision = session.projectionRevision;
    const document = this.moveEditorNodes(graph, positions);
    if (this.draft) {
      this.draft = document;
      this.draftBase = this.rendered;
    }
    projection.draft = this.draft;
    this.emit({ document });
    return true;
  }
  // Reuse the editor graph only when the integrated Yjs transaction and
  // the authorized business projection agree on every changed coordinate.
  private renderPeerPositions(
    session: CollaborationSession<ServiceGraph>,
    positions: Positions,
  ) {
    const projection = this.projection,
      graph = this.view.document,
      dto = this.dto,
      previous = this.view.dto;
    if (
      !this.canReusePlacement ||
      !graph ||
      (this.gesture &&
        (this.activity?.kind !== "move" ||
          this.activity.nodeIds.length >= 12 ||
          this.activity.nodeIds.some((id) => positions.has(id)) ||
          this.draft?.nodes !== graph.nodes ||
          this.draft.connections !== graph.connections)) ||
      !projection ||
      projection.doc !== session.doc ||
      !this.rendered ||
      !dto?.nodes ||
      !previous?.nodes ||
      previous === dto ||
      previous.name !== dto.name ||
      !sameLayoutProjection(previous, dto)
    )
      return false;
    const pending = session.pendingRootMove;
    const held = pending && positions.size === 1 && positions.has(pending);
    if (!held && !session.canMergePeerPositions(positions)) return false;
    // A peer can drag away and back inside one batch. The Yjs clocks
    // advance, but the approved projection has no changed rows or revision.
    // Verify each resulting coordinate before retaining the mounted graph.
    const unchanged =
      dto.nodes === previous.nodes && dto.revision === previous.revision;
    if (unchanged) {
      const slots = canvasNodeSlots(dto.nodes);
      for (const [id, position] of positions) {
        const index = slots.get(id);
        if (index === undefined) return false;
        const node = dto.nodes[index];
        if (
          node.id !== id ||
          node.parent_id ||
          node.x !== position.x ||
          node.y !== position.y
        )
          return false;
      }
    } else {
      let count = 0;
      for (let i = 0; i < dto.nodes.length; i++) {
        const node = dto.nodes[i];
        const old = previous.nodes[i];
        if (node === old) continue;
        const position = positions.get(node.id!);
        if (
          !position ||
          (!held && (node.x !== position.x || node.y !== position.y))
        )
          return false;
        count++;
      }
      if (count !== positions.size) return false;
    }
    this.renderedWriteBase = {
      epoch: session.head.epoch,
      commitSeq: session.head.commitSeq,
    };
    if (held || unchanged) {
      // Preserve a captured drop's original guard, including when the
      // server only advanced the collaboration clock.
      if (unchanged) projection.revision = session.projectionRevision;
      projection.draft = this.draft;
      this.emit({ dto });
      return true;
    }
    this.rendered = {
      ...dto,
      nodes: moveDTO(this.rendered.nodes!, positions),
    };
    projection.snapshot = moveSnapshotNodes(projection.snapshot, positions);
    projection.revision = session.projectionRevision;
    const document = this.moveEditorNodes(graph, positions);
    // Rebase unrelated moves under the live DOM preview. The moving
    // node keeps the guard and coordinates captured on pointer down.
    if (this.gesture) {
      this.draft = document;
      this.draftBase = this.rendered;
    }
    projection.draft = this.draft;
    this.emit({ document, dto });
    return true;
  }
  private renderContent(feedback?: { message: string }) {
    const { session, projection, rendered, dto, nodeDelta } = this;
    const graph = this.view.document;
    if (
      !session ||
      !projection ||
      !graph ||
      !rendered ||
      !dto ||
      projection.doc !== session.doc ||
      this.gesture ||
      this.draftArchivePending ||
      (!this.canReusePlacement && projection.draft !== this.draft) ||
      this.hasLocalMedia() ||
      this.uploads.size
    )
      return false;
    const changes = session.nodeChangesSince(projection.revision);
    if (!changes) return false;
    let rows: API.NodeDTO[] = [];
    if (this.view.dto !== dto) {
      if (
        !nodeDelta ||
        nodeDelta.before !== this.view.dto ||
        nodeDelta.after !== dto
      )
        return false;
      rows = nodeDelta.rows;
    }
    const patch = projectChangedNodes(
      projection.snapshot,
      graph,
      rendered,
      dto,
      changes,
      rows,
    );
    if (!patch) return false;
    this.arrayPayloadBytes(patch.document.nodes, graph.nodes);
    if (this.nodesWithoutLocalMedia.has(graph.nodes))
      this.nodesWithoutLocalMedia.add(patch.document.nodes);
    projection.revision = session.projectionRevision;
    projection.snapshot = patch.snapshot;
    this.rendered = patch.rendered;
    if (this.draft) {
      this.draft = patch.document;
      this.draftBase = patch.rendered;
    }
    projection.draft = this.draft;
    this.emit({ ...feedback, document: patch.document, dto });
    return true;
  }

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
      this.online &&
      this.view.document &&
      sealed?.originalRejected &&
      backgroundConflictCodes.has(sealed.reason)
    ) {
      this.emit(feedback);
      return;
    }
    const { doc, head: confirmed } = this.session;
    if (!this.gesture) {
      const { epoch, commitSeq } = confirmed;
      this.renderedWriteBase = { epoch, commitSeq };
    }
    // The previous release's echo may arrive during the next press. Advance
    // metadata without replacing optimistic coordinates. A Y.Doc mutation
    // invalidates the projection before the update listener runs.
    if (
      !refreshEditor &&
      this.projection?.doc === doc &&
      this.projection.draft === this.draft &&
      (this.view.dto === this.dto ||
        sameLayoutProjection(this.view.dto, this.dto, (id) => {
          const nodes = this.rendered?.nodes;
          const index = nodes && canvasNodeSlots(nodes).get(id);
          return index === undefined ? undefined : nodes?.[index];
        }))
    ) {
      if (this.view.dto !== this.dto && this.rendered)
        this.rendered = {
          ...this.dto,
          name: this.rendered.name,
          nodes: this.rendered.nodes,
          edges: this.rendered.edges,
        };
      this.emit({ ...feedback, dto: this.dto });
      return;
    }
    if (!refreshEditor && this.renderContent(feedback)) return;
    if (!this.gesture) {
      const snapshot = this.session.snapshot;
      const projected = serviceProjection(
        snapshot,
        asShared(this.dto),
      ) as unknown as API.DocumentDTO;
      this.rendered = projected;
      const graph = serviceGraph(
        projected,
        this.config.canvasID,
        this.config.projectID,
      );
      // Media bytes remain page-local until upload; unrelated shared edits still render.
      let hasPrivateNodes = false;
      if (this.draft) {
        const sharedIDs = new Set(
          this.draftBase?.nodes?.map((node) => node.id),
        );
        const privateNodes = this.draft.nodes.filter((node) =>
          localSource(node),
        );
        hasPrivateNodes = privateNodes.length > 0;
        for (const node of privateNodes) {
          const found = graph.nodes.findIndex((item) => item.id === node.id);
          if (found >= 0)
            graph.nodes[found] = {
              ...graph.nodes[found],
              metadata: {
                ...graph.nodes[found].metadata,
                content: node.metadata?.content,
              },
            };
          else if (!sharedIDs.has(node.id)) graph.nodes.push(node);
        }
      }
      // Reuse the full projection's serialization for the admission check.
      // The first pointer press must not encode every node a second time.
      const nodesJSON = this.serializeRows(graph.nodes);
      const edgesJSON = this.serializeRows(graph.connections);
      const same =
        nodesJSON === JSON.stringify(this.view.document?.nodes) &&
        edgesJSON === JSON.stringify(this.view.document?.connections);
      if (this.projection?.doc !== doc) {
        this.projection?.doc.off("afterTransaction", this.invalidateProjection);
        doc.on("afterTransaction", this.invalidateProjection);
      }
      // A pending upload can change the shared baseline independently.
      this.projection = {
        doc,
        revision: this.session.projectionRevision,
        snapshot,
        draft: hasPrivateNodes ? undefined : this.draft,
      };
      this.emit({
        ...feedback,
        document: same && !refreshEditor ? this.view.document : graph,
        dto: this.dto,
      });
    } else this.emit(feedback);
  }
  start() {
    this.disposed = false;
    this.joinOverCapacity = false;
    this.closingDraftProtection = undefined;
    window.addEventListener("online", this.resume);
    window.addEventListener("pageshow", this.restored);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibility);
    }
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
          this.storedRecovery = journal.record;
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
  private resume = () => {
    if (
      !this.online &&
      !this.disposed &&
      this.socket?.readyState !== WebSocket.CONNECTING
    ) {
      this.failures = 0;
      void this.reconnect(true);
    }
  };
  private handleVisibility = () => {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      this.resume();
    }
  };
  private restored = (event: PageTransitionEvent) => {
    if (event.persisted) this.renewAccess();
  };
  private suspendWrites() {
    this.permitted = false;
    if (this.opening?.movable) {
      this.opening.movable = false;
      this.emit();
    }
    this.requestMediaFit(false);
    if (this.view.writable || this.view.connected !== this.online) this.emit();
  }
  private renewAccess() {
    this.online = false;
    this.suspendWrites();
    void this.reconnect(true);
  }
  private connect() {
    if (this.disposed || this.renewal || !this.journalReady) return;
    const url = new URL(
      `/api/canvases/${this.config.canvasID}/live`,
      location.origin,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("yjs_stream", "1");
    url.searchParams.set("hocuspocus", "1");
    url.searchParams.set("yjs_delta", "1");
    url.searchParams.set("yjs_positions", "1");
    url.searchParams.set("presence_echo", "0");
    const socket =
      this.config.socket?.(url.href) ??
      openHocuspocusChannel(url.href, this.config.canvasID);
    if ("binaryType" in socket) socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onopen = () => {
      this.armDeadline();
      const head = this.session?.head;
      const resume =
        !this.epochPending &&
        head &&
        head.contentRevision === this.dto?.revision
          ? {
              epoch: head.epoch,
              commitSeq: head.commitSeq,
              revision: head.contentRevision,
              graphHash: head.graphHash,
            }
          : undefined;
      if (this.socket !== socket) return;
      socket.send(
        JSON.stringify({
          type: "join",
          protocol_version: 5,
          client_id: this.clientID,
          scope_id: this.config.scopeID,
          csrf_token: this.config.csrf(),
          body:
            !this.session &&
            !this.storedRecovery &&
            !this.opening &&
            this.config.openingViewport
              ? { viewport: this.config.openingViewport() }
              : undefined,
          resume,
          ...(this.interruptedAt !== undefined
            ? {
                recovery: {
                  reason: this.closeReason,
                  elapsed_ms: Math.round(
                    performance.now() - this.interruptedAt,
                  ),
                  last_frame_age_ms: this.lastGap,
                  pending:
                    (this.session?.pending.length ?? 0) +
                    (this.session?.inFlight ? 1 : 0),
                },
              }
            : {}),
        }),
      );
    };
    const rejectFrame = (cause: unknown) => {
      if (this.socket !== socket || this.disposed) return;
      try {
        this.emit({
          message: cause instanceof Error ? cause.message : "协作消息无效",
        });
      } finally {
        socket.close();
      }
    };
    const isOpen = () =>
      this.socket === socket &&
      !this.disposed &&
      socket.readyState === WebSocket.OPEN;
    let latestWriteRestriction: symbol | undefined;
    socket.onmessage = (event: { data: unknown }) => {
      if (this.socket !== socket || this.disposed) return;
      this.lastFrameAt = performance.now();
      this.armDeadline();
      let packet: Packet;
      let writePermission: boolean | undefined;
      try {
        packet = readPacket(event.data);
        if (
          packet.actor_id !== undefined &&
          packet.actor_id !== "00000000-0000-0000-0000-000000000000" &&
          packet.actor_id !== this.config.actorID
        )
          throw problem("账号已变更");
        // Browser WebSockets only expose a message once it has arrived
        // in full. Bound the exemption to the next large authorized frame.
        if (packet.type === "yjs_loading") {
          this.armDeadline(150_000);
          if (
            isOpen() &&
            packet.actor_id === this.config.actorID &&
            packet.opening
          )
            this.showOpening(packet.opening);
          return;
        }
        this.armDeadline();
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
          this.joinOverCapacity = true;
          clearTimeout(this.reconnectTimer);
          this.receiveError(packet);
          socket.close();
          return;
        }
        if (!isOpen()) return;
        if (isAccessRevocation(packet)) {
          this.receiveError(packet);
          return;
        }
        writePermission = this.packetWritePermission(packet);
        if (writePermission === false) {
          latestWriteRestriction = Symbol();
          this.suspendWrites();
        }
      } catch (cause) {
        rejectFrame(cause);
        return;
      }
      const writeRestrictionAtArrival = latestWriteRestriction;
      this.incoming = this.incoming
        .then(async () => {
          if (this.socket !== socket || this.disposed) return;
          if (
            socket.readyState !== WebSocket.OPEN &&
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
          const mayWrite = () =>
            isOpen() &&
            writeRestrictionAtArrival === latestWriteRestriction &&
            writePermission === true;
          const state = packet.yjs_state;
          if (
            packet.type === "yjs_snapshot" &&
            state &&
            state.state.length >= 1024 * 1024 &&
            !this.session &&
            !this.storedRecovery &&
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
        })
        .catch(rejectFrame);
    };
    if ("onerror" in socket)
      socket.onerror = () => {
        if (this.socket !== socket) return;
        this.closeReason = "socket_error";
        socket.close();
      };
    socket.onclose = () => {
      if (this.socket !== socket || this.disposed) return;
      this.noteInterruption();
      latestWriteRestriction = Symbol();
      this.supportsMovePreview = false;
      this.online = false;
      this.mediaFitTicket = 0;
      this.clearDeltaResync();
      this.setPeers([]);
      clearTimeout(this.deadline);
      const cause = problem("连接中断，原提交等待查证");
      this.rejectRPC(cause);
      this.incoming = this.incoming.finally(() => {
        if (!this.online && this.socket === socket) {
          this.rejectVersionReads(cause);
        }
      });
      this.emit(
        !this.view.document && !this.view.message
          ? {
              editorCapacity: undefined,
              message: "连接已中断，正在尝试重新连接。",
            }
          : { editorCapacity: undefined },
      );
      if (socket.readyState !== WebSocket.CONNECTING) this.scheduleReconnect();
    };
    this.armDeadline();
  }
  private noteInterruption() {
    if (this.interruptedAt !== undefined) return;
    this.interruptedAt = performance.now();
    this.lastGap = Math.round(
      this.interruptedAt - (this.lastFrameAt ?? this.interruptedAt),
    );
  }
  private armDeadline(ms = 20000) {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => {
      this.closeReason = "watchdog";
      this.socket?.close();
    }, ms);
  }
  private scheduleReconnect() {
    if (this.disposed || this.joinOverCapacity) return;
    clearTimeout(this.reconnectTimer);
    // A server-only outage does not dispatch the browser's online event.
    // Retry the connection without replacing any pending business transaction.
    // Pace hidden tabs gently (Excalidraw-style) to avoid reconnect storms.
    this.failures = Math.min(this.failures + 1, 5);
    const hidden =
      typeof document !== "undefined" && document.visibilityState === "hidden";
    const delay = hidden
      ? reconnectDelay(this.failures, 10000, 120000)
      : reconnectDelay(this.failures, 1000, 30000);
    this.reconnectTimer = setTimeout(() => void this.reconnect(true), delay);
  }
  private async reconnect(renew: boolean) {
    if (this.disposed || this.renewal || this.joinOverCapacity) return;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.deadline);
    this.clearDeltaResync();
    const old = this.socket;
    this.socket = null;
    this.supportsMovePreview = false;
    old?.close();
    this.online = false;
    const cause = problem("正在重新确认原提交");
    this.rejectRPC(cause);
    this.incoming = this.incoming.finally(() => {
      if (!this.online) {
        this.rejectVersionReads(cause);
      }
    });
    if (renew) {
      const abort = new AbortController();
      this.renewal = abort;
      try {
        await this.config.renew(abort.signal);
      } catch (cause) {
        if (this.disposed || abort.signal.aborted) return;
        const canceled =
          cause instanceof Error &&
          (cause.name === "CanceledError" ||
            cause.name === "AbortError" ||
            (cause as { code?: unknown }).code === "ERR_CANCELED");
        if (canceled) return;
        if (
          cause instanceof RequestError &&
          [403, 404].includes(cause.status)
        ) {
          this.stop("access_revoked");
          return;
        }
        this.permitted = false;
        this.emit({
          message: cause instanceof Error ? cause.message : "请重新登录",
        });
        const retryable =
          !(cause instanceof RequestError) ||
          cause.status === 0 ||
          cause.status >= 500 ||
          [408, 429].includes(cause.status);
        if (retryable) this.scheduleReconnect();
        return;
      } finally {
        this.renewal = null;
      }
    }
    this.connect();
  }
  private makeSession(
    initial: CommittedState,
    recovery?: ReturnType<CollaborationSession<ServiceGraph>["record"]>,
    prepared?: PreparedSnapshot<ServiceGraph>,
  ) {
    this.draftReaders.clear();
    // Replacing a rejected/deleted editor ends its gesture. Its readable
    // composition has already been archived; it must not block recovery saves.
    this.gesture = false;
    this.destroyTimelineHistory();
    this.undoManager?.destroy();
    this.projection = undefined;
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
          if (!this.permitted || this.epochPending || active.sealed)
            throw problem("画布编辑权限或版本已变化");
          const receipt = await this.rpc("yjs_submit", update);
          if (!receipt) throw problem("缺少保存回执");
          return receipt;
        },
        query: async (update) => {
          const receipt = await this.rpc("yjs_resolve", update);
          if ((this.epochPending || this.session?.sealed) && !receipt)
            this.sealedOriginalMissing = true;
          return receipt;
        },
        confirmedSnapshot: (receipt) => this.confirmedSnapshot(receipt),
      },
      changed: this.changed,
      onDocumentReplaced: (session) => {
        if (this.session !== session || this.disposed) return;
        // Attach undo to the authorized base before a newer pointer drop is
        // recreated. The rejected location must never appear in history.
        this.draftReaders.clear();
        this.destroyTimelineHistory();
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
    this.undoManager.captureTransaction = () => this.editingTimeline === null;
    // Only structural commands can remove a collaborator's dependencies.
    // Ordinary Yjs history should not retain two entire graphs per edit.
    this.undoManager.on("stack-item-added", ({ stackItem }) => {
      if (this.historyFrame)
        stackItem.meta.set("canvas-frame", this.historyFrame);
    });
  }
  private settleVersionRead(packet: Packet, error?: Error) {
    const id = packet.op_id;
    if (!id) return false;
    const read = this.versionReads.get(id);
    if (!read) return false;
    clearTimeout(read.timer);
    this.versionReads.delete(id);
    if (error) read.reject(error);
    else read.resolve(packet);
    return true;
  }
  private receiveError(packet: Packet) {
    const versionRead = packet.op_id && this.versionReads.has(packet.op_id);
    if (packet.code === "invalid_presence" && !packet.op_id) return;
    const message = packet.code ?? "协作暂不可用";
    if (versionRead && (packet.status ?? 503) >= 500) {
      // A transient version read failure leaves an unrelated save pending.
      this.emit({ message });
      return;
    }
    if (versionRead)
      this.settleVersionRead(
        packet,
        problem(packet.code ?? "Control rejected"),
      );
    if (isAccessRevocation(packet)) {
      this.stop("access_revoked");
      return;
    }
    if (packet.status === 401) {
      this.closeReason = "access_expired";
      this.noteInterruption();
      this.renewAccess();
      return;
    }
    if (versionRead) this.emit();
    else {
      this.rejectRPC(problem(message));
      this.emit({ message });
    }
  }
  private packetWritePermission(packet: Packet): boolean | undefined {
    if (packet.type === "error") {
      if (
        packet.status === 401 ||
        (packet.status === 409 && packet.code === "canvas_read_only")
      )
        return false;
      return;
    }
    if (packet.type === "heartbeat") return packet.permissions?.write === true;
    if (packet.type === "yjs_delta" || packet.type === "yjs_resume") {
      const batch = packet.yjs_delta;
      if (
        !batch ||
        typeof batch.epoch !== "string" ||
        !revisionString(batch.fromSeq) ||
        !Array.isArray(batch.updates) ||
        (packet.type === "yjs_delta" && batch.updates.length === 0) ||
        batch.updates.length > 64
      )
        throw problem("画布协作增量无效");
      for (const delta of batch.updates) {
        if (
          delta?.document?.id !== this.config.canvasID ||
          delta.document.project_id !== this.config.projectID ||
          !revisionString(delta.commitSeq) ||
          !revisionString(delta.fromRevision) ||
          !revisionString(delta.document.revision) ||
          typeof delta.graphHash !== "string" ||
          !delta.graphHash ||
          typeof delta.update !== "string" ||
          !delta.update ||
          ![delta.document.nodes, delta.document.edges].every(
            (items) =>
              Array.isArray(items) &&
              items.every((item) => typeof item?.id === "string" && item.id),
          ) ||
          (delta.positions !== undefined &&
            (!Array.isArray(delta.positions) ||
              delta.positions.length < 1 ||
              delta.positions.length > 32 ||
              !!(
                delta.document.nodes.length ||
                delta.document.edges.length ||
                delta.removedNodes?.length ||
                delta.removedEdges?.length
              ) ||
              delta.positions.some(
                (change) =>
                  typeof change?.id !== "string" ||
                  !change.id ||
                  [change.before, change.after].some(
                    (point) =>
                      !Number.isFinite(point?.x) || !Number.isFinite(point?.y),
                  ),
              ))) ||
          ![delta.removedNodes, delta.removedEdges].every(
            (ids) =>
              ids === undefined ||
              (Array.isArray(ids) &&
                ids.every((id) => typeof id === "string" && id)),
          )
        )
          throw problem("画布协作增量无效");
      }
      if (packet.type === "yjs_resume")
        return packet.permissions?.write === true;
      return batch.updates.at(-1)?.document.permissions?.write === true;
    }
    if (
      packet.type !== "yjs_snapshot" &&
      packet.type !== "yjs_migration_required"
    )
      return;
    const state = packet.yjs_state;
    if (
      state?.documentId !== this.config.canvasID ||
      state.document?.id !== this.config.canvasID ||
      state.document.project_id !== this.config.projectID ||
      typeof state.commitSeq !== "string" ||
      !/^(0|[1-9]\d*)$/.test(state.commitSeq)
    )
      throw problem("画布协作身份无效");
    return state.document.permissions?.write === true;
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
    this.serializeRows(graph.nodes);
    this.serializeRows(graph.connections);
    if (!(await resume())) return;
    return { graph, projected, snapshot };
  }

  private installView(session: Session, view: PreparedView, moves: Positions) {
    const { doc, head } = session;
    const { graph, projected, snapshot } = view;
    const moved = moves.size > 0;
    this.renderedWriteBase = { epoch: head.epoch, commitSeq: head.commitSeq };
    this.rendered = moved
      ? { ...projected, nodes: moveDTO(projected.nodes!, moves) }
      : projected;
    this.projection = {
      doc,
      revision: session.projectionRevision,
      snapshot: moved ? moveSnapshotNodes(snapshot, moves) : snapshot,
      draft: this.draft,
    };
    doc.on("afterTransaction", this.invalidateProjection);
    this.emit({
      document: moved ? this.moveEditorNodes(graph, moves) : graph,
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
      this.supportsMovePreview = packet.move_preview === true;
      this.setPeers(packet.presence ?? []);
      const capacity = packet.editor_capacity;
      const previous = this.view.editorCapacity;
      if (
        capacity &&
        (capacity.count !== previous?.count ||
          capacity.limit !== previous?.limit ||
          capacity.waiting !== previous?.waiting ||
          capacity.operationHints !== previous?.operationHints ||
          capacity.moveOrigins !== previous?.moveOrigins ||
          capacity.mediaFit !== previous?.mediaFit)
      ) {
        if (
          previous?.mediaFit &&
          previous.mediaFit === this.mediaFitTicket &&
          !capacity.mediaFit
        )
          this.mediaFitTicket = 0;
        this.emit({ editorCapacity: capacity });
        if (!previous) this.schedulePresence();
      }
      return;
    }
    if (
      (packet.type === "yjs_history" || packet.type === "yjs_version") &&
      this.settleVersionRead(packet)
    ) {
      this.emit();
      return;
    }
    if (packet.type === "yjs_migration_required") {
      const state = packet.yjs_state!;
      this.dto = state.document;
      this.online = true;
      this.permitted = writePermission;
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
    if (packet.type === "yjs_resume") {
      this.clearDeltaResync();
      this.online = true;
      this.permitted = writePermission;
      this.failures = 0;
      this.interruptedAt = undefined;
      this.closeReason = "peer_close";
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
      this.clearDeltaResync();
      const state = packet.yjs_state!;
      this.dto = state.document;
      this.online = true;
      this.permitted = writePermission;
      this.failures = 0;
      this.interruptedAt = undefined;
      this.closeReason = "peer_close";
      const initial: CommittedState = {
        epoch: state.epoch,
        commitSeq: state.commitSeq,
        contentRevision: state.document.revision!,
        graphHash: state.graphHash,
        update: state.state,
        bindingRevision: state.document.revision!,
        modelVersion: 1,
        lifecycle: "ACTIVE",
        edit: this.permitted,
      };
      this.captureTextDrafts();
      // A clean join installs these exact bytes into both Y.Docs in the
      // constructor. Replaying them here decodes the whole canvas twice more.
      // Restored drafts and subsequent snapshots still require integration.
      const freshJoin = !this.session && !this.storedRecovery;
      if (!this.session) {
        const stored = this.storedRecovery;
        this.storedRecovery = undefined;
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
          this.makeSession(stored.confirmed, stored);
        } else
          this.makeSession(
            initial,
            stored ? archiveRecovery(stored, initial) : undefined,
            prepared,
          );
      }
      const session = this.session!;
      if (session.head.epoch !== state.epoch) {
        this.epochPending = initial;
        this.emit({ message: "画布版本已切换，正在查证原提交并保留本页输入" });
        queueMicrotask(() => void this.adoptEpoch());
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
      if (freshJoin && view && !this.draft && !this.gesture)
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
      const changed = !this.online || this.permitted !== writePermission;
      this.online = true;
      this.permitted = writePermission;
      if (changed) this.emit();
      // An idle heartbeat only renews access. Unknown receipts and recovery
      // work still need the heartbeat even when permissions did not change.
      const session = this.session;
      if (
        this.epochPending ||
        session?.inFlight ||
        session?.pending.length ||
        session?.recoverySources.length
      )
        this.schedule();
      return;
    }
    if (packet.type === "yjs_ack" || packet.type === "yjs_not_found") {
      const pending = this.pendingRPC;
      if (!pending || pending.id !== packet.op_id) return;
      clearTimeout(pending.timer);
      this.pendingRPC = undefined;
      const receipt = packet.yjs_receipt;
      if (receipt?.status === "rejected")
        pending.reject(
          Object.assign(problem(receipt.code ?? "提交被拒绝", true), {
            originalOutcome: "REJECTED",
            receipt,
          }),
        );
      else pending.resolve(receipt ?? null);
    }
  }
  private clearDeltaResync() {
    this.deltaResyncRequested = false;
    clearTimeout(this.deltaResyncTimer);
    this.deltaResyncTimer = undefined;
  }
  private requestDeltaResync() {
    if (this.deltaResyncRequested) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.deltaResyncRequested = true;
      this.deltaResyncTimer = setTimeout(() => {
        this.deltaResyncTimer = undefined;
        if (this.deltaResyncRequested && !this.disposed) {
          this.deltaResyncRequested = false;
          if (this.socket?.readyState === WebSocket.OPEN) {
            this.socket.send(JSON.stringify({ type: "sync" }));
          }
        }
      }, 5000);
      this.socket.send(JSON.stringify({ type: "sync" }));
    }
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
      this.requestDeltaResync();
      return;
    }

    let seq = BigInt(batch.fromSeq);
    let dto = previous;
    // Validate and stage the whole range before changing the first row.
    const projections: API.DocumentDTO[] = [];
    const patches: (typeof this.nodeDelta)[] = [];
    for (const update of batch.updates) {
      seq += BigInt(1);
      const { document, positions, removedNodes, removedEdges } = update;
      if (
        BigInt(update.commitSeq) !== seq ||
        update.fromRevision !== dto.revision ||
        (positions &&
          BigInt(document.revision) !== BigInt(update.fromRevision) + BigInt(1))
      ) {
        this.requestDeltaResync();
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
        this.requestDeltaResync();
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

    this.permitted = writePermission;
    this.captureTextDrafts();
    for (const [index, update] of batch.updates.entries()) {
      this.dto = projections[index];
      this.nodeDelta = patches[index];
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
      this.nodeDelta = undefined;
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
      const adopted = await this.installRecoveryArchive(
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
      await this.prepareBackgroundRecovery(current);
    }
    if (this.disposed || this.session !== current) return;
    this.emit({ migration: false, message: "" });
    if (this.config.recoveryJournal !== false && !current?.parallelSubmission)
      await current?.protect();
    if (this.disposed || this.session !== current) return;
    this.render();
    this.schedule();
  }

  private async adoptEpoch() {
    const session = this.session;
    const pending = this.epochPending;
    if (
      this.switchingEpoch ||
      this.draining ||
      this.disposed ||
      !pending ||
      !this.online ||
      !session
    )
      return;
    this.switchingEpoch = true;
    try {
      if (session.inFlight) {
        try {
          await session.flush({ queryOnly: true });
        } catch {
          /* A durable rejection also settles the original. */
        }
      }
      const initial = this.epochPending;
      if (this.disposed || this.session !== session || !initial) return;
      if (this.sealedOriginalMissing) {
        await this.archiveMissingOriginal(initial);
        return;
      }
      if (session.inFlight) {
        this.emit({ message: "原版本的提交结果尚未确认，输入继续保留在本页" });
        return;
      }
      const adopted = await this.installRecoveryArchive(session, initial);
      if (!adopted || this.disposed || this.session !== adopted) return;
      if (this.journal) await adopted?.protect();
      if (this.disposed || this.session !== adopted) return;
      this.emit({ message: "" });
      this.render();
    } catch (cause) {
      if (!this.disposed)
        this.emit({
          message: cause instanceof Error ? cause.message : "版本切换需要处理",
        });
    } finally {
      this.switchingEpoch = false;
      if (!this.disposed && this.epochPending && this.epochPending !== pending)
        this.schedule();
    }
  }
  private rpc(
    type: string,
    update: FrozenUpdate,
  ): Promise<DurableReceipt | null> {
    if (!this.online || this.socket?.readyState !== WebSocket.OPEN)
      return Promise.reject(problem("画布离线，修改保留在本页"));
    if (this.pendingRPC) return Promise.reject(problem("原提交尚未确认"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rejectRPC(problem("回执超时，等待心跳查证"));
      }, 12000);
      this.pendingRPC = { id: update.updateId, resolve, reject, timer };
      try {
        this.socket!.send(
          JSON.stringify({ type, op_id: update.updateId, body: update }),
        );
      } catch (cause) {
        clearTimeout(timer);
        this.pendingRPC = undefined;
        reject(
          cause instanceof Error ? cause : problem("画布离线，修改保留在本页"),
        );
      }
    });
  }
  private rejectRPC(cause: Error) {
    const pending = this.pendingRPC;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingRPC = undefined;
    pending.reject(cause);
  }
  private rejectVersionReads(cause: Error) {
    if (!this.versionReads.size) return;
    for (const [, entry] of this.versionReads) {
      clearTimeout(entry.timer);
      entry.reject(cause);
    }
    this.versionReads.clear();
  }
  private schedule() {
    if (this.scheduled || this.disposed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.drain();
    });
  }
  private async drain() {
    const session = this.session;
    if (this.epochPending) {
      void this.adoptEpoch();
      return;
    }
    if (
      this.draining ||
      !this.online ||
      !session ||
      (!this.permitted && !session.inFlight) ||
      this.gesture ||
      session.status === "REJECTED"
    )
      return;
    if (!session.inFlight && !session.pending.length) {
      await this.prepareBackgroundRecovery(session);
      if (this.session === session) this.render();
      return;
    }
    if (!session.inFlight && Object.keys(session.textDrafts).length) return;
    this.draining = true;
    let completed = false;
    try {
      await session.flush({ queryOnly: !this.permitted || !!session.sealed });
      completed = true;
      if (!this.disposed && this.session === session) {
        this.emit({ message: "" });
        // Accepted bytes can still lose a single-value intent. Request the
        // recovery baseline immediately, even if no peer makes another edit.
        if (session.sealed && this.socket?.readyState === WebSocket.OPEN)
          this.socket.send(JSON.stringify({ type: "sync" }));
      }
    } catch (cause) {
      if (!this.disposed && this.session === session) {
        if (this.sealedOriginalMissing) {
          try {
            await this.archiveMissingOriginal(
              this.epochPending ?? session.confirmed,
            );
          } catch (error) {
            this.journalError =
              error instanceof Error ? error : problem("本机草稿归档失败");
          }
          this.render();
          return;
        }
        // Durable rejections are archived as part of synchronization. The
        // editor can continue with the authoritative graph and private drafts.
        const retrying =
          !this.online ||
          (cause instanceof Error &&
            cause.message === "回执超时，等待心跳查证");
        if (session.sealed && this.socket?.readyState === WebSocket.OPEN)
          this.socket.send(JSON.stringify({ type: "sync" }));
        else if (!retrying)
          this.emit({
            message: cause instanceof Error ? cause.message : "保存尚未确认",
          });
      }
    } finally {
      this.draining = false;
      if (!this.disposed && this.session === session) {
        this.render();
        if (this.epochPending || (completed && session.status === "DIRTY"))
          this.schedule();
      }
    }
  }

  private async installRecoveryArchive(
    session: CollaborationSession<ServiceGraph>,
    initial: CommittedState,
    originalOutcome?: "NOT_FOUND",
  ) {
    const pending = this.epochPending;
    this.captureTextDrafts();
    while (
      !this.disposed &&
      this.session === session &&
      this.epochPending === pending
    ) {
      const record = session.record();
      if (originalOutcome) {
        record.sealed = {
          ...(record.sealed ?? {
            reason: "ORIGINAL_NOT_FOUND",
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
      if (this.config.recoveryJournal !== false)
        await this.journal!.put(recovery);
      if (
        this.disposed ||
        this.session !== session ||
        this.epochPending !== pending
      )
        return;
      this.captureTextDrafts();
      if (record.generation !== session.generation) continue;
      if (
        this.disposed ||
        this.session !== session ||
        this.epochPending !== pending
      )
        return;
      if (this.epochPending === initial) this.epochPending = null;
      if (originalOutcome) this.journalError = null;
      this.sealedOriginalMissing = false;
      this.makeSession(initial, recovery);
      return this.session;
    }
  }

  private async archiveMissingOriginal(initial: CommittedState) {
    const session = this.session;
    if (!session || this.disposed) return;
    const adopted = await this.installRecoveryArchive(
      session,
      initial,
      "NOT_FOUND",
    );
    if (!adopted || this.disposed || this.session !== adopted) return;
    if (this.journal) await adopted?.protect();
    if (this.disposed || this.session !== adopted) return;
    this.emit({ message: "" });
    this.render();
  }

  // The envelope below includes both pairs of array brackets. Cache just
  // their contents, including commas, keyed by immutable row arrays.
  private readonly rowBytes = new WeakMap<object, number>();
  private readonly arrayBytes = new WeakMap<readonly object[], number>();
  private readonly encoder = new TextEncoder();
  private serializeRows(rows: readonly object[]) {
    const json = JSON.stringify(rows);
    // Large graphs need a byte count, never another graph-sized buffer.
    const buffer = new Uint8Array(Math.min(64 * 1024, json.length * 3));
    let offset = 0;
    let bytes = 0;
    while (offset < json.length) {
      const { read, written } = this.encoder.encodeInto(
        // Avoid converting the entire remaining suffix on every iteration.
        // One extra code unit keeps a surrogate pair at the boundary intact.
        json.slice(offset, offset + buffer.length + 1),
        buffer,
      );
      offset += read;
      bytes += written;
    }
    this.arrayBytes.set(rows, bytes - 2);
    return json;
  }
  private rowPayloadBytes(row: object) {
    let bytes = this.rowBytes.get(row);
    if (bytes === undefined) {
      bytes = this.encoder.encode(JSON.stringify(row)).byteLength;
      this.rowBytes.set(row, bytes);
    }
    return bytes;
  }
  private arrayPayloadBytes(rows: readonly object[], base?: readonly object[]) {
    const cached = this.arrayBytes.get(rows);
    if (cached !== undefined) return cached;
    const previous =
      base?.length === rows.length ? this.arrayBytes.get(base) : undefined;
    let size = previous ?? Math.max(rows.length - 1, 0);
    for (let i = 0; i < rows.length; i++) {
      if (base && previous !== undefined) {
        if (rows[i] === base[i]) continue;
        size -= this.rowPayloadBytes(base[i]);
      }
      size += this.rowPayloadBytes(rows[i]);
    }
    this.arrayBytes.set(rows, size);
    return size;
  }
  private moveEditorNodes(
    graph: CanvasEditorState,
    moves: Positions,
  ): CanvasEditorState {
    let bytes = this.arrayBytes.get(graph.nodes);
    const nodes = moveRows(graph.nodes, moves, (node, position) => {
      const next = {
        ...node,
        position: { ...position },
        ...(node.serviceData && {
          serviceData: { ...node.serviceData, ...position },
        }),
        ...(node.documentData && {
          documentData: { ...node.documentData, position: { ...position } },
        }),
      };
      if (bytes !== undefined)
        bytes += this.rowPayloadBytes(next) - this.rowPayloadBytes(node);
      return next;
    });
    if (bytes !== undefined) this.arrayBytes.set(nodes, bytes);
    if (this.nodesWithoutLocalMedia.has(graph.nodes))
      this.nodesWithoutLocalMedia.add(nodes);
    return { ...graph, nodes };
  }
  canAccept = (state: CanvasEditorState) =>
    this.opening
      ? this.canMoveOpening(state)
      : !!this.session &&
        this.view.writable &&
        this.session.pending.length < 128 &&
        !canvasCapacityIssue(state.nodes.length, state.connections.length) &&
        this.encoder.encode(
          JSON.stringify({ ...state, nodes: [], connections: [] }),
        ).byteLength +
          this.arrayPayloadBytes(state.nodes, this.view.document?.nodes) +
          this.arrayPayloadBytes(
            state.connections,
            this.view.document?.connections,
          ) <
          16 * 1024 * 1024;

  /** Expose durable media identity without changing the page-local upload preview. */
  connectionMediaNode = (node: CanvasNodeData): CanvasNodeData => {
    const source = localSource(node);
    if (!source) return node;
    const receipt = this.receipts.get(node.id);
    if (
      receipt?.source !== source ||
      !receipt.asset ||
      !node.documentData?.fileReferences?.some(
        (ref) => ref.purpose === "CONTENT" && ref.fileId === receipt.asset!.id,
      )
    )
      throw problem("来源素材尚未上传完成");
    const metadata = { ...node.metadata };
    delete metadata.content;
    return { ...node, metadata };
  };

  /** Domain connections may replace only the target's settled composer input. */
  canAcceptAudioConnectionInput = (nodeID: string): boolean => {
    const node = this.view.document?.nodes.find((item) => item.id === nodeID);
    if (
      !node?.serviceData ||
      !this.view.writable ||
      this.readInputDraft(nodeID)
    )
      return false;
    try {
      if (this.inputGuards.get(nodeID)?.() === false) return false;
      const binding = this.inputBindings.get(nodeID);
      if (!binding) return true;
      const composer = binding.composer;
      if (
        binding.applying ||
        binding.conflict ||
        composer.editor.isDestroyed ||
        composer.composing ||
        composer.pendingTarget
      )
        return false;
      return (
        composerFingerprint(readableInput(composer)) === binding.cleanEditor
      );
    } catch {
      return false;
    }
  };

  /** Connection gestures must publish their complete graph, never the upload-ready subset. */
  canAcceptConnectionGraph = (state: CanvasEditorState): boolean => {
    if (
      !this.rendered ||
      this.session?.status === "UNKNOWN" ||
      this.session?.inFlight ||
      !this.canAccept(state)
    )
      return false;
    try {
      for (const node of state.nodes) {
        this.connectionMediaNode(node);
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
      serviceDocumentFromEditor(this.rendered, state);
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
      !this.online ||
      this.view.migration ||
      this.inputEditing() ||
      session.status !== "CLEAN" ||
      session.sealed ||
      this.renderedWriteBase?.commitSeq !== session.head.commitSeq ||
      state.nodes[slot]?.id !== nodeID ||
      state.nodes[slot].type !== graph.nodes[slot].type
    )
      throw problem("画布正在编辑，生成结果已保留在历史记录");
    const node = state.nodes[slot];
    if (node.type !== "text") {
      this.changeOneNode(state, nodeID);
      return;
    }
    const binding = this.textBinding(nodeID);
    const document = node.metadata?.richText;
    if (
      !binding?.isAttached?.() ||
      !document ||
      this.view.inputDrafts[nodeID] ||
      session.textDrafts[nodeID] ||
      this.draftArchivePending
    )
      throw problem("正文已变化，生成结果已保留在历史记录");
    this.undoManager?.stopCapturing();
    try {
      session.doc.transact(() => {
        prosemirrorJSONToYXmlFragment(
          richTextSchema,
          document.content,
          binding.fragment,
        );
        binding.markChanged();
      }, "local-canvas");
    } finally {
      this.undoManager?.stopCapturing();
    }
  };
  // The preface has no journal, content version or write authority. Only a
  // root translation may enter this page-local queue. A complete document
  // and the normal server checks are still required for any durable write.
  private showOpening(data: SceneOpening) {
    if (
      this.session ||
      this.storedRecovery ||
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
    this.online = true;
    this.opening = {
      ...data,
      movable:
        data.movable === true &&
        data.document.permissions?.write === true &&
        !data.document.read_only_reason,
      moves: [],
    };
    this.renderedWriteBase = { epoch: data.epoch, commitSeq: data.commitSeq };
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

  getWriteBase = () => this.renderedWriteBase;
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
      this.rendered,
      resizeNodeIds,
      writeBase ??
        (this.gesture ? this.draftWriteBase : this.renderedWriteBase),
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
      !this.draft ||
      this.projection?.draft !== this.draft ||
      this.draft.nodes !== graph.nodes ||
      this.draft.connections !== graph.connections
    )
      return false;
    this.gesture = false;
    this.render();
    this.schedule();
    return true;
  }

  private changeOneNode(state: CanvasEditorState, nodeID: string) {
    const { session, projection, rendered, renderedWriteBase } = this;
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
      this.hasLocalMedia() ||
      this.uploads.size ||
      projection.draft !== this.draft ||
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
    const projection = this.projection;
    if (
      !session ||
      !graph ||
      !this.rendered ||
      !projection ||
      projection.doc !== session.doc ||
      projection.draft === undefined ||
      (this.gesture
        ? this.draft?.nodes !== graph.nodes ||
          this.draft.connections !== graph.connections
        : projection.draft !== this.draft) ||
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
    this.rendered = {
      ...this.rendered,
      nodes: moveDTO(this.rendered.nodes!, moves),
    };
    const document = this.moveEditorNodes(graph, moves);
    this.draftBase = this.rendered;
    this.draftWriteBase = base;
    projection.snapshot = after;
    projection.revision = session.projectionRevision;
    projection.draft = this.draft = document;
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
    const receipts = new Map<string, CanvasMediaReceipt>();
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
      this.connectionMediaNode(node);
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
    const submit: ReturnType<BeginCanvasImageDerivation>["submit"] = async (
      images,
    ) => {
      const before = currentGraph();
      if (
        !images.length ||
        images.some((image) => image.type !== "image" || !localSource(image)) ||
        new Set(images.map((image) => image.id)).size !== images.length
      )
        throw problem("派生图片批次无效");
      const origin = new AbortController();
      const uploadSignal = AbortSignal.any([signal, origin.signal]);
      const unsubscribe = this.subscribe(() => {
        try {
          currentGraph();
        } catch (error) {
          origin.abort(error);
        }
      });
      let uploaded: CanvasEditorState;
      try {
        uploaded = await publishCanvasMedia(
          { ...before, nodes: images, connections: [] },
          this.config.projectID,
          receipts,
          uploadSignal,
        );
        uploadSignal.throwIfAborted();
      } catch (error) {
        uploadSignal.throwIfAborted();
        throw error;
      } finally {
        unsubscribe();
      }
      // Do not place a derived edit behind an older, independently accepted write.
      if (session?.inFlight || session?.pending.length || this.draining)
        await this.waitForSavedSnapshot(
          currentGraph,
          signal,
          () =>
            !session?.inFlight && !session?.pending.length && !this.draining,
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
        uploaded.nodes.map((node) => {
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
      this.withEditorHistoryFrame(after, admit);
      this.render();
      this.schedule();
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
              images.every(
                (image) =>
                  savedNodes.get(image.id)?.media_ref?.asset_id ===
                  receipts.get(image.id)?.asset?.id,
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
      this.withEditorHistoryFrame(snapshot, () =>
        session.change(snapshot, previous, writeBase?.commitSeq),
      );
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "TARGET_DELETED")
        throw error;
      session.retainRejectedChange(snapshot, previous, "TARGET_DELETED");
    }
    return after;
  }

  private withEditorHistoryFrame(
    after: ReturnType<typeof serviceSnapshot>,
    apply: () => void,
  ) {
    const before = this.session!.snapshot;
    // Restoration must match one accepted deletion, including the exact
    // placement at deletion time. Keep the entire graph command together
    // and never merge it with an adjacent drag, edit or second deletion.
    const structural = (["nodes", "connections"] as const).some((key) => {
      const next = after.graph[key];
      const prior = before.graph[key];
      return (
        prior.length !== next.length ||
        prior.some((item, index) => item.id !== next[index].id)
      );
    });
    if (!structural) return apply();
    this.undoManager?.stopCapturing();
    this.historyFrame = { before, after };
    try {
      apply();
    } finally {
      this.historyFrame = null;
      this.undoManager?.stopCapturing();
    }
  }

  private retryDraft() {
    if (this.draft)
      this.applyEditorChange(
        this.draft,
        !this.gesture,
        this.draftBase ?? this.rendered,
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
        this.draftBase ??= base;
        this.render({ refreshEditor: true });
        this.schedule();
      }
      return;
    }
    // A capture-phase press guards editing before the drag begins.
    // Keep its exact, unmodified graph eligible for incremental updates.
    if (
      !stable &&
      !resizeNodeIds.length &&
      !this.draftArchivePending &&
      this.projection?.draft === this.draft &&
      state.nodes === this.view.document?.nodes &&
      state.connections === this.view.document.connections
    )
      this.projection.draft = state;
    this.draft = state;
    this.draftBase = base;
    this.draftWriteBase = writeBase;
    this.guardedResize = guardedResize;
    this.draftResizeNodeIds = resizeNodeIds;
    this.gesture = !stable;
    if (!stable) {
      this.emit();
      return;
    }
    const blocked = new Set<string>();
    for (const node of state.nodes) {
      const source = localSource(node);
      if (!source) continue;
      const receipt = this.receipts.get(node.id);
      if (
        receipt?.source === source &&
        receipt.asset &&
        node.documentData?.fileReferences?.some(
          (ref) => ref.fileId === receipt.asset!.id,
        )
      )
        continue;
      blocked.add(node.id);
      if (
        this.online &&
        this.uploads.size < 2 &&
        !this.uploads.has(node.id) &&
        !this.uploadErrors.has(node.id)
      ) {
        const abort = new AbortController();
        this.uploads.set(node.id, { source, abort });
        void publishCanvasMedia(
          { ...state, nodes: [node], connections: [] },
          this.config.projectID,
          this.receipts,
          abort.signal,
        )
          .then((result) => {
            if (this.disposed || abort.signal.aborted || !this.draft) return;
            this.draft = {
              ...this.draft,
              nodes: this.draft.nodes.map((current) =>
                current.id === node.id && localSource(current) === source
                  ? {
                      ...current,
                      documentData: {
                        ...current.documentData!,
                        fileReferences:
                          result.nodes[0].documentData?.fileReferences,
                      },
                    }
                  : current,
              ),
            };
          })
          .catch((cause) => {
            if (!abort.signal.aborted)
              this.uploadErrors.set(
                node.id,
                cause instanceof Error ? cause.message : "素材上传未完成",
              );
          })
          .finally(() => {
            this.uploads.delete(node.id);
            if (!this.disposed) this.retryDraft();
          });
      }
    }
    for (const [id, upload] of this.uploads) {
      if (
        localSource(
          state.nodes.find((node) => node.id === id) ??
            ({ type: "text" } as CanvasEditorState["nodes"][number]),
        ) !== upload.source
      ) {
        upload.abort.abort();
        this.uploads.delete(id);
      }
    }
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
        this.draft = { ...state, nodes: state.nodes.map(discardStaleResize) };
        this.draftResizeNodeIds = resizeNodeIds.filter(
          (id) => !staleResizes.has(id),
        );
      }
      const after = this.commitEditorChange(ready, base, writeBase);
      // Later media completion replays only changes omitted from the submitted graph.
      this.draftBase = after;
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
      this.schedule();
      return;
    }
    this.render(
      staleResizes.size
        ? { refreshEditor: true, message: "节点尺寸或比例已更新，请重新调整" }
        : undefined,
    );
    this.schedule();
  }
  // A position update cannot replace the Yjs fragment. A new document,
  // deletion or restore must bind again, even when the node ID is reused.
  private readonly textBindings = new WeakMap<
    NodeTextBinding["fragment"],
    NodeTextBinding
  >();
  textBinding = (nodeID: string): NodeTextBinding | undefined => {
    if (!this.session) return undefined;
    try {
      const session = this.session,
        binding = nodeTextBinding(session.doc, nodeID);
      const cached = this.textBindings.get(binding.fragment);
      if (cached) return cached;
      const result: NodeTextBinding = {
        ...binding,
        isAttached: () => {
          if (this.session !== session) return false;
          try {
            return (
              nodeTextBinding(session.doc, nodeID).fragment === binding.fragment
            );
          } catch {
            return false;
          }
        },
        protectDraft: (document) => session.setTextDraft(nodeID, document),
        registerDraftReader: (read) => {
          const entry = { session, read };
          this.draftReaders.set(nodeID, entry);
          return () => {
            if (this.draftReaders.get(nodeID) === entry)
              this.draftReaders.delete(nodeID);
          };
        },
      };
      this.textBindings.set(binding.fragment, result);
      return result;
    } catch {
      return undefined;
    }
  };
  private captureTextDrafts() {
    const failures: unknown[] = [];
    for (const [id, entry] of this.draftReaders) {
      if (entry.session !== this.session) continue;
      try {
        entry.session.setTextDraft(id, entry.read());
      } catch (cause) {
        failures.push(cause);
      }
    }
    if (failures.length)
      throw new AggregateError(failures, "读取本机文字草稿失败");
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
    this.schedule();
  };
  async applyRecovery(
    sourceId: string,
    fields: RecoveryField[],
    commitSeq: string,
  ) {
    if (!this.session || this.session.head.commitSeq !== commitSeq)
      throw problem("服务器内容已变化，请重新查看差异");
    await this.session.applyRecovery(sourceId, fields);
    this.schedule();
  }
  get contentRevision() {
    return this.session?.head.contentRevision;
  }
  get commitSeq() {
    return this.session?.head.commitSeq ?? "0";
  }
  discardRecovery = async (sourceId: string) => {
    await this.session?.discardRecoverySource(sourceId);
    this.render();
  };
  history = (direction: "undo" | "redo") => {
    this.applyHistory(this.undoManager, direction);
  };
  private applyHistory(
    manager: Y.UndoManager | null,
    direction: "undo" | "redo",
  ) {
    if (!this.view.writable || !manager || !this.session) return;
    const stack = direction === "undo" ? manager.undoStack : manager.redoStack;
    const frame = stack
      .at(-1)
      ?.meta.get("canvas-frame") as typeof this.historyFrame;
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
    manager.stopCapturing();
    this.historyFrame = frame;
    try {
      applyCanvasHistory(this.session.doc, manager, direction, {
        epoch: this.session.head.epoch,
        commitSeq: this.session.head.commitSeq,
      });
    } finally {
      this.historyFrame = null;
    }
    this.render();
    this.schedule();
  }
  private requestVersionRead(request: VersionReadRequest): Promise<Packet> {
    if (!this.online || this.socket?.readyState !== WebSocket.OPEN)
      return Promise.reject(problem("Canvas is disconnected"));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.versionReads.delete(id);
        reject(problem("Request timed out"));
      }, 12000);
      this.versionReads.set(id, { resolve, reject, timer });
      try {
        this.socket!.send(JSON.stringify({ ...request, op_id: id }));
      } catch (cause) {
        clearTimeout(timer);
        this.versionReads.delete(id);
        reject(
          cause instanceof Error ? cause : problem("Canvas is disconnected"),
        );
        return;
      }
      this.emit();
    });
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
    if (this.joinOverCapacity) {
      this.joinOverCapacity = false;
      void this.reconnect(false);
      return;
    }
    this.uploadErrors.clear();
    this.retryDraft();
    if (!this.online) this.resume();
    else this.schedule();
  };
  stop(reason?: "access_revoked") {
    if (this.disposed) return;
    this.opening = undefined;
    if (reason === "access_revoked") {
      this.dto = null;
      this.draft = null;
      this.rendered = null;
      this.renderedWriteBase = undefined;
      this.draftBase = null;
      this.draftWriteBase = undefined;
      this.guardedResize = false;
      this.draftArchivePending = false;
      this.draftResizeNodeIds = [];
    }
    let captureFailed = false;
    try {
      this.captureTextDrafts();
    } catch {
      captureFailed = true;
    }
    for (const binding of this.inputBindings.values()) {
      try {
        binding.cleanup();
      } catch {
        captureFailed = true;
      }
    }
    this.inputGuards.clear();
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
    this.presenceScheduler.cancel();
    this.mediaFitTicket = 0;
    this.cursor = null;
    this.activity = null;
    this.operationHint = undefined;
    this.movePreview = undefined;
    this.clearReleasedMove();
    this.lastReleaseSentAt = -Infinity;
    this.supportsMovePreview = false;
    for (const read of this.versionReads.values()) {
      clearTimeout(read.timer);
      read.reject(problem("Canvas closed"));
    }
    this.versionReads.clear();
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.deadline);
    this.renewal?.abort();
    window.removeEventListener("online", this.resume);
    window.removeEventListener("pageshow", this.restored);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibility);
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.rejectRPC(problem("页面已关闭"));
    for (const upload of this.uploads.values()) upload.abort.abort();
    this.uploads.clear();
    this.destroyTimelineHistory();
    this.undoManager?.destroy();
    this.projection = undefined;
    this.session?.destroy();
    this.session = null;
    this.epochPending = null;
    this.draftReaders.clear();
    this.receipts.clear();
    this.online = false;
    this.permitted = false;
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
    this.setPeers([]);
    // A removed membership is also a scope change. A retired socket must
    // never refresh the destination of a newer space or account switch.
    if (reason === "access_revoked" && this.requestContext.isCurrent())
      notifyScopeDenied();
  }
}
