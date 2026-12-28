"use client";
import { useLayoutEffect, useState, useMemo, type RefObject } from "react";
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
import type { CanvasClipboard } from "../lib/canvas-clipboard";
type Bindings = {
  captureSelection: (nodeId?: string) => CanvasClipboard;
  insertFragment: (
    fragment: CanvasClipboard,
    target: Position | "duplicate" | undefined,
  ) => void;
  model: ReturnType<typeof CanvasSession.bindDocument>;
  viewport: ViewportTransform;
  viewportPointerOwner: RefObject<boolean>;
  size: { width: number; height: number };
  integration?: CanvasDocumentIntegration;
  navigate: (next: ViewportTransform) => void;
  admit: (graph: CanvasGraphResult) => boolean;
  create: (type: string, position?: Position) => string | undefined;
  connect: (from: string, to: string) => void;
  canGroup: () => boolean;
  group: () => void;
  canUngroup: (id?: string) => boolean;
  ungroup: (id?: string) => void;
  focus: (id: string) => void;
};
function position(at: unknown): Position | undefined {
  if (at === undefined) return;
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
  return { x: at.x, y: at.y };
}
function workspacePlugin(initial: Bindings) {
  let clipboard: CanvasClipboard | undefined;
  let host = initial;
  const { store, configure, read } = initial.model;
  const editor = createEditor({ store });
  function writable() {
    if (editor.getState().readOnly) throw new Error("CANVAS_READ_ONLY");
  }
  function update(next: Bindings, navigating = false) {
    host = next;
    editor.updateViewportSize(host.size.width, host.size.height);
    configure({
      // Collaboration can render the document between camera frames. The
      // editor's culling window may lag behind the active pointer.
      viewport: navigating ? store.getSnapshot().viewport : host.viewport,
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
      const detach = initial.model.attach();
      return () => {
        clipboard = undefined;
        detach();
      };
    },
    commands: [
      {
        id: "canvas.copy",
        enabled: (e) => e.getSelectedIds().length > 0,
        run: () => {
          clipboard = host.captureSelection();
        },
      },
      {
        id: "canvas.paste",
        enabled: (e) => !e.getState().readOnly && !!clipboard?.nodes.length,
        run: (_, at) => {
          if (clipboard) host.insertFragment(clipboard, position(at));
        },
      },
      {
        id: "canvas.duplicate",
        enabled: (e, id) =>
          !e.getState().readOnly &&
          (id === undefined
            ? e.getSelectedIds().length > 0
            : typeof id === "string" && canvasNodeIndex(read().nodes).has(id)),
        run: (_, id) =>
          host.insertFragment(
            host.captureSelection(typeof id === "string" ? id : undefined),
            "duplicate",
          ),
      },
      {
        id: "glowloom.create",
        run: (_, type, at) => {
          writable();
          if (typeof type !== "string" || !isRegisteredNodeType(type))
            throw new Error("Unsupported canvas node");
          return host.create(type, position(at));
        },
      },
      {
        id: "canvas.group",
        enabled: (editor) => !editor.getState().readOnly && host.canGroup(),
        run: () => host.group(),
      },
      {
        id: "canvas.ungroup",
        enabled: (editor, id) =>
          !editor.getState().readOnly &&
          (id === undefined || typeof id === "string") &&
          host.canUngroup(id),
        run: (_, id) => host.ungroup(typeof id === "string" ? id : undefined),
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
  useLayoutEffect(() =>
    binding.update(bindings, bindings.viewportPointerOwner.current),
  );
  const extensions = bindings.integration?.plugins;
  const plugins = useMemo(
    () => [binding.commands, ...(extensions ?? [])],
    [binding, extensions],
  );
  return { editor: binding.editor, plugins };
}
