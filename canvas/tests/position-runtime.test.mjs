import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import * as Y from 'yjs';
import {PositionRuntime} from '../dist/modules/runtime/engine/positions.js';
import {canonicalJson} from '../dist/document/canonical.js';
import {
  createCanvasDocument,
  readCanvasDocument,
} from '../dist/document/model.js';
import {digest} from '../dist/modules/runtime/engine/admission.js';

function setup(t) {
  const doc = createCanvasDocument({
    title: '位置',
    graph: {
      schemaVersion: 2,
      nodes: [0, 1].map(x => ({
        id: randomUUID(),
        type: 'text',
        position: {x, y: 1},
        parentId: null,
      })),
      connections: [],
    },
  });
  const nodes = [...doc.getMap('canvas').get('nodes').values()];
  const head = {
    documentId: randomUUID(),
    epoch: randomUUID(),
    writerTerm: '1',
    commitSeq: '0',
    checkpointId: randomUUID(),
    graphHash: digest(canonicalJson(readCanvasDocument(doc))),
  };
  const state = Y.encodeStateAsUpdate(doc);
  const engine = new PositionRuntime();
  t.after(() => {
    doc.destroy();
    engine.clear();
  });
  const hydrate = () =>
    engine.materialize({...head, tail: [], warm: true}, state);
  assert.equal(hydrate().ready, true);
  const update = fn => {
    let bytes;
    doc.once('update', v => {
      bytes = v;
    });
    doc.transact(fn);
    return [
      {
        ...head,
        updateId: randomUUID(),
        nextId: randomUUID(),
        payloadHash: digest(bytes),
      },
      bytes,
    ];
  };
  return {doc, nodes, head, state, engine, hydrate, update};
}
const move = (entry, x) =>
  entry.set('placement', {position: {x, y: 24.75}, parentId: null});

test('pure positions preserve the exact canonical graph, including replay from a cold checkpoint', t => {
  const {doc, nodes, head, state, engine, update} = setup(t);
  const tail = [];
  for (let i = 1; i <= 5; i++) {
    const [request, bytes] = update(() => {
      move(nodes[0], -i);
      move(nodes[1], i + 1);
    });
    const result = engine.prepare(request, bytes);
    assert.equal(result.moves.length, 2);
    assert.equal(
      result.graphHash,
      digest(canonicalJson(readCanvasDocument(doc))),
    );
    assert.equal(engine.prepare(request, bytes).moves, undefined);
    // Uncommitted candidates are inaccessible under another transaction ID.
    assert.equal(
      engine.prepare({...request, checkpointId: randomUUID()}, bytes).moves,
      undefined,
    );
    head.checkpointId = request.nextId;
    head.commitSeq = String(i);
    head.graphHash = result.graphHash;
    tail.push(Buffer.from(bytes).toString('base64'));
  }
  engine.clear();
  const rebuilt = engine.materialize({...head, tail, warm: false}, state);
  assert.equal(
    rebuilt.state,
    Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
  );
  assert.throws(() =>
    engine.materialize({...head, tail: tail.slice(1), warm: false}, state),
  );
});

test('mixed, reparented, hidden, malformed or missing-clock updates never enter the position path', t => {
  for (const kind of [
    'title',
    'parent',
    'hidden',
    'deleted',
    'corrupt',
    'gap',
    'trailing',
    'hash',
  ]) {
    const {nodes, doc, engine, update} = setup(t);
    if (kind === 'gap') move(nodes[1], 9);
    const [request, bytes] = update(() => {
      move(nodes[0], 42);
      if (kind === 'title') doc.getMap('canvas').set('title', 'changed');
      if (kind === 'parent')
        nodes[0].set('placement', {
          position: {x: 1, y: 2},
          parentId: randomUUID(),
        });
      if (kind === 'hidden')
        nodes[0].set('placement', {
          position: {x: 1, y: 2, z: 3},
          parentId: null,
        });
      if (kind === 'deleted')
        doc
          .getMap('canvas')
          .get('nodes')
          .delete(nodes[1].get('data').get('id'));
    });
    const input =
      kind === 'corrupt'
        ? bytes.slice(0, -1)
        : kind === 'trailing'
          ? Buffer.concat([bytes, Buffer.from([0])])
          : bytes;
    request.payloadHash = kind === 'hash' ? '0'.repeat(64) : digest(input);
    assert.equal(engine.prepare(request, input).moves, undefined, kind);
  }
});

test('coalesced rapid moves keep all clocks and apply the final value for each node', t => {
  const {state, doc, nodes, head, update, engine} = setup(t);
  const edits = [];
  for (let i = 1; i <= 16; i++) {
    const [, delta] = update(() => move(nodes[i % 2], i + 10));
    edits.push(delta);
  }
  const bytes = Y.mergeUpdates(edits);
  const request = {
    ...head,
    updateId: randomUUID(),
    nextId: randomUUID(),
    payloadHash: digest(bytes),
  };
  const result = engine.prepare(request, bytes);
  assert.equal(result.moves?.length, 2);
  assert.equal(
    result.graphHash,
    digest(canonicalJson(readCanvasDocument(doc))),
  );
  const cold = engine.materialize(
    {
      ...head,
      graphHash: result.graphHash,
      commitSeq: '1',
      checkpointId: request.nextId,
      tail: [Buffer.from(bytes).toString('base64')],
    },
    state,
  );
  assert.equal(
    cold.state,
    Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
  );
});

test('checkpoints fold the position clocks relative to the original binary across restarts', t => {
  const {doc, nodes, engine, update, head, state} = setup(t);
  for (let i = 1; i <= 7; i++) {
    const [request, delta] = update(() => move(nodes[i % 2], 42 + i));
    const checkpoint = i % 3 === 0;
    const result = engine.prepare({...request, checkpoint}, delta);
    assert.equal(!!result.folded, checkpoint);
    assert.equal(engine.prepare(request, delta).missing, true);
    head.commitSeq = String(i);
    head.checkpointId = result.nextId;
    head.graphHash = result.graphHash;
    if (checkpoint) {
      assert.ok(result.folded.length < state.length);
      assert.equal(
        result.foldedHash,
        digest(Buffer.from(result.folded, 'base64')),
      );
      engine.clear();
      const rebuilt = engine.materialize(
        {...head, warm: true, tail: [result.folded]},
        state,
      );
      assert.equal(
        rebuilt.state,
        Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
      );
    }
  }
});

test('an authorized live head can extend its index without supplying a graph or reviving an eviction', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {engine, head, state, nodes, update} = setup(t);
  const keep = {...head, retainOnly: true};
  t.mock.timers.tick(80000);
  assert.throws(() => engine.materialize(keep, state));
  assert.equal(engine.materialize(keep).ready, true);
  t.mock.timers.tick(45000);
  const [request, bytes] = update(() => move(nodes[0], 57));
  const applied = engine.prepare(request, bytes);
  assert.equal(applied.moves.length, 1);
  assert.equal(engine.materialize(keep).ready, false);
  const next = {
    ...keep,
    checkpointId: request.nextId,
    commitSeq: '1',
    graphHash: applied.graphHash,
  };
  t.mock.timers.tick(90000);
  assert.equal(engine.materialize({...next, epoch: randomUUID()}).ready, false);
  assert.equal(engine.materialize({...next, writerTerm: '2'}).ready, false);
  t.mock.timers.tick(30001);
  assert.equal(engine.materialize(next).ready, false);
});
