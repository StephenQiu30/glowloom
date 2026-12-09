// Group boards can already be present in a committed snapshot. Keep that base
// intact and store only subsequent field edits in the node's existing Y.Map.
import type * as Y from 'yjs';
import {canonicalJson} from './canonical.js';

type Row = Record<string, any>;
const prefix = 'layerBoard/';
const collections = {
  images: 'key',
  annotations: 'id',
  files: 'referenceKey',
} as const;
type Collection = keyof typeof collections;
const names = Object.keys(collections) as Collection[];
const key = (...parts: string[]) => prefix + JSON.stringify(parts);
const same = (a: unknown, b: unknown) =>
  a === b ||
  (a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b));

function rows(name: Collection, board: Row, data: Row): Row[] {
  return name === 'files'
    ? (data.native?.config?.editor?.files ?? [])
    : board[name];
}
function indexed(items: Row[], id: string) {
  const index = new Map<string, {value: Row; order: number}>();
  items.forEach((value, order) => {
    if (typeof value?.[id] !== 'string' || index.has(value[id]))
      throw new Error('INVALID_LAYER_IDENTITY');
    index.set(value[id], {value, order});
  });
  return index;
}

function patchRows(
  target: Y.Map<any>,
  name: Collection,
  before: Row[],
  after: Row[],
) {
  const identity = collections[name],
    previous = indexed(before, identity),
    next = indexed(after, identity);
  for (const [id, row] of previous) {
    if (next.has(id)) continue;
    target.set(key(name, id), null);
    target.delete(key(name, id, 'order'));
    for (const property of Object.keys(row.value))
      target.delete(key(name, id, 'field', property));
  }
  for (const [id, row] of next) {
    const old = previous.get(id);
    if (!old) {
      target.set(key(name, id), row);
      continue;
    }
    if (old.order !== row.order) target.set(key(name, id, 'order'), row.order);
    for (const property of new Set([
      ...Object.keys(old.value),
      ...Object.keys(row.value),
    ])) {
      if (!same(old.value[property], row.value[property])) {
        target.set(
          key(name, id, 'field', property),
          Object.hasOwn(row.value, property) ? [row.value[property]] : [],
        );
      }
    }
  }
}

function withFiles(native: Row, files: Row[] | undefined) {
  const editor = {...native.config.editor};
  if (files === undefined) delete editor.files;
  else editor.files = files;
  return {...native, config: {...native.config, editor}};
}

export function patchLayerGroup(target: Y.Map<any>, before: Row, after: Row) {
  const a = before.parameters?.values?.layerBoard,
    b = after.parameters?.values?.layerBoard;
  if (before.data.type !== 'group' || a?.version !== 1 || b?.version !== 1)
    return;
  for (const name of names)
    patchRows(
      target,
      name,
      rows(name, a, before.data),
      rows(name, b, after.data),
    );
  for (const field of Object.keys(b)) {
    if (
      field !== 'images' &&
      field !== 'annotations' &&
      !same(a[field], b[field])
    )
      target.set(key('board', field), b[field]);
  }
  // Ordinary parameter and native metadata changes still use the normal writer.
  after.parameters = {
    ...after.parameters,
    values: {...after.parameters.values, layerBoard: a},
  };
  const baseFiles = target.get('native')?.config?.editor?.files;
  if (before.data.native?.config?.editor && after.data.native?.config?.editor) {
    before.data.native = withFiles(before.data.native, baseFiles);
    after.data.native = withFiles(after.data.native, baseFiles);
  }
}

export function projectLayerGroup(node: Row) {
  const board = node.parameters?.values?.layerBoard;
  if (node.type !== 'group' || board?.version !== 1) return node;
  const records = Object.keys(node).filter(field => field.startsWith(prefix));
  if (!records.length) return node;
  const edits = records.map(field => {
    const parts:
      | [name: string, id: string, slot?: 'order']
      | [name: string, id: string, slot: 'field', field: string] = JSON.parse(
      field.slice(prefix.length),
    );
    const value = node[field];
    delete node[field];
    return {parts, value};
  });
  const groups = {
    images: indexed(rows('images', board, node), 'key'),
    annotations: indexed(rows('annotations', board, node), 'id'),
    files: indexed(rows('files', board, node), 'referenceKey'),
  };
  // Establish membership before applying edits. A concurrent drag cannot
  // recreate an image (or its access reference) after a peer removes it.
  for (const {
    parts: [name, id, slot],
    value,
  } of edits) {
    if (name === 'board') board[id] = value;
    else if (!slot && Object.hasOwn(groups, name)) {
      const group = groups[name as Collection];
      if (value === null) group.delete(id);
      else group.set(id, value);
    }
  }
  for (const {
    parts: [name, id, slot, field],
    value,
  } of edits) {
    if (!slot || !Object.hasOwn(groups, name)) continue;
    const row = groups[name as Collection].get(id);
    if (!row) continue;
    if (slot === 'order') row.order = value;
    if (slot === 'field') {
      if (value.length) row.value[field] = value[0];
      else delete row.value[field];
    }
  }
  for (const name of names) {
    const result = [...groups[name]]
      .sort(
        ([aid, a], [bid, b]) =>
          a.order - b.order || (aid < bid ? -1 : aid > bid ? 1 : 0),
      )
      .map(([, r]) => r.value);
    if (name === 'files') {
      if (
        result.length ||
        node.native?.config?.editor?.files ||
        edits.some(({parts}) => parts[0] === 'files')
      )
        node.native = withFiles(node.native, result);
    } else board[name] = result;
  }
  return node;
}
