"use client";
import { useLayoutEffect, useState, useMemo } from "react";
import {
  createEditor,
  CanvasSession,
  type CanvasPlugin,
  type Position,
  type ViewportTransform,
  canvasNodeIndex,
} from "@glowloom/canvas";
import type { CanvasGraphResult } from "../lib/canvas-graph-commit";
import type { CanvasDocumentIntegration } from "../types/canvas-document-integration";
import { isRegisteredNodeType } from "../lib/node-registry";
type Bindings = {
  model: ReturnType<typeof CanvasSession.bindDocument>;
  viewport: ViewportTransform;
  size: { width: number; height: number };
  integration?: CanvasDocumentIntegration;
  navigate: (next: ViewportTransform) => void;
  admit: (graph: CanvasGraphResult) => boolean;
  create: (type: string, position?: Position) => string | undefined;
  connect: (from: string, to: string) => void;
  group: () => void;
  focus: (id: string) => void;
};
function workspacePlugin(initial: Bindings) {
  let host = initial;
  const { store, configure, read } = initial.model;
  const editor = createEditor({ store });
  function writable() {
    if (editor.getState().readOnly) throw new Error("CANVAS_READ_ONLY");
  }
  function update(next: Bindings) {
    host = next;
    editor.updateViewportSize(host.size.width, host.size.height);
    configure({
      viewport: host.viewport,
      navigate: host.navigate,
      readOnly: !!host.integration?.frozen,
      history: host.integration?.undo,
      admit(graph) {
        const previous = canvasNodeIndex(read().nodes);
        const moved = new Set<string>();
        for (const node of graph.nodes) {
          const old = previous.get(node.id)?.node;
          if (
            !old &&
            !isRegisteredNodeType(node.type) &&
            !editor.plugins.nodes.getNodeDefinition(node.type)
          )
            return false;
          if (
            old &&
            (old.position.x !== node.position.x ||
              old.position.y !== node.position.y)
          )
            moved.add(node.id);
        }
        if (
          moved.size &&
          host.integration?.activityControls?.current?.blocked(
            moved,
            "geometry",
          )
        )
          return "blocked";
        return host.admit(graph as CanvasGraphResult);
      },
    });
  }
  update(initial);
  const commands: CanvasPlugin = {
    id: "glowloom",
    setup() {
      return initial.model.attach();
    },
    commands: [
      {
        id: "glowloom.create",
        run: (_, type, at) => {
          writable();
          if (typeof type !== "string" || !isRegisteredNodeType(type))
            throw new Error("Unsupported canvas node");
          if (at === undefined) return host.create(type);
          if (
            !at ||
            typeof at !== "object" ||
            !("x" in at) ||
            !("y" in at) ||
            typeof at.x !== "number" ||
            typeof at.y !== "number" ||
            !Number.isFinite(at.x) ||
            !Number.isFinite(at.y)
          )
            throw new Error("Invalid position");
          return host.create(type, { x: at.x, y: at.y });
        },
      },
      {
        id: "glowloom.group",
        run: () => {
          writable();
          host.group();
        },
      },
      {
        id: "glowloom.connect",
        run: (_, from, to) => {
          writable();
          if (typeof from === "string" && typeof to === "string")
            host.connect(from, to);
        },
      },
      {
        id: "glowloom.focus",
        run: (_, id) => {
          if (typeof id === "string" && canvasNodeIndex(read().nodes).has(id))
            host.focus(id);
        },
      },
    ],
  };
  return { editor, commands, update };
}
export function useWorkspacePlugin(bindings: Bindings) {
  const [binding] = useState(() => workspacePlugin(bindings));
  useLayoutEffect(() => binding.update(bindings));
  const extensions = bindings.integration?.plugins;
  const plugins = useMemo(
    () => [binding.commands, ...(extensions ?? [])],
    [binding, extensions],
  );
  return { editor: binding.editor, plugins };
}
