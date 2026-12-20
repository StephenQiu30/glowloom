import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import {randomUUID} from 'node:crypto';
import {
  computeCandidate,
  decodeBinary,
} from '../dist/modules/runtime/engine/candidate.js';
import {startCanvasHybridServer} from '../dist/main.js';
import {digest} from '../dist/modules/runtime/engine/admission.js';
import {canonicalJson} from '../dist/document/canonical.js';
import {
  applyCanvasChanges,
  readCanvasDocument,
} from '../dist/document/model.js';
const dto = () => ({
  id: randomUUID(),
  project_id: randomUUID(),
  name: '画布',
  schema_version: 1,
  operation_version: 1,
  revision: '1',
  permissions: {read: true, write: true},
  nodes: [],
  edges: [],
});
const request = () => {
  const document = dto();
  return {
    documentId: document.id,
    epoch: randomUUID(),
    writerTerm: '1',
    commitSeq: '0',
    document,
  };
};
test('bounded binary decoding handles multi-megabyte states without regex stack overflow and rejects noncanonical base64', () => {
  const bytes = Buffer.alloc(7 * 1024 * 1024, 173);
  const encoded = bytes.toString('base64');
  assert.deepEqual(decodeBinary(encoded, 8 * 1024 * 1024), bytes);
  for (const invalid of [
    encoded + '=',
    encoded + '\n',
    'YQ',
    'YR==',
    '====',
    '-_==',
  ])
    assert.throws(
      () => decodeBinary(invalid, 8 * 1024 * 1024),
      /INVALID_UPDATE/,
    );
  assert.throws(
    () => decodeBinary(encoded, bytes.length - 1),
    /INVALID_UPDATE/,
  );
});
test('initialize normalizes adjacent rich-text atoms in Yjs without rewriting the source DTO', async () => {
  const input = request();
  const richText = {
    schemaVersion: 1,
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {type: 'text', text: '甲 '},
            {type: 'text', text: ' '},
          ],
        },
      ],
    },
  };
  input.document.nodes = [
    {
      id: randomUUID(),
      node_type: 'text',
      node_action: 'resource',
      title: '正文',
      x: 0,
      y: 0,
      parent_id: null,
      z_index: 1,
      content_version: '1',
      config: {format: 'tiptap', format_version: 1, rich_text: richText},
    },
  ];
  const original = structuredClone(input.document);
  const result = await computeCandidate('initialize', input);
  assert.deepEqual(input.document, original);
  assert.deepEqual(result.projection, original);
  const reopened = new Y.Doc();
  try {
    Y.applyUpdate(reopened, Buffer.from(result.state, 'base64'));
    const text = readCanvasDocument(reopened).graph.nodes[0].textDocument;
    assert.deepEqual(text.content.content[0].content, [
      {type: 'text', text: '甲  '},
    ]);
  } finally {
    reopened.destroy();
  }
});

test('stateless prepare binds isolated candidate to exact authority, rejects unknown roots without contaminating the baseline', async () => {
  const req = request(),
    initial = await computeCandidate('initialize', req),
    doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
    const before = readCanvasDocument(doc);
    applyCanvasChanges(doc, before, {...before, title: '共同画布'});
    const bytes = Y.encodeStateAsUpdate(doc),
      update = Buffer.from(bytes).toString('base64');
    const input = {
      ...req,
      state: initial.state,
      update,
      updateId: randomUUID(),
      payloadHash: digest(bytes),
    };
    const result = await computeCandidate('prepare', input);
    assert.equal(result.projection.name, '共同画布');
    assert.equal(result.effect, 'VISIBLE_CHANGE');
    assert.equal(result.epoch, req.epoch);
    assert.equal(result.commitSeq, '0');
    doc.getMap('evil').set('bad', true);
    const bad = Y.encodeStateAsUpdate(doc);
    await assert.rejects(
      computeCandidate('prepare', {
        ...input,
        update: Buffer.from(bad).toString('base64'),
        payloadHash: digest(bad),
      }),
    );
    assert.deepEqual(await computeCandidate('prepare', input), result);
  } finally {
    doc.destroy();
  }
});
test('HTTP serves health and the old compute routes return 404', async () => {
  const token = 'x'.repeat(32);
  const {httpAddress: origin, close} = await startCanvasHybridServer({
    token,
    maxConcurrent: 1,
    host: '127.0.0.1',
    port: 0,
    grpcAddress: '127.0.0.1:0',
  });
  try {
    const health = await fetch(`${origin}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await health.json(), {status: 'ok'});
    for (const action of ['initialize', 'prepare', 'rename', 'commands']) {
      const rejected = await fetch(`${origin}/v1/${action}`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`},
        body: JSON.stringify(request()),
      });
      assert.equal(rejected.status, 404);
    }
  } finally {
    await close();
  }
});

test('late edits targeting a deleted shared subtree are rejected, while ordinary concurrent character deletion remains mergeable', async () => {
  const req = request(),
    id = randomUUID();
  req.document.nodes = [
    {
      id,
      node_type: 'text',
      node_action: 'resource',
      title: '正文',
      x: 0,
      y: 0,
      parent_id: null,
      z_index: 1,
      content_version: '1',
      config: {text: 'AB', format: 'plain', format_version: 1},
    },
  ];
  const initial = await computeCandidate('initialize', req),
    deleted = new Y.Doc(),
    late = new Y.Doc();
  try {
    Y.applyUpdate(deleted, Buffer.from(initial.state, 'base64'));
    Y.applyUpdate(late, Buffer.from(initial.state, 'base64'));
    const before = readCanvasDocument(deleted);
    applyCanvasChanges(deleted, before, {
      ...before,
      graph: {...before.graph, nodes: []},
    });
    const updates = [];
    late.on('update', update => updates.push(update));
    late
      .getMap('canvas')
      .get('nodes')
      .get(id)
      .get('body')
      .get(0)
      .get(0)
      .insert(1, '迟到');
    const bytes = Y.mergeUpdates(updates);
    await assert.rejects(
      computeCandidate('prepare', {
        ...req,
        state: Buffer.from(Y.encodeStateAsUpdate(deleted)).toString('base64'),
        document: {...req.document, nodes: []},
        updateId: randomUUID(),
        update: Buffer.from(bytes).toString('base64'),
        payloadHash: digest(bytes),
      }),
      error => error.code === 'TARGET_DELETED',
    );
  } finally {
    deleted.destroy();
    late.destroy();
  }
});

test('ordinary character tombstones still merge a concurrent insertion into a live paragraph', async () => {
  const req = request(),
    id = randomUUID();
  req.document.nodes = [
    {
      id,
      node_type: 'text',
      node_action: 'resource',
      title: '正文',
      x: 0,
      y: 0,
      parent_id: null,
      z_index: 1,
      content_version: '1',
      config: {text: 'AB', format: 'plain', format_version: 1},
    },
  ];
  const initial = await computeCandidate('initialize', req),
    a = new Y.Doc(),
    b = new Y.Doc();
  try {
    Y.applyUpdate(a, Buffer.from(initial.state, 'base64'));
    Y.applyUpdate(b, Buffer.from(initial.state, 'base64'));
    const text = doc =>
      doc.getMap('canvas').get('nodes').get(id).get('body').get(0).get(0);
    const beforeDelete = Y.encodeStateVector(a);
    text(a).delete(0, 1);
    assert.deepEqual(Y.encodeStateVector(a), beforeDelete);
    const deletion = Y.encodeStateAsUpdate(a, beforeDelete);
    const committed = await computeCandidate('prepare', {
      ...req,
      state: initial.state,
      updateId: randomUUID(),
      update: Buffer.from(deletion).toString('base64'),
      payloadHash: digest(deletion),
    });
    assert.equal(committed.effect, 'VISIBLE_CHANGE');

    const changes = [];
    b.on('update', u => changes.push(u));
    text(b).insert(1, '并发');
    const update = Y.mergeUpdates(changes);
    const result = await computeCandidate('prepare', {
      ...req,
      commitSeq: '1',
      document: committed.projection,
      state: committed.state,
      updateId: randomUUID(),
      update: Buffer.from(update).toString('base64'),
      payloadHash: digest(update),
    });
    assert.match(
      JSON.stringify(result.projection.nodes[0].config.rich_text),
      /并发B/,
    );
  } finally {
    a.destroy();
    b.destroy();
  }
});

test('a delta after node deletion may carry already accepted tombstones without rejecting a new title', async () => {
  const req = request(),
    id = randomUUID();
  req.document.nodes = [
    {
      id,
      node_type: 'text',
      node_action: 'resource',
      title: '正文',
      x: 0,
      y: 0,
      parent_id: null,
      z_index: 1,
      content_version: '1',
      config: {text: 'AB', format: 'plain', format_version: 1},
    },
  ];
  const initial = await computeCandidate('initialize', req),
    doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
    const before = readCanvasDocument(doc);
    applyCanvasChanges(doc, before, {
      ...before,
      graph: {...before.graph, nodes: []},
    });
    const state = Y.encodeStateAsUpdate(doc),
      vector = Y.encodeStateVector(doc),
      next = readCanvasDocument(doc);
    applyCanvasChanges(doc, next, {...next, title: '删除后继续编辑'});
    const update = Y.encodeStateAsUpdate(doc, vector);
    const result = await computeCandidate('prepare', {
      ...req,
      document: {...req.document, nodes: []},
      state: Buffer.from(state).toString('base64'),
      updateId: randomUUID(),
      update: Buffer.from(update).toString('base64'),
      payloadHash: digest(update),
    });
    assert.equal(result.projection.name, '删除后继续编辑');
  } finally {
    doc.destroy();
  }
});

test('concurrent references retain both identities and receive distinct durable labels without renumbering tombstones', async () => {
  const req = request();
  req.document.nodes = [
    {
      id: randomUUID(),
      node_type: 'text',
      node_action: 'manual',
      title: '引用',
      x: 0,
      y: 0,
      z_index: 0,
      parent_id: null,
      config: {
        composer: {
          schemaVersion: 1,
          document: {type: 'doc', content: [{type: 'paragraph'}]},
          references: [],
          modelVersion: null,
          mode: null,
          params: {},
          labelState: {
            highWater: {image: 0, video: 0, audio: 0, subject: 0},
            allocations: {},
          },
        },
      },
    },
  ];
  const initial = await computeCandidate('initialize', req);
  const edits = ['a', 'b'].map(id => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
    const before = readCanvasDocument(doc),
      after = structuredClone(before);
    after.graph.nodes[0].references = [
      {
        id,
        source: {
          kind: 'pending_upload',
          clientUploadId: id,
          uploadAttemptId: id,
        },
        bindingGeneration: 1,
        mediaKind: 'image',
        role: 'reference',
        order: 0,
      },
    ];
    after.graph.nodes[0].labelState.allocations[id] = {
      labelKind: 'image',
      ordinal: 1,
    };
    after.graph.nodes[0].labelState.highWater.image = 1;
    applyCanvasChanges(doc, before, after);
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return {
      update: Buffer.from(update).toString('base64'),
      payloadHash: digest(update),
      updateId: randomUUID(),
    };
  });
  const a = await computeCandidate('prepare', {
    ...req,
    state: initial.state,
    ...edits[0],
  });
  const b = await computeCandidate('prepare', {
    ...req,
    commitSeq: '1',
    document: a.projection,
    state: a.state,
    ...edits[1],
  });
  const composer = b.projection.nodes[0].config.composer;
  assert.deepEqual(
    composer.references.map(r => r.id),
    ['a', 'b'],
  );
  assert.deepEqual(composer.labelState.allocations, {
    a: {labelKind: 'image', ordinal: 1},
    b: {labelKind: 'image', ordinal: 2},
  });
  const reopened = new Y.Doc();
  Y.applyUpdate(reopened, Buffer.from(b.state, 'base64'));
  assert.deepEqual(
    readCanvasDocument(reopened).graph.nodes[0].labelState,
    composer.labelState,
  );
  const before = readCanvasDocument(reopened),
    after = structuredClone(before);
  after.graph.nodes[0].references = [];
  after.graph.nodes[0].labelState = {
    highWater: {image: 0, video: 0, audio: 0, subject: 0},
    allocations: {},
  };
  applyCanvasChanges(reopened, before, after);
  const update = Y.encodeStateAsUpdate(reopened);
  reopened.destroy();
  const removed = await computeCandidate('prepare', {
    ...req,
    commitSeq: '2',
    document: b.projection,
    state: b.state,
    update: Buffer.from(update).toString('base64'),
    payloadHash: digest(update),
    updateId: randomUUID(),
  });
  assert.deepEqual(
    removed.projection.nodes[0].config.composer.labelState,
    composer.labelState,
  );
});

test('explicit undo creates a new shared lifetime; late edits cannot touch restored content', async () => {
  const {canvasUndoManager, applyCanvasHistory, nodeTextBinding} =
    await import('../dist/document/model.js');
  const req = request(),
    id = randomUUID();
  req.document.nodes = [
    {
      id,
      node_type: 'text',
      node_action: 'resource',
      title: 'body',
      x: 0,
      y: 0,
      z_index: 0,
      parent_id: null,
      content_version: '1',
      config: {text: 'AB', format: 'plain', format_version: 1},
    },
  ];
  const initial = await computeCandidate('initialize', req),
    doc = new Y.Doc(),
    late = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
  Y.applyUpdate(late, Buffer.from(initial.state, 'base64'));
  const manager = canvasUndoManager(doc),
    before = readCanvasDocument(doc);
  applyCanvasChanges(doc, before, {
    ...before,
    graph: {...before.graph, nodes: []},
  });
  const prepare = async (base, d, seq, extra = {}) => {
    const bytes = Y.encodeStateAsUpdate(d);
    return computeCandidate('prepare', {
      ...req,
      state: base.state,
      document: base.projection,
      commitSeq: seq,
      updateId: randomUUID(),
      update: Buffer.from(bytes).toString('base64'),
      payloadHash: digest(bytes),
      ...extra,
    });
  };
  const deleted = await prepare(initial, doc, '0');
  applyCanvasHistory(doc, manager, 'undo', {
    epoch: req.epoch,
    commitSeq: '1',
  });
  const restored = await prepare(deleted, doc, '1', {
    restorationNodes: req.document.nodes,
  });
  assert.deepEqual(restored.projection.nodes, req.document.nodes);
  nodeTextBinding(late, id).fragment.get(0).get(0).insert(1, 'late');
  await assert.rejects(
    prepare(restored, late, '2'),
    e => e.code === 'TARGET_DELETED',
  );
  manager.destroy();
  doc.destroy();
  late.destroy();
});

test('ordinary admission leaves legacy annotation labels untouched on a pure translation', async () => {
  const req = request();
  const ids = Array.from({length: 102}, () => randomUUID());
  req.document.nodes = ids.map(id => ({
    id,
    node_type: 'text',
    node_action: 'resource',
    title: id,
    x: 0,
    y: 0,
    z_index: 0,
    parent_id: null,
    config: {text: 'AB', format: 'plain', format_version: 1},
  }));
  req.document.edges = ids.slice(1).map(target => ({
    id: randomUUID(),
    edge_type: 'annotation',
    source_node_id: ids[0],
    target_node_id: target,
  }));
  const initial = await computeCandidate('initialize', req);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
    const vector = Y.encodeStateVector(doc);
    const before = readCanvasDocument(doc);
    const after = structuredClone(before);
    after.graph.nodes[0].position = {x: 120, y: 12};
    applyCanvasChanges(doc, before, after);
    const update = Y.encodeStateAsUpdate(doc, vector);
    const moved = await computeCandidate('prepare', {
      ...req,
      state: initial.state,
      updateId: randomUUID(),
      update: Buffer.from(update).toString('base64'),
      payloadHash: digest(update),
    });
    assert.equal(moved.graphHash, digest(canonicalJson(after)));
    assert.deepEqual(moved.projection.edges, initial.projection.edges);
    assert.deepEqual(
      moved.projection.nodes.map(n => n.config),
      initial.projection.nodes.map(n => n.config),
    );
  } finally {
    doc.destroy();
  }
});

test('actual editor node-reference labels survive concurrent connections and removals', async () => {
  const req = request(),
    target = randomUUID(),
    x = randomUUID(),
    y = randomUUID();
  req.document.nodes = [target, x, y].map(id => ({
    id,
    node_type: 'text',
    node_action: 'resource',
    title: id,
    x: 0,
    y: 0,
    z_index: 0,
    parent_id: null,
    config: {text: 'AB', format: 'plain', format_version: 1},
  }));
  const initial = await computeCandidate('initialize', req);
  const changes = [x, y].map(source => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
    const before = readCanvasDocument(doc),
      after = structuredClone(before),
      id = randomUUID();
    const targetNode = after.graph.nodes.find(n => n.id === target);
    targetNode.parameters = {mode: 'GENERATE'};
    targetNode.native.config.editor = {schemaVersion: 1, metadata: {}};
    after.graph.connections.push({
      id,
      fromNodeId: source,
      toNodeId: target,
      native: {
        id,
        edge_type: 'annotation',
        source_node_id: source,
        target_node_id: target,
      },
    });
    applyCanvasChanges(doc, before, after);
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return {
      updateId: randomUUID(),
      update: Buffer.from(update).toString('base64'),
      payloadHash: digest(update),
    };
  });
  const a = await computeCandidate('prepare', {
    ...req,
    state: initial.state,
    ...changes[0],
  });
  const b = await computeCandidate('prepare', {
    ...req,
    state: a.state,
    document: a.projection,
    commitSeq: '1',
    ...changes[1],
  });
  const labels = b.projection.nodes.find(n => n.id === target).config.editor
    .metadata.referenceLabels;
  assert.equal(labels[x].ordinal, 1);
  assert.equal(labels[y].ordinal, 2);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(b.state, 'base64'));
  const before = readCanvasDocument(doc),
    after = structuredClone(before);
  assert.equal(b.graphHash, digest(canonicalJson(before)));
  assert.deepEqual(
    before.graph.nodes.find(node => node.id === target).referenceLabels,
    labels,
  );
  after.graph.connections = [];
  applyCanvasChanges(doc, before, after);
  const update = Y.encodeStateAsUpdate(doc);
  const c = await computeCandidate('prepare', {
    ...req,
    state: b.state,
    document: b.projection,
    commitSeq: '2',
    updateId: randomUUID(),
    update: Buffer.from(update).toString('base64'),
    payloadHash: digest(update),
  });
  assert.deepEqual(
    c.projection.nodes.find(n => n.id === target).config.editor.metadata
      .referenceLabels,
    labels,
  );
  doc.destroy();
});

test('clients cannot mint reference ordinals without an accepted connection', async () => {
  const req = request(),
    id = randomUUID(),
    source = randomUUID();
  req.document.nodes = [
    {
      id,
      node_type: 'text',
      node_action: 'resource',
      title: 'T',
      x: 0,
      y: 0,
      z_index: 0,
      parent_id: null,
      config: {text: 'AB', format: 'plain', format_version: 1},
    },
  ];
  const initial = await computeCandidate('initialize', req),
    doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(initial.state, 'base64'));
  doc
    .getMap('canvas')
    .get('nodes')
    .get(id)
    .get('data')
    .set('referenceLabels', {[source]: {kind: 'text', ordinal: 999}});
  const bytes = Y.encodeStateAsUpdate(doc);
  const accepted = await computeCandidate('prepare', {
    ...req,
    state: initial.state,
    updateId: randomUUID(),
    update: Buffer.from(bytes).toString('base64'),
    payloadHash: digest(bytes),
  });
  assert.deepEqual(
    accepted.projection.nodes[0].config.editor?.metadata?.referenceLabels ?? {},
    {},
  );
  doc.destroy();
});

test('a placement delta replays the complete accepted state, including mixed edits', async () => {
  for (const mixed of [false, true]) {
    const req = request();
    req.document.nodes = [
      {
        id: randomUUID(),
        node_type: 'text',
        node_action: 'resource',
        title: '正文',
        x: 0,
        y: 0,
        parent_id: null,
        z_index: 1,
        content_version: '1',
        config: {format: 'tiptap', format_version: 1},
      },
    ];
    const initial = await computeCandidate('initialize', req);
    const doc = new Y.Doc();
    const peer = new Y.Doc();
    try {
      for (const target of [doc, peer]) {
        Y.applyUpdate(target, Buffer.from(initial.state, 'base64'));
      }
      const before = readCanvasDocument(doc);
      const after = structuredClone(before);
      after.graph.nodes[0].position = {x: 572, y: 142};
      if (mixed) after.title = '新画布';
      applyCanvasChanges(doc, before, after);
      const vector = Y.encodeStateVector(peer);
      const bytes = Y.encodeStateAsUpdate(doc, vector);
      const result = await computeCandidate('prepare', {
        ...req,
        state: initial.state,
        update: Buffer.from(bytes).toString('base64'),
        updateId: randomUUID(),
        payloadHash: digest(bytes),
      });
      const delta = Buffer.from(result.appliedUpdate, 'base64');
      Y.applyUpdate(peer, delta);
      assert.equal(
        Buffer.from(Y.encodeStateAsUpdate(peer)).toString('base64'),
        result.state,
      );
      assert.deepEqual(readCanvasDocument(peer), after);
      assert.equal(result.projection.nodes[0].x, 572);
      assert.equal(result.projection.name, after.title);
    } finally {
      doc.destroy();
      peer.destroy();
    }
  }
});
