import {
  CanvasSession,
  type CanvasState,
  validateGraph,
  type CanvasTool,
  type CanvasStore,
  type TransactionOptions,
} from './infinite-canvas/session.js';
export {
  captureCanvasSelection,
  cloneCanvasFragment,
} from './infinite-canvas/clipboard.js';
export {
  buildCanvasSpatialIndex,
  canvasBoundsBetween,
  canvasNodeBounds,
  intersects as canvasBoundsIntersect,
  type CanvasSpatialBounds,
} from './spatial-index.js';
import {
  captureCanvasSelection,
  pasteFragment,
} from './infinite-canvas/clipboard.js';
import type {CanvasGraph} from './infinite-canvas/schema.js';
import {canvasNodeIndex} from './infinite-canvas/graph-index.js';
import {nodeBounds, collectGroupMemberNodes} from './infinite-canvas/groups.js';
import type {CanvasDocumentOp} from './infinite-canvas/apply.js';
import type {
  CanvasConnection,
  CanvasNodeData,
  CanvasNodeMetadata,
} from './infinite-canvas/schema.js';
import {readonlySnapshot} from './infinite-canvas/readonly-snapshot.js';
import {createPlugins} from './plugins.js';
import {
  CANVAS_ZOOM_STEP,
  canvasPoint,
  fitCanvasBounds,
  zoomAt,
  type Position,
  type ViewportTransform,
} from './viewport.js';

export * from './viewport.js';
export * from './plugins.js';
export {
  canvasNeighbors,
  canvasIncidentConnections,
  canvasNodeIndex,
} from './infinite-canvas/graph-index.js';
export {canvasViewBounds, visibleCanvas} from './infinite-canvas/visible.js';
export {
  canvasSubtreeIDs,
  getGroupWrapRect,
  nodeBounds,
} from './infinite-canvas/groups.js';
export {createNodeRegistry} from './infinite-canvas/node-registry.js';
export {createCanvasEvents} from './infinite-canvas/events.js';
export {readonlySnapshot};
export {
  CanvasSession,
  transaction,
  viewportSchema,
  toolSchema,
  type CanvasState,
  type CanvasTool,
  type CanvasStore,
  type TransactionOptions,
} from './infinite-canvas/session.js';
export type {CanvasDocumentOp} from './infinite-canvas/apply.js';
export type {
  CanvasConnection,
  CanvasGraph,
  CanvasNodeData,
  CanvasNodeMetadata,
} from './infinite-canvas/schema.js';

export type Shape = {
  id: string;
  type: string;
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  props: CanvasNodeMetadata;
};
export type ShapeInput = Pick<Shape, 'type'> & Partial<Omit<Shape, 'type'>>;
export type Snapshot = {
  version: 1;
  shapes: readonly Shape[];
  connections?: readonly CanvasConnection[];
};
const shapes = new WeakMap<CanvasNodeData, Shape>();
export function toShape(node: CanvasNodeData): Shape {
  let shape = shapes.get(node);
  if (!shape) {
    shape = Object.freeze({
      id: node.id,
      type: node.type,
      title: node.title,
      ...node.position,
      width: node.width,
      height: node.height,
      props: node.metadata
        ? readonlySnapshot(node.metadata)
        : Object.freeze({}),
    });
    shapes.set(node, shape);
  }
  return shape;
}
function toNode(shape: Shape): CanvasNodeData {
  return {
    id: shape.id,
    type: shape.type,
    title: shape.title ?? shape.type,
    position: {x: shape.x, y: shape.y},
    width: shape.width,
    height: shape.height,
    metadata: shape.props,
  };
}

/** tldraw-style commands are a projection onto Infinite Canvas transactions. */
export class Editor {
  readonly plugins = createPlugins(this);
  private cached?: Snapshot;
  private nodeList?: readonly CanvasNodeData[];
  private size = {width: 0, height: 0};
  constructor(readonly store: CanvasStore = new CanvasSession()) {}
  getState = () => this.store.getSnapshot();
  subscribe = (listener: () => void) => this.store.subscribe(listener);
  // Session notifications include local view state. Consumers can filter by
  // reference without serializing the complete document or polling the DOM.
  listen(listener: (current: CanvasState, previous: CanvasState) => void) {
    let previous = this.getState();
    return this.subscribe(() => {
      const next = this.getState(),
        before = previous;
      previous = next;
      if (before !== next) listener(next, before);
    });
  }
  getSnapshot = (): Snapshot => {
    const {nodes, connections} = this.getState();
    if (
      !this.cached ||
      this.nodeList !== nodes ||
      this.cached.connections !== connections
    ) {
      this.nodeList = nodes;
      this.cached = Object.freeze({
        version: 1,
        shapes: Object.freeze(nodes.map(toShape)),
        connections,
      });
    }
    return this.cached;
  };
  loadSnapshot(snapshot: Snapshot) {
    if (snapshot.version !== 1 || !Array.isArray(snapshot.shapes))
      throw new Error('Invalid snapshot');
    if (!this.store.reset) throw new Error('Host owns document replacement');
    this.store.reset({
      nodes: snapshot.shapes.map(toNode),
      connections: [...(snapshot.connections ?? [])],
    });
    return this;
  }
  getShape(id: string) {
    const node = canvasNodeIndex(this.getState().nodes).get(id)?.node;
    return node && toShape(node);
  }
  getSelectedIds() {
    return this.getState().selection;
  }
  getSelectedShapes() {
    return this.getSelectedIds().flatMap(id => this.getShape(id) ?? []);
  }
  selectAll() {
    return this.select(...this.getState().nodes.map(n => n.id));
  }
  transact(ops: CanvasDocumentOp[], options?: TransactionOptions) {
    this.store.transact(ops, options);
    return this;
  }
  select(...selection: string[]) {
    return this.transact([], {selection});
  }
  private newNode(shape: ShapeInput) {
    const util = this.plugins.nodes.getNodeDefinition(shape.type);
    return toNode({
      id: crypto.randomUUID(),
      x: 0,
      y: 0,
      width: util?.defaultSize?.width ?? 240,
      height: util?.defaultSize?.height ?? 160,
      ...shape,
      props: {...util?.getDefaultProps?.(), ...shape.props},
    });
  }
  createShape(shape: ShapeInput) {
    return this.createShapes([shape]);
  }
  createShapes(shapes: readonly ShapeInput[]) {
    return this.transact(
      shapes.map(shape => ({type: 'add_node', node: this.newNode(shape)})),
    );
  }
  updateShape(id: string, patch: Partial<Omit<Shape, 'id' | 'type'>>) {
    const current = this.getShape(id);
    if (!current) throw new Error('NODE_NOT_FOUND');
    const {x, y, props, width, height, title} = patch;
    return this.transact([
      {
        type: 'update_node',
        id,
        patch: {
          ...(x !== undefined || y !== undefined
            ? {position: {x: x ?? current.x, y: y ?? current.y}}
            : {}),
          ...(width !== undefined && {width}),
          ...(height !== undefined && {height}),
          ...(title !== undefined && {title}),
        },
        metadata: props,
      },
    ]);
  }
  moveShapes(ids: readonly string[], dx: number, dy: number) {
    if (!ids.length || (!dx && !dy)) return this;
    return this.transact([
      {type: 'move_nodes', items: ids.map(id => ({id, dx, dy}))},
    ]);
  }
  groupShapes(
    ids: readonly string[] = this.getSelectedIds(),
    id: string = crypto.randomUUID(),
  ) {
    return this.transact(
      [{type: 'group_nodes', ids: [...ids], id, title: 'Group'}],
      {selection: [id]},
    );
  }
  ungroupShapes(ids: readonly string[] = this.getSelectedIds()) {
    const members = collectGroupMemberNodes(
      new Set(ids),
      this.getState().nodes,
    );
    return this.transact([{type: 'ungroup_nodes', ids: [...ids]}], {
      selection: members.map(member => member.id),
    });
  }
  connectShapes(
    fromNodeId: string,
    toNodeId: string,
    id: string = crypto.randomUUID(),
  ) {
    return this.transact([
      {type: 'connect_nodes', connection: {id, fromNodeId, toNodeId}},
    ]);
  }
  copyShapes(ids: readonly string[] = this.getSelectedIds()) {
    const {nodes, connections} = this.getState();
    return captureCanvasSelection(nodes, connections, new Set(ids));
  }
  pasteShapes(fragment: CanvasGraph, position?: Position) {
    if (!fragment.nodes.length) return this;
    const {ops, selection} = pasteFragment(validateGraph(fragment), position);
    return this.transact(ops, {selection});
  }
  duplicateShapes(ids: readonly string[] = this.getSelectedIds()) {
    return this.pasteShapes(this.copyShapes(ids));
  }
  deleteShapes(ids: readonly string[] = this.getSelectedIds()) {
    return ids.length
      ? this.transact([{type: 'delete_node', ids: [...ids]}])
      : this;
  }
  undo = () => {
    this.store.undo();
    return this;
  };
  redo = () => {
    this.store.redo();
    return this;
  };
  getCurrentToolId() {
    return this.getState().tool;
  }
  setCurrentTool(tool: CanvasTool) {
    return this.transact([], {tool});
  }
  getCamera() {
    return this.getState().viewport;
  }
  setCamera(viewport: ViewportTransform) {
    return this.transact([], {viewport});
  }
  screenToPage(point: Position) {
    return canvasPoint(point, this.getCamera());
  }
  pageToScreen(point: Position) {
    const {x, y, k} = this.getCamera();
    return {x: point.x * k + x, y: point.y * k + y};
  }
  updateViewportSize(width: number, height: number) {
    this.size = {width, height};
  }
  getViewportCenter() {
    return this.screenToPage({x: this.size.width / 2, y: this.size.height / 2});
  }
  setZoom(scale: number) {
    return this.setCamera(
      zoomAt(
        this.getCamera(),
        {x: this.size.width / 2, y: this.size.height / 2},
        scale,
      ),
    );
  }
  zoomIn() {
    return this.setZoom(this.getCamera().k * CANVAS_ZOOM_STEP);
  }
  zoomOut() {
    return this.setZoom(this.getCamera().k / CANVAS_ZOOM_STEP);
  }
  zoomToFit(padding = 32) {
    return this.fit(this.getState().nodes, padding);
  }
  zoomToSelection(padding = 32) {
    const ids = new Set(this.getSelectedIds());
    return this.fit(
      this.getState().nodes.filter(n => ids.has(n.id)),
      padding,
    );
  }
  private fit(nodes: readonly CanvasNodeData[], padding: number) {
    if (!nodes.length || !this.size.width || !this.size.height) return this;
    return this.setCamera(
      fitCanvasBounds(nodeBounds(nodes), {
        leftInset: padding,
        topInset: padding,
        width: this.size.width - padding * 2,
        height: this.size.height - padding * 2,
      }),
    );
  }
}
export function createEditor(
  options:
    | {store: CanvasStore; readOnly?: never}
    | {store?: never; readOnly?: boolean} = {},
) {
  if (options.store && options.readOnly !== undefined)
    throw new Error('Set readOnly on the supplied store');
  return new Editor(
    options.store ?? new CanvasSession({readOnly: !!options.readOnly}),
  );
}
export * from './connection-geometry.js';
export * from './projection.js';
export type {
  CanvasPeer,
  CanvasActivity,
  CanvasPresence,
  PresenceSource,
} from './presence.js';
export {presenceColors, activityPriority} from './presence.js';
export * from './infinite-canvas/resize.js';

export {
  CanvasNodeDragSession,
  applyCanvasDragPositions,
  type DragOptions,
} from './drag.js';
export {canvasAlignment} from './infinite-canvas/alignment-guides.js';
export {createVisibleConnectionSelector} from './connection-visibility.js';
