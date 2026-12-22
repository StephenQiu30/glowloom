// Adapted from basketikun/infinite-canvas @ 1eff1c6,
// packages/workbench/src/lib/canvas/canvas-session.ts and packages/plugin-sdk/src/canvas.ts.
// Copyright (c) 2026 basketikun. MIT, see infinite-canvas.txt.
// Glowloom supplies persistence, media and history through the host instead of
// importing the upstream workbench store, upload services or browser storage.
import {z} from 'zod';
import {
  applyOps,
  canvasDocumentOpSchema,
  type CanvasDocumentOp,
} from './apply.js';
import {readonlySnapshot} from './readonly-snapshot.js';
import type {CanvasGraph, CanvasNodeData, CanvasConnection} from './schema.js';
import {
  CANVAS_MIN_SCALE,
  CANVAS_MAX_SCALE,
  type ViewportTransform,
} from '../viewport.js';

// View state is local to the mounted editor, including in a shared document.
export const toolSchema = z.enum(['select', 'pan']);
export type CanvasTool = z.infer<typeof toolSchema>;
export type CanvasState = {
  readonly tool: CanvasTool;
  readonly nodes: readonly CanvasNodeData[];
  readonly connections: readonly CanvasConnection[];
  readonly selection: readonly string[];
  readonly viewport: ViewportTransform;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly readOnly: boolean;
};
export type TransactionOptions = {
  tool?: CanvasTool;
  selection?: readonly string[];
  viewport?: ViewportTransform;
};
export interface CanvasStore {
  getSnapshot(): CanvasState;
  subscribe(listener: () => void): () => void;
  transact(ops: CanvasDocumentOp[], options?: TransactionOptions): void;
  undo(): void;
  redo(): void;
  reset?(graph: CanvasGraph): void;
}
export interface SharedGraph {
  readonly blocked?: boolean;
  read(): CanvasGraph;
  subscribe(listener: () => void): () => void;
  commit(before: CanvasGraph, after: CanvasGraph): void;
  undo(): void;
  redo(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}
export const viewportSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    k: z.number().finite().min(CANVAS_MIN_SCALE).max(CANVAS_MAX_SCALE),
  })
  .strict();
const operations = z.array(canvasDocumentOpSchema);
export function transaction(graph: CanvasGraph, ops: CanvasDocumentOp[]) {
  return applyOps(graph, operations.parse(ops));
}
export function validateGraph(graph: CanvasGraph) {
  return transaction({nodes: [], connections: []}, [
    {type: 'replace_graph', graph},
  ]);
}
export type StoreOptions = {initial?: CanvasGraph; readOnly?: boolean};
export class CanvasSession implements CanvasStore {
  private document: CanvasGraph;
  private snapshot: CanvasState;
  private history: {past: CanvasGraph[]; future: CanvasGraph[]} = {
    past: [],
    future: [],
  };
  private listeners = new Set<() => void>();
  private notifying = false;
  private pending = false;
  private disconnect?: () => void;
  private committing = false;
  private closed = false;
  private readonly readOnly: boolean;
  constructor(
    options: StoreOptions = {},
    private shared?: SharedGraph,
  ) {
    this.readOnly = !!options.readOnly;
    if (shared && options.initial)
      throw new Error('A shared session must hydrate from its document');
    this.document = readonlySnapshot(
      validateGraph(
        shared?.read() ?? options.initial ?? {nodes: [], connections: []},
      ),
    ) as CanvasGraph;
    this.snapshot = {
      ...this.document,
      tool: 'select',
      selection: [],
      viewport: {x: 0, y: 0, k: 1},
      canUndo: false,
      canRedo: false,
      readOnly: !!options.readOnly,
    };
    this.snapshot = this.state(this.document, [], this.snapshot.viewport);
    if (shared)
      this.disconnect = shared.subscribe(() => {
        if (!this.committing) this.refresh();
      });
  }
  private state(
    graph: CanvasGraph,
    selection: readonly string[],
    viewport: ViewportTransform,
    tool = this.snapshot.tool,
  ): CanvasState {
    const readOnly = this.readOnly || !!this.shared?.blocked;
    return Object.freeze({
      ...graph,
      tool,
      selection: Object.freeze(selection),
      viewport: Object.freeze(viewport),
      readOnly,
      canUndo:
        !readOnly && (this.shared?.canUndo ?? this.history.past.length > 0),
      canRedo:
        !readOnly && (this.shared?.canRedo ?? this.history.future.length > 0),
    });
  }
  getSnapshot = () => this.snapshot;
  private active() {
    if (this.closed) throw new Error('Canvas store is closed');
  }
  subscribe = (listener: () => void) => {
    this.active();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish() {
    this.pending = true;
    if (this.notifying) return;
    this.notifying = true;
    try {
      while (this.pending) {
        this.pending = false;
        for (const listener of this.listeners) {
          try {
            listener();
          } catch (error) {
            console.error('画布订阅处理失败', error);
          }
        }
      }
    } finally {
      this.notifying = false;
    }
  }
  private selected(graph: CanvasGraph, selection?: readonly string[]) {
    const previous = this.snapshot.selection;
    if (!selection && (graph.nodes === this.document.nodes || !previous.length))
      return previous;
    const ids = new Set(graph.nodes.map(node => node.id));
    const next = [...new Set(selection ?? previous)].filter(id => ids.has(id));
    return next.length === previous.length &&
      next.every((id, i) => id === previous[i])
      ? previous
      : next;
  }
  private install(
    graph: CanvasGraph,
    selection = this.selected(graph),
    viewport = this.snapshot.viewport,
    tool = this.snapshot.tool,
  ) {
    this.document = readonlySnapshot(graph) as CanvasGraph;
    this.snapshot = this.state(this.document, selection, viewport, tool);
    this.publish();
  }
  private refresh() {
    if (this.shared) this.install(this.shared.read());
  }
  private writable() {
    this.active();
    if (this.snapshot.readOnly) throw new Error('CANVAS_READ_ONLY');
  }
  transact(ops: CanvasDocumentOp[], options: TransactionOptions = {}) {
    this.active();
    if (ops.length) this.writable();
    if (this.shared && ops.some(op => op.type === 'replace_graph'))
      throw new Error('SHARED_DOCUMENT_REPLACEMENT_FORBIDDEN');
    const before = this.snapshot;
    const graph = ops.length ? transaction(this.document, ops) : this.document;
    const changed = graph !== this.document;
    const selection = this.selected(graph, options.selection);
    const tool =
      options.tool === undefined ? before.tool : toolSchema.parse(options.tool);
    const candidate = options.viewport
      ? viewportSchema.parse(options.viewport)
      : before.viewport;
    const viewport =
      candidate.x === before.viewport.x &&
      candidate.y === before.viewport.y &&
      candidate.k === before.viewport.k
        ? before.viewport
        : candidate;
    if (
      !changed &&
      tool === before.tool &&
      selection === before.selection &&
      viewport === before.viewport
    )
      return;
    if (changed) {
      if (this.shared) {
        this.committing = true;
        try {
          this.shared.commit(this.document, graph);
        } finally {
          this.committing = false;
        }
        const committed = this.shared.read();
        this.install(
          committed,
          this.selected(committed, selection),
          viewport,
          tool,
        );
        return;
      }
      this.history = {
        past: [...this.history.past.slice(-49), this.document],
        future: [],
      };
    }
    this.install(graph, selection, viewport, tool);
  }
  reset(graph: CanvasGraph) {
    this.writable();
    if (this.shared) throw new Error('SHARED_DOCUMENT_REPLACEMENT_FORBIDDEN');
    const next = validateGraph(graph);
    this.history = {past: [], future: []};
    this.install(next, []);
  }
  private restore(direction: 'past' | 'future') {
    this.writable();
    if (this.shared) {
      this.committing = true;
      try {
        if (direction === 'past') this.shared.undo();
        else this.shared.redo();
      } finally {
        this.committing = false;
      }
      this.refresh();
      return;
    }
    const target = this.history[direction].at(-1);
    if (!target) return;
    this.history =
      direction === 'past'
        ? {
            past: this.history.past.slice(0, -1),
            future: [...this.history.future, this.document],
          }
        : {
            past: [...this.history.past.slice(-49), this.document],
            future: this.history.future.slice(0, -1),
          };
    this.install(target);
  }
  undo() {
    this.restore('past');
  }
  redo() {
    this.restore('future');
  }
  dispose = () => {
    if (this.closed) return;
    this.closed = true;
    this.disconnect?.();
    this.listeners.clear();
  };
}
