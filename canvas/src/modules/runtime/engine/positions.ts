import {createHash} from 'node:crypto';
import * as Y from 'yjs';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';
import {canonicalJson} from '../../../document/canonical.js';
import {validateCanvasRoots} from '../../../document/canvas-roots.js';
import {readCanvasDocument} from '../../../document/model.js';
import {digest} from './admission.js';
import {decodeBinary} from './candidate.js';

type Row = Record<string, unknown>;
type Point = {x: number; y: number};
type Move = {id: string; before: Point; after: Point};
type Binding = {
  documentId: string;
  epoch: string;
  writerTerm: string;
  commitSeq: string;
  checkpointId: string;
  graphHash: string;
};
export type PositionResult = {
  ready?: boolean;
  missing?: boolean;
  folded?: string;
  foldedHash?: string;
  moves?: Move[];
  state?: string;
  graphHash?: string;
  updateId?: string;
  payloadHash?: string;
  nextId?: string;
};
const invalid = () => new RuntimeError('INVALID_POSITION_CHECKPOINT', true);
const isRow = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const decimal = (v: unknown): v is string =>
  typeof v === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(v);
function check(v: unknown): asserts v is Binding & Row {
  if (
    !isRow(v) ||
    !uuid(v.documentId) ||
    !uuid(v.epoch) ||
    !uuid(v.checkpointId) ||
    !decimal(v.writerTerm) ||
    !decimal(v.commitSeq) ||
    typeof v.graphHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(v.graphHash)
  )
    throw invalid();
}
const key = (v: Binding) =>
  [
    v.documentId,
    v.epoch,
    v.writerTerm,
    v.commitSeq,
    v.checkpointId,
    v.graphHash,
  ].join('/');
const blockSize = 32;
const maxState = 8 << 20;
const maxPositions = 32;
const maxDelta = 8192;
const maxFolded = 512 << 10;
const maxTail = 128;
const maxRetained = 8 << 20;
const maxEntries = 4;

function point(value: unknown): Point {
  if (
    !isRow(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.x !== 'number' ||
    typeof value.y !== 'number' ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y)
  )
    throw invalid();
  return {x: value.x, y: value.y};
}

// Preserve the canonical SHA-256 contract. Cache the immutable prefix
// (including connections), then serialize only changed nodes. Hashing still
// streams the canonical suffix, without decoding other nodes or their text.
class PlacementIndex {
  private readonly prefix;
  private readonly suffix;
  private readonly blocks: Buffer[] = [];
  private readonly nodes: Row[];
  private readonly encoded: string[];
  private readonly byId = new Map<string, number>();
  constructor(
    readonly doc: Y.Doc,
    public bytes: number,
    readonly anchorVector: Uint8Array,
    readonly anchorBytes: number,
  ) {
    const snapshot = readCanvasDocument(doc);
    this.nodes = snapshot.graph.nodes;
    this.nodes.forEach((n, i) => this.byId.set(String(n.id), i));
    this.encoded = this.nodes.map(canonicalJson);
    const empty = canonicalJson({
      ...snapshot,
      graph: {...snapshot.graph, nodes: []},
    });
    const marker = '"nodes":[]';
    const start = empty.indexOf(marker);
    if (start < 0 || start !== empty.lastIndexOf(marker)) throw invalid();
    const offset = start + marker.length - 1;
    this.prefix = createHash('sha256').update(empty.slice(0, offset));
    this.suffix = empty.slice(offset);
    for (let i = 0; i < this.nodes.length; i += blockSize) this.rebuild(i);
  }
  private rebuild(i: number) {
    const start = i - (i % blockSize);
    this.blocks[start / blockSize] = Buffer.from(
      (start ? ',' : '') +
        this.encoded.slice(start, start + blockSize).join(','),
    );
  }
  hash() {
    const hash = this.prefix.copy();
    for (const b of this.blocks) hash.update(b);
    return hash.update(this.suffix).digest('hex');
  }
  private moved(target: unknown, keys: Set<string | null>): Move {
    if (!(target instanceof Y.Map) || keys.size !== 1 || !keys.has('placement'))
      throw invalid();
    const node = target as Y.Map<unknown>;
    const data = node.get('data');
    const id: unknown = data instanceof Y.Map ? data.get('id') : undefined;
    const entries = this.doc.getMap('canvas').get('nodes');
    if (!uuid(id) || !(entries instanceof Y.Map) || entries.get(id) !== target)
      throw invalid();
    const index = this.byId.get(id);
    if (index === undefined) throw invalid();
    const old = this.nodes[index];
    const placement = node.get('placement');
    // Parent changes need the general dependency checks. Refuse omitted,
    // additional, or non-coordinate properties even on a valid placement.
    if (
      !old ||
      !isRow(placement) ||
      Object.keys(placement).some(k => k !== 'position' && k !== 'parentId') ||
      Object.hasOwn(old, 'parentId') !== Object.hasOwn(placement, 'parentId') ||
      old.parentId !== placement.parentId ||
      (old.parentId !== undefined && old.parentId !== null)
    )
      throw invalid();
    const before = point(old.position);
    const after = point(placement.position);
    if (before.x === after.x && before.y === after.y) throw invalid();
    const next = {...old, position: after};
    this.nodes[index] = next;
    this.encoded[index] = canonicalJson(next);
    this.rebuild(index);
    return {id, before, after};
  }
  apply(bytes: Uint8Array, batch: Replacements): Move[] {
    let observed: Y.Transaction | undefined;
    let echo: Uint8Array | undefined;
    this.doc.once('update', (update, _origin, _doc, tx) => {
      observed = tx;
      echo = update;
    });
    Y.applyUpdate(this.doc, bytes);
    // A merge can replace a placement several times. Yjs compacts the
    // intermediate items into deleted ranges during integration. Check all
    // clocks, all deletes and the number of live targets, not just the echo.
    if (
      !observed ||
      !echo ||
      observed.changed.size !== batch.targets ||
      (observed.beforeState.get(batch.client) ?? 0) !== batch.start ||
      observed.afterState.get(batch.client) !== batch.end ||
      !exactDeletions(observed.deleteSet.clients, batch.origins) ||
      (!Buffer.from(echo).equals(bytes) &&
        !Buffer.from(Y.mergeUpdates([bytes, new Uint8Array([0, 0])])).equals(
          bytes,
        ))
    )
      throw invalid();
    const moves: Move[] = [];
    for (const [target, fields] of observed.changed)
      moves.push(this.moved(target, fields));
    this.bytes += bytes.byteLength;
    return moves;
  }
}

type Replacements = {
  client: number;
  start: number;
  end: number;
  targets: number;
  origins: Set<string>;
};
function exactDeletions(
  clients: Map<number, {clock: number; len: number}[]>,
  origins: Set<string>,
) {
  const remaining = new Set(origins);
  for (const [client, ranges] of clients) {
    for (const range of ranges) {
      if (range.len < 1 || range.len > maxPositions) return false;
      for (let i = 0; i < range.len; i++)
        if (!remaining.delete(client + '/' + (range.clock + i))) return false;
    }
  }
  return remaining.size === 0;
}

// Only contiguous assignments from one writer are eligible. Every origin
// must be removed once, and each replacement chain has one terminal value.
function replacements(bytes: Uint8Array): Replacements | undefined {
  const decoded = Y.decodeUpdate(bytes);
  const first = decoded.structs[0];
  if (!first || decoded.structs.length > maxPositions) return;
  const {client, clock: start} = first.id;
  const origins = new Set<string>();
  let targets = 0;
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
    if (
      !isRow(value) ||
      Object.keys(value).some(k => k !== 'position' && k !== 'parentId') ||
      (value.parentId !== undefined && value.parentId !== null)
    )
      return;
    point(value.position);
    if (item.origin.client !== client || item.origin.clock < start) targets++;
    origins.add(item.origin.client + '/' + item.origin.clock);
    end++;
  }
  if (
    !targets ||
    origins.size !== decoded.structs.length ||
    !exactDeletions(decoded.ds.clients, origins)
  )
    return;
  return {client, start, end, targets, origins};
}

// A candidate consumes its base and is only addressable by a fresh server ID
// after the store commits it. A race, rejection, eviction or restart cannot
// publish a speculative result. A miss delegates to the durable path.
export class PositionRuntime {
  private readonly entries = new Map<
    string,
    {index: PlacementIndex; timer: NodeJS.Timeout}
  >();
  private take(k: string) {
    const entry = this.entries.get(k);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(k);
    return entry.index;
  }
  clear() {
    for (const k of this.entries.keys()) this.take(k)?.doc.destroy();
  }
  private idleTimer(k: string) {
    return setTimeout(() => this.take(k)?.doc.destroy(), 120000).unref();
  }
  private retain(k: string) {
    const entry = this.entries.get(k);
    if (!entry) return false;
    // Keep the expiry separate from eviction order: an idle editor must
    // not displace a more recently written canvas.
    clearTimeout(entry.timer);
    entry.timer = this.idleTimer(k);
    return true;
  }
  private remember(k: string, index: PlacementIndex) {
    this.take(k)?.doc.destroy();
    this.entries.set(k, {index, timer: this.idleTimer(k)});
    let total = 0;
    for (const entry of this.entries.values()) total += entry.index.bytes;
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= maxEntries && total <= maxRetained) break;
      const removed = this.take(oldest);
      if (removed) {
        total -= removed.bytes;
        removed.doc.destroy();
      }
    }
  }
  materialize(v: unknown, state?: Uint8Array): PositionResult {
    check(v);
    const k = key(v);
    if (v.retainOnly === true) {
      if (state?.byteLength || v.warm || v.tail) throw invalid();
      return {ready: this.retain(k)};
    }
    if (
      !state?.byteLength ||
      state.byteLength > maxState ||
      !Array.isArray(v.tail) ||
      v.tail.length > maxTail
    )
      throw invalid();
    if (v.warm && !v.tail.length && this.retain(k)) return {ready: true};
    const doc = new Y.Doc();
    let retained = false;
    try {
      Y.applyUpdate(doc, state);
      // The first delta may summarize earlier placements. Retain the
      // vector before replay so later checkpoints still use the same base.
      const anchorVector = Y.encodeStateVector(doc);
      for (const [i, update] of v.tail.entries())
        Y.applyUpdate(
          doc,
          decodeBinary(update, i === 0 ? maxFolded : maxDelta),
        );
      validateCanvasRoots(doc);
      const full = v.tail.length ? Y.encodeStateAsUpdate(doc) : state;
      if (full.byteLength > maxState) throw invalid();
      const index = new PlacementIndex(
        doc,
        full.byteLength,
        anchorVector,
        state.byteLength,
      );
      if (index.hash() !== v.graphHash) throw invalid();
      if (v.warm === true) {
        this.remember(k, index);
        retained = true;
      }
      return {
        ready: retained,
        ...(v.tail.length ? {state: Buffer.from(full).toString('base64')} : {}),
      };
    } finally {
      if (!retained) doc.destroy();
    }
  }
  prepare(v: unknown, bytes?: Uint8Array): PositionResult {
    check(v);
    if (
      !uuid(v.updateId) ||
      !uuid(v.nextId) ||
      v.nextId === v.checkpointId ||
      !bytes?.length ||
      bytes.length > maxDelta ||
      digest(bytes) !== v.payloadHash
    )
      return {};
    let batch;
    try {
      batch = replacements(bytes);
    } catch {
      return {};
    }
    if (!batch) return {};
    const index = this.take(key(v));
    if (!index) return {missing: true};
    try {
      const moves = index.apply(bytes, batch);
      const graphHash = index.hash();
      // Fold obsolete placement clocks without re-encoding the unchanged
      // graph. A checkpoint stays relative to its immutable full owner.
      const folded =
        v.checkpoint === true
          ? Y.encodeStateAsUpdate(index.doc, index.anchorVector)
          : undefined;
      if (folded) {
        if (folded.byteLength > maxFolded) throw invalid();
        index.bytes = index.anchorBytes + folded.byteLength;
      }
      this.remember(
        key({
          ...v,
          commitSeq: String(BigInt(v.commitSeq) + 1n),
          checkpointId: v.nextId,
          graphHash,
        }),
        index,
      );
      return {
        moves,
        ...(folded
          ? {
              folded: Buffer.from(folded).toString('base64'),
              foldedHash: digest(folded),
            }
          : {}),
        graphHash,
        updateId: v.updateId,
        payloadHash: v.payloadHash,
        nextId: v.nextId,
      };
    } catch {
      index.doc.destroy();
      return {};
    }
  }
}
