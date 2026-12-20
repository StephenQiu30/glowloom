import type { CanvasEditorState } from "./canvas-document-adapter.ts";

export type CanvasGraphResult = Pick<
  CanvasEditorState,
  "nodes" | "connections"
>;

/** Reject oversized edits before creating an optimistic graph or a journal record.
 * The server still checks encoded bytes, batch limits and the resulting graph. */
export function canvasCapacityIssue(nodeCount: number, edgeCount: number) {
  if (nodeCount > 10_000) return "单张画布最多容纳 10,000 个节点";
  if (edgeCount > 4_000) return "单张画布最多容纳 4,000 条连线";
}

/** Admit the complete graph before exposing any part of a connection operation. */
export function commitCanvasGraphResult(
  result: CanvasGraphResult,
  admit: (result: CanvasGraphResult) => boolean,
  commit: (result: CanvasGraphResult) => void,
): boolean {
  if (
    canvasCapacityIssue(result.nodes.length, result.connections.length) ||
    !admit(result)
  )
    return false;
  commit(result);
  return true;
}
