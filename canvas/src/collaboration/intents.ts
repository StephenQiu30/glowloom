import type {CanvasGraphShape, CanvasSnapshot} from '../../types/model.js';
import type {SemanticIntent} from '../../types/session.js';
import {canonicalJson, sameJson} from '../document/canonical.js';

type JsonRecord = Record<string, unknown>;
type IntentCell = {exists: boolean; value?: unknown};

const copy = <T>(value: T): T => structuredClone(value);
const cell = (value: unknown, exists = value !== undefined): IntentCell =>
  exists ? {exists: true, value: copy(value)} : {exists: false};
const equal = (left: unknown, right: unknown): boolean =>
  canonicalJson(left) === canonicalJson(right);
const key = (
  value: Pick<SemanticIntent, 'collection' | 'id' | 'field'>,
): string => JSON.stringify([value.collection, value.id, value.field]);

const PAIRS: Record<string, string[]> = {
  placement: ['position', 'parentId'],
  size: ['width', 'height'],
};
const FIELDS = [
  'title',
  'placement',
  'size',
  'zIndex',
  'parameters',
  'references',
  'textDocument',
  // The formal Go DTO stores fixed media/configuration in one shared native
  // value. Keep its semantic intent at the same atomic boundary for recovery.
  'native',
] as const;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const nodeMap = <G extends CanvasGraphShape>(
  snapshot: CanvasSnapshot<G>,
  slots?: readonly number[],
): Map<string, JsonRecord> =>
  new Map(
    (slots
      ? slots.map(i => snapshot.graph.nodes[i]!)
      : snapshot.graph.nodes
    ).map(node => [node.id, node as unknown as JsonRecord]),
  );

const edgeMap = <G extends CanvasGraphShape>(
  snapshot: CanvasSnapshot<G>,
): Map<string, JsonRecord> =>
  new Map(
    snapshot.graph.connections.map(edge => [
      edge.id,
      edge as unknown as JsonRecord,
    ]),
  );

function nodeCell(node: JsonRecord | undefined, field: string): IntentCell {
  if (!node) return cell(undefined);
  if (field === 'entity') return cell(node);
  if (field.startsWith('value:')) {
    const name = field.slice(6);
    const params = isRecord(node.parameters) ? node.parameters : undefined;
    const values = isRecord(params?.values) ? params.values : {};
    return cell(values[name], Object.hasOwn(values, name));
  }
  const pairFields = PAIRS[field];
  if (pairFields) {
    return cell(
      Object.fromEntries(
        pairFields
          .filter(name => Object.hasOwn(node, name))
          .map(name => [name, node[name]]),
      ),
    );
  }
  if (!(FIELDS as readonly string[]).includes(field)) {
    throw new Error('INVALID_SEMANTIC_FIELD');
  }
  return cell(node[field], Object.hasOwn(node, field));
}

export function readIntent<G extends CanvasGraphShape>(
  snapshot: CanvasSnapshot<G>,
  intent: Pick<SemanticIntent, 'collection' | 'id' | 'field'>,
): IntentCell {
  if (intent.collection === 'canvas' && intent.field === 'title') {
    return cell(snapshot.title);
  }
  if (intent.collection === 'nodes') {
    return nodeCell(
      snapshot.graph.nodes.find(n => n.id === intent.id) as
        JsonRecord | undefined,
      intent.field,
    );
  }
  if (intent.collection === 'connections' && intent.field === 'entity') {
    return cell(snapshot.graph.connections.find(e => e.id === intent.id));
  }
  throw new Error('INVALID_SEMANTIC_FIELD');
}

function setOwn(target: JsonRecord, field: string, value: IntentCell): void {
  if (value.exists) {
    Object.defineProperty(target, field, {
      value: copy(value.value),
      configurable: true,
      enumerable: true,
      writable: true,
    });
  } else {
    delete target[field];
  }
}

function writeNode(node: JsonRecord, field: string, value: IntentCell): void {
  const pairFields = PAIRS[field];
  if (pairFields) {
    const pairValue = isRecord(value.value) ? value.value : {};
    for (const name of pairFields) {
      setOwn(
        node,
        name,
        value.exists
          ? cell(pairValue[name], Object.hasOwn(pairValue, name))
          : cell(undefined),
      );
    }
  } else if (field.startsWith('value:')) {
    const params = isRecord(node.parameters)
      ? node.parameters
      : (node.parameters = {values: {}});
    const values = isRecord(params.values)
      ? params.values
      : (params.values = {});
    setOwn(values, field.slice(6), value);
  } else {
    if (!(FIELDS as readonly string[]).includes(field)) {
      throw new Error('INVALID_SEMANTIC_FIELD');
    }
    setOwn(node, field, value);
  }
}

/** Readable private intent only; the live editor must separately validate and explicitly choose what to submit. */
export function applyReadableIntents<G extends CanvasGraphShape>(
  snapshot: CanvasSnapshot<G>,
  intents: SemanticIntent[],
): CanvasSnapshot<G> {
  const result = copy(snapshot);
  for (const intent of intents) {
    if (intent.collection === 'canvas' && intent.field === 'title') {
      if (intent.after.exists && typeof intent.after.value === 'string') {
        result.title = intent.after.value;
      }
      continue;
    }
    if (intent.collection !== 'nodes' && intent.collection !== 'connections') {
      throw new Error('INVALID_SEMANTIC_FIELD');
    }
    const values = result.graph[intent.collection] as unknown as JsonRecord[];
    const index = values.findIndex(value => value.id === intent.id);
    if (intent.field === 'entity') {
      if (!intent.after.exists) {
        if (index >= 0) values.splice(index, 1);
      } else if (index >= 0) {
        values[index] = copy(intent.after.value) as JsonRecord;
      } else {
        values.push(copy(intent.after.value) as JsonRecord);
      }
    } else if (intent.collection === 'nodes' && index >= 0) {
      const target = values[index];
      if (target) writeNode(target, intent.field, intent.after);
    } else if (intent.collection !== 'nodes') {
      throw new Error('INVALID_SEMANTIC_FIELD');
    }
  }
  return result;
}

/** Coalesces semantic local changes independently of the immutable binary queue and remote rendering. */
export function trackIntents<G extends CanvasGraphShape>(
  previous: SemanticIntent[],
  before: CanvasSnapshot<G>,
  after: CanvasSnapshot<G>,
  generation: number,
  change?: {field?: 'placement' | 'size'; slots: readonly number[]},
): SemanticIntent[] {
  const pending = new Map<string, SemanticIntent>(
    previous.map(intent => [key(intent), copy(intent)]),
  );
  const track = (
    collection: SemanticIntent['collection'],
    id: string,
    field: string,
    prior: IntentCell,
    next: IntentCell,
  ): void => {
    if (equal(prior, next)) return;
    const identity = {collection, id, field};
    const old = pending.get(key(identity));
    const intent: SemanticIntent = {
      ...identity,
      before: old?.before ?? prior,
      after: next,
      generation,
    };
    if (equal(intent.before, intent.after)) pending.delete(key(identity));
    else pending.set(key(identity), intent);
  };
  track('canvas', '', 'title', cell(before.title), cell(after.title));
  // Only verified row readers supply slots. Continue coalescing
  // whole entities when a node has not yet been confirmed by the server.
  const oldNodes = nodeMap(before, change?.slots);
  const newNodes = nodeMap(after, change?.slots);
  for (const id of new Set([...oldNodes.keys(), ...newNodes.keys()])) {
    const old = oldNodes.get(id);
    const next = newNodes.get(id);
    if (old === next || (!change?.field && old && next && sameJson(old, next)))
      continue;
    const identity = {collection: 'nodes' as const, id, field: 'entity'};
    const entity = pending.get(key(identity));
    if (!old || !next || entity) {
      if (equal(cell(old), cell(next))) continue;
      let baseline = entity?.before ?? cell(old);
      if (!entity && old) {
        const image = copy(old);
        for (const intent of pending.values()) {
          if (intent.collection === 'nodes' && intent.id === id) {
            writeNode(image, intent.field, intent.before);
          }
        }
        baseline = cell(image);
      }
      for (const [entryKey, intent] of pending) {
        if (intent.collection === 'nodes' && intent.id === id) {
          pending.delete(entryKey);
        }
      }
      if (!equal(baseline, cell(next))) {
        pending.set(key(identity), {
          ...identity,
          before: baseline,
          after: cell(next),
          generation,
        });
      }
      continue;
    }
    if (change?.field) {
      track(
        'nodes',
        id,
        change.field,
        nodeCell(old, change.field),
        nodeCell(next, change.field),
      );
      continue;
    }
    for (const field of FIELDS) {
      if (
        field === 'parameters' &&
        old.type === 'config' &&
        next.type === 'config'
      ) {
        const oldParams = isRecord(old.parameters) ? old.parameters : undefined;
        const nextParams = isRecord(next.parameters)
          ? next.parameters
          : undefined;
        const oldValues = isRecord(oldParams?.values) ? oldParams.values : {};
        const nextValues = isRecord(nextParams?.values)
          ? nextParams.values
          : {};
        for (const name of new Set([
          ...Object.keys(oldValues),
          ...Object.keys(nextValues),
        ])) {
          track(
            'nodes',
            id,
            'value:' + name,
            nodeCell(old, 'value:' + name),
            nodeCell(next, 'value:' + name),
          );
        }
      } else {
        track('nodes', id, field, nodeCell(old, field), nodeCell(next, field));
      }
    }
  }
  if (before.graph.connections === after.graph.connections)
    return [...pending.values()];
  const oldEdges = edgeMap(before);
  const newEdges = edgeMap(after);
  for (const id of new Set([...oldEdges.keys(), ...newEdges.keys()])) {
    const old = oldEdges.get(id);
    const next = newEdges.get(id);
    if (old === next || (old && next && sameJson(old, next))) continue;
    track('connections', id, 'entity', cell(old), cell(next));
  }
  return [...pending.values()];
}

/** Exact ACK prefix bookkeeping. Acceptance of bytes is not proof a competing single-value intent prevailed. */
export function acknowledgeIntents<G extends CanvasGraphShape>(
  pending: SemanticIntent[],
  frozen: SemanticIntent[],
  confirmed: CanvasSnapshot<G>,
): {pending: SemanticIntent[]; unapplied: SemanticIntent[]} {
  const accepted = new Map<string, SemanticIntent>(
    frozen.map(intent => [key(intent), intent]),
  );
  const latest = new Map<string, SemanticIntent>(
    pending.map(intent => [key(intent), intent]),
  );
  const unapplied = frozen
    .filter(intent => {
      const newer = latest.get(key(intent));
      const actual = readIntent(confirmed, intent);
      if (
        intent.collection === 'nodes' &&
        intent.field === 'textDocument' &&
        actual.exists
      ) {
        return false;
      }
      if (
        intent.field === 'entity' &&
        !intent.before.exists &&
        intent.after.exists &&
        actual.exists
      ) {
        return false;
      }
      return (
        !(newer && newer.generation > intent.generation) &&
        !equal(actual, intent.after)
      );
    })
    .map(intent => ({
      ...copy(intent),
      actual: readIntent(confirmed, intent),
    }));
  const remaining = pending
    .filter(intent => {
      const prefix = accepted.get(key(intent));
      return !prefix || intent.generation > prefix.generation;
    })
    .map(intent =>
      accepted.has(key(intent))
        ? {...copy(intent), before: readIntent(confirmed, intent)}
        : copy(intent),
    );
  return {pending: remaining, unapplied};
}
