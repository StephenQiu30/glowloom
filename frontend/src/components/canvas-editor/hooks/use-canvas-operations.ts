import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  applyCanvasOperations,
  type CanvasOperation,
} from "../lib/canvas-operations.ts";
import type {
  CanvasConnection,
  CanvasNodeData,
  ContextMenuState,
  ViewportTransform,
} from "../types/canvas.ts";

type CanvasOperationsParams = {
  nodesRef: MutableRefObject<CanvasNodeData[]>;
  connectionsRef: MutableRefObject<CanvasConnection[]>;
  selectedNodeIdsRef: MutableRefObject<Set<string>>;
  viewportRef: MutableRefObject<ViewportTransform>;
  setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
  setConnections: Dispatch<SetStateAction<CanvasConnection[]>>;
  setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
  setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
  setViewport: Dispatch<SetStateAction<ViewportTransform>>;
  setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
};

export function useCanvasOperations({
  nodesRef,
  connectionsRef,
  selectedNodeIdsRef,
  viewportRef,
  setNodes,
  setConnections,
  setSelectedNodeIds,
  setSelectedConnectionId,
  setViewport,
  setContextMenu,
}: CanvasOperationsParams) {
  return useCallback(
    (ops?: CanvasOperation[]) => {
      const safeOps = Array.isArray(ops) ? ops.filter((op) => op?.type) : [];
      const before = {
        nodes: nodesRef.current,
        connections: connectionsRef.current,
        selectedNodeIds: Array.from(selectedNodeIdsRef.current),
        viewport: viewportRef.current,
      };
      const next = applyCanvasOperations(before, safeOps);
      nodesRef.current = next.nodes;
      connectionsRef.current = next.connections;
      selectedNodeIdsRef.current = new Set(next.selectedNodeIds);
      viewportRef.current = next.viewport;
      setNodes(next.nodes);
      setConnections(next.connections);
      setSelectedNodeIds(new Set(next.selectedNodeIds));
      setSelectedConnectionId(null);
      setViewport(next.viewport);
      setContextMenu(null);
      return next;
    },
    [
      nodesRef,
      connectionsRef,
      selectedNodeIdsRef,
      viewportRef,
      setNodes,
      setConnections,
      setSelectedNodeIds,
      setSelectedConnectionId,
      setViewport,
      setContextMenu,
    ],
  );
}
