import { detachSubjectSources } from "./canvas-subject-connections.ts";
import { detachTimelineSources } from "./canvas-timeline-connections.ts";
import {
  documentText,
  parseRichTextDocument,
  reconcileDocumentReferences,
} from "../runtime/components/editor/lib/rich-text-document.ts";
import {
  buildCanvasReferenceIndex,
  buildNodeMentionReferences,
} from "./canvas-resource-references.ts";
import type { CanvasNodeData, CanvasConnection } from "../types/canvas.ts";

export function reconcileCanvasReferences(
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
) {
  const index = buildCanvasReferenceIndex(nodes, connections);
  return nodes.map((node) => {
    const document =
      node.metadata?.richText ??
      (node.documentData?.textDocument
        ? parseRichTextDocument(node.documentData.textDocument)
        : undefined);
    if (!document) return node;
    const richText = reconcileDocumentReferences(
      document,
      buildNodeMentionReferences(node, nodes, index),
    );
    if (richText === document) return node;
    return {
      ...node,
      ...(node.documentData
        ? { documentData: { ...node.documentData, textDocument: richText } }
        : {}),
      metadata: {
        ...node.metadata,
        richText,
        ...(node.type === "text"
          ? { content: documentText(richText.content) }
          : { prompt: documentText(richText.content) }),
      },
    };
  });
}

// Only an edge ID proves provenance. A separate reference to the same file
// may be intentional. Keep label allocations so old labels cannot be reused.
function detachGenerationReferences(
  node: CanvasNodeData,
  removed: ReadonlySet<string>,
): CanvasNodeData {
  const data = node.serviceData;
  const draft = data?.config?.draft;
  const composer = draft?.composer;
  if (
    !data ||
    !composer?.references?.some((ref) => ref.id && removed.has(ref.id))
  )
    return node;
  const references = composer.references
    .filter((ref) => !ref.id || !removed.has(ref.id))
    .map((ref, order) => ({ ...ref, order }));
  const document = composer.document;
  return {
    ...node,
    serviceData: {
      ...data,
      config: {
        ...data.config,
        draft: {
          ...draft,
          composer: {
            ...composer,
            references,
            document: document && {
              ...document,
              content: document.content?.map((paragraph) =>
                paragraph.content
                  ? {
                      ...paragraph,
                      content: paragraph.content.filter(
                        (part) =>
                          part.type !== "reference" ||
                          !removed.has(part.attrs?.referenceId ?? ""),
                      ),
                    }
                  : paragraph,
              ),
            },
          },
        },
      },
    },
  };
}

/** Apply graph removals and inline reference cleanup as one undoable edit. */
export function removeCanvasReferences(
  nodes: CanvasNodeData[],
  connections: CanvasConnection[],
  removal: {
    nodeIds?: Set<string>;
    connectionIds?: Set<string>;
    source?: { fromNodeId: string; toNodeId: string };
  },
) {
  const nextConnections = connections.filter(
    (edge) =>
      !removal.nodeIds?.has(edge.fromNodeId) &&
      !removal.nodeIds?.has(edge.toNodeId) &&
      !removal.connectionIds?.has(edge.id) &&
      !(
        removal.source?.fromNodeId === edge.fromNodeId &&
        removal.source?.toNodeId === edge.toNodeId
      ),
  );
  const retained = new Set(nextConnections.map((edge) => edge.id));
  const removedByTarget = new Map<string, Set<string>>();
  for (const edge of connections) {
    if (retained.has(edge.id)) continue;
    const ids = removedByTarget.get(edge.toNodeId) ?? new Set<string>();
    ids.add(edge.id);
    removedByTarget.set(edge.toNodeId, ids);
  }
  const nextNodes = nodes
    .filter((node) => !removal.nodeIds?.has(node.id))
    .map((node) => {
      const removed = removedByTarget.get(node.id);
      return removed ? detachGenerationReferences(node, removed) : node;
    })
    .map((node) =>
      node.metadata?.groupId && removal.nodeIds?.has(node.metadata.groupId)
        ? { ...node, metadata: { ...node.metadata, groupId: undefined } }
        : node,
    );
  return {
    nodes: reconcileCanvasReferences(
      detachSubjectSources(
        detachTimelineSources(
          nextNodes,
          connections,
          nextConnections,
          removal.nodeIds,
          nodes,
        ),
        nextConnections,
      ),
      nextConnections,
    ),
    connections: nextConnections,
  };
}
