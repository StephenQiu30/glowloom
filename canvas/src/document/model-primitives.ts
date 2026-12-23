import * as Y from 'yjs';
import {canonicalJson} from './canonical.js';

export type JsonRecord = Record<string, unknown>;

export const copy = <T>(value: T): T => structuredClone(value);
export const fail = (code: string): Error =>
  Object.assign(new Error(code), {code});
export const EMPTY_TEXT = {
  type: 'doc',
  content: [{type: 'paragraph'}],
} as const;

export const ROOT_FIELDS = new Set([
  'modelVersion',
  'title',
  'properties',
  'nodes',
  'connections',
  'restoration',
]);

export const NODE_FIELDS = new Set([
  'data',
  'placement',
  'size',
  'order',
  'body',
  'documentPresent',
  'parameters',
]);

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function mapFromObject(value: JsonRecord): Y.Map<unknown> {
  return new Y.Map(Object.entries(copy(value)));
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

export const equal = (a: unknown, b: unknown): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    canonicalJson(jsonValue(a)) === canonicalJson(jsonValue(b)));

export function validateRestoration(value: unknown): void {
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

export function root(doc: Y.Doc): Y.Map<unknown> {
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
