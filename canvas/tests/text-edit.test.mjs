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
import {
  serviceSnapshot,
  serviceProjection,
} from '../dist/document/projection.js';
import {digest} from '../dist/modules/runtime/engine/admission.js';

const draft = (value = '清晨') => ({
  composer: {
    schemaVersion: 1,
    references: [],
    document: {
      type: 'doc',
      content: [{type: 'paragraph', content: [{type: 'text', text: value}]}],
    },
  },
  prompt: '',
  negative_prompt: '',
  aspect_ratio: '',
  candidate_count: 0,
});
function create(t, connected = false, text = '初稿') {
  const source = {
    id: randomUUID(),
    project_id: randomUUID(),
    name: '文本',
    schema_version: 1,
    operation_version: 1,
    edges: [],
    nodes: [0, 1].map(i => ({
      id: randomUUID(),
      title: '镜头',
      node_type: 'text',
      node_action: 'resource',
      config: {text, format: 'plain', format_version: 1},
      content_version: '5',
      x: 100 + i * 320,
      y: 120,
      z_index: i,
    })),
  };
  if (connected)
    source.edges.push({
      id: randomUUID(),
      source_node_id: source.nodes[0].id,
      target_node_id: source.nodes[1].id,
    });
  const doc = createCanvasDocument(serviceSnapshot(source));
  const [node, other] = source.nodes.map(n =>
    doc.getMap('canvas').get('nodes').get(n.id),
  );
  const engine = new PositionRuntime();
  const head = {
    documentId: source.id,
    epoch: randomUUID(),
    writerTerm: '1',
    commitSeq: '0',
    checkpointId: randomUUID(),
    graphHash: digest(canonicalJson(readCanvasDocument(doc))),
    textEdits: true,
  };
  assert.equal(
    engine.materialize(
      {...head, tail: [], warm: true},
      Y.encodeStateAsUpdate(doc),
    ).ready,
    true,
  );
  t.after(() => {
    doc.destroy();
    engine.clear();
  });
  const write = (fn, options = {}) => {
    let bytes;
    doc.once('update', u => {
      bytes = u;
    });
    doc.transact(fn);
    const out = engine.prepare(
      {
        ...head,
        updateId: randomUUID(),
        nextId: randomUUID(),
        payloadHash: digest(bytes),
        ...options,
      },
      bytes,
    );
    if (out.nextId && !out.guardTargets) {
      head.commitSeq = String(Number(head.commitSeq) + 1);
      head.checkpointId = out.nextId;
      head.graphHash = digest(canonicalJson(readCanvasDocument(doc)));
      assert.equal(out.graphHash, head.graphHash);
    }
    return out;
  };
  const prompt = value => {
    const data = node.get('data');
    data.set('native', {
      ...data.get('native'),
      config: {
        draft: value,
        editor: {schemaVersion: 1, metadata: {freeResize: true}, files: []},
      },
    });
    const params = node.get('parameters');
    params.set('present', true);
    params.set('config', {mode: 'MANUAL'});
  };
  const project = () =>
    serviceProjection(readCanvasDocument(doc), source).nodes[0].config;
  return {node, other, write, prompt, project, source};
}

test('prompt → drag → generated text → drag preserve the full projection and canonical graph hash', t => {
  const {node, write, prompt, project, source} = create(t);
  const id = source.nodes[0].id;
  const result = write(() => prompt(draft())).text;
  assert.equal(result?.kind, 'draft');
  assert.equal(result.id, id);
  assert.deepEqual({...source.nodes[0].config, ...result.config}, project());
  assert.deepEqual(
    result.groups.writes.sort(),
    ['media', 'native', 'parameters'].map(k => 'node/' + id + '/' + k),
  );
  const move = x =>
    node.set('placement', {position: {x, y: 5}, parentId: null});
  assert.equal(write(() => move(500)).moves[0].after.x, 500);
  const leaf = node.get('body').get(0).get(0);
  const body = write(
    () => {
      leaf.delete(0, leaf.length);
      leaf.insert(0, '晨雾缓缓散开');
    },
    {checkpoint: true},
  );
  assert.ok(body.foldedHash);
  assert.equal(body.text?.kind, 'body');
  assert.deepEqual({...result.config, ...body.text.config}, project());
  assert.equal(write(() => move(240)).moves[0].after.x, 240);
});

test('first result in an empty paragraph and subsequent backspaces keep the same causal head', t => {
  const {node, write, project} = create(t, false, '');
  const paragraph = node.get('body').get(0);
  const leaf = new Y.XmlText();
  const result = write(() => {
    paragraph.insert(0, [leaf]);
    leaf.insert(0, '晨雾');
  });
  assert.deepEqual(result.text?.config, project());
  const erased = write(() => leaf.delete(1, 1));
  assert.deepEqual(erased.text?.config, project());
  const hidden = write(() => {
    const line = new Y.XmlElement('paragraph');
    node.get('body').insert(1, [line]);
    line.setAttribute('hidden', 'yes');
    leaf.insert(0, '山');
  });
  assert.deepEqual(hidden, {});
});

test('unsupported peers, stale bases and documents with dependencies do not get text candidates', t => {
  for (const options of [
    {textEdits: false},
    {checkGuard: true},
    {connected: true},
  ]) {
    const {write, prompt} = create(t, options.connected);
    assert.deepEqual(
      write(() => prompt(draft()), options),
      {},
    );
  }
});

test('changes involving hidden fields, dependencies or other nodes cannot be projected as plain text', t => {
  for (const extra of [
    ({other}) => other.get('data').set('title', '并发标题'),
    ({node}) => node.get('data').set('id', randomUUID()),
    ({node}) => node.get('data').set('title', '新标题'),
    ({node}) => node.set('placement', {position: {x: 0, y: 0}, parentId: null}),
    ({node}) => node.set('body', new Y.XmlFragment()),
    ({node}) => node.get('parameters').get('values').set('extra', true),
    ({prompt}) => prompt({composer: {references: [{id: randomUUID()}]}}),
    ({node}) =>
      node.get('data').set('native', {
        node_type: 'text',
        node_action: 'resource',
        config: {draft: draft(), text: 'hidden'},
      }),
  ]) {
    const env = create(t);
    assert.deepEqual(
      env.write(() => {
        env.prompt(draft());
        extra(env);
      }),
      {},
    );
  }
});
