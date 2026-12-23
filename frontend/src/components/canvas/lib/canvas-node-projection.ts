import {
  serviceProjection,
  serviceSnapshot,
  type ServiceDocument,
  type ServiceGraph,
} from "@glowloom/canvas";
import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";
import { serviceDocumentFromEditor, serviceGraph } from "../service-graph";
import { canvasNodeSlots, replaceNodeRows } from "./canvas-node-index";

type Snapshot = ReturnType<typeof serviceSnapshot>;
type Row = ServiceGraph["nodes"][number];

const shared = (dto: API.DocumentDTO) => dto as unknown as ServiceDocument;

// A composer edit or a generated asset has one explicit destination.
// Only pass the two matching, non-structural rows to Yjs. Its undo
// manager records the field change without retaining the rest of the graph.
export function nodeEdit(
  snapshot: Snapshot,
  base: API.DocumentDTO,
  state: CanvasEditorState,
  slot: number,
) {
  const row = state.nodes[slot];
  const old = base.nodes?.[slot];
  if (!old || old.id !== row?.id || snapshot.graph.nodes[slot]?.id !== row.id)
    return;
  const source = { ...base, nodes: [old], edges: [] };
  const target = serviceDocumentFromEditor(source, {
    ...state,
    nodes: [row],
    connections: [],
  });
  if (
    target.nodes?.length !== 1 ||
    target.nodes[0].id !== row.id ||
    target.edges?.length
  )
    return;
  return {
    before: serviceSnapshot(shared(source)),
    after: serviceSnapshot(shared(target)),
  };
}

// Authoritative fields can change on an ACK even when the local Yjs
// transaction is already present. Project the union, keyed by identity.
// DTO and graph order need not match.
export function projectChangedNodes(
  snapshot: Snapshot,
  graph: CanvasEditorState,
  rendered: API.DocumentDTO,
  dto: API.DocumentDTO,
  changes: { slot: number; node: Row }[],
  acknowledged: API.NodeDTO[],
) {
  if (
    !dto.nodes ||
    !rendered.nodes ||
    (!changes.length && !acknowledged.length)
  )
    return;
  const byID = new Map<string, Row>();
  const nodes: Row[] = snapshot.graph.nodes;
  for (const { slot, node } of changes) {
    if (nodes[slot]?.id !== node.id) return;
    byID.set(node.id, node);
  }
  const slots = canvasNodeSlots(nodes);
  for (const { id } of acknowledged) {
    if (!id) return;
    const slot = slots.get(id);
    if (slot === undefined || nodes[slot].id !== id) return;
    if (!byID.has(id)) byID.set(id, nodes[slot]);
  }
  const originals: API.NodeDTO[] = [];
  const source = canvasNodeSlots(dto.nodes);
  for (const id of byID.keys()) {
    const i = source.get(id);
    if (i === undefined || dto.nodes[i].id !== id) return;
    originals.push(dto.nodes[i]);
  }
  const subset = serviceProjection(
    {
      ...snapshot,
      graph: { ...snapshot.graph, nodes: [...byID.values()], connections: [] },
    },
    shared({ ...dto, nodes: originals, edges: [] }),
  ) as unknown as API.DocumentDTO;
  const editor = serviceGraph(
    subset,
    snapshot.graph.documentId,
    snapshot.graph.projectId,
  );
  const serviceRows = replaceNodeRows(rendered.nodes, subset.nodes!);
  const editorRows = replaceNodeRows(graph.nodes, editor.nodes);
  const snapshotRows = changes.length
    ? replaceNodeRows(
        nodes,
        changes.map((c) => c.node),
      )
    : nodes;
  if (!snapshotRows || !serviceRows || !editorRows) return;
  return {
    snapshot: {
      ...snapshot,
      graph: { ...snapshot.graph, nodes: snapshotRows },
    },
    rendered: {
      ...dto,
      name: snapshot.title,
      nodes: serviceRows,
      edges: rendered.edges,
    },
    document: { ...graph, nodes: editorRows },
  };
}

export function withNodeConfig(
  graph: import("@/components/canvas-editor/lib/canvas-document-adapter").CanvasEditorState,
  id: string,
  patch: { director: API.DirectorConfig } | { timeline: API.TimelineConfig },
) {
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.id === id
        ? {
            ...node,
            serviceData: {
              ...node.serviceData!,
              config: { ...node.serviceData!.config, ...patch },
            },
          }
        : node,
    ),
  };
}
