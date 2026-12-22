"use client";
import { createContext, useContext } from "react";
import { CanvasProjection } from "@glowloom/canvas/editor";
export type { PresenceSource, Preview } from "@glowloom/canvas/editor";
import {
  CanvasNodeDragSession,
  type DragOptions,
} from "../lib/canvas-node-drag";
import type { CanvasConnection, CanvasNodeData } from "../types/canvas";

export type SceneGraph = {
  nodes: readonly CanvasNodeData[];
  connections: readonly CanvasConnection[];
};

export function nodeLayer(node: CanvasNodeData) {
  return (
    node.documentData?.zIndex ??
    node.serviceData?.z_index ??
    (node.type === "group" ? 0 : 1)
  );
}

export const SceneContext = createContext<CanvasSceneController | null>(null);
export const useSceneController = () => useContext(SceneContext);

export class CanvasSceneController extends CanvasProjection<CanvasNodeData> {
  private session?: CanvasNodeDragSession;
  beginTranslation(options: Omit<DragOptions, "scene" | "onEnd">) {
    this.session?.cancel();
    const session = new CanvasNodeDragSession({
      ...options,
      scene: this,
      onEnd: () => {
        this.session = undefined;
      },
    });
    this.session = session;
    return session;
  }

  cancelDrag() {
    this.session?.cancel();
  }
  override dispose() {
    this.cancelDrag();
    super.dispose();
  }
}
