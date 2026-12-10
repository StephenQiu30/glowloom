import { Hand, MousePointer2, Puzzle } from "lucide-react";
import {
  isValidElement,
  useCallback,
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import { canvasThemes } from "../runtime/lib/theme.ts";
import type { CanvasOperation } from "../lib/canvas-operations.ts";
import { getNodeDefinition } from "../lib/node-registry.ts";
import { buildNodeContext } from "../lib/plugin-node-context.ts";
import type {
  CanvasConnection,
  CanvasNodeData,
  ViewportTransform,
} from "../types/canvas.ts";
import type {
  CanvasNodeToolbarItem,
  CanvasPluginHost,
} from "../types/canvas-plugin.ts";

type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

type PluginHostParams = {
  theme: CanvasTheme;
  nodesRef: MutableRefObject<CanvasNodeData[]>;
  connectionsRef: MutableRefObject<CanvasConnection[]>;
  viewportRef: MutableRefObject<ViewportTransform>;
  setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
  setDialogNodeId: Dispatch<SetStateAction<string | null>>;
  applyCanvasOps: (ops?: CanvasOperation[]) => unknown;
};

/**
 * Plugin node host capabilities: expose host-side AI generation, canvas access, and panel controls
 * through host/ai objects. Returns renderers for registered built-in node panels and toolbars.
 */
export function usePluginHost(params: PluginHostParams) {
  const {
    theme,
    nodesRef,
    connectionsRef,
    viewportRef,
    setNodes,
    setDialogNodeId,
    applyCanvasOps,
  } = params;

  const pluginHost = useMemo<CanvasPluginHost>(
    () => ({
      getNode: (id) => nodesRef.current.find((node) => node.id === id) || null,
      getNodes: () => nodesRef.current,
      getConnections: () => connectionsRef.current,
      getUpstream: (nodeId) =>
        connectionsRef.current
          .filter((conn) => conn.toNodeId === nodeId)
          .map((conn) =>
            nodesRef.current.find((node) => node.id === conn.fromNodeId),
          )
          .filter((node): node is CanvasNodeData => Boolean(node)),
      getDownstream: (nodeId) =>
        connectionsRef.current
          .filter((conn) => conn.fromNodeId === nodeId)
          .map((conn) =>
            nodesRef.current.find((node) => node.id === conn.toNodeId),
          )
          .filter((node): node is CanvasNodeData => Boolean(node)),
      updateNode: (nodeId, patch) =>
        setNodes((prev) =>
          prev.map((node) =>
            node.id === nodeId ? { ...node, ...patch } : node,
          ),
        ),
      updateMetadata: (nodeId, patch) =>
        setNodes((prev) =>
          prev.map((node) =>
            node.id === nodeId
              ? { ...node, metadata: { ...node.metadata, ...patch } }
              : node,
          ),
        ),
      applyOps: (ops) => applyCanvasOps(ops),
      openPanel: (nodeId) => setDialogNodeId(nodeId),
      closePanel: () => setDialogNodeId(null),
    }),
    [applyCanvasOps, connectionsRef, nodesRef, setDialogNodeId, setNodes],
  );

  const renderPluginPanel = useCallback(
    (panelNode: CanvasNodeData) => {
      const Panel = getNodeDefinition(panelNode.type)?.Panel;
      if (!Panel) return null;
      const ctx = buildNodeContext(
        pluginHost,
        panelNode,
        theme,
        viewportRef.current.k,
      );
      return <Panel ctx={ctx} onClose={() => setDialogNodeId(null)} />;
    },
    [pluginHost, theme, viewportRef, setDialogNodeId],
  );

  // Build the node toolbar from plugin items and a host-provided interaction/move toggle when enabled.
  const buildNodeToolbarItems = useCallback(
    (node: CanvasNodeData): CanvasNodeToolbarItem[] => {
      const definition = getNodeDefinition(node.type);
      const ctx = buildNodeContext(
        pluginHost,
        node,
        theme,
        viewportRef.current.k,
      );
      const custom = (definition?.toolbar?.(ctx) || []).map((item) => ({
        ...item,
        icon: isValidElement(item.icon) ? (
          item.icon
        ) : (
          <Puzzle className="size-4" aria-hidden />
        ),
      }));
      // Show the interaction/move toggle only for nodes with content that are not forced into an interactive state.
      if (
        !definition?.interactionToggle ||
        !node.metadata?.content ||
        definition.forceInteractive?.(node)
      )
        return custom;
      const interactive = Boolean(node.metadata?.interactive);
      const toggle: CanvasNodeToolbarItem = {
        id: "node-interaction-toggle",
        title: interactive
          ? "当前：交互中。点击切回「移动」——拖动可移动节点"
          : "当前：可移动。点击切到「交互」——可操作节点内容（如转动全景）",
        label: interactive ? "移动" : "交互",
        icon: interactive ? (
          <Hand className="size-4" aria-hidden />
        ) : (
          <MousePointer2 className="size-4" aria-hidden />
        ),
        active: interactive,
        onClick: () =>
          pluginHost.updateMetadata(node.id, { interactive: !interactive }),
      };
      return [toggle, ...custom];
    },
    [pluginHost, theme, viewportRef],
  );

  return { pluginHost, renderPluginPanel, buildNodeToolbarItems };
}
