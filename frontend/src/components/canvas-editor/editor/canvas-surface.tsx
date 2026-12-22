"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type ReactNode,
  type RefObject,
} from "react";
import { useQuickReactor } from "tldraw";
import type { CanvasNodeData, ViewportTransform } from "../types/canvas";
import {
  CanvasSceneController,
  SceneContext,
  makeSceneStore,
  nodeShapeId,
  pageId,
  replaceScene,
  type SceneGraph,
} from "../tldraw/scene";
import "./canvas-surface.css";

export type CanvasScene = SceneGraph & {
  editor: RefObject<CanvasSceneController | null>;
  views: ReadonlyMap<string, ReactNode>;
  resized?: CanvasNodeData;
  readOnly: boolean;
  sync?: import("../tldraw/sync").CanvasSceneSync;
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
  useQuickReactor(
    "canvas card",
    () => {
      const el = ref.current;
      const body = content.current;
      if (!el || !body) return;
      const shape = controller.getShape(nodeShapeId(id));
      el.hidden = !shape;
      if (!shape) return;
      const sample = controller.getPreview(shape);
      const point = sample?.position;
      el.style.transform = `matrix(1, 0, 0, 1, ${shape.x}, ${shape.y})`;
      el.style.width = `${sample?.width ?? shape.props.w}px`;
      el.style.height = `${sample?.height ?? shape.props.h}px`;
      body.toggleAttribute("data-peer-preview", Boolean(sample?.origin));
      body.style.translate = point
        ? `${point.x - shape.x}px ${point.y - shape.y}px`
        : "";
    },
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
  const store = useMemo(
    () => scene.sync?.store ?? makeSceneStore(),
    [scene.sync],
  );

  const controller = useMemo(() => new CanvasSceneController(store), [store]);
  const {
    editor: editorRef,
    sync,
    nodes,
    connections,
    resized,
    readOnly,
  } = scene;
  useLayoutEffect(() => {
    if (!sync?.hydrated) {
      replaceScene(store, { nodes, connections }, pageId);
    }
  }, [store, sync, nodes, connections]);
  useLayoutEffect(() => {
    if (!readOnly) editorRef.current = controller;
    return () => {
      if (editorRef.current === controller) editorRef.current = null;
      controller.dispose();
    };
  }, [controller, editorRef, readOnly]);
  useLayoutEffect(() => {
    if (!sync) return;
    const remove = sync.trackPreviews(controller.showPeers);
    return () => {
      remove();
      controller.showPeers(new Map());
    };
  }, [sync, controller, readOnly]);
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
