"use client";

import {
  useLayoutEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import type { CanvasNodeData } from "../types/canvas";
import {
  CanvasSceneController,
  SceneContext,
  nodeLayer,
  type PresenceSource,
  type SceneGraph,
} from "./canvas-scene";
import { ShapeFrame, useProjection } from "@glowloom/canvas/react";
import "./canvas-surface.css";

export type CanvasScene = SceneGraph & {
  editor: RefObject<CanvasSceneController | null>;
  views: ReadonlyMap<string, ReactNode>;
  resized?: CanvasNodeData;
  readOnly: boolean;
  presenceSource?: PresenceSource;
};

export function CanvasSurface({
  scene: provided,
  children,
}: {
  scene?: CanvasScene;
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
  useProjection(controller, nodes, presenceSource);
  useLayoutEffect(() => {
    if (!readOnly) editorRef.current = controller;
    return () => {
      if (editorRef.current === controller) editorRef.current = null;
      controller.cancelDrag();
    };
  }, [controller, editorRef, readOnly]);
  useLayoutEffect(() => {
    if (!resized) return;
    controller.resize(resized);
    return controller.release;
  }, [controller, resized, readOnly]);

  // Infinite Canvas v1.1.0, MIT. Keep the camera independent of the sync store.
  return (
    <SceneContext.Provider value={controller}>
      <div data-canvas-overlays="" style={{ display: "contents" }}>
        {children}
      </div>
      {Array.from(scene.views, ([id, view]) => (
        <ShapeFrame layer={nodeLayer} key={id} id={id} controller={controller}>
          {view}
        </ShapeFrame>
      ))}
    </SceneContext.Provider>
  );
}
