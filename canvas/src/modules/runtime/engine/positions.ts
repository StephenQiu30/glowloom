import {createHash, type Hash} from 'node:crypto';
import * as Y from 'yjs';
import {RuntimeError} from '../../../common/errors/runtime.errors.js';
import {canonicalJson} from '../../../document/canonical.js';
import {validateCanvasRoots} from '../../../document/canvas-roots.js';
import {readCanvasDocument} from '../../../document/model.js';
import {digest} from './admission.js';
import {decodeBinary} from './candidate.js';
import {projectTextEdit, textTransaction, type TextEdit} from './text-edit.js';

type Row = Record<string, unknown>;
type Point = {x: number; y: number};
type Dimensions = {width: number; height: number};
type Change<T> = {id: string; before: T; after: T};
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
  guardTargets?: string[];
  folded?: string;
  foldedHash?: string;
  moves?: Change<Point>[];
  sizes?: Change<Dimensions>[];
  text?: TextEdit;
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
const blocksPerPrefix = 16;
const maxState = 8 << 20;
const maxPositions = 32;
const maxSizes = 100;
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

function dimensions(value: unknown): Dimensions {
  if (
    !isRow(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.width !== 'number' ||
    typeof value.height !== 'number' ||
    !(value.width >= 40 && value.width <= 2000) ||
    !(value.height >= 40 && value.height <= 2000)
  )
    throw invalid();
  return {width: value.width, height: value.height};
}

// Each prefix is the SHA-256 state before a group of blocks. A placement
// only invalidates subsequent states. Hash the exact remaining canonical
// bytes, without changing the durable hash format or retaining old versions.
class PlacementIndex {
  private readonly prefixes: Hash[];
  private readonly suffix;
  private readonly blocks: Buffer[] = [];
  private readonly nodes: Row[];
  private readonly encoded: string[];
  private readonly byId = new Map<string, number>();
  private readonly connected = new Set<string>();
  constructor(
    readonly doc: Y.Doc,
    public bytes: number,
    readonly anchorVector: Uint8Array,
    readonly anchorBytes: number,
    readonly anchorHash: string,
    readonly tailHashes: string[],
    snapshot = readCanvasDocument(doc),
  ) {
    this.nodes = snapshot.graph.nodes.slice();
    for (const edge of snapshot.graph.connections as Row[]) {
      this.connected.add(String(edge.fromNodeId));
      this.connected.add(String(edge.toNodeId));
    }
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
    this.prefixes = [createHash('sha256').update(empty.slice(0, offset))];
    this.suffix = empty.slice(offset);
    for (let i = 0; i < this.nodes.length; i += blockSize) this.rebuild(i);
  }
  private rebuild(i: number) {
    const start = i - (i % blockSize);
    const keep = Math.floor(start / blockSize / blocksPerPrefix) + 1;
    if (this.prefixes.length > keep) this.prefixes.length = keep;
    this.blocks[start / blockSize] = Buffer.from(
      (start ? ',' : '') +
        this.encoded.slice(start, start + blockSize).join(','),
    );
  }
  hash() {
    const last = this.prefixes.length - 1;
    const hash = this.prefixes[last]!.copy();
    for (let i = last * blocksPerPrefix; i < this.blocks.length; i++) {
      hash.update(this.blocks[i]!);
      if ((i + 1) % blocksPerPrefix === 0) this.prefixes.push(hash.copy());
    }
    return hash.update(this.suffix).digest('hex');
  }
  private rootNode(target: unknown) {
    if (!(target instanceof Y.Map)) throw invalid();
    const node = target as Y.Map<unknown>;
    const data = node.get('data');
    const id: unknown = data instanceof Y.Map ? data.get('id') : undefined;
    const entries = this.doc.getMap('canvas').get('nodes');
    if (!uuid(id) || !(entries instanceof Y.Map) || entries.get(id) !== target)
      throw invalid();
    const index = this.byId.get(id);
    if (index === undefined) throw invalid();
    const old = this.nodes[index];
    if (!old || (old.parentId !== undefined && old.parentId !== null))
      throw invalid();
    return {node, id, index, old};
  }
  private updateRow(index: number, next: Row) {
    this.nodes[index] = next;
    this.encoded[index] = canonicalJson(next);
  }
  private moved({node, id, index, old}: IndexedNode): Change<Point> {
    const placement = node.get('placement');
    // Parent changes need the general dependency checks. Refuse omitted,
    // additional, or non-coordinate properties even on a valid placement.
    if (
      !isRow(placement) ||
      Object.keys(placement).some(k => k !== 'position' && k !== 'parentId') ||
      Object.hasOwn(old, 'parentId') !== Object.hasOwn(placement, 'parentId') ||
      old.parentId !== placement.parentId
    )
      throw invalid();
    const before = point(old.position);
    const after = point(placement.position);
    if (before.x === after.x && before.y === after.y) throw invalid();
    this.updateRow(index, {...old, position: after});
    return {id, before, after};
  }
  private fitted({node, id, index, old}: IndexedNode): Change<Dimensions> {
    if (old.type !== 'image' && old.type !== 'video') throw invalid();
    const before = dimensions({width: old.width, height: old.height});
    const after = dimensions(node.get('size'));
    if (
      after.width > before.width ||
      after.height > before.height ||
      (after.width === before.width && after.height === before.height)
    )
      throw invalid();
    this.updateRow(index, {...old, ...after});
    return {id, before, after};
  }
  // Only a stale gesture needs this look-up. Resolve the original items in
  // the committed document before consuming it. This observation can support
  // an early rejection, never an acceptance.
  guardTargets(batch: Replacements) {
    if (Y.getState(this.doc.store, batch.client) !== batch.start)
      throw invalid();
    const ids = new Set<string>();
    for (const origin of batch.roots) {
      const item = Y.getItem(this.doc.store, origin);
      if (
        !(item instanceof Y.Item) ||
        item.parentSub !== batch.field ||
        (item.deleted
          ? batch.field !== 'placement'
          : !(item.content instanceof Y.ContentAny) || item.length !== 1)
      )
        throw invalid();
      const {id} = this.rootNode(item.parent);
      ids.add(id);
    }
    if (ids.size !== batch.roots.length) throw invalid();
    return [...ids];
  }
  // A placement reissued after a field conflict keeps its three clocks:
  // original intent, accepted baseline (for undo), and final intent. The
  // original's predecessor has already been deleted. Exactly the current
  // placement and the first two new clocks must disappear on integration.
  private rebasedDeletions(bytes: Uint8Array, batch: Replacements) {
    if (batch.field !== 'placement' || batch.end - batch.start !== 3) return;
    const prior = Y.getItem(this.doc.store, batch.roots[0]!);
    if (!(prior instanceof Y.Item) || !prior.deleted) return;
    if (prior.parentSub !== 'placement') throw invalid();
    const {node} = this.rootNode(prior.parent);
    const live = node._map.get('placement');
    const [first, reset, last] = Y.decodeUpdate(bytes).structs;
    if (
      !live ||
      live.deleted ||
      !(live.content instanceof Y.ContentAny) ||
      !(first instanceof Y.Item) ||
      !(reset instanceof Y.Item) ||
      !(last instanceof Y.Item) ||
      !(
        Y.compareIDs(reset.origin, first.id) ||
        Y.compareIDs(reset.origin, live.id)
      ) ||
      !Y.compareIDs(last.origin, reset.id) ||
      canonicalJson(first.content.getContent()[0]) !==
        canonicalJson(last.content.getContent()[0]) ||
      canonicalJson(reset.content.getContent()[0]) !==
        canonicalJson(node.get('placement'))
    )
      throw invalid();
    return new Set(
      [live.id, first.id, reset.id].map(id => id.client + '/' + id.clock),
    );
  }
  applyText(bytes: Uint8Array) {
    const tx = textTransaction(this.doc, bytes);
    if (!tx) throw invalid();
    const {old, id, index} = this.rootNode(tx.owner);
    if (this.connected.has(id)) throw invalid();
    const edit = projectTextEdit(this.doc, tx, old);
    if (!edit) throw invalid();
    this.updateRow(index, edit.next);
    this.rebuild(index);
    this.bytes += bytes.byteLength;
    return {text: edit.text};
  }
  apply(bytes: Uint8Array, batch: Replacements) {
    const rebased = this.rebasedDeletions(bytes, batch);
    // A malformed pre-existing size could mask non-size fields in the
    // flattened projection. Inspect each original before Yjs collects it.
    if (batch.field === 'size')
      for (const id of batch.roots) {
        const item = Y.getItem(this.doc.store, id);
        if (
          !(item instanceof Y.Item) ||
          item.deleted ||
          item.parentSub !== 'size' ||
          !(item.content instanceof Y.ContentAny) ||
          item.length !== 1
        )
          throw invalid();
        dimensions(item.content.getContent()[0]);
      }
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
      this.doc.store.pendingStructs ||
      this.doc.store.pendingDs ||
      observed.changed.size !== (rebased ? 1 : batch.roots.length) ||
      (observed.beforeState.get(batch.client) ?? 0) !== batch.start ||
      observed.afterState.get(batch.client) !== batch.end ||
      !exactDeletions(observed.deleteSet.clients, rebased ?? batch.origins) ||
      (!Buffer.from(echo).equals(bytes) &&
        !Buffer.from(Y.mergeUpdates([bytes, new Uint8Array([0, 0])])).equals(
          bytes,
        ))
    )
      throw invalid();
    const moves: Change<Point>[] = [];
    const sizes: Change<Dimensions>[] = [];
    const dirty = new Set<number>();
    for (const [target, fields] of observed.changed) {
      if (fields.size !== 1 || !fields.has(batch.field)) throw invalid();
      const row = this.rootNode(target);
      if (batch.field === 'size') sizes.push(this.fitted(row));
      else moves.push(this.moved(row));
      dirty.add(Math.floor(row.index / blockSize));
    }
    for (const block of dirty) this.rebuild(block * blockSize);
    this.bytes += bytes.byteLength;
    return sizes.length ? {sizes} : {moves};
  }
}

type IndexedNode = {node: Y.Map<unknown>; id: string; index: number; old: Row};
type Replacements = {
  field: 'size' | 'placement';
  roots: Y.ID[];
  client: number;
  start: number;
  end: number;
  origins: Set<string>;
};
function exactDeletions(
  clients: Map<number, {clock: number; len: number}[]>,
  origins: Set<string>,
) {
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
function replacements(bytes: Uint8Array): Replacements | undefined {
  const decoded = Y.decodeUpdate(bytes);
  const first = decoded.structs[0];
  if (!first || decoded.structs.length > maxSizes) return;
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
    if (!isRow(value)) return;
    field ??= Object.hasOwn(value, 'position') ? 'placement' : 'size';
    if (field === 'placement') {
      if (
        decoded.structs.length > maxPositions ||
        Object.keys(value).some(k => k !== 'position' && k !== 'parentId') ||
        (value.parentId !== undefined && value.parentId !== null)
      )
        return;
      point(value.position);
    } else if (
      Object.hasOwn(value, 'width') &&
      Object.hasOwn(value, 'height')
    ) {
      dimensions(value);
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
  // Reuse the validated document while it is already decoded. The caller
  // reserves a fresh checkpoint id. A failed SQL commit can never name this
  // entry as a durable base, and it shares the usual eviction limits.
  retainPrepared(
    head: Binding,
    doc: Y.Doc,
    snapshot: ReturnType<typeof readCanvasDocument>,
    bytes: number,
    stateHash: string,
  ): boolean {
    if (!snapshot.graph.nodes.length || bytes > maxRetained) return false;
    try {
      check(head);
      const index = new PlacementIndex(
        doc,
        bytes,
        Y.encodeStateVector(doc),
        bytes,
        stateHash,
        [],
        snapshot,
      );
      if (index.hash() !== head.graphHash) return false;
      this.remember(key(head), index);
      return true;
    } catch {
      // An ineligible cache entry never rejects an otherwise valid edit.
      return false;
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
    const tail = v.tail.map((update, i) =>
      decodeBinary(update, i === 0 ? maxFolded : maxDelta),
    );
    const anchorHash = digest(state);
    const tailHashes = tail.map(bytes => digest(bytes));
    const cached = this.entries.get(k)?.index;
    // A matching projection alone can't prove identical CRDT clocks. Reuse
    // only the exact checkpoint and ordered deltas read by the Go store.
    if (
      v.warm === true &&
      cached?.anchorHash === anchorHash &&
      cached.tailHashes.length === tailHashes.length &&
      tailHashes.every((hash, i) => cached.tailHashes[i] === hash)
    ) {
      this.retain(k);
      if (!tail.length) return {ready: true};
      const full = Y.encodeStateAsUpdate(cached.doc);
      if (full.byteLength > maxState) throw invalid();
      return {ready: true, state: Buffer.from(full).toString('base64')};
    }
    const doc = new Y.Doc();
    let retained = false;
    try {
      Y.applyUpdate(doc, state);
      // The first delta may summarize earlier placements. Retain the
      // vector before replay so later checkpoints still use the same base.
      const anchorVector = Y.encodeStateVector(doc);
      for (const update of tail) Y.applyUpdate(doc, update);
      validateCanvasRoots(doc);
      const full = v.tail.length ? Y.encodeStateAsUpdate(doc) : state;
      if (full.byteLength > maxState) throw invalid();
      const index = new PlacementIndex(
        doc,
        full.byteLength,
        anchorVector,
        state.byteLength,
        anchorHash,
        tailHashes,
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
    if (v.checkGuard === true) {
      if (!batch) return {};
      const current = this.entries.get(key(v));
      if (!current) return {missing: true};
      try {
        return {
          guardTargets: current.index.guardTargets(batch),
          graphHash: v.graphHash,
          updateId: v.updateId,
          payloadHash: v.payloadHash,
          nextId: v.nextId,
        };
      } catch {
        return {};
      }
    }
    if (!batch && v.textEdits !== true) return {};
    const index = this.take(key(v));
    if (!index) return {missing: true};
    try {
      if (index.tailHashes.length >= maxTail && v.checkpoint !== true)
        throw invalid();
      const changes = batch
        ? index.apply(bytes, batch)
        : index.applyText(bytes);
      const graphHash = index.hash();
      // Fold obsolete placement clocks without re-encoding the unchanged
      // graph. A checkpoint stays relative to its immutable full owner.
      const folded =
        v.checkpoint === true
          ? Y.encodeStateAsUpdate(index.doc, index.anchorVector)
          : undefined;
      if (folded && folded.byteLength > maxFolded) throw invalid();
      const foldedHash = folded ? digest(folded) : undefined;
      if (folded && foldedHash) {
        index.bytes = index.anchorBytes + folded.byteLength;
        index.tailHashes.length = 0;
        index.tailHashes.push(foldedHash);
      } else {
        index.tailHashes.push(v.payloadHash);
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
        ...changes,
        ...(folded && foldedHash
          ? {
              folded: Buffer.from(folded).toString('base64'),
              foldedHash,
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
