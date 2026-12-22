"use client";

import { sceneIndex, type SceneBox } from "@glowloom/canvas/scene";
import { createContext, useContext, useRef, type ReactNode } from "react";
import {
  atom,
  AtomMap,
  BaseBoxShapeUtil,
  BindingUtil,
  createBindingId,
  createShapeId,
  createTLStore,
  StateNode,
  transact,
  useEditor,
  useQuickReactor,
  T,
  type Editor,
  type TLBinding,
  type TLPageId,
  type TLShape,
  type TLStore,
} from "tldraw";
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

// Only scene fields belong to the shared store. Signed media URLs, file handles,
// tool state, rich text editors and credentials live outside the shape records.
declare module "tldraw" {
  interface TLGlobalShapePropsMap {
    glowloom: SceneBox;
  }
  interface TLGlobalBindingPropsMap {
    reference: Record<string, never>;
  }
}

export type NodeShape = TLShape<"glowloom">;
type ReferenceBinding = TLBinding<"reference">;
export const nodeShapeId = (id: string) => createShapeId(id);
export const edgeBindingId = (id: string) => createBindingId(id);
export const pageId = "page:page" as TLPageId;

export const NodeViews = createContext<ReadonlyMap<string, ReactNode>>(
  new Map(),
);
export const WorldLayers = createContext<ReactNode>(null);

function NodeView({ id }: { id: string }) {
  const node = useContext(NodeViews).get(id);
  return node ? <ActiveCard id={id}>{node}</ActiveCard> : null;
}

function ActiveCard({ id, children }: { id: string; children: ReactNode }) {
  const editor = useEditor();
  const tool = canvasTool(editor);
  const ref = useRef<HTMLDivElement>(null);
  useQuickReactor(
    "position captured card",
    () => {
      const el = ref.current;
      if (!el) return;
      const shape = editor.getShape(nodeShapeId(id));
      const sample = shape && tool?.getPreview(shape);
      const point = sample?.position;
      el.toggleAttribute("data-peer-preview", Boolean(point && sample?.origin));
      el.style.translate =
        point && shape ? `${point.x - shape.x}px ${point.y - shape.y}px` : "";
    },
    [tool, id, editor],
  );
  return (
    <div className="canvas-shape-content" ref={ref}>
      {children}
    </div>
  );
}
export class GlowloomNode extends BaseBoxShapeUtil<NodeShape> {
  static override type = "glowloom" as const;
  static override props = {
    w: T.positiveNumber,
    h: T.positiveNumber,
    kind: T.string,
  };
  getDefaultProps() {
    return { w: 320, h: 320, kind: "text" };
  }
  override canCull() {
    // The host already filters cards by its spatial index, including active
    // text editors and pointer captures that must survive leaving the screen.
    return false;
  }
  component(shape: NodeShape) {
    return <NodeView id={shape.id.slice("shape:".length)} />;
  }
  getIndicatorPath() {
    // The product draws the outline, ports and keyboard focus in the card.
    return undefined;
  }
}

export class Reference extends BindingUtil<ReferenceBinding> {
  static override type = "reference" as const;
  static override props = {};
  getDefaultProps() {
    return {};
  }

  // Both visible and hit paths subscribe to the two bound records, including
  // preview translations. No canvas-wide DOM scan or incident-edge cache.
  path(binding: ReferenceBinding) {
    const from = this.editor.getShape(binding.fromId);
    const to = this.editor.getShape(binding.toId);
    if (from?.type !== "glowloom" || to?.type !== "glowloom") return;
    const tool = canvasTool(this.editor);
    const source = tool?.getPreview(from);
    const target = tool?.getPreview(to);
    const start = source?.position ?? from;
    const end = target?.position ?? to;
    return canvasConnectionGeometry(
      {
        x: start.x + (source?.width ?? from.props.w),
        y: start.y + (source?.height ?? from.props.h) / 2,
      },
      { x: end.x, y: end.y + (target?.height ?? to.props.h) / 2 },
    ).path;
  }
}

export const sceneSchema = {
  shapeUtils: [GlowloomNode],
  bindingUtils: [Reference],
};

export function makeSceneStore() {
  // Team identities are authorized presence, never editable user documents.
  return createTLStore({
    ...sceneSchema,
    users: { currentUser: atom("canvas user", null) },
  });
}

export type SceneGraph = {
  nodes: readonly CanvasNodeData[];
  connections: readonly CanvasConnection[];
};

function nodeLayer(node: CanvasNodeData) {
  return (
    node.documentData?.zIndex ??
    node.serviceData?.z_index ??
    (node.type === "group" ? 0 : 1)
  );
}

export function sceneRecords(graph: SceneGraph, page: TLPageId = pageId) {
  const shapes = graph.nodes.map((node): NodeShape => ({
    typeName: "shape",
    type: "glowloom",
    id: nodeShapeId(node.id),
    parentId: page,
    x: node.position.x,
    y: node.position.y,
    index: sceneIndex(nodeLayer(node), node.id),
    rotation: 0,
    opacity: 1,
    isLocked: false,
    meta: {},
    props: {
      kind:
        node.serviceData?.node_type ??
        (node.type === "layer_editor" ? "group" : node.type),
      w: node.width,
      h: node.height,
    },
  }));
  const ids = new Set(shapes.map((s) => s.id));
  const bindings = graph.connections
    .map((edge): ReferenceBinding => ({
      id: edgeBindingId(edge.id),
      typeName: "binding",
      type: "reference",
      fromId: nodeShapeId(edge.fromNodeId),
      toId: nodeShapeId(edge.toNodeId),
      props: {},
      meta: {},
    }))
    .filter((binding) => ids.has(binding.fromId) && ids.has(binding.toId));
  return [...shapes, ...bindings];
}

export function replaceScene(
  store: TLStore,
  graph: SceneGraph,
  page: TLPageId,
) {
  const records = sceneRecords(graph, page);
  const keep = new Set<string>(records.map((row) => row.id));
  const removed = store
    .allRecords()
    .filter(
      (row) =>
        (row.typeName === "shape" || row.typeName === "binding") &&
        !keep.has(row.id),
    );
  store.mergeRemoteChanges(() => {
    if (removed.length) store.remove(removed.map((row) => row.id));
    store.put(
      records.filter((row) => {
        const before = store.get(row.id);
        if (
          before?.typeName === "shape" &&
          before.type === "glowloom" &&
          row.typeName === "shape"
        ) {
          return (
            before.x !== row.x ||
            before.y !== row.y ||
            before.index !== row.index ||
            before.props.w !== row.props.w ||
            before.props.h !== row.props.h ||
            before.props.kind !== row.props.kind
          );
        }
        if (before?.typeName === "binding" && row.typeName === "binding")
          return before.fromId !== row.fromId || before.toId !== row.toId;
        return true;
      }),
    );
  });
}

// Fast path for a release. Update only fields that the local gesture actually
// changed. A peer's simultaneous change to a different field stays intact.
export function applyLocalScene(
  store: TLStore,
  before: SceneGraph,
  next: SceneGraph,
): boolean {
  if (before.nodes === next.nodes && before.connections === next.connections)
    return false;
  const changes: NodeShape[] = [];
  if (
    before.connections === next.connections &&
    before.nodes.length === next.nodes.length
  ) {
    for (let i = 0; i < next.nodes.length; i++) {
      const node = next.nodes[i],
        prev = before.nodes[i];
      if (node === prev) continue;
      if (node.id !== prev.id || node.type !== prev.type)
        return applyStructuralScene(store, before, next);
      const move =
        node.position.x !== prev.position.x ||
        node.position.y !== prev.position.y;
      const resize = node.width !== prev.width || node.height !== prev.height;
      const reorder = nodeLayer(node) !== nodeLayer(prev);
      if (!move && !resize && !reorder) continue;
      const shape = store.get(nodeShapeId(node.id));
      if (shape?.type !== "glowloom") continue;
      changes.push({
        ...shape,
        ...(move ? node.position : {}),
        ...(reorder ? { index: sceneIndex(nodeLayer(node), node.id) } : {}),
        props: resize
          ? { ...shape.props, w: node.width, h: node.height }
          : shape.props,
      });
    }
    if (changes.length) store.put(changes);
    return changes.length > 0;
  }
  return applyStructuralScene(store, before, next);
}

function applyStructuralScene(
  store: TLStore,
  before: SceneGraph,
  next: SceneGraph,
) {
  const prior = new Map(sceneRecords(before).map((row) => [row.id, row]));
  const records = sceneRecords(next);
  const upserts = records.filter((row) => {
    const old = prior.get(row.id);
    prior.delete(row.id);
    if (row.typeName === "binding" && old?.typeName === "binding")
      return old.fromId !== row.fromId || old.toId !== row.toId;
    if (row.typeName !== "shape" || old?.typeName !== "shape") return true;
    return (
      row.index !== old.index ||
      row.x !== old.x ||
      row.y !== old.y ||
      row.props.w !== old.props.w ||
      row.props.h !== old.props.h ||
      row.props.kind !== old.props.kind
    );
  });
  transact(() => {
    if (prior.size) store.remove([...prior.keys()]);
    if (upserts.length) store.put(upserts);
  });
  return prior.size > 0 || upserts.length > 0;
}

// A drag is a local intent in page coordinates. Keep it independent of the
// confirmed record, so receiving a patch or rebuilding the SDK's speculative
// diff never moves a held card away from the pointer.
export type Preview = {
  position: Position;
  origin?: Position;
  width?: number;
  height?: number;
};

class Idle extends StateNode {
  static override id = "idle";
}

class Translating extends StateNode {
  static override id = "translating";
  private session?: CanvasNodeDragSession;
  override onEnter(session: CanvasNodeDragSession) {
    this.session = session;
  }
  override onCancel() {
    this.parent.transition("idle");
  }
  override onExit() {
    this.session?.cancel();
    this.session = undefined;
  }
}

export class CanvasTool extends StateNode {
  static override id = "canvas";
  static override initial = "idle";
  static override children = () => [Idle, Translating];
  private held: ReadonlyMap<string, Position> = new Map();
  private remote: ReadonlyMap<string, Preview> = new Map();
  private samples = new AtomMap<string, Preview>("canvas preview");

  origin(id: string) {
    // A release and the next press can share a frame, before the host
    // settles the previous preview into the underlying shape.
    const held = this.held.get(id);
    if (held) return held;
    const shape = this.editor.getShape(nodeShapeId(id));
    return shape ? { x: shape.x, y: shape.y } : undefined;
  }
  beginTranslation(options: Omit<DragOptions, "scene" | "onEnd">) {
    const session = new CanvasNodeDragSession({
      ...options,
      scene: this,
      onEnd: () => {
        if (this.getCurrent()?.getIsActive()) this.transition("idle");
      },
    });
    this.transition("translating", session);
    return session;
  }
  getPreview(shape: TLShape) {
    const sample = this.samples.get(shape.id.slice("shape:".length));
    // Ignore late presence on the same tick that installs a newer record.
    if (
      sample?.origin &&
      (sample.origin.x !== shape.x || sample.origin.y !== shape.y)
    )
      return;
    return sample;
  }
  private draw(id: string) {
    const position = this.held.get(id);
    const sample = position ? { position } : this.remote.get(id);
    if (sample) this.samples.set(id, sample);
    else this.samples.delete(id);
  }
  preview = (positions: ReadonlyMap<string, Position>) => {
    const previous = this.held;
    this.held = positions;
    transact(() => {
      for (const id of previous.keys()) if (!positions.has(id)) this.draw(id);
      for (const id of positions.keys()) this.draw(id);
    });
  };
  resize(node: CanvasNodeData) {
    const { id, position, width, height } = node;
    this.held = new Map([[id, position]]);
    this.samples.set(id, { position, width, height });
  }

  // Animate only remote samples. The same coordinates drive the HTML card,
  // the visible curve and its hit target, including intermediate frames.
  private frame: number | undefined;
  private motions = new Map<string, { from: Position; start: number }>();
  private animate = (now: number) => {
    this.frame = undefined;
    transact(() => {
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
        this.samples.set(id, {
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
    transact(() => {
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
  override onExit() {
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
export function canvasTool(editor: Editor) {
  return editor.getStateDescendant<CanvasTool>("canvas");
}
