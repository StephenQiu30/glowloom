import * as Y from 'yjs';
import type {CanvasGraphShape, CanvasSnapshot} from '../../types/model.js';
import {fail, root, validateRestoration} from './model-primitives.js';

export const reviewedCanvasOrigin = Symbol('reviewed local canvas');

/** Graph commands have a separate history from Tiptap's ySyncPluginKey transactions. */
export function canvasUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager(root(doc), {
    trackedOrigins: new Set(['local-canvas', reviewedCanvasOrigin]),
    captureTimeout: 500,
  });
}

type HistoryFrame<G extends CanvasGraphShape> = {
  before: CanvasSnapshot<G>;
  after: CanvasSnapshot<G>;
};

const frameKey = Symbol('canvas-frame');

export function canvasHistoryFrame<G extends CanvasGraphShape>(
  manager: Y.UndoManager,
  direction: 'undo' | 'redo',
): HistoryFrame<G> | undefined {
  const stack = direction === 'undo' ? manager.undoStack : manager.redoStack;
  return stack.at(-1)?.meta.get(frameKey);
}

// Only structural edits require the original graph for dependency checks.
export function recordCanvasHistory<G extends CanvasGraphShape>(
  manager: Y.UndoManager,
  before: CanvasSnapshot<G>,
  after: CanvasSnapshot<G>,
  apply: () => void,
) {
  const structural = (['nodes', 'connections'] as const).some(key => {
    const next = after.graph[key];
    const prior = before.graph[key];
    return (
      prior.length !== next.length ||
      prior.some((item, index) => item.id !== next[index]?.id)
    );
  });
  if (!structural) return apply();
  manager.stopCapturing();
  const remember = ({stackItem}: {stackItem: {meta: Map<unknown, unknown>}}) =>
    stackItem.meta.set(frameKey, {before, after});
  manager.on('stack-item-added', remember);
  try {
    apply();
  } finally {
    manager.off('stack-item-added', remember);
    manager.stopCapturing();
  }
}

/** Explicit entity restoration is a protocol fact inside the same frozen binary batch. */
export function applyCanvasHistory(
  doc: Y.Doc,
  manager: Y.UndoManager,
  direction: 'undo' | 'redo',
  scope: {epoch: string; commitSeq: string},
): {nodes: string[]; connections: string[]} {
  if (!['undo', 'redo'].includes(direction)) {
    throw fail('INVALID_HISTORY_ACTION');
  }
  // Restoration only needs membership. Decoding every text body, tool
  // config and media reference twice is particularly costly for a move.
  const keys = (name: 'nodes' | 'connections') =>
    (root(doc).get(name) as Y.Map<unknown>).keys();
  const before = {
    nodes: new Set(keys('nodes')),
    connections: new Set(keys('connections')),
  };
  manager.stopCapturing();
  const frame = canvasHistoryFrame(manager, direction);
  const opposite = direction === 'undo' ? manager.redoStack : manager.undoStack;
  const previous = opposite.at(-1);
  manager[direction]();
  const added = opposite.at(-1);
  if (frame && added && added !== previous) added.meta.set(frameKey, frame);
  const restored: {nodes: string[]; connections: string[]} = {
    nodes: [],
    connections: [],
  };
  for (const name of ['nodes', 'connections'] as const) {
    for (const id of keys(name))
      if (!before[name].has(id)) restored[name].push(id);
    restored[name].sort();
  }
  if (restored.nodes.length || restored.connections.length) {
    const intent = {
      id: crypto.randomUUID(),
      epoch: scope.epoch,
      sourceCommitSeq: String(scope.commitSeq),
      ...restored,
    };
    validateRestoration(intent);
    doc.transact(
      () => root(doc).set('restoration', intent),
      'local-restoration',
    );
  }
  return restored;
}
