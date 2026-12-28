import {
  serviceProjection,
  type CollaborationSession,
  type CanvasActivity,
} from "@glowloom/canvas";
import type { CanvasWriteBaseline } from "../../canvas-editor/types/canvas-document-integration";
import type { CanvasMediaUploads } from "../publish-media";
import { serviceGraph } from "../service-graph";
import { projectChangedNodes } from "./canvas-node-projection";
import {
  serviceSnapshot,
  type ServiceDocument,
  type ServiceGraph,
} from "@glowloom/canvas";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import type * as Y from "yjs";

import { canvasGraphFingerprint } from "@/components/canvas-editor/lib/canvas-json.ts";

import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { canvasContentReference } from "@/components/canvas-editor/lib/canvas-media-continuity.ts";

import {
  canvasNodeSlots,
  copyForPlacement,
  sharesPlacementIndex,
} from "@/components/canvas/lib/canvas-node-index";

import { localSource } from "../publish-media";
export type Positions = ReadonlyMap<string, CanvasNodeData["position"]>;
type MediaSize = { width: number; height: number };
export type MediaSizes = ReadonlyMap<string, MediaSize>;

export function fitEditorNode(
  node: CanvasNodeData,
  size: MediaSize,
): CanvasNodeData {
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

export function moveDTO(rows: API.NodeDTO[], moves: Positions) {
  return moveRows(rows, moves, (row, position) => ({ ...row, ...position }));
}

export function moveSnapshotNodes(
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
export function mergePositions(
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
export function mergeProjection<T extends { id?: string }>(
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

export const asShared = (document: API.DocumentDTO) =>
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
export function historyNodeFingerprint(node: ServiceGraph["nodes"][number]) {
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
export function sameEditorRow(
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
export class CanvasProjection {
  private value?: {
    doc: Y.Doc;
    revision: number;
    snapshot: ReturnType<typeof serviceSnapshot>;
    draft: CanvasEditorState | null | undefined;
  };

  rendered: API.DocumentDTO | null = null;
  nodeDelta?: {
    before: API.DocumentDTO;
    after: API.DocumentDTO;
    rows: API.NodeDTO[];
  };

  draft: CanvasEditorState | null = null;
  draftBase: API.DocumentDTO | null = null;
  renderedWriteBase?: CanvasWriteBaseline;

  constructor(
    private readonly read: () => {
      view: { document: CanvasEditorState | null; dto: API.DocumentDTO | null };
      dto: API.DocumentDTO | null;
      activity: CanvasActivity | null;
      gesture: boolean;
      draftArchivePending: boolean;
      media: CanvasMediaUploads;
      config: { canvasID: string; projectID: string };
    },
    private readonly emit: (patch?: {
      document?: CanvasEditorState | null;
      dto?: API.DocumentDTO | null;
      message?: string;
    }) => void,
  ) {}
  // Local media fits are emitted synchronously by fitMedia. Incoming ones
  // also need a matching authorized projection for every affected row.
  renderMediaSizes(
    session: CollaborationSession<ServiceGraph>,
    sizes: MediaSizes,
    local: boolean,
  ) {
    const {
      view,
      dto: currentDTO,
      gesture,
      draftArchivePending,
      activity,
      media,
    } = this.read();
    const projection = this.current,
      graph = view.document;
    const dto = currentDTO,
      previous = view.dto;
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
      draftArchivePending ||
      (gesture &&
        (local ||
          activity?.kind !== "move" ||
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
    media.inherit(graph.nodes, nodes);
    const document = { ...graph, nodes };
    this.rendered = { ...dto, nodes: rendered };
    projection.snapshot = {
      ...snapshot,
      graph: { ...snapshot.graph, nodes: projected },
    };
    projection.revision = session.projectionRevision;
    if (gesture) {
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

  renderHistoryPositions(
    session: CollaborationSession<ServiceGraph>,
    positions: Positions,
  ) {
    const { view, dto: currentDTO, gesture } = this.read();
    const graph = view.document;
    const projection = this.current;
    if (
      !this.canReusePlacement ||
      !projection ||
      projection.doc !== session.doc ||
      gesture ||
      !graph ||
      !this.rendered ||
      view.dto !== currentDTO ||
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
  renderPeerPositions(
    session: CollaborationSession<ServiceGraph>,
    positions: Positions,
  ) {
    const { view, dto: currentDTO, gesture, activity } = this.read();
    const projection = this.current,
      graph = view.document,
      dto = currentDTO,
      previous = view.dto;
    if (
      !this.canReusePlacement ||
      !graph ||
      (gesture &&
        (activity?.kind !== "move" ||
          activity.nodeIds.length >= 12 ||
          activity.nodeIds.some((id) => positions.has(id)) ||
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
    if (gesture) {
      this.draft = document;
      this.draftBase = this.rendered;
    }
    projection.draft = this.draft;
    this.emit({ document, dto });
    return true;
  }
  private renderContent(
    session: CollaborationSession<ServiceGraph>,
    feedback?: { message: string },
  ) {
    const projection = this.current;
    const { rendered, nodeDelta } = this;
    const { dto, view, gesture, draftArchivePending, media } = this.read();
    const graph = view.document;
    if (
      !session ||
      !projection ||
      !graph ||
      !rendered ||
      !dto ||
      projection.doc !== session.doc ||
      gesture ||
      draftArchivePending ||
      (!this.canReusePlacement && projection.draft !== this.draft) ||
      media.hasLocalMedia(this.draft) ||
      media.pending
    )
      return false;
    const changes = session.nodeChangesSince(projection.revision);
    if (!changes) return false;
    let rows: API.NodeDTO[] = [];
    if (view.dto !== dto) {
      if (
        !nodeDelta ||
        nodeDelta.before !== view.dto ||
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
    if (graph.nodes.length === patch.document.nodes.length)
      media.inherit(graph.nodes, patch.document.nodes);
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
  render(
    session: CollaborationSession<ServiceGraph>,
    dto: API.DocumentDTO,
    refreshEditor?: boolean,
    feedback?: { message: string },
  ) {
    const { view, gesture, config } = this.read();
    const { doc, head: confirmed } = session;
    if (!gesture) {
      const { epoch, commitSeq } = confirmed;
      this.renderedWriteBase = { epoch, commitSeq };
    }
    // The previous release's echo may arrive during the next press. Advance
    // metadata without replacing optimistic coordinates. A Y.Doc mutation
    // invalidates the projection before the update listener runs.
    if (
      !refreshEditor &&
      this.current?.doc === doc &&
      this.current.draft === this.draft &&
      (view.dto === dto ||
        sameLayoutProjection(view.dto, dto, (id) => {
          const nodes = this.rendered?.nodes;
          const index = nodes && canvasNodeSlots(nodes).get(id);
          return index === undefined ? undefined : nodes?.[index];
        }))
    ) {
      if (view.dto !== dto && this.rendered)
        this.rendered = {
          ...dto,
          name: this.rendered.name,
          nodes: this.rendered.nodes,
          edges: this.rendered.edges,
        };
      this.emit({ ...feedback, dto: dto });
      return;
    }
    if (!refreshEditor && this.renderContent(session, feedback)) return;
    if (!gesture) {
      const snapshot = session.snapshot;
      const projected = serviceProjection(
        snapshot,
        asShared(dto),
      ) as unknown as API.DocumentDTO;
      this.rendered = projected;
      const graph = serviceGraph(projected, config.canvasID, config.projectID);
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
        nodesJSON === JSON.stringify(view.document?.nodes) &&
        edgesJSON === JSON.stringify(view.document?.connections);

      // A pending upload can change the shared baseline independently.
      this.current = {
        doc,
        revision: session.projectionRevision,
        snapshot,
        draft: hasPrivateNodes ? undefined : this.draft,
      };
      this.emit({
        ...feedback,
        document: same && !refreshEditor ? view.document : graph,
        dto: dto,
      });
    } else this.emit(feedback);
  }

  get current() {
    return this.value;
  }
  set current(next: typeof this.value) {
    if (this.value?.doc !== next?.doc) {
      this.value?.doc.off("afterTransaction", this.invalidateProjection);
      next?.doc.on("afterTransaction", this.invalidateProjection);
      this.canReusePlacement = false;
    }
    this.value = next;
  }
  canReusePlacement = false;
  private invalidateProjection = (transaction: Y.Transaction) => {
    if (transaction.changed.size && this.value?.doc === transaction.doc) {
      this.canReusePlacement =
        this.value.draft !== undefined && this.value.draft === this.draft;
      this.value.draft = undefined;
    }
  };
  private readonly rowBytes = new WeakMap<object, number>();
  private readonly arrayBytes = new WeakMap<readonly object[], number>();
  private readonly encoder = new TextEncoder();
  serializeRows(rows: readonly object[]) {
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
  arrayPayloadBytes(rows: readonly object[], base?: readonly object[]) {
    const cached = this.arrayBytes.get(rows);
    if (cached !== undefined) return cached;
    const previous =
      base && base.length <= rows.length
        ? this.arrayBytes.get(base)
        : undefined;
    // Reuse the byte count of a checked prefix, accounting for new commas
    // even for the first append to an empty document.
    let size = Math.max(rows.length - 1, 0);
    if (base && previous !== undefined)
      size += previous - Math.max(base.length - 1, 0);
    for (let i = 0; i < rows.length; i++) {
      if (base && previous !== undefined && i < base.length) {
        if (rows[i] === base[i]) continue;
        size -= this.rowPayloadBytes(base[i]);
      }
      size += this.rowPayloadBytes(rows[i]);
    }
    this.arrayBytes.set(rows, size);
    return size;
  }
  moveEditorNodes(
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
    this.read().media.inherit(graph.nodes, nodes);
    return { ...graph, nodes };
  }
  fits(state: CanvasEditorState, base: CanvasEditorState | null) {
    return (
      this.encoder.encode(
        JSON.stringify({ ...state, nodes: [], connections: [] }),
      ).byteLength +
        this.arrayPayloadBytes(state.nodes, base?.nodes) +
        this.arrayPayloadBytes(state.connections, base?.connections) <
      16 * 1024 * 1024
    );
  }
}

export type PositionDelta = {
  id: string;
  before: { x: number; y: number };
  after: { x: number; y: number };
};
