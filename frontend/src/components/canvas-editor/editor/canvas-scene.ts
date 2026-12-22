"use client";
import { createContext, useContext } from "react";
import type { CanvasYjsLiveSession } from "../../canvas/yjs-live-session";
import { canvasConnectionGeometry } from "../lib/canvas-connection-geometry";
import {
  CanvasNodeDragSession,
  type DragOptions,
} from "../lib/canvas-node-drag";
import type {
  CanvasConnection,
  CanvasNodeData,
  Position,
} from "../types/canvas";

export type PresenceSource = Pick<
  CanvasYjsLiveSession,
  "getPresence" | "subscribePresence"
>;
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

export type Preview = {
  position: Position;
  origin?: Position;
  width?: number;
  height?: number;
};

export const SceneContext = createContext<CanvasSceneController | null>(null);
export const useSceneController = () => useContext(SceneContext);

export class CanvasSceneController {
  private session?: CanvasNodeDragSession;
  private nodes = new Map<string, CanvasNodeData>();
  private listeners = new Map<string, Set<() => void>>();
  private dirty = new Set<string>();
  // The Yjs projection owns committed coordinates. Only gestures live here.
  project(nodes: readonly CanvasNodeData[]) {
    const previous = this.nodes;
    this.nodes = new Map(nodes.map((node) => [node.id, node]));
    for (const id of this.listeners.keys())
      if (previous.get(id) !== this.nodes.get(id)) this.dirty.add(id);
    this.flush();
  }
  getNode(id: string) {
    return this.nodes.get(id);
  }
  watch(ids: string[], paint: () => void) {
    for (const id of ids) {
      let set = this.listeners.get(id);
      if (!set) this.listeners.set(id, (set = new Set()));
      set.add(paint);
    }
    paint();
    return () => {
      for (const id of ids) {
        const set = this.listeners.get(id);
        set?.delete(paint);
        if (!set?.size) this.listeners.delete(id);
      }
    };
  }
  private flush() {
    const paints = new Set<() => void>();
    for (const id of this.dirty)
      this.listeners.get(id)?.forEach((p) => paints.add(p));
    this.dirty.clear();
    for (const paint of paints) paint();
  }
  private batch(fn: () => void) {
    fn();
    this.flush();
  }
  private setSample(id: string, sample?: Preview) {
    if (sample) this.samples.set(id, sample);
    else this.samples.delete(id);
    this.dirty.add(id);
  }
  path(from: CanvasNodeData, to: CanvasNodeData) {
    const source = this.getPreview(from),
      target = this.getPreview(to);
    const start = source?.position ?? from.position,
      end = target?.position ?? to.position;
    return canvasConnectionGeometry(
      {
        x: start.x + (source?.width ?? from.width),
        y: start.y + (source?.height ?? from.height) / 2,
      },
      { x: end.x, y: end.y + (target?.height ?? to.height) / 2 },
    ).path;
  }
  showPreviews(peers: ReturnType<PresenceSource["getPresence"]>) {
    const next = new Map<string, Preview>();
    for (const { writable, activity } of peers) {
      if (
        !writable ||
        activity?.kind !== "move" ||
        !activity.positions ||
        !activity.origins
      )
        continue;
      for (const [i, id] of activity.nodeIds.entries()) {
        const position = activity.positions[i],
          origin = activity.origins[i];
        if (position && origin && !next.has(id))
          next.set(id, { position, origin });
      }
    }
    if (next.size || this.remote.size) this.showPeers(next);
  }
  private held: ReadonlyMap<string, Position> = new Map();
  private remote: ReadonlyMap<string, Preview> = new Map();
  private samples = new Map<string, Preview>();

  origin(id: string) {
    // A release and the next press can share a frame, before the host
    // settles the previous preview into the underlying shape.
    const held = this.held.get(id);
    if (held) return held;
    return this.nodes.get(id)?.position;
  }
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
  getPreview(shape: CanvasNodeData) {
    const sample = this.samples.get(shape.id);
    // Ignore late presence on the same tick that installs a newer record.
    if (
      sample?.origin &&
      (sample.origin.x !== shape.position.x ||
        sample.origin.y !== shape.position.y)
    )
      return;
    return sample;
  }
  private draw(id: string) {
    const position = this.held.get(id);
    const sample = position ? { position } : this.remote.get(id);
    this.setSample(id, sample);
  }
  preview = (positions: ReadonlyMap<string, Position>) => {
    const previous = this.held;
    this.held = positions;
    this.batch(() => {
      for (const id of previous.keys()) if (!positions.has(id)) this.draw(id);
      for (const id of positions.keys()) this.draw(id);
    });
  };
  resize(node: CanvasNodeData) {
    const { id, position, width, height } = node;
    this.held = new Map([[id, position]]);
    this.setSample(id, { position, width, height });
    this.flush();
  }

  // Animate only remote samples. The same coordinates drive the HTML card,
  // the visible curve and its hit target, including intermediate frames.
  private frame: number | undefined;
  private motions = new Map<string, { from: Position; start: number }>();
  private animate = (now: number) => {
    this.frame = undefined;
    this.batch(() => {
      for (const [id, { from, start }] of this.motions) {
        const next = this.remote.get(id);
        if (!next || this.held.has(id)) {
          this.motions.delete(id);
          continue;
        }
        const t = Math.min(1, Math.max(0, (now - start) / 48));
        if (t === 1) {
          this.motions.delete(id);
          this.draw(id);
          continue;
        }
        this.setSample(id, {
          ...next,
          position: {
            x: from.x + (next.position.x - from.x) * t,
            y: from.y + (next.position.y - from.y) * t,
          },
        });
      }
    });
    if (this.motions.size) this.frame = requestAnimationFrame(this.animate);
  };
  showPeers = (points: ReadonlyMap<string, Preview>) => {
    const previous = this.remote;
    this.remote = points;
    const tween =
      points.size &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    this.batch(() => {
      for (const id of previous.keys()) {
        if (points.has(id)) continue;
        this.motions.delete(id);
        if (!this.held.has(id)) this.draw(id);
      }
      for (const [id, next] of points) {
        if (this.held.has(id)) continue;
        const prev = previous.get(id);
        if (
          prev &&
          prev.position.x === next.position.x &&
          prev.position.y === next.position.y &&
          prev.origin?.x === next.origin?.x &&
          prev.origin?.y === next.origin?.y
        )
          continue;
        const from = this.samples.get(id)?.position ?? next.origin;
        if (tween && from) this.motions.set(id, { from, start });
        else {
          this.motions.delete(id);
          this.draw(id);
        }
      }
    });
    if (this.motions.size && this.frame === undefined)
      this.frame = requestAnimationFrame(this.animate);
  };
  dispose() {
    this.session?.cancel();
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.motions.clear();
    this.showPeers(new Map());
    this.release();
  }
  release = () => {
    this.preview(new Map());
  };
}
