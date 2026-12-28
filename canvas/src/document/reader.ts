import * as Y from 'yjs';
import {yXmlFragmentToProsemirrorJSON} from '@tiptap/y-tiptap';
import type {CanvasGraphShape, CanvasSnapshot} from '../../types/model.js';
import {projectLayerGroup} from './layer-board.js';
import {
  EMPTY_TEXT,
  type JsonRecord,
  copy,
  equal,
  isRecord,
  root,
} from './model-primitives.js';
import {normalizeRichText} from './rich-text-schema.js';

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

// Only a remote insertion into the node map can extend the immutable prefix.
// Reuse the full reader's ordering, including ties after concurrent appends.
// Any replacement, removal, interleaving or second changed type falls through.
export function readAppendedNodes<G extends CanvasGraphShape>(
  doc: Y.Doc,
  transaction: Y.Transaction,
  before: CanvasSnapshot<G>,
  changedSlots: number[],
): CanvasSnapshot<G> | undefined {
  if (transaction.changed.size !== 1) return;
  const entries = root(doc).get('nodes');
  const [target, keys] = transaction.changed.entries().next().value!;
  if (entries !== target || !(entries instanceof Y.Map)) return;
  const source = before.graph.nodes;
  if (!keys.size || entries.size !== source.length + keys.size) return;
  const order = ordered(entries);
  const nodes = source.slice();
  for (let index = source.length; index < order.length; index++) {
    const owner = order[index]!;
    const row = readNode(owner);
    const id = row.id;
    if (typeof id !== 'string' || !keys.has(id) || entries.get(id) !== owner)
      return;
    nodes.push({...row, id});
  }
  for (let i = source.length; i < nodes.length; i++) changedSlots.push(i);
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

export function readNode(node: Y.Map<unknown>) {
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
