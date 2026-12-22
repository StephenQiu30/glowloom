"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import type { CanvasNodeData, ViewportTransform } from "../types/canvas";
import {
  CanvasSceneController,
  SceneContext,
  nodeLayer,
  type PresenceSource,
  type SceneGraph,
} from "./canvas-scene";
import "./canvas-surface.css";

export type CanvasScene = SceneGraph & {
  editor: RefObject<CanvasSceneController | null>;
  views: ReadonlyMap<string, ReactNode>;
  resized?: CanvasNodeData;
  readOnly: boolean;
  presenceSource?: PresenceSource;
};

function Card({
  id,
  controller,
  children,
}: {
  id: string;
  controller: CanvasSceneController;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      controller.watch([id], () => {
        const el = ref.current;
        const body = content.current;
        if (!el || !body) return;
        const shape = controller.getNode(id);
        el.hidden = !shape;
        if (!shape) return;
        el.style.zIndex = String(nodeLayer(shape));
        const sample = controller.getPreview(shape);
        const point = sample?.position;
        el.style.transform = `matrix(1, 0, 0, 1, ${shape.position.x}, ${shape.position.y})`;
        el.style.width = `${sample?.width ?? shape.width}px`;
        el.style.height = `${sample?.height ?? shape.height}px`;
        body.toggleAttribute("data-peer-preview", Boolean(sample?.origin));
        body.style.translate = point
          ? `${point.x - shape.position.x}px ${point.y - shape.position.y}px`
          : "";
      }),
    [id, controller],
  );
  return (
    <div ref={ref} data-shape-id={id} className="canvas-card-frame">
      <div className="canvas-shape-content" ref={content}>
        {children}
      </div>
    </div>
  );
}

export function CanvasSurface({
  scene: provided,
  viewport,
  children,
}: {
  scene?: CanvasScene;
  viewport: ViewportTransform;
  children: ReactNode;
}) {
  const [empty] = useState<CanvasScene>(() => ({
    nodes: [],
    connections: [],
    views: new Map(),
    readOnly: true,
    editor: { current: null },
  }));
  const scene = provided ?? empty;
  const [controller] = useState(() => new CanvasSceneController());
  const { editor: editorRef, presenceSource, nodes, resized, readOnly } = scene;
  useLayoutEffect(() => controller.project(nodes), [controller, nodes]);
  useLayoutEffect(() => {
    if (!readOnly) editorRef.current = controller;
    return () => {
      if (editorRef.current === controller) editorRef.current = null;
      controller.dispose();
    };
  }, [controller, editorRef, readOnly]);
  useLayoutEffect(() => {
    if (!presenceSource) return;
    const refresh = () => controller.showPreviews(presenceSource.getPresence());
    const remove = presenceSource.subscribePresence(refresh);
    refresh();
    return () => {
      remove();
      controller.showPeers(new Map());
    };
  }, [presenceSource, controller, readOnly]);
  useLayoutEffect(() => {
    if (!resized) return;
    controller.resize(resized);
    return controller.release;
  }, [controller, resized, readOnly]);

  // Infinite Canvas v1.1.0, MIT. Keep the camera independent of the sync store.
  return (
    <SceneContext.Provider value={controller}>
      <div
        data-canvas-world=""
        className="absolute top-0 left-0 origin-top-left"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`,
        }}
      >
        <div data-canvas-overlays="" style={{ display: "contents" }}>
          {children}
        </div>
        {Array.from(scene.views, ([id, view]) => (
          <Card key={id} id={id} controller={controller}>
            {view}
          </Card>
        ))}
      </div>
    </SceneContext.Provider>
  );
}
