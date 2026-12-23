import * as Y from 'yjs';
import {digest} from './admission.js';
import {isRecord, runtimeFail} from './binding.js';

function isPositionRef(
  value: unknown,
): value is {client: number; clock: number} {
  return (
    isRecord(value) &&
    typeof value.client === 'number' &&
    typeof value.clock === 'number'
  );
}

export interface DecodedBaselineIndex {
  readonly structs: ReturnType<typeof Y.decodeUpdate>['structs'];
  readonly garbage: Map<number, [number, number][]>;
  readonly removedParents: Set<string>;
  readonly stateVector: Uint8Array;
  readonly known: Map<number, number>;
}

const BASELINE_CACHE_MAX = 16;
// A large drag normally produces a different head every time. Do not pin
// sixteen generations of decoded rich text and bindings in the runtime.
const MAX_CACHED_STATE_BYTES = 512 * 1024;
const baselineIndexCache = new Map<string, DecodedBaselineIndex>();

export function decodeBaselineIndex(
  state: Uint8Array,
  doc: Y.Doc,
): DecodedBaselineIndex {
  const key = state.byteLength <= MAX_CACHED_STATE_BYTES ? digest(state) : '';
  const cached = key && baselineIndexCache.get(key);
  if (cached) {
    // Refresh LRU order.
    baselineIndexCache.delete(key);
    baselineIndexCache.set(key, cached);
    return cached;
  }
  let baseline: ReturnType<typeof Y.decodeUpdate>;
  try {
    baseline = Y.decodeUpdate(state);
  } catch {
    throw runtimeFail('INVALID_UPDATE');
  }
  const garbage = new Map<number, [number, number][]>();
  const removedParents = new Set<string>();
  for (const item of baseline.structs) {
    if (item instanceof Y.GC) {
      const ranges = garbage.get(item.id.client) ?? [];
      ranges.push([item.id.clock, item.id.clock + item.length]);
      garbage.set(item.id.client, ranges);
    } else if (
      item instanceof Y.Item &&
      item.content instanceof Y.ContentDeleted
    ) {
      removedParents.add(`${item.id.client}:${item.id.clock}`);
    }
  }
  const stateVector = Y.encodeStateVector(doc);
  const known = Y.decodeStateVector(stateVector);
  const entry: DecodedBaselineIndex = {
    structs: baseline.structs,
    garbage,
    removedParents,
    stateVector,
    known,
  };
  if (!key) return entry;
  baselineIndexCache.set(key, entry);
  if (baselineIndexCache.size > BASELINE_CACHE_MAX) {
    const oldest = baselineIndexCache.keys().next().value;
    if (oldest !== undefined) baselineIndexCache.delete(oldest);
  }
  return entry;
}

// Garbage-collected subtrees identify deleted container lifetimes in the public
// update encoding. Deleted characters within a live XmlText remain Items and
// continue to support concurrent insertion/deletion; never inspect doc.store.
export function rejectDeletedTargets(
  baseline: DecodedBaselineIndex,
  incoming: ReturnType<typeof Y.decodeUpdate>,
): void {
  const rangeCount = [...incoming.ds.clients.values()].reduce(
    (sum, ranges) => sum + ranges.length,
    0,
  );
  if (incoming.structs.length + rangeCount > 20000) {
    throw runtimeFail('UPDATE_TOO_COMPLEX');
  }
  const {garbage, removedParents, known} = baseline;
  const overlaps = (client: number, start: number, end: number): boolean => {
    const ranges = garbage.get(client) ?? [];
    let low = 0;
    let high = ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const range = ranges[middle];
      if (!range) break;
      if (range[1] <= start) low = middle + 1;
      else high = middle;
    }
    const candidate = ranges[low];
    return candidate !== undefined && candidate[0] < end;
  };
  const deleted = (id: unknown): boolean =>
    isPositionRef(id) && overlaps(id.client, id.clock, id.clock + 1);
  for (const struct of incoming.structs) {
    if (!(struct instanceof Y.Item)) continue;
    const parent: unknown = struct.parent;
    if (
      struct.id.clock + struct.length > (known.get(struct.id.client) ?? 0) &&
      (deleted(parent) ||
        (isPositionRef(parent) &&
          removedParents.has(`${parent.client}:${parent.clock}`)) ||
        deleted(struct.origin) ||
        deleted(struct.rightOrigin))
    ) {
      throw runtimeFail('TARGET_DELETED');
    }
  }
  // Delete sets in state-vector deltas are cumulative. Already committed
  // tombstones are idempotent, not evidence of a new stale edit. Missing clocks
  // are separately rejected by AdmissionGate.requireIntegrated.
}
