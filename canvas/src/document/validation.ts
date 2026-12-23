import * as Y from 'yjs';
import type {CanvasRestoration} from '../../types/model.js';
import {
  NODE_FIELDS,
  copy,
  equal,
  fail,
  isRecord,
  root,
} from './model-primitives.js';

export interface CanvasInspection {
  containers: Record<string, string>;
  properties: unknown;
  restoration: unknown;
  nodes: Record<string, Record<string, unknown>>;
  connections: Record<string, Record<string, unknown>>;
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
