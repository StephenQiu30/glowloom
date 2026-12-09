import * as Y from 'yjs';
import type {CanvasGraphShape, CanvasSnapshot} from '../../types/model.js';
import type {RecoveryField} from '../../types/recovery.js';
import type {
  CommittedState,
  RecoveryRecord,
  RecoverySelection,
  RecoverySource,
  SemanticIntent,
} from '../../types/session.js';
import {canonicalJson} from '../document/canonical.js';
import {readCanvasDocument} from '../document/model.js';
import {unbase64} from '../protocol/binary.js';
import {applyReadableIntents, readIntent, trackIntents} from './intents.js';

const copy = <T>(value: T): T => structuredClone(value);
const equal = (a: unknown, b: unknown): boolean =>
  canonicalJson(a) === canonicalJson(b);
export const intentKey = (
  intent: Pick<SemanticIntent, 'collection' | 'id' | 'field'>,
): string => JSON.stringify([intent.collection, intent.id, intent.field]);
const fail = (code: string): Error => new Error(code);
const cell = (value: unknown): {exists: boolean; value?: unknown} =>
  value === undefined ? {exists: false} : {exists: true, value: copy(value)};

function snapshotOf<G extends CanvasGraphShape>(
  initial: CommittedState,
): CanvasSnapshot<G> {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, unbase64(initial.update));
    return readCanvasDocument<G>(doc);
  } finally {
    doc.destroy();
  }
}

/** A device-local atomic handoff, never a binary replay into a different epoch. */
export function archiveRecovery<G extends CanvasGraphShape = CanvasGraphShape>(
  record: RecoveryRecord<G>,
  initial: CommittedState,
): RecoveryRecord<G> {
  if (record.inFlight || record.control) throw fail('ORIGINAL_UNCONFIRMED');
  const sources = copy(record.recoverySources ?? []);
  const privateInput =
    record.sealed ||
    record.pending.length ||
    record.intents.length ||
    Object.keys(record.forms).length ||
    Object.keys(record.textDrafts).length;
  const attemptSource = sources.find(
    source => source.id === record.recoverySelection?.sourceId,
  );
  const selectedKeys = new Set(
    record.recoverySelection?.mappings.map(mapping => mapping.targetKey) ?? [],
  );
  const onlySelectedAttempt =
    attemptSource &&
    record.sealed &&
    !Object.keys(record.forms).length &&
    !Object.keys(record.textDrafts).length &&
    (record.sealed.intents ?? []).every(intent =>
      selectedKeys.has(intentKey(intent)),
    );
  if (onlySelectedAttempt) {
    attemptSource.lastAttempt = {
      scope: copy(record.scope),
      confirmed: copy(record.confirmed),
      sealed: copy(record.sealed!),
      forms: copy(record.forms),
      textDrafts: copy(record.textDrafts),
    };
  } else if (privateInput) {
    if (sources.length >= 16) throw fail('RECOVERY_SOURCE_BUDGET');
    const sealed = copy(
      record.sealed ?? {
        reason: 'EXPLICIT_RECOVERY',
        snapshot: record.snapshot,
        inFlight: null,
        pending: record.pending,
        intents: record.intents,
      },
    );
    sealed.intents ??= copy([...record.inFlightIntents, ...record.intents]);
    if (!sealed.intents.length && record.pending.length) {
      sealed.intents = trackIntents(
        [],
        snapshotOf(record.confirmed),
        sealed.snapshot,
        record.generation,
      );
    }
    sources.push({
      id: crypto.randomUUID(),
      generation: record.generation,
      scope: copy(record.scope),
      confirmed: copy(record.confirmed),
      sealed,
      forms: copy(record.forms),
      textDrafts: copy(record.textDrafts),
      textGenerations: {},
      locations: {},
    });
  }
  return {
    version: 2,
    generation: record.generation + 1,
    scope: {...record.scope, epoch: initial.epoch},
    confirmed: copy(initial),
    inFlight: null,
    acceptedReceipt: null,
    recoverySources: sources,
    recoverySelection: null,
    intents: [],
    inFlightIntents: [],
    automaticReplayAttempts: 0,
    pending: [],
    snapshot: snapshotOf<G>(initial),
    sealed: null,
    forms: {},
    textDrafts: {},
    control: null,
    updatedAt: Date.now(),
  };
}

/** Immutable review values are compared again immediately before applying a selection. */
export function recoveryFields<G extends CanvasGraphShape = CanvasGraphShape>(
  source: RecoverySource<G>,
  current: CanvasSnapshot<G>,
): RecoveryField[] {
  const retained: SemanticIntent[] = source.sealed.intents ?? [];
  const present = new Set([
    ...current.graph.nodes.map(node => `nodes:${node.id}`),
    ...current.graph.connections.map(edge => `connections:${edge.id}`),
  ]);
  // Later private edits cannot resurrect an entity created by a write that
  // may be applied only under its original review.
  const reviewCreations = new Set(
    retained
      .filter(
        intent =>
          intent.originalOnly &&
          intent.field === 'entity' &&
          !intent.before.exists &&
          intent.after.exists,
      )
      .map(intent => `${intent.collection}:${intent.id}`)
      .filter(identity => !present.has(identity)),
  );
  const intents = new Map<string, SemanticIntent>(
    retained
      .filter(intent => {
        if (
          intent.originalOnly ||
          reviewCreations.has(`${intent.collection}:${intent.id}`)
        ) {
          return false;
        }
        if (intent.collection !== 'connections' || !intent.after.exists) {
          return true;
        }
        const edge = intent.after.value as {
          fromNodeId?: string;
          toNodeId?: string;
        };
        return ![edge?.fromNodeId, edge?.toNodeId].some(
          id => id && reviewCreations.has(`nodes:${id}`),
        );
      })
      .map(intent => [intentKey(intent), copy(intent)]),
  );
  for (const [id, document] of Object.entries(source.textDrafts)) {
    if (reviewCreations.has(`nodes:${id}`)) continue;
    const identity = {
      collection: 'nodes' as const,
      id,
      field: 'textDocument',
    };
    intents.set(intentKey(identity), {
      ...identity,
      generation: source.textGenerations?.[id] ?? source.generation,
      before: readIntent(source.sealed.snapshot, identity),
      after: cell(document),
    });
  }
  for (const [id, form] of Object.entries(source.forms)) {
    if (reviewCreations.has(`nodes:${id}`)) continue;
    const identity = {collection: 'nodes' as const, id, field: 'form'};
    intents.set(intentKey(identity), {
      ...identity,
      generation: source.generation,
      before: cell(undefined),
      after: cell(form),
    });
  }
  return [...intents.values()].map(intent => {
    const targetId = source.locations[intent.id] ?? intent.id;
    const target = {...intent, id: targetId};
    const alive = current.graph.nodes.some(node => node.id === targetId);
    return {
      ...intent,
      key: intentKey(intent),
      targetId,
      current:
        intent.field === 'form' ? cell(undefined) : readIntent(current, target),
      copyRequired:
        intent.collection === 'nodes' &&
        intent.after.exists &&
        (!alive || intent.field === 'entity'),
    };
  });
}

function remapNode(
  node: Record<string, unknown>,
  locations: Record<string, string>,
  alive: Set<string>,
): Record<string, unknown> {
  const result = copy(node);
  const nodeId = String(node.id);
  result.id = locations[nodeId] ?? nodeId;
  if (typeof result.parentId === 'string' && result.parentId) {
    const parent = locations[result.parentId] ?? result.parentId;
    if (!alive.has(parent)) delete result.parentId;
    else result.parentId = parent;
  }
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    if (
      item.type === 'mention' &&
      item.attrs &&
      typeof item.attrs === 'object'
    ) {
      const attrs = item.attrs as Record<string, unknown>;
      if (typeof attrs.id === 'string') {
        const old = attrs.id;
        if (locations[old]) attrs.id = locations[old];
        else if (old.startsWith('canvas:') && locations[old.slice(7)]) {
          attrs.id = 'canvas:' + locations[old.slice(7)];
        }
      }
    }
    if (Array.isArray(item.content)) item.content.forEach(visit);
  };
  const textDoc = result.textDocument as {content?: unknown} | undefined;
  visit(textDoc?.content);
  return result;
}

export function planRecovery<G extends CanvasGraphShape = CanvasGraphShape>(
  source: RecoverySource<G>,
  current: CanvasSnapshot<G>,
  selected: RecoveryField[],
  allocations: Record<string, string> = {},
): {
  snapshot: CanvasSnapshot<G>;
  forms: Record<string, unknown>;
  selection: RecoverySelection;
} {
  if (!selected.length) throw fail('RECOVERY_SELECTION_EMPTY');
  const actual = new Map<string, RecoveryField>(
    recoveryFields(source, current).map(field => [field.key, field]),
  );
  const keys = new Set<string>();
  for (const chosen of selected) {
    const field = actual.get(chosen.key);
    if (
      keys.has(chosen.key) ||
      !field ||
      field.generation !== chosen.generation ||
      !equal(field.after, chosen.after) ||
      !equal(field.current, chosen.current) ||
      field.targetId !== chosen.targetId
    ) {
      throw fail('RECOVERY_REVIEW_CHANGED');
    }
    if (field.copyRequired && !chosen.copyNode) {
      throw fail('RECOVERY_COPY_REQUIRED');
    }
    keys.add(chosen.key);
  }
  const snapshot = copy(current);
  const locations = copy(source.locations);
  const mappings: RecoverySelection['mappings'] = [];
  const forms: Record<string, unknown> = {};
  const copied = new Set<string>();
  const retainedNodes: ({id: string; textDocument?: unknown} & Record<
    string,
    unknown
  >)[] = [];
  for (const chosen of selected) {
    const field = actual.get(chosen.key)!;
    if (field.copyRequired && !copied.has(field.id)) {
      const node = source.sealed.snapshot.graph.nodes.find(
        value => value.id === field.id,
      );
      if (!node) throw fail('RECOVERY_NODE_UNAVAILABLE');
      locations[field.id] = allocations[field.id] ?? crypto.randomUUID();
      copied.add(field.id);
      const retained = copy(node) as {
        id: string;
        textDocument?: unknown;
      } & Record<string, unknown>;
      if (source.textDrafts[field.id]) {
        retained.textDocument = copy(source.textDrafts[field.id]);
      }
      retainedNodes.push(retained);
    }
  }
  const alive = new Set([
    ...snapshot.graph.nodes.map(node => node.id),
    ...retainedNodes.map(node => locations[node.id] ?? node.id),
  ]);
  (snapshot.graph.nodes as unknown[]).push(
    ...retainedNodes.map(node => remapNode(node, locations, alive)),
  );
  const changes: SemanticIntent[] = [];
  for (const chosen of selected) {
    const field = actual.get(chosen.key)!;
    const targetId = locations[field.id] ?? field.id;
    let targetKey: string;
    if (field.field === 'form') {
      if (!alive.has(targetId)) throw fail('RECOVERY_TARGET_DELETED');
      forms[targetId] = copy(field.after.value);
      targetKey = JSON.stringify([
        'nodes',
        targetId,
        copied.has(field.id) ? 'entity' : 'form',
      ]);
    } else if (copied.has(field.id) && field.collection === 'nodes') {
      targetKey = JSON.stringify(['nodes', targetId, 'entity']);
    } else {
      const intent: SemanticIntent = {...field, id: targetId};
      if (field.collection === 'connections' && field.after.exists) {
        intent.id =
          allocations['connection:' + field.id] ?? crypto.randomUUID();
        locations['connection:' + field.id] = intent.id;
        intent.after = copy(field.after);
        const edge = intent.after.value as Record<string, string>;
        edge.id = intent.id;
        for (const name of ['fromNodeId', 'toNodeId']) {
          const original = edge[name];
          const id =
            original === undefined
              ? undefined
              : (locations[original] ?? original);
          if (id === undefined || !alive.has(id)) {
            throw fail('RECOVERY_TARGET_DELETED');
          }
          edge[name] = id;
        }
      }
      changes.push(intent);
      targetKey = intentKey(intent);
    }
    mappings.push({
      targetKey,
      sourceKeys: [{key: field.key, generation: field.generation}],
    });
  }
  return {
    snapshot: applyReadableIntents(snapshot, changes),
    forms,
    selection: {sourceId: source.id, updateId: null, mappings, locations},
  };
}

/** Only the original accepted batch can release its selected generations. */
export function settleRecovery<G extends CanvasGraphShape = CanvasGraphShape>(
  sources: RecoverySource<G>[],
  selection: RecoverySelection,
  unapplied: SemanticIntent[],
  verified: boolean,
): RecoverySource<G>[] {
  const result = copy(sources);
  const source = result.find(value => value.id === selection.sourceId);
  if (!source || !verified) return result;
  const lost = new Set(unapplied.map(intentKey));
  const clear = new Set<string>();
  for (const mapping of selection.mappings) {
    if (lost.has(mapping.targetKey)) continue;
    for (const original of mapping.sourceKeys) {
      const field = recoveryFields(source, source.sealed.snapshot).find(
        value => value.key === original.key,
      );
      if (field?.generation === original.generation) clear.add(original.key);
    }
  }
  source.sealed.intents = (source.sealed.intents ?? []).filter(
    intent => !clear.has(intentKey(intent)),
  );
  for (const id of Object.keys(source.textDrafts)) {
    if (clear.has(JSON.stringify(['nodes', id, 'textDocument']))) {
      delete source.textDrafts[id];
    }
  }
  for (const id of Object.keys(source.forms)) {
    if (clear.has(JSON.stringify(['nodes', id, 'form']))) {
      delete source.forms[id];
    }
  }
  source.locations = {...source.locations, ...selection.locations};
  return result;
}
