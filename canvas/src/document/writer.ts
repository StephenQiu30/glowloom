import * as Y from 'yjs';
import {prosemirrorJSONToYXmlFragment} from '@tiptap/y-tiptap';
import type {
  CanvasGraphShape,
  CanvasSnapshot,
  CanvasTextDraft,
} from '../../types/model.js';
import {modelIdentity, sameJson} from './canonical.js';
import {patchLayerGroup} from './layer-board.js';
import {
  EMPTY_TEXT,
  type JsonRecord,
  copy,
  equal,
  fail,
  isRecord,
  mapFromObject,
  root,
} from './model-primitives.js';
import {readNode} from './reader.js';
import {normalizeRichText, richTextSchema} from './rich-text-schema.js';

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
