// Group boards can already be present in a committed snapshot. Keep that base
// intact and store only subsequent field edits in the node's existing Y.Map.
import type * as Y from 'yjs';
import {canonicalJson} from './canonical.js';

type Row = Record<string, unknown>;
type IndexedRow = {value: Row; order: number};
const PREFIX = 'layerBoard/';
const COLLECTIONS = {
  images: 'key',
  annotations: 'id',
  files: 'referenceKey',
} as const;
type Collection = keyof typeof COLLECTIONS;
const NAMES = Object.keys(COLLECTIONS) as Collection[];
const key = (...parts: string[]): string => PREFIX + JSON.stringify(parts);
const same = (a: unknown, b: unknown): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && canonicalJson(a) === canonicalJson(b));

function isRecord(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRowArray(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function rows(name: Collection, board: Row, data: Row): Row[] {
  if (name === 'files') {
    const nativeObj = isRecord(data.native) ? data.native : undefined;
    const configObj = isRecord(nativeObj?.config)
      ? nativeObj.config
      : undefined;
    const editorObj = isRecord(configObj?.editor)
      ? configObj.editor
      : undefined;
    return asRowArray(editorObj?.files);
  }
  return asRowArray(board[name]);
}

const fail = (code: string): Error => Object.assign(new Error(code), {code});
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_BOARD_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'version',
  'images',
  'annotations',
]);

function isSafeKey(
  value: unknown,
  forbidden = FORBIDDEN_KEYS,
): value is string {
  return typeof value === 'string' && value.length > 0 && !forbidden.has(value);
}

function indexed(items: Row[], id: string): Map<string, IndexedRow> {
  const index = new Map<string, IndexedRow>();
  items.forEach((value, order) => {
    const itemId = value[id];
    if (typeof itemId !== 'string' || index.has(itemId)) {
      throw fail('INVALID_LAYER_IDENTITY');
    }
    index.set(itemId, {value, order});
  });
  return index;
}

function patchRows(
  target: Y.Map<unknown>,
  name: Collection,
  before: Row[],
  after: Row[],
): void {
  const identity = COLLECTIONS[name];
  const previous = indexed(before, identity);
  const next = indexed(after, identity);
  for (const [id, row] of previous) {
    if (next.has(id)) continue;
    target.set(key(name, id), null);
    target.delete(key(name, id, 'order'));
    for (const property of Object.keys(row.value)) {
      target.delete(key(name, id, 'field', property));
    }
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

function withFiles(native: Row, files: Row[] | undefined): Row {
  const config = isRecord(native.config) ? native.config : {};
  const editorBase = isRecord(config.editor) ? config.editor : {};
  const editor: Row = {...editorBase};
  if (files === undefined) delete editor.files;
  else editor.files = files;
  return {...native, config: {...config, editor}};
}

export function patchLayerGroup(
  target: Y.Map<unknown>,
  before: {data: Row; parameters?: Row | undefined},
  after: {data: Row; parameters?: Row | undefined},
): void {
  const beforeValues = isRecord(before.parameters?.values)
    ? before.parameters.values
    : undefined;
  const afterValues = isRecord(after.parameters?.values)
    ? after.parameters.values
    : undefined;
  const a = isRecord(beforeValues?.layerBoard)
    ? beforeValues.layerBoard
    : undefined;
  const b = isRecord(afterValues?.layerBoard)
    ? afterValues.layerBoard
    : undefined;
  if (before.data.type !== 'group' || a?.version !== 1 || b?.version !== 1) {
    return;
  }
  for (const name of NAMES) {
    patchRows(
      target,
      name,
      rows(name, a, before.data),
      rows(name, b, after.data),
    );
  }
  for (const field of Object.keys(b)) {
    if (
      field !== 'images' &&
      field !== 'annotations' &&
      !same(a[field], b[field])
    ) {
      target.set(key('board', field), b[field]);
    }
  }
  // Ordinary parameter and native metadata changes still use the normal writer.
  after.parameters = {
    ...after.parameters,
    values: {...afterValues, layerBoard: a},
  };
  const storedNative = target.get('native');
  const storedConfig = isRecord(storedNative) ? storedNative.config : undefined;
  const storedEditor = isRecord(storedConfig) ? storedConfig.editor : undefined;
  const baseFiles = isRecord(storedEditor)
    ? Array.isArray(storedEditor.files)
      ? asRowArray(storedEditor.files)
      : undefined
    : undefined;
  const beforeNative = isRecord(before.data.native)
    ? before.data.native
    : undefined;
  const afterNative = isRecord(after.data.native)
    ? after.data.native
    : undefined;
  if (
    beforeNative &&
    afterNative &&
    isRecord(beforeNative.config) &&
    isRecord(beforeNative.config.editor) &&
    isRecord(afterNative.config) &&
    isRecord(afterNative.config.editor)
  ) {
    before.data.native = withFiles(beforeNative, baseFiles);
    after.data.native = withFiles(afterNative, baseFiles);
  }
}

export function projectLayerGroup(node: Row): Row {
  const params = isRecord(node.parameters) ? node.parameters : undefined;
  const values = isRecord(params?.values) ? params.values : undefined;
  const board = isRecord(values?.layerBoard) ? values.layerBoard : undefined;
  if (node.type !== 'group' || board?.version !== 1) return node;
  const records = Object.keys(node).filter(field => field.startsWith(PREFIX));
  if (!records.length) return node;
  const edits = records.map(field => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(field.slice(PREFIX.length));
    } catch {
      throw fail('INVALID_LAYER_EDIT');
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length < 2 ||
      parsed.length > 4 ||
      !parsed.every(part => typeof part === 'string')
    ) {
      throw fail('INVALID_LAYER_EDIT');
    }
    const parts = parsed as
      | [name: string, id: string, slot?: 'order']
      | [name: string, id: string, slot: 'field', field: string];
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
    if (name === 'board') {
      if (!isSafeKey(id, FORBIDDEN_BOARD_KEYS)) {
        throw fail('INVALID_LAYER_EDIT');
      }
      board[id] = value;
    } else if (!slot && Object.hasOwn(groups, name)) {
      const group = groups[name as Collection];
      if (value === null) group.delete(id);
      else if (isRecord(value) && isRecord(value.value)) {
        group.set(id, {
          value: value.value,
          order: typeof value.order === 'number' ? value.order : 0,
        });
      }
    }
  }
  for (const {
    parts: [name, id, slot, field],
    value,
  } of edits) {
    if (!slot || !Object.hasOwn(groups, name)) continue;
    const row = groups[name as Collection].get(id);
    if (!row) continue;
    if (slot === 'order' && typeof value === 'number') row.order = value;
    if (slot === 'field' && field !== undefined && Array.isArray(value)) {
      if (!isSafeKey(field)) throw fail('INVALID_LAYER_EDIT');
      if (value.length) row.value[field] = value[0];
      else delete row.value[field];
    }
  }
  for (const name of NAMES) {
    const result = [...groups[name]]
      .sort(
        ([aid, a], [bid, b]) =>
          a.order - b.order || (aid < bid ? -1 : aid > bid ? 1 : 0),
      )
      .map(([, r]) => r.value);
    if (name === 'files') {
      const nativeObj = isRecord(node.native) ? node.native : undefined;
      const configObj = isRecord(nativeObj?.config)
        ? nativeObj.config
        : undefined;
      const editorObj = isRecord(configObj?.editor)
        ? configObj.editor
        : undefined;
      if (
        result.length ||
        editorObj?.files ||
        edits.some(({parts}) => parts[0] === 'files')
      ) {
        node.native = withFiles(nativeObj ?? {}, result);
      }
    } else {
      board[name] = result;
    }
  }
  return node;
}
