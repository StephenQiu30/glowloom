import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import * as Y from 'yjs';
import {PositionRuntime} from '../dist/modules/runtime/engine/positions.js';
import {RuntimeService} from '../dist/modules/runtime/runtime.service.js';
import {canonicalJson} from '../dist/document/canonical.js';
import {
  createCanvasDocument,
  readCanvasDocument,
} from '../dist/document/model.js';
import {digest} from '../dist/modules/runtime/engine/admission.js';

function setup(t, count = 2, fields = {}) {
  const doc = createCanvasDocument({
    title: '位置',
    graph: {
      schemaVersion: 2,
      nodes: Array.from({length: count}, (_, x) => ({
        id: randomUUID(),
        type: 'text',
        position: {x, y: 1},
        parentId: null,
        ...fields,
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

test('the first drag after editing content uses the exact prepared head without reloading the document', async t => {
  const service = new RuntimeService({maxConcurrent: 1});
  const doc = new Y.Doc();
  t.after(() => {
    service.onModuleDestroy();
    doc.destroy();
  });
  const id = randomUUID(),
    documentId = randomUUID();
  const input = {
    documentId,
    epoch: randomUUID(),
    writerTerm: '1',
    commitSeq: '0',
    document: {
      id: documentId,
      project_id: randomUUID(),
      name: '文本',
      schema_version: 1,
      operation_version: 1,
      revision: '1',
      permissions: {read: true, write: true},
      edges: [],
      nodes: [
        {
          id,
          node_type: 'text',
          node_action: 'resource',
          title: '参考',
          x: 0,
          y: 0,
          parent_id: null,
          z_index: 0,
          content_version: '1',
          config: {text: '初始'},
        },
      ],
    },
  };
  const original = await service.compute('initialize', input);
  Y.applyUpdate(doc, Buffer.from(original.state, 'base64'));
  const entry = doc.getMap('canvas').get('nodes').get(id);
  const vector = Y.encodeStateVector(doc);
  entry.get('data').set('title', '景别');
  const bytes = Y.encodeStateAsUpdate(doc, vector);
  const request = {
    ...input,
    state: original.state,
    graphHash: original.graphHash,
    updateId: randomUUID(),
    payloadHash: digest(bytes),
  };
  const legacy = await service.compute('prepare', request, bytes);
  assert.equal(legacy.positionCheckpointId, undefined);
  const checkpointId = randomUUID();
  const response = await service.compute(
    'prepare',
    {...request, positionCheckpointId: checkpointId},
    bytes,
  );
  assert.equal(response.positionCheckpointId, checkpointId);
  assert.equal(response.projection.nodes[0].title, '景别');
  const head = {
    documentId,
    epoch: input.epoch,
    writerTerm: '1',
    commitSeq: '1',
    graphHash: response.graphHash,
    checkpointId,
  };
  let change;
  doc.once('update', bytes => {
    change = bytes;
  });
  move(entry, 200);
  const drag = {
    ...head,
    updateId: randomUUID(),
    payloadHash: digest(change),
    nextId: randomUUID(),
  };
  for (const mismatch of [
    {checkpointId: randomUUID()},
    {commitSeq: '0'},
    {graphHash: original.graphHash},
  ]) {
    const refused = await service.compute(
      'preparePositions',
      {...drag, ...mismatch},
      change,
    );
    assert.equal(refused.missing, true);
  }
  const accepted = await service.compute('preparePositions', drag, change);
  assert.deepEqual(accepted.moves, [
    {id, before: {x: 0, y: 0}, after: {x: 200, y: 24.75}},
  ]);
  assert.equal(
    accepted.graphHash,
    digest(canonicalJson(readCanvasDocument(doc))),
  );
});

test('a same-node retry proves the accepted baseline under both concurrent clock orders', t => {
  for (const writer of [51, 53])
    for (const mode of [
      'valid',
      'wrong baseline',
      'different target',
      'different intent',
    ]) {
      const {doc, engine, nodes, state, update, head} = setup(t);
      const other = new Y.Doc();
      Y.applyUpdate(other, state);
      doc.clientID = 52;
      other.clientID = writer;
      const node = other
        .getMap('canvas')
        .get('nodes')
        .get(nodes[0].get('data').get('id'));
      const edits = [];
      other.on('update', (u, origin) => {
        if (origin !== 'peer') edits.push(u);
      });
      move(node, 77);
      const [first, delta] = update(() => move(nodes[0], 32));
      const accepted = engine.prepare(first, delta);
      Object.assign(head, {
        graphHash: accepted.graphHash,
        commitSeq: '1',
        checkpointId: first.nextId,
      });
      Y.applyUpdate(other, delta, 'peer');
      const request = bytes => ({
        ...head,
        updateId: randomUUID(),
        nextId: randomUUID(),
        payloadHash: digest(bytes),
      });
      assert.equal(
        engine.prepare({...request(edits[0]), checkGuard: true}, edits[0])
          .guardTargets.length,
        1,
      );
      const second =
        mode === 'different target'
          ? other
              .getMap('canvas')
              .get('nodes')
              .get(nodes[1].get('data').get('id'))
          : node;
      move(second, mode === 'wrong baseline' ? 42 : 32);
      move(second, mode === 'different intent' ? 66 : 77);
      const bytes = Y.mergeUpdates(edits);
      const r = engine.prepare(request(bytes), bytes);
      if (mode === 'valid') {
        assert.deepEqual(
          r.moves?.map(m => [m.before.x, m.after.x]),
          [[32, 77]],
        );
        assert.equal(
          r.graphHash,
          digest(canonicalJson(readCanvasDocument(other))),
        );
        Y.applyUpdate(doc, bytes);
        assert.deepEqual(
          Y.encodeStateAsUpdate(doc),
          Y.encodeStateAsUpdate(other),
        );
      } else assert.deepEqual(r, {});
      other.destroy();
    }
});

test('reading stale guard targets never consumes, integrates or advances the index', t => {
  const {nodes, engine, update, head} = setup(t, 2, {
    type: 'video',
    width: 160,
    height: 100,
  });
  for (const op of [
    () => nodes[0].set('size', {width: 160, height: 90}),
    () => move(nodes[1], 65),
  ]) {
    const [request, bytes] = update(op);
    const checked = engine.prepare({...request, checkGuard: true}, bytes);
    assert.equal(checked.graphHash, head.graphHash);
    assert.equal(checked.moves, undefined);
    assert.equal(checked.sizes, undefined);
    assert.equal(checked.guardTargets.length, 1);
    assert.deepEqual(
      engine.prepare({...request, checkGuard: true}, bytes),
      checked,
    );
    const accepted = engine.prepare(
      {...request, updateId: randomUUID(), nextId: randomUUID()},
      bytes,
    );
    assert.deepEqual(
      (accepted.moves ?? accepted.sizes).map(m => m.id),
      checked.guardTargets,
    );
    Object.assign(head, {
      graphHash: accepted.graphHash,
      commitSeq: String(+head.commitSeq + 1),
      checkpointId: accepted.nextId,
    });
    assert.deepEqual(engine.prepare({...request, checkGuard: true}, bytes), {
      missing: true,
    });
  }
});

test('a media fit and subsequent moves share a verifiable, replayable head', t => {
  const {doc, nodes, head, state, engine, update} = setup(t, 101, {
    type: 'image',
    width: 160,
    height: 100,
  });
  const [fit, bytes] = update(() => {
    for (const entry of nodes.slice(0, 100))
      entry.set('size', {width: 160, height: 90.125});
  });
  const sized = engine.prepare(fit, bytes);
  assert.equal(sized.moves, undefined);
  assert.equal(sized.sizes?.length, 100);
  assert.deepEqual(sized.sizes[0], {
    id: nodes[0].get('data').get('id'),
    before: {width: 160, height: 100},
    after: {width: 160, height: 90.125},
  });
  assert.equal(sized.graphHash, digest(canonicalJson(readCanvasDocument(doc))));
  Object.assign(head, {
    checkpointId: fit.nextId,
    graphHash: sized.graphHash,
    commitSeq: '1',
  });
  const [drag, delta] = update(() => move(nodes[0], 499));
  const moved = engine.prepare({...drag, checkpoint: true}, delta);
  assert.equal(moved.moves?.length, 1);
  assert.equal(moved.sizes, undefined);
  assert.equal(moved.graphHash, digest(canonicalJson(readCanvasDocument(doc))));
  engine.clear();
  const cold = engine.materialize(
    {
      ...head,
      checkpointId: drag.nextId,
      graphHash: moved.graphHash,
      commitSeq: '2',
      tail: [moved.folded],
      warm: true,
    },
    state,
  );
  const replay = new Y.Doc();
  Y.applyUpdate(replay, Buffer.from(cold.state, 'base64'));
  assert.deepEqual(readCanvasDocument(replay), readCanvasDocument(doc));
  replay.destroy();
});

test('the sparse fit path excludes all other field shapes, growth, parents and oversized batches', t => {
  for (const [fields, write] of [
    [{type: 'text'}, node => node.set('size', {width: 160, height: 80})],
    [
      {parentId: randomUUID()},
      node => node.set('size', {width: 160, height: 80}),
    ],
    [{height: undefined}, node => node.set('size', {width: 160, height: 80})],
    [{}, node => node.set('size', {width: 160, height: 100})],
    [{}, node => node.set('size', {width: 161, height: 80})],
    [{}, node => node.set('size', {width: 160, height: 0})],
    [{}, node => node.set('size', {height: 80})],
    [{}, node => node.set('size', {height: 80, width: 160, x: 2})],
    [{}, node => node.set('placement', {height: 80, width: 160})],
    [
      {},
      node => {
        node.set('size', {width: 160, height: 80});
        move(node, 200);
      },
    ],
    [
      {},
      (_, entries) => {
        for (const n of entries) n.set('size', {width: 160, height: 80});
      },
    ],
    [
      {},
      (_, entries) => {
        for (const n of entries.slice(0, 33)) move(n, 201);
      },
    ],
  ]) {
    const {nodes, engine, update} = setup(t, 101, {
      type: 'video',
      width: 160,
      height: 100,
      ...fields,
    });
    const [request, delta] = update(() => write(nodes[0], nodes));
    assert.deepEqual(engine.prepare(request, delta), {});
  }
});

test('moving across cached hash prefixes matches complete canonical bytes', t => {
  const {doc, head, engine, update} = setup(t, 1100);
  const rows = readCanvasDocument(doc).graph.nodes;
  const nodes = rows.map(row => doc.getMap('canvas').get('nodes').get(row.id));
  for (const indices of [[1099], [512], [1024, 511], [0], [1023, 1025]]) {
    const [request, bytes] = update(() => {
      for (const i of indices) move(nodes[i], -i - 0.25);
    });
    const result = engine.prepare(request, bytes);
    assert.equal(result.moves.length, indices.length);
    assert.equal(
      result.graphHash,
      digest(canonicalJson(readCanvasDocument(doc))),
    );
    head.checkpointId = request.nextId;
    head.commitSeq = String(Number(head.commitSeq) + 1);
    head.graphHash = result.graphHash;
  }
});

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
  const hot = engine.materialize({...head, tail, warm: true}, state);
  assert.equal(hot.ready, true);
  assert.throws(() =>
    engine.materialize({...head, tail: tail.slice(1), warm: true}, state),
  );
  assert.throws(() =>
    engine.materialize({...head, tail, warm: true}, new Uint8Array([1])),
  );
  engine.clear();
  const rebuilt = engine.materialize({...head, tail, warm: false}, state);
  assert.equal(hot.state, rebuilt.state);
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
      const hot = engine.materialize(
        {...head, warm: true, tail: [result.folded]},
        state,
      );
      engine.clear();
      const rebuilt = engine.materialize(
        {...head, warm: true, tail: [result.folded]},
        state,
      );
      assert.equal(hot.state, rebuilt.state);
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
