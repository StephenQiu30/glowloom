import * as Y from 'yjs';
import {
  prosemirrorJSONToYXmlFragment,
  yXmlFragmentToProsemirrorJSON,
} from '@tiptap/y-tiptap';
import type {
  CanvasGraphShape,
  CanvasRestoration,
  CanvasSnapshot,
  CanvasTextDraft,
  NodeTextBinding,
} from '../../types/model.js';
import {canonicalJson, modelIdentity, sameJson} from './canonical.js';
import {patchLayerGroup, projectLayerGroup} from './layer-board.js';
import {normalizeRichText, richTextSchema} from './rich-text-schema.js';

type JsonRecord = Record<string, unknown>;

interface CanvasInspection {
  containers: Record<string, string>;
  properties: unknown;
  restoration: unknown;
  nodes: Record<string, Record<string, unknown>>;
  connections: Record<string, Record<string, unknown>>;
}

const copy = <T>(value: T): T => structuredClone(value);
const fail = (code: string): Error => Object.assign(new Error(code), {code});
const EMPTY_TEXT = {type: 'doc', content: [{type: 'paragraph'}]} as const;
const ROOT_FIELDS = new Set([
  'modelVersion',
  'title',
  'properties',
  'nodes',
  'connections',
  'restoration',
]);
const NODE_FIELDS = new Set([
  'data',
  'placement',
  'size',
  'order',
  'body',
  'documentPresent',
  'parameters',
]);

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mapFromObject(value: JsonRecord): Y.Map<unknown> {
  return new Y.Map(Object.entries(copy(value)));
}

function root(doc: Y.Doc): Y.Map<unknown> {
  const value = doc.getMap('canvas');
  for (const key of value.keys()) {
    if (!ROOT_FIELDS.has(key)) throw fail('UNREGISTERED_FIELD');
  }
  if (value.get('modelVersion') !== 1) throw fail('INVALID_CANVAS_MODEL');
  if (!value.has('restoration')) throw fail('INVALID_CANVAS_MODEL');
  validateRestoration(value.get('restoration'));
  for (const name of ['nodes', 'connections', 'properties']) {
    if (!(value.get(name) instanceof Y.Map)) throw fail('INVALID_CANVAS_MODEL');
  }
  return value;
}

function validateRestoration(value: unknown): void {
  if (value === null) return;
  if (
    !isRecord(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort().join(',') !==
      'connections,epoch,id,nodes,sourceCommitSeq' ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.id) ||
    typeof value.epoch !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.epoch) ||
    typeof value.sourceCommitSeq !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value.sourceCommitSeq)
  ) {
    throw fail('INVALID_RESTORATION');
  }
  for (const [name, limit] of [
    ['nodes', 500],
    ['connections', 1000],
  ] as const) {
    const ids = value[name];
    if (
      !Array.isArray(ids) ||
      ids.length > limit ||
      new Set(ids).size !== ids.length ||
      ids.some(
        id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id),
      )
    ) {
      throw fail('INVALID_RESTORATION');
    }
  }
  if (
    !(value.nodes as string[]).length &&
    !(value.connections as string[]).length
  ) {
    throw fail('INVALID_RESTORATION');
  }
}

type SharedType = Parameters<typeof Y.createRelativePositionFromTypeIndex>[0];

function anchor(type: SharedType): string {
  const position = Y.createRelativePositionFromTypeIndex(type, 0);
  return JSON.stringify(position.type ?? position.tname);
}

/** Stable container identity through the public relative-position API. */
export function inspectCanvasDocument(doc: Y.Doc): CanvasInspection {
  const canvas = root(doc);
  const inspect = (
    collection: Y.Map<unknown>,
    nodes: boolean,
  ): Record<string, Record<string, unknown>> =>
    Object.fromEntries(
      [...collection.entries()].map(([id, value]) => {
        if (!(value instanceof Y.Map)) throw fail('INVALID_CANVAS_MODEL');
        const entry: Record<string, unknown> = {self: anchor(value)};
        if (nodes) {
          for (const field of value.keys()) {
            if (!NODE_FIELDS.has(field)) throw fail('UNREGISTERED_FIELD');
          }
          const data = value.get('data');
          if (!(data instanceof Y.Map) || data.get('id') !== id) {
            throw fail('IMMUTABLE_FIELD');
          }
          entry.data = anchor(data);
          entry.kind = data.get('type');
          entry.version = data.get('nodeTypeVersion');
          entry.present = value.get('documentPresent');
          const body = value.get('body');
          if (body instanceof Y.XmlFragment) entry.body = anchor(body);
          const parameters = value.get('parameters');
          if (parameters instanceof Y.Map) {
            entry.parameters = anchor(parameters);
            const paramValues = parameters.get('values');
            if (paramValues instanceof Y.Map) {
              entry.parameterValues = anchor(paramValues);
            }
          }
        } else {
          const data = value.get('data');
          if (!isRecord(data) || data.id !== id) throw fail('IMMUTABLE_FIELD');
        }
        return [id, entry];
      }),
    );
  const propertiesMap = canvas.get('properties') as Y.Map<unknown>;
  const nodesMap = canvas.get('nodes') as Y.Map<unknown>;
  const connectionsMap = canvas.get('connections') as Y.Map<unknown>;
  return {
    containers: Object.fromEntries(
      ['nodes', 'connections', 'properties'].map(name => [
        name,
        anchor(canvas.get(name) as Y.Map<unknown>),
      ]),
    ),
    properties: copy(propertiesMap.toJSON()),
    restoration: copy(canvas.get('restoration')),
    nodes: inspect(nodesMap, true),
    connections: inspect(connectionsMap, false),
  };
}

export function validateCanvasTransition(
  before: unknown,
  doc: Y.Doc,
): CanvasRestoration | null {
  const prev = before as CanvasInspection;
  const after = inspectCanvasDocument(doc);
  const restoration = equal(prev.restoration, after.restoration)
    ? null
    : (after.restoration as CanvasRestoration | null);
  if (!equal(prev.properties, after.properties)) {
    throw fail('READ_ONLY_PROPERTY');
  }
  if (!equal(prev.containers, after.containers)) {
    throw fail('REPLACED_SHARED_TYPE');
  }
  for (const name of ['nodes', 'connections'] as const) {
    for (const [id, previous] of Object.entries(prev[name])) {
      const next = after[name][id];
      if (!next) continue;
      for (const field of [
        'self',
        'data',
        'body',
        'parameters',
        'parameterValues',
      ]) {
        if (
          previous[field] !== undefined &&
          previous[field] !== next[field] &&
          !restoration?.[name].includes(id)
        ) {
          throw fail('REPLACED_SHARED_TYPE');
        }
      }
      if (
        previous.kind !== next.kind ||
        previous.version !== next.version ||
        (previous.present === true && next.present !== true)
      ) {
        throw fail('IMMUTABLE_FIELD');
      }
    }
  }
  return restoration;
}

// DTOs may omit optional fields with undefined; compare their JSON value, independent of key order.
const jsonValue = (value: unknown): unknown => {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : jsonValue(item)));
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, jsonValue(item)]),
  );
};

const equal = (a: unknown, b: unknown): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    canonicalJson(jsonValue(a)) === canonicalJson(jsonValue(b)));

function updateFields(
  target: Y.Map<unknown>,
  before: JsonRecord,
  after: JsonRecord,
  immutable: string[] = [],
): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (equal(before[key], after[key])) continue;
    if (immutable.includes(key)) throw fail('IMMUTABLE_FIELD');
    if (Object.hasOwn(after, key)) target.set(key, copy(after[key]));
    else target.delete(key);
  }
}

function referenceData(data: JsonRecord, references: unknown): JsonRecord {
  if (!references) return data;
  if (
    !Array.isArray(references) ||
    references.length > 255 ||
    new Set(references.map(r => (isRecord(r) ? r.id : undefined))).size !==
      references.length
  ) {
    throw fail('INVALID_REFERENCES');
  }
  return {
    ...data,
    referencesPresent: true,
    ...Object.fromEntries(
      references.map(r => [
        'reference:' + String(isRecord(r) ? r.id : ''),
        copy(r),
      ]),
    ),
  };
}

function nodeParts(source: JsonRecord): {
  data: JsonRecord;
  placement: JsonRecord;
  size: JsonRecord;
  textDocument: unknown;
  parameters: unknown;
} {
  const {
    position,
    parentId,
    width,
    height,
    textDocument,
    parameters,
    references,
    ...data
  } = source;
  return {
    data: referenceData(data, references),
    placement: {
      position,
      ...(Object.hasOwn(source, 'parentId') ? {parentId} : {}),
    },
    size: {
      ...(width !== undefined ? {width} : {}),
      ...(height !== undefined ? {height} : {}),
    },
    textDocument,
    parameters,
  };
}

function addParameters(
  node: Y.Map<unknown>,
  source: JsonRecord,
  present = true,
): void {
  if (isRecord(source.modelSelection)) {
    modelIdentity(source.modelSelection.connectionId);
  }
  const {values, ...config} = copy(source);
  const parameters = new Y.Map<unknown>();
  node.set('parameters', parameters);
  parameters.set('present', present);
  parameters.set('config', config);
  parameters.set('valuesPresent', Object.hasOwn(source, 'values'));
  parameters.set('values', mapFromObject(isRecord(values) ? values : {}));
}

function patchParameters(
  node: Y.Map<unknown>,
  beforeInput: unknown,
  afterInput: unknown,
): void {
  if (equal(beforeInput, afterInput)) return;
  let before = isRecord(beforeInput) ? beforeInput : undefined;
  if (!before) {
    before = {};
  }
  if (!isRecord(afterInput)) throw fail('INVALID_PARAMETERS');
  const parameters = node.get('parameters') as Y.Map<unknown>;
  parameters.set('present', true);
  const {values: oldValues, ...oldConfig} = before;
  const {values: newValues, ...newConfig} = afterInput;
  if (!equal(oldConfig, newConfig)) parameters.set('config', copy(newConfig));
  updateFields(
    parameters.get('values') as Y.Map<unknown>,
    isRecord(oldValues) ? oldValues : {},
    isRecord(newValues) ? newValues : {},
  );
  if (Object.hasOwn(before, 'values') !== Object.hasOwn(afterInput, 'values')) {
    parameters.set('valuesPresent', Object.hasOwn(afterInput, 'values'));
  }
}

/** Apply only explicit local differences against the last rendered projection. */
export function applyCanvasChanges<G extends CanvasGraphShape>(
  doc: Y.Doc,
  before: CanvasSnapshot<G>,
  afterInput: CanvasSnapshot<G>,
  origin: unknown = 'local-canvas',
): void {
  const after = afterInput;
  const canvas = root(doc);
  const {
    nodes: previousNodes,
    connections: previousEdges,
    ...previousProperties
  } = before.graph;
  const {
    nodes: nextNodes,
    connections: nextEdges,
    ...nextProperties
  } = after.graph;
  if (!equal(previousProperties, nextProperties)) {
    throw fail('READ_ONLY_PROPERTY');
  }
  const prepare = (
    previous: JsonRecord[],
    next: JsonRecord[],
    name: 'nodes' | 'connections',
  ): (() => void)[] => {
    const ids = new Set(next.map(item => String(item.id)));
    if (ids.size !== next.length) {
      throw fail('DUPLICATE_IDENTITY');
    }
    const collection = canvas.get(name) as Y.Map<unknown>;
    const old = new Map(previous.map(item => [String(item.id), item]));
    const actions: (() => void)[] = [];
    for (const item of previous) {
      const itemId = String(item.id);
      if (!ids.has(itemId)) actions.push(() => collection.delete(itemId));
    }
    next.forEach((input, order) => {
      // A released drag shares all unaffected entries with its previous
      // immutable snapshot. Detach only the values that can enter the doc.
      const itemId = String(input.id);
      const sameOrder = previous[order]?.id === itemId;
      const baseline = old.get(itemId);
      const itemParams = isRecord(input.parameters)
        ? input.parameters
        : undefined;
      if (isRecord(itemParams?.modelSelection)) {
        modelIdentity(itemParams.modelSelection.connectionId);
      }
      if (sameOrder && baseline === input) return;
      const item = copy(input);
      const current = collection.get(itemId) as Y.Map<unknown> | undefined;
      if (!baseline) {
        if (current) throw fail('IDENTITY_COLLISION');
        if (isRecord(item.textDocument)) {
          normalizeRichText(item.textDocument.content);
        }
        actions.push(() =>
          name === 'nodes'
            ? addNode(collection, item, order)
            : collection.set(itemId, mapFromObject({data: item, order})),
        );
        return;
      }
      if (sameOrder && (sameJson(baseline, item) || equal(baseline, item))) {
        return;
      }
      if (!current) throw fail('TARGET_DELETED');
      if (name === 'nodes') {
        const a = nodeParts(baseline);
        const b = nodeParts(item);
        if (a.parameters && !b.parameters) throw fail('INVALID_PARAMETERS');
        for (const key of ['id', 'type', 'nodeTypeVersion']) {
          if (!equal(a.data[key], b.data[key])) throw fail('IMMUTABLE_FIELD');
        }
        if (!equal(a.textDocument, b.textDocument)) {
          const actual = readNode(current).textDocument;
          if (!equal(actual, b.textDocument)) throw fail('USE_TEXT_BINDING');
        }
        actions.push(() => {
          const dataMap = current.get('data') as Y.Map<unknown>;
          patchLayerGroup(
            dataMap,
            {
              data: a.data,
              parameters: isRecord(a.parameters) ? a.parameters : undefined,
            },
            {
              data: b.data,
              parameters: isRecord(b.parameters) ? b.parameters : undefined,
            },
          );
          updateFields(dataMap, a.data, b.data, [
            'id',
            'type',
            'nodeTypeVersion',
          ]);
          patchParameters(current, a.parameters, b.parameters);
          if (!equal(a.placement, b.placement)) {
            current.set('placement', copy(b.placement));
          }
          if (!equal(a.size, b.size)) current.set('size', copy(b.size));
        });
      } else if (!equal(baseline, item)) {
        actions.push(() => current.set('data', copy(item)));
      }
      if (!sameOrder) {
        actions.push(() => current.set('order', order));
      }
    });
    return actions;
  };
  // Plan and validate both collections before mutating the shared document.
  const actions = [
    ...prepare(
      previousNodes as unknown as JsonRecord[],
      nextNodes as unknown as JsonRecord[],
      'nodes',
    ),
    ...prepare(
      previousEdges as unknown as JsonRecord[],
      nextEdges as unknown as JsonRecord[],
      'connections',
    ),
  ];
  doc.transact(() => {
    if (before.title !== after.title) canvas.set('title', after.title);
    actions.forEach(run => run());
  }, origin);
}

/** Only late decoding uses this origin. The editor must verify the current
 * immutable file binding and the server still validates the normal update. */
export const mediaFitOrigin = Symbol('canvas-media-fit');
export function applyMediaSizes(
  doc: Y.Doc,
  sizes: ReadonlyMap<string, {width: number; height: number}>,
) {
  const nodes = root(doc).get('nodes');
  if (!(nodes instanceof Y.Map) || !sizes.size || sizes.size > 100)
    return false;
  const edits: [Y.Map<unknown>, number, number][] = [];
  for (const [id, {width, height}] of sizes) {
    const node: unknown = nodes.get(id);
    if (!(node instanceof Y.Map)) return false;
    const data: unknown = node.get('data'),
      previous: unknown = node.get('size');
    if (
      !(data instanceof Y.Map) ||
      data.get('id') !== id ||
      (data.get('type') !== 'image' && data.get('type') !== 'video') ||
      !isRecord(previous) ||
      typeof previous.width !== 'number' ||
      typeof previous.height !== 'number' ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0 ||
      width > previous.width ||
      height > previous.height
    )
      return false;
    if (width !== previous.width || height !== previous.height)
      edits.push([node, width, height]);
  }
  if (!edits.length) return false;
  doc.transact(() => {
    for (const [node, width, height] of edits)
      node.set('size', {width, height});
  }, mediaFitOrigin);
  return true;
}

// Only the editor's verified, coordinate-only release uses this operation.
// Resolve every target first. No Yjs transaction can publish half a group.
export function applyNodePositions(
  doc: Y.Doc,
  moves: ReadonlyMap<string, {x: number; y: number}>,
): boolean {
  const nodes = root(doc).get('nodes');
  if (!moves.size || !(nodes instanceof Y.Map)) return false;
  const edits: [Y.Map<unknown>, JsonRecord][] = [];
  for (const [id, {x, y}] of moves) {
    const node = nodes.get(id) as unknown;
    if (!(node instanceof Y.Map) || !Number.isFinite(x) || !Number.isFinite(y))
      return false;
    const old: unknown = node.get('placement');
    if (
      !isRecord(old) ||
      !isRecord(old.position) ||
      (old.parentId !== undefined && old.parentId !== null) ||
      Object.keys(old).some(k => k !== 'position' && k !== 'parentId')
    )
      return false;
    if (old.position.x !== x || old.position.y !== y)
      edits.push([node, {...old, position: {x, y}}]);
  }
  if (edits.length)
    doc.transact(() => {
      for (const [node, placement] of edits) node.set('placement', placement);
    }, 'local-canvas');
  return true;
}

export function nodeTextBinding(doc: Y.Doc, nodeId: string): NodeTextBinding {
  const nodesMap = root(doc).get('nodes') as Y.Map<unknown>;
  const node = nodesMap.get(nodeId);
  if (!(node instanceof Y.Map)) throw fail('TARGET_DELETED');
  const fragment = node.get('body');
  if (!(fragment instanceof Y.XmlFragment)) throw fail('NO_TEXT_FIELD');
  return {
    fragment,
    markChanged: () => {
      if ((root(doc).get('nodes') as Y.Map<unknown>).get(nodeId) !== node) {
        throw fail('TARGET_DELETED');
      }
      if (!node.get('documentPresent')) {
        doc.transact(() => node.set('documentPresent', true), 'local-text');
      }
    },
  };
}

/** Explicitly chosen private recovery only. Ordinary graph rendering must use the text binding. */
function applyExplicitCanvasReplacement<G extends CanvasGraphShape>(
  doc: Y.Doc,
  before: CanvasSnapshot<G>,
  after: CanvasSnapshot<G>,
): void {
  const probe = createCanvasDocument(after);
  probe.destroy();
  const graphOnly = copy(after);
  const texts: {
    shared: Y.Map<unknown>;
    content: ReturnType<typeof normalizeRichText>;
    present: boolean;
  }[] = [];
  const nodesMap = root(doc).get('nodes') as Y.Map<unknown>;
  for (const nodeEntry of graphOnly.graph.nodes) {
    const node = nodeEntry as unknown as JsonRecord;
    const old = before.graph.nodes.find(
      value => value.id === node.id,
    ) as unknown as JsonRecord | undefined;
    if (!old || equal(old.textDocument, node.textDocument)) continue;
    const nextText = isRecord(node.textDocument)
      ? (node.textDocument as unknown as CanvasTextDraft)
      : undefined;
    const content = normalizeRichText(nextText?.content ?? EMPTY_TEXT);
    const shared = nodesMap.get(String(node.id));
    if (
      !(shared instanceof Y.Map) ||
      !(shared.get('body') instanceof Y.XmlFragment)
    ) {
      throw fail('NO_TEXT_FIELD');
    }
    texts.push({shared, content, present: !!nextText});
    if (old.textDocument) node.textDocument = copy(old.textDocument);
    else delete node.textDocument;
  }
  // Plan the graph changes against a disposable clone before the live transaction.
  const validation = new Y.Doc();
  try {
    Y.applyUpdate(validation, Y.encodeStateAsUpdate(doc));
    applyCanvasChanges(validation, before, graphOnly);
  } finally {
    validation.destroy();
  }
  doc.transact(() => {
    applyCanvasChanges(doc, before, graphOnly);
    for (const {shared, content, present} of texts) {
      const fragment = shared.get('body') as Y.XmlFragment;
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(richTextSchema, content, fragment);
      shared.set('documentPresent', present);
    }
  }, 'local-canvas');
}

/** Private recovery applies an explicitly selected complete baseline. */
export function applyRecoveredCanvasChanges<G extends CanvasGraphShape>(
  doc: Y.Doc,
  before: CanvasSnapshot<G>,
  after: CanvasSnapshot<G>,
): void {
  applyExplicitCanvasReplacement(doc, before, after);
}

/** A Go-authorized semantic command has strict revision/CAS acceptance. */
export function applyCommandCanvasChanges<G extends CanvasGraphShape>(
  doc: Y.Doc,
  before: CanvasSnapshot<G>,
  after: CanvasSnapshot<G>,
): void {
  applyExplicitCanvasReplacement(doc, before, after);
}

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

function addNode(
  collection: Y.Map<unknown>,
  source: JsonRecord,
  order: number,
): void {
  const {
    position,
    parentId,
    width,
    height,
    textDocument,
    parameters,
    references,
    ...data
  } = copy(source);
  const node = new Y.Map<unknown>();
  collection.set(String(source.id), node);
  node.set('data', mapFromObject(referenceData(data, references)));
  node.set('placement', {
    position,
    ...(Object.hasOwn(source, 'parentId') ? {parentId} : {}),
  });
  node.set('size', {
    ...(width !== undefined ? {width} : {}),
    ...(height !== undefined ? {height} : {}),
  });
  node.set('order', order);
  // Allocate the shared container before peers can concurrently add a first
  // reference/model setting. Concurrently replacing an absent map loses a branch.
  addParameters(node, isRecord(parameters) ? parameters : {}, !!parameters);
  if (!['group', 'config'].includes(String(source.type))) {
    const draft = isRecord(textDocument) ? textDocument : undefined;
    if (draft && draft.schemaVersion !== 1) throw fail('INVALID_RICH_TEXT');
    const body = new Y.XmlFragment();
    node.set('body', body);
    node.set('documentPresent', !!draft);
    prosemirrorJSONToYXmlFragment(
      richTextSchema,
      normalizeRichText(draft?.content ?? EMPTY_TEXT),
      body,
    );
  } else if (textDocument) {
    throw fail('INVALID_RICH_TEXT');
  }
}

/** One-time creation only. A browser must hydrate committed binary state instead. */
export function createCanvasDocument<G extends CanvasGraphShape>({
  title,
  graph,
}: CanvasSnapshot<G>): Y.Doc {
  if (
    graph.schemaVersion !== 2 ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.connections)
  ) {
    throw fail('INVALID_GRAPH');
  }
  if (
    new Set(graph.nodes.map(n => n.id)).size !== graph.nodes.length ||
    new Set(graph.connections.map(e => e.id)).size !== graph.connections.length
  ) {
    throw fail('DUPLICATE_IDENTITY');
  }
  const doc = new Y.Doc();
  try {
    doc.transact(() => {
      const canvas = doc.getMap('canvas');
      const {nodes, connections, ...properties} = copy(
        graph as unknown as JsonRecord,
      );
      canvas.set('modelVersion', 1);
      canvas.set('restoration', null);
      canvas.set('title', title);
      canvas.set('properties', mapFromObject(properties));
      const nodeMap = new Y.Map<unknown>();
      const edgeMap = new Y.Map<unknown>();
      canvas.set('nodes', nodeMap);
      canvas.set('connections', edgeMap);
      (nodes as JsonRecord[]).forEach((node, index) =>
        addNode(nodeMap, node, index),
      );
      (connections as JsonRecord[]).forEach((edge, order) =>
        edgeMap.set(String(edge.id), mapFromObject({data: edge, order})),
      );
    }, 'initialize');
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}

function ordered(collection: Y.Map<unknown>): Y.Map<unknown>[] {
  return [...collection.entries()]
    .map(([id, item]) => [id, item as Y.Map<unknown>] as const)
    .sort(([aid, a], [bid, b]) => {
      const orderDiff = Number(a.get('order')) - Number(b.get('order'));
      if (orderDiff !== 0) return orderDiff;
      return aid < bid ? -1 : aid > bid ? 1 : 0;
    })
    .map(([, item]) => item);
}

// Only immutable row successors inherit this ordering. A structural
// read produces a fresh array, so it cannot reuse a previous node's slot.
const nodeSlots = new WeakMap<CanvasGraphShape['nodes'], Map<string, number>>();

function slotsFor(source: CanvasGraphShape['nodes']) {
  let slots = nodeSlots.get(source);
  if (!slots) {
    slots = new Map();
    for (let i = 0; i < source.length; i++) slots.set(source[i]!.id, i);
    if (slots.size !== source.length) return;
    nodeSlots.set(source, slots);
  }
  return slots;
}

/** Reuse immutable data only when every mutation is a node placement.
 * Structural edits, ordering, content and unknown targets use the full reader. */
export function readMovedNodes<G extends CanvasGraphShape>(
  doc: Y.Doc,
  transaction: Y.Transaction,
  before: CanvasSnapshot<G>,
  changedSlots?: number[],
): CanvasSnapshot<G> | undefined {
  return readLayoutNodes(doc, transaction, before, 'placement', changedSlots);
}

// A media fit and a move are separate proofs. A mixed transaction or an
// omitted dimension falls through to the complete document reader.
export function readLayoutNodes<G extends CanvasGraphShape>(
  doc: Y.Doc,
  transaction: Y.Transaction,
  before: CanvasSnapshot<G>,
  field: 'size' | 'placement',
  changedSlots?: number[],
): CanvasSnapshot<G> | undefined {
  if (!transaction.changed.size) return;
  if (field === 'size' && transaction.changed.size > 100) return;
  const entries = root(doc).get('nodes') as Y.Map<Y.Map<unknown>>;
  const moved = new Map<string, JsonRecord>();
  for (const [target, fields] of transaction.changed) {
    if (!(target instanceof Y.Map) || fields.size !== 1 || !fields.has(field))
      return;
    const data = target.get('data');
    if (!(data instanceof Y.Map)) return;
    const id = data.get('id');
    if (typeof id !== 'string' || entries.get(id) !== target) return;
    if (field === 'size') {
      const size: unknown = target.get('size');
      if (
        !isRecord(size) ||
        Object.keys(size).length !== 2 ||
        typeof size.width !== 'number' ||
        typeof size.height !== 'number' ||
        !(size.width >= 40 && size.width <= 2000) ||
        !(size.height >= 40 && size.height <= 2000)
      )
        return;
      moved.set(id, {width: size.width, height: size.height});
      continue;
    }
    const placement = target.get('placement');
    if (
      !isRecord(placement) ||
      !isRecord(placement.position) ||
      Object.keys(placement).some(
        key => key !== 'position' && key !== 'parentId',
      )
    )
      return;
    moved.set(id, copy(placement));
  }
  const source = before.graph.nodes;
  const slots = slotsFor(source);
  if (!slots) return;
  const nodes = source.slice();
  const changed: number[] = [];
  for (const [id, replacement] of moved) {
    const index = slots.get(id);
    if (index === undefined || source[index]?.id !== id) return;
    const old: JsonRecord = source[index]!;
    if (
      field === 'size' &&
      ((old.type !== 'image' && old.type !== 'video') ||
        (old.parentId !== undefined && old.parentId !== null) ||
        typeof old.width !== 'number' ||
        typeof old.height !== 'number' ||
        Number(replacement.width) > old.width ||
        Number(replacement.height) > old.height)
    )
      return;
    const result: JsonRecord & {id: string} = {
      ...source[index]!,
      ...replacement,
    };
    if (field === 'placement' && !Object.hasOwn(replacement, 'parentId'))
      delete result.parentId;
    nodes[index] = result;
    changed.push(index);
  }
  nodeSlots.set(nodes, slots);
  // Preserve the same intent order as a complete graph traversal.
  if (changedSlots)
    for (const index of changed.sort((a, b) => a - b)) changedSlots.push(index);
  return {...before, graph: {...before.graph, nodes}};
}

// An editor transaction can change a nested XmlText and the containing
// node in one update. Resolve every changed type back to its live owner.
// A move, reorder, detach, edge or canvas property cannot use this path.
export function readContentNodes<G extends CanvasGraphShape>(
  doc: Y.Doc,
  transaction: Y.Transaction,
  before: CanvasSnapshot<G>,
  changedSlots: number[],
): CanvasSnapshot<G> | undefined {
  if (!transaction.changed.size) return;
  const entries = root(doc).get('nodes') as Y.Map<Y.Map<unknown>>;
  const owners = new Set<Y.Map<unknown>>();
  for (const [target, keys] of transaction.changed) {
    let owner = target;
    while (owner.parent && owner.parent !== entries) owner = owner.parent;
    if (
      owner === target &&
      (keys.has('order') || keys.has('placement') || keys.has('size'))
    )
      return;
    if (!(owner instanceof Y.Map) || owner.parent !== entries) return;
    owners.add(owner);
    if (owners.size > 32) return;
  }
  const source = before.graph.nodes;
  const slots = slotsFor(source);
  if (!slots) return;
  const nodes = source.slice();
  const changed: number[] = [];
  for (const owner of owners) {
    const row = readNode(owner);
    const id = row.id;
    if (typeof id !== 'string' || entries.get(id) !== owner) return;
    const index = slots.get(id);
    if (index === undefined || source[index]?.id !== id) return;
    nodes[index] = {...row, id};
    changed.push(index);
  }
  nodeSlots.set(nodes, slots);
  changedSlots.push(...changed.sort((a, b) => a - b));
  return {...before, graph: {...before.graph, nodes}};
}

function readNode(node: Y.Map<unknown>) {
  const dataMap = node.get('data') as Y.Map<unknown>;
  const data: JsonRecord = copy(dataMap.toJSON());
  const references = Object.entries(data).filter(([key]) =>
    key.startsWith('reference:'),
  );
  if (data.referencesPresent) {
    data.references = references
      .map(([, value]) => value as {id: string; order: number})
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map((value, order) => ({...value, order}));
  }
  delete data.referencesPresent;
  for (const [key] of references) delete data[key];
  const body = node.get('body');
  let text: JsonRecord = {};
  let parameters: JsonRecord = {};
  const storedParams = node.get('parameters');
  if (storedParams instanceof Y.Map && storedParams.get('present') !== false) {
    const valuesMap = storedParams.get('values') as Y.Map<unknown>;
    const valuesJson: JsonRecord = copy(valuesMap.toJSON());
    parameters = {
      parameters: {
        ...copy(storedParams.get('config') as JsonRecord),
        ...(storedParams.get('valuesPresent') || valuesMap.size > 0
          ? {values: valuesJson}
          : {}),
      },
    };
  }
  if (body instanceof Y.XmlFragment) {
    const content = normalizeRichText(yXmlFragmentToProsemirrorJSON(body));
    if (node.get('documentPresent') || !equal(content, EMPTY_TEXT)) {
      text = {textDocument: {schemaVersion: 1, content}};
    }
  }
  return projectLayerGroup({
    ...data,
    ...copy(node.get('placement') as JsonRecord),
    ...copy(node.get('size') as JsonRecord),
    ...parameters,
    ...text,
  });
}

export function readCanvasDocument<
  G extends CanvasGraphShape = CanvasGraphShape,
>(doc: Y.Doc): CanvasSnapshot<G> {
  const canvas = root(doc);
  const propertiesMap = canvas.get('properties') as Y.Map<unknown>;
  const nodesMap = canvas.get('nodes') as Y.Map<unknown>;
  const connectionsMap = canvas.get('connections') as Y.Map<unknown>;
  const properties: JsonRecord = copy(propertiesMap.toJSON());
  return {
    title: canvas.get('title') as string,
    graph: {
      ...properties,
      nodes: ordered(nodesMap).map(readNode),
      connections: ordered(connectionsMap).map(edge => copy(edge.get('data'))),
    } as G,
  };
}
