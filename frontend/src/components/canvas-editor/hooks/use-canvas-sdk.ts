"use client";

import { useLayoutEffect, useMemo, useState } from "react";
import {
  createEditor,
  type CanvasState,
  type CanvasStore,
  type CanvasDocumentOp,
  type TransactionOptions,
  type CanvasPlugin,
  type Position,
  type ViewportTransform,
  canvasNodeIndex,
  transaction,
  readonlySnapshot,
  viewportSchema,
  toolSchema,
  type CanvasTool,
} from "@glowloom/canvas/editor";
import type { CanvasGraphResult } from "../lib/canvas-graph-commit";
import { containerDescendantIDs } from "../lib/canvas-containers";
import { applyCanvasDragPositions } from "../lib/canvas-node-drag";
import type { CanvasDocumentIntegration } from "../types/canvas-document-integration";
import { isRegisteredNodeType } from "../lib/node-registry";

type Bindings = CanvasGraphResult & {
  tool: CanvasTool;
  setTool: (tool: CanvasTool) => void;
  selection: ReadonlySet<string>;
  viewport: ViewportTransform;
  size: { width: number; height: number };
  integration?: CanvasDocumentIntegration;
  history: { canUndo: boolean; canRedo: boolean };
  undo: () => void;
  redo: () => void;
  select: (ids: Set<string>) => void;
  navigate: (next: ViewportTransform) => void;
  currentGraph: () => CanvasGraphResult;
  commit: (graph: CanvasGraphResult) => boolean;
  create: (type: string, position?: Position) => string | undefined;
  remove: (ids: Set<string>) => void;
  connect: (from: string, to: string) => void;
  removeConnection: (id: string) => void;
  group: () => void;
  ungroup: (ids: Set<string>) => void;
  focus: (id: string) => void;
};

function view(host: Bindings): CanvasState {
  const history = host.integration?.undo ?? host.history;
  const readOnly = !!host.integration?.frozen;
  // Defer the immutable copy until an extension actually reads the graph.
  const { nodes, connections } = host;
  return Object.freeze({
    get nodes() {
      return readonlySnapshot(nodes) as CanvasState["nodes"];
    },
    get connections() {
      return readonlySnapshot(connections) as CanvasState["connections"];
    },
    tool: host.tool,
    selection: Object.freeze([...host.selection]),
    viewport: Object.freeze({ ...host.viewport }),
    readOnly,
    canUndo: !readOnly && history.canUndo,
    canRedo: !readOnly && history.canRedo,
  });
}

// The app retains its own graph, admission, connections, history and live session.
// Commands never import an SDK snapshot over the collaborative document.
function bindCanvas(initial: Bindings) {
  let host = initial;
  let state = view(host);
  let attached = false;
  const listeners = new Set<() => void>();
  function writable() {
    if (!attached) throw new Error("Canvas unmounted");
    if (state.readOnly) throw new Error("CANVAS_READ_ONLY");
  }
  function apply(op: CanvasDocumentOp) {
    writable();
    switch (op.type) {
      case "delete_node":
        host.remove(new Set(op.ids));
        return;
      case "ungroup_nodes":
        host.ungroup(new Set(op.ids));
        return;
      case "delete_connections":
        if (op.ids.length === 1 && !op.all) {
          host.removeConnection(op.ids[0]);
          return;
        }
        break;
      case "update_node": {
        const { patch, metadata } = op;
        if (
          !patch ||
          metadata ||
          Object.keys(patch).some(
            (key) => key !== "position" && key !== "title",
          )
        )
          break;
        if (patch.position && patch.title === undefined) {
          return move([{ id: op.id, ...patch.position }]);
        }
        if (patch.position || typeof patch.title !== "string") break;
        const graph = host.currentGraph();
        const item = canvasNodeIndex(graph.nodes).get(op.id);
        if (!item) throw new Error("NODE_NOT_FOUND");
        const nodes = graph.nodes.slice();
        nodes[item.order] = { ...item.node, title: patch.title };
        if (!host.commit({ ...graph, nodes }))
          throw new Error("CANVAS_ADMISSION_REJECTED");
        return;
      }
      case "move_nodes":
        return move(op.items);
    }
    throw new Error("Use the Glowloom domain command for " + op.type);
  }
  function move(
    items: Extract<CanvasDocumentOp, { type: "move_nodes" }>["items"],
  ) {
    // Only project geometry. Preserve every business field and use the
    // current graph even when multiple commands share a React event.
    const { nodes, connections } = host.currentGraph();
    const index = canvasNodeIndex(nodes);
    const requested = new Set(items.map((item) => item.id));
    const ids = new Set(requested);
    for (const id of ids)
      if (index.get(id)?.node.type === "group")
        for (const child of containerDescendantIDs(nodes, id)) ids.add(child);
    if (host.integration?.activityControls?.current?.blocked(ids, "geometry"))
      return;
    const rows = [...ids].map((id) => {
      const node = index.get(id)?.node;
      if (!node) throw new Error("NODE_NOT_FOUND");
      return {
        id,
        type: node.type,
        title: node.title,
        position: node.position,
        width: node.width,
        height: node.height,
      };
    });
    const result = transaction({ nodes: rows, connections: [] }, [
      { type: "move_nodes", items },
    ]);
    const positions = new Map(result.nodes.map((n) => [n.id, n.position]));
    for (const item of items) {
      const root = index.get(item.id)!.node;
      if (root.type !== "group") continue;
      const end = positions.get(item.id)!;
      for (const id of containerDescendantIDs(nodes, item.id)) {
        if (requested.has(id)) continue;
        const p = index.get(id)!.node.position;
        positions.set(id, {
          x: p.x + end.x - root.position.x,
          y: p.y + end.y - root.position.y,
        });
      }
    }
    const next = applyCanvasDragPositions(nodes, positions);
    if (next !== nodes && !host.commit({ nodes: next, connections }))
      throw new Error("CANVAS_ADMISSION_REJECTED");
  }
  const store: CanvasStore = {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    undo() {
      writable();
      host.undo();
    },
    redo() {
      writable();
      host.redo();
    },
    transact(ops: CanvasDocumentOp[], options: TransactionOptions = {}) {
      if (!attached) throw new Error("Canvas unmounted");
      if (ops.length > 1) throw new Error("A host command must be atomic");
      const tool =
        options.tool === undefined ? undefined : toolSchema.parse(options.tool);
      const viewport =
        options.viewport && viewportSchema.parse(options.viewport);
      if (ops.length) apply(ops[0]);
      if (options.selection) {
        const index = canvasNodeIndex(host.currentGraph().nodes);
        host.select(new Set(options.selection.filter((id) => index.has(id))));
      }
      if (viewport) host.navigate(viewport);
      if (tool) host.setTool(tool);
    },
  };
  const editor = createEditor({ store });
  editor.updateViewportSize(host.size.width, host.size.height);
  const commands: CanvasPlugin = {
    id: "glowloom",
    setup() {
      attached = true;
      return () => {
        attached = false;
      };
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
          if (typeof id === "string" && canvasNodeIndex(host.nodes).has(id))
            host.focus(id);
        },
      },
    ],
  };
  return {
    editor,
    commands,
    update(next: Bindings) {
      const before = host;
      host = next;
      editor.updateViewportSize(host.size.width, host.size.height);
      const history = host.integration?.undo ?? host.history;
      const readOnly = !!host.integration?.frozen;
      if (
        before.nodes === next.nodes &&
        before.connections === next.connections &&
        before.selection === next.selection &&
        before.tool === next.tool &&
        before.viewport === next.viewport &&
        state.readOnly === readOnly &&
        state.canUndo === (!readOnly && history.canUndo) &&
        state.canRedo === (!readOnly && history.canRedo)
      )
        return;
      state = view(host);
      listeners.forEach((listener) => listener());
    },
  };
}
export function useCanvasSdk(bindings: Bindings) {
  const [binding] = useState(() => bindCanvas(bindings));
  useLayoutEffect(() => binding.update(bindings));
  const extensions = bindings.integration?.plugins;
  const plugins = useMemo(
    () => [binding.commands, ...(extensions ?? [])],
    [binding, extensions],
  );
  return { editor: binding.editor, plugins };
}
