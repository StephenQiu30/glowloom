import { createNodeRegistry } from "@glowloom/canvas/editor";
import { Puzzle } from "lucide-react";
import { createElement, isValidElement } from "react";
import { useNodeRegistryVersion } from "../store/use-node-registry-store.ts";
export { useNodeRegistryVersion } from "../store/use-node-registry-store.ts";

import type { CanvasNodeDefinition } from "../types/canvas-plugin.ts";
import { CanvasNodeType, type CanvasNodeData } from "../types/canvas.ts";
import { canvasNodeResizeRatio } from "./canvas-node-resize.ts";

const registry = createNodeRegistry<CanvasNodeDefinition>();
registry.subscribe(() =>
  useNodeRegistryVersion.setState({ version: registry.getVersion() }),
);
export function registerNodeDefinitions(
  defs: CanvasNodeDefinition[],
  pluginId = "builtin",
) {
  registry.registerNodeDefinitions(
    defs.map((def) => ({
      ...def,
      icon: isValidElement(def.icon)
        ? def.icon
        : createElement(Puzzle, { className: "size-5", "aria-hidden": true }),
    })),
    pluginId,
  );
}
export const {
  unregisterPluginNodes,
  getNodeDefinition,
  getNodePluginId,
  listNodeDefinitions,
  isRegisteredNodeType,
} = registry;
export function getNodeResizeRatio(node: CanvasNodeData) {
  return canvasNodeResizeRatio(
    node,
    getNodeDefinition(node.type)?.keepAspectRatio,
  );
}
const FALLBACK_SPEC = {
  width: 340,
  height: 240,
  title: "节点",
  metadata: {} as CanvasNodeDefinition["defaultMetadata"],
};

// Provide default size, title, and metadata shared by createCanvasNode and canvas operations.
export function getNodeSpec(type: string) {
  const def = getNodeDefinition(type);
  if (!def) return FALLBACK_SPEC;
  return {
    width: def.defaultSize.width,
    height: def.defaultSize.height,
    title: def.title,
    metadata: def.defaultMetadata,
  };
}

export function isBuiltinNodeType(type: string) {
  return (Object.values(CanvasNodeType) as string[]).includes(type);
}
