import { Puzzle } from "lucide-react";
import { createElement, isValidElement } from "react";
import { useNodeRegistryVersion } from "../store/use-node-registry-store.ts";
export { useNodeRegistryVersion } from "../store/use-node-registry-store.ts";

import type { CanvasNodeDefinition } from "../types/canvas-plugin.ts";
import { CanvasNodeType, type CanvasNodeData } from "../types/canvas.ts";
import { canvasNodeResizeRatio } from "./canvas-node-resize.ts";

const definitions = new Map<string, CanvasNodeDefinition>();
const ownerByType = new Map<string, string>(); // type -> pluginId; built-in nodes use "builtin".

// Increment the registry version on registration or removal to update dependent UI such as creation menus.
function bump() {
  useNodeRegistryVersion.setState((state) => ({ version: state.version + 1 }));
}

export function registerNodeDefinitions(
  defs: CanvasNodeDefinition[],
  pluginId = "builtin",
) {
  defs.forEach((def) => {
    definitions.set(def.type, {
      ...def,
      icon: isValidElement(def.icon)
        ? def.icon
        : createElement(Puzzle, { className: "size-5", "aria-hidden": true }),
    });
    ownerByType.set(def.type, pluginId);
  });
  bump();
}

export function unregisterPluginNodes(pluginId: string) {
  for (const [type, owner] of ownerByType) {
    if (owner !== pluginId) continue;
    definitions.delete(type);
    ownerByType.delete(type);
  }
  bump();
}

export function getNodeDefinition(type: string) {
  return definitions.get(type);
}

export function getNodeResizeRatio(node: CanvasNodeData) {
  return canvasNodeResizeRatio(
    node,
    definitions.get(node.type)?.keepAspectRatio,
  );
}

export function getNodePluginId(type: string) {
  return ownerByType.get(type) || "builtin";
}

export function listNodeDefinitions() {
  return Array.from(definitions.values());
}

export function isRegisteredNodeType(type: string) {
  return definitions.has(type);
}

const FALLBACK_SPEC = {
  width: 340,
  height: 240,
  title: "节点",
  metadata: {} as CanvasNodeDefinition["defaultMetadata"],
};

// Provide default size, title, and metadata shared by createCanvasNode and canvas operations.
export function getNodeSpec(type: string) {
  const def = definitions.get(type);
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
