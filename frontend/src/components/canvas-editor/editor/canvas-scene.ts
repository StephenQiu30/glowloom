"use client";
import { createContext, useContext } from "react";
import {
  CanvasProjection,
  CanvasNodeDragSession,
  type DragOptions,
} from "@glowloom/canvas";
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
  private session?: CanvasNodeDragSession<CanvasNodeData>;
  beginTranslation(options: Omit<DragOptions<CanvasNodeData>, "scene">) {
    this.session?.cancel();
    const session = new CanvasNodeDragSession({
      ...options,
      scene: this,
      onEnd: () => {
        this.session = undefined;
        options.onEnd?.();
      },
    });
    this.session = session;
    return session;
  }

  cancelDrag() {
    this.session?.cancel();
    this.session = undefined;
  }
  override dispose() {
    this.cancelDrag();
    super.dispose();
  }
}
