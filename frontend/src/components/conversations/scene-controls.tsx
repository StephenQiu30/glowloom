"use client";
import type { PromptDraft } from "../generation/prompt-document";
import { createContext, useContext, useLayoutEffect, useRef } from "react";
import {
  JSONUIProvider,
  Renderer,
  type ComponentRenderProps,
} from "@json-render/react";
import type { Spec } from "@json-render/core";
import { Button } from "@/components/ui/button";
import type { ConversationCanvasSceneSync } from "./conversation-state";
import type {
  CanvasMentionContext,
  CanvasMentionSource,
} from "../generation/reference-source";

type Props = {
  scene: ConversationCanvasSceneSync;
  canvas: CanvasMentionContext;
  submittedNodeID?: string;
  historical?: boolean;
  focus?: (scene: ConversationCanvasSceneSync) => void;
  resume?: (node: CanvasMentionSource) => void;
};
const Directory = createContext<readonly (CanvasMentionSource | undefined)[]>(
  [],
);

// Only local indices enter json-render. Untrusted labels always render as React text.
const registry = {
  Receipt: ({
    element: { props },
    children,
    emit,
  }: ComponentRenderProps<{
    label: string;
    notice: string;
    overview: boolean;
  }>) => (
    <div className="grid min-w-0 gap-1">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{props.label}</span>
        {props.overview && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-xs"
            onClick={() => emit("view")}
          >
            在画布中查看
          </Button>
        )}
      </div>
      {children}
      {props.notice && (
        <span className="text-xs text-muted-foreground">{props.notice}</span>
      )}
    </div>
  ),
  Node: ({
    element: { props },
    children,
  }: ComponentRenderProps<{ index: number; fallback: string }>) => {
    const node = useContext(Directory)[props.index];
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <span className="min-w-12 flex-1 truncate text-sm">
          {node?.title || props.fallback}
        </span>
        {children}
      </div>
    );
  },
  Action: ({
    element: { props },
    emit,
  }: ComponentRenderProps<{ index: number; label: string }>) => {
    const node = useContext(Directory)[props.index];
    if (!node) return null;
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={props.label + " " + node.title}
        onClick={() => emit("press")}
      >
        {props.label}
      </Button>
    );
  },
};

export function SceneControls({
  scene,
  canvas,
  focus,
  resume,
  submittedNodeID,
  historical,
}: Props) {
  const ui = scene.ui;
  if (!ui || canvas.canvasID !== scene.canvasId) return null;
  const { change, surface } = ui;
  const ready =
    canvas.synced &&
    canvas.revision === String(change.revision) &&
    canvas.commitSeq === String(change.commit_seq);
  const lookup = new Map(canvas.nodes.map((node) => [node.id, node]));
  const nodes = surface.items.map((item) => lookup.get(item.node_id));
  const keys = nodes.map((_, i) => "node" + i);
  const label = `已${change.kind === "create" ? "新建" : "更新"} ${keys.length} 个节点`;
  // Filling an admitted image itself advances the document. This receipt
  // now serves as navigation only. It must never unlock stale actions.
  const submitted =
    canvas.synced &&
    submittedNodeID &&
    nodes.some((node) => node?.id === submittedNodeID);
  // A later turn may have added an image to this text. Never ask the
  // creator to reattach it from an old message during an active approval.
  const notice =
    ready || submitted || (historical && canvas.synced)
      ? ""
      : canvas.synced
        ? "画布已变更，请核对后重新引用节点"
        : "正在同步画布…";
  const overview =
    !!focus &&
    change.kind === "create" &&
    surface.items.length > 1 &&
    nodes.every(Boolean) &&
    surface.items.every((item) => item.actions.includes("focus"));
  const spec: Spec = {
    root: "receipt",
    elements: {
      receipt: {
        type: "Receipt",
        props: { label, notice, overview },
        children: keys,
        ...(overview ? { on: { view: { action: "overview" } } } : {}),
      },
    },
  };
  const handlers: Record<string, () => void> = {};
  if (overview && focus)
    handlers.overview = () =>
      focus({ ...scene, focusRequest: crypto.randomUUID(), frameAll: true });
  surface.items.forEach((item, index) => {
    const key = keys[index]!;
    const node = nodes[index];
    const children: string[] = [];
    spec.elements[key] = {
      type: "Node",
      props: { index, fallback: canvas.synced ? "节点不可用" : "正在读取…" },
      children,
    };
    if (!node) return;
    for (const action of item.actions) {
      const name = key + action;
      if (action === "focus" && focus)
        handlers[name] = () =>
          focus({
            ...scene,
            focusNodeId: node.id,
            focusRequest: crypto.randomUUID(),
          });
      else if (action === "continue" && ready && node.textNode && resume)
        handlers[name] = () => resume(node);
      else continue;
      children.push(name);
      spec.elements[name] = {
        type: "Action",
        props: { index, label: action === "focus" ? "定位" : "续写" },
        on: { press: { action: name } },
      };
    }
  });
  return (
    <Directory.Provider value={nodes}>
      <SceneRenderer
        key={Object.keys(handlers).join("/")}
        spec={spec}
        handlers={handlers}
      />
    </Directory.Provider>
  );
}

// json-render registers handlers on mount. A later layout, permission or
// session change must use the latest committed action, not its first closure.
function SceneRenderer({
  spec,
  handlers,
}: {
  spec: Spec;
  handlers: Record<string, () => void>;
}) {
  const current = useRef(handlers);
  useLayoutEffect(() => {
    current.current = handlers;
    return () => {
      current.current = {};
    };
  }, [handlers]);
  const actions: Record<string, () => void> = {};
  for (const name of Object.keys(handlers)) {
    actions[name] = () => current.current[name]?.();
  }
  return (
    <JSONUIProvider registry={registry} handlers={actions}>
      <Renderer spec={spec} registry={registry} />
    </JSONUIProvider>
  );
}

export function continueSceneDraft(
  draft: PromptDraft,
  canvasID: string,
  node: CanvasMentionSource,
): PromptDraft {
  return {
    ...draft,
    document: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "canvasNode",
              attrs: {
                canvasID,
                nodeID: node.id,
                title: node.title,
                version: node.version,
              },
            },
            {
              type: "text",
              text: " 请原地续写这个文字节点，保留原文，不新增节点。",
            },
          ],
        },
      ],
    },
  };
}
