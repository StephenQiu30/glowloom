import * as Y from 'yjs';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';

export type LayoutRow = Record<string, unknown>;
export type Point = {x: number; y: number};
export type Dimensions = {width: number; height: number};

export type Replacements = {
  field: 'size' | 'placement';
  roots: Y.ID[];
  client: number;
  start: number;
  end: number;
  origins: Set<string>;
};

const MAX_POSITIONS = 32;
const MAX_SIZES = 100;

const invalid = () => new RuntimeError('INVALID_POSITION_CHECKPOINT', true);

export const isLayoutRow = (v: unknown): v is LayoutRow =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export function parsePoint(value: unknown): Point {
  if (
    !isLayoutRow(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.x !== 'number' ||
    typeof value.y !== 'number' ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y)
  )
    throw invalid();
  return {x: value.x, y: value.y};
}

export function parseDimensions(value: unknown): Dimensions {
  if (
    !isLayoutRow(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.width !== 'number' ||
    typeof value.height !== 'number' ||
    !(value.width >= 40 && value.width <= 2000) ||
    !(value.height >= 40 && value.height <= 2000)
  )
    throw invalid();
  return {width: value.width, height: value.height};
}

export function exactDeletions(
  clients: Map<number, {clock: number; len: number}[]>,
  origins: Set<string>,
): boolean {
  const remaining = new Set(origins);
  for (const [client, ranges] of clients) {
    for (const range of ranges) {
      if (range.len < 1 || range.len > remaining.size) return false;
      for (let i = 0; i < range.len; i++)
        if (!remaining.delete(client + '/' + (range.clock + i))) return false;
    }
  }
  return remaining.size === 0;
}

// Only contiguous assignments from one writer are eligible. Every origin
// must be removed once, and each replacement chain has one terminal value.
export function parseLayoutReplacements(
  bytes: Uint8Array,
): Replacements | undefined {
  const decoded = Y.decodeUpdate(bytes);
  const first = decoded.structs[0];
  if (!first || decoded.structs.length > MAX_SIZES) return;
  let field: Replacements['field'] | undefined;
  const {client, clock: start} = first.id;
  const origins = new Set<string>();
  const roots: Y.ID[] = [];
  let end = start;
  for (const item of decoded.structs) {
    if (
      !(item instanceof Y.Item) ||
      !(item.content instanceof Y.ContentAny) ||
      item.length !== 1 ||
      !item.origin ||
      item.rightOrigin ||
      item.id.client !== client ||
      item.id.clock !== end ||
      (item.origin.client === client && item.origin.clock >= end)
    )
      return;
    const value: unknown = item.content.getContent()[0];
    if (!isLayoutRow(value)) return;
    field ??= Object.hasOwn(value, 'position') ? 'placement' : 'size';
    if (field === 'placement') {
      if (
        decoded.structs.length > MAX_POSITIONS ||
        Object.keys(value).some(k => k !== 'position' && k !== 'parentId') ||
        (value.parentId !== undefined && value.parentId !== null)
      )
        return;
      parsePoint(value.position);
    } else if (
      Object.hasOwn(value, 'width') &&
      Object.hasOwn(value, 'height')
    ) {
      parseDimensions(value);
    } else return;
    if (item.origin.client !== client || item.origin.clock < start)
      roots.push(item.origin);
    origins.add(item.origin.client + '/' + item.origin.clock);
    end++;
  }
  if (
    !field ||
    !roots.length ||
    (field === 'size' && roots.length !== decoded.structs.length) ||
    origins.size !== decoded.structs.length ||
    !exactDeletions(decoded.ds.clients, origins)
  )
    return;
  return {field, roots, client, start, end, origins};
}
