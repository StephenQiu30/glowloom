import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import {createEditor} from '@glowloom/canvas/editor';
import {
  createSyncSession,
  createYjsDocument,
  createYjsStore,
} from '@glowloom/canvas/sync';
import {createCanvasDocument} from '@glowloom/canvas/model';
function sync(a, b) {
  const left = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const right = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(a, right);
  Y.applyUpdate(b, left);
}
function setup(t) {
  const a = createYjsDocument(),
    b = new Y.Doc();
  sync(a, b);
  const one = createYjsStore(a),
    two = createYjsStore(b);
  t.after(() => {
    one.dispose();
    two.dispose();
    a.destroy();
    b.destroy();
  });
  return {a, b, l: createEditor({store: one}), r: createEditor({store: two})};
}
test('Yjs peers merge concurrent fields, keep cameras private, undo only local changes and survive rejoin', t => {
  const {a, b, l, r} = setup(t);
  l.createShape({id: 'a', type: 'note', props: {text: 'first'}})
    .select('a')
    .setCamera({x: 14, y: 23, k: 2});
  sync(a, b);
  assert.equal(r.getShape('a').props.text, 'first');
  assert.deepEqual(r.getSelectedIds(), []);
  assert.equal(r.getCamera().k, 1);
  assert.equal(r.getState().canUndo, false);
  r.updateShape('a', {props: {text: 'peer'}});
  l.updateShape('a', {props: {size: 14}, x: 105});
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.deepEqual(l.getShape('a').props, {text: 'peer', size: 14});
  l.undo();
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.deepEqual(r.getShape('a').props, {text: 'peer'});
  assert.equal(r.getShape('a').x, 0);
  l.redo();
  sync(a, b);
  assert.equal(r.getShape('a').x, 105);
  const joined = new Y.Doc();
  sync(joined, a);
  const third = createYjsStore(joined, {readOnly: true});
  const viewer = createEditor({store: third});
  assert.deepEqual(viewer.getSnapshot(), r.getSnapshot());
  assert.throws(() => viewer.deleteShapes(['a']), /READ_ONLY/);
  assert.throws(() => viewer.undo(), /READ_ONLY/);
  assert.throws(() => r.loadSnapshot(viewer.getSnapshot()), /SHARED_DOCUMENT/);
  third.dispose();
  joined.destroy();
});
test('fast move and delete are separate history steps and peer changes survive', t => {
  const {a, b, l, r} = setup(t);
  l.createShape({id: '1', type: 'note'})
    .moveShapes(['1'], 30, 50)
    .deleteShapes(['1']);
  sync(a, b);
  assert.equal(r.getShape('1'), undefined);
  l.undo();
  sync(a, b);
  assert.equal(r.getShape('1').x, 30);
  l.undo();
  sync(a, b);
  assert.equal(r.getShape('1').x, 0);
});
test('rejects an unhydrated or business Y.Doc before attaching listeners', () => {
  const business = createCanvasDocument({
    title: 'test',
    graph: {schemaVersion: 2, nodes: [], connections: []},
  });
  assert.throws(() => createYjsStore(business));
  assert.throws(() => createYjsStore(new Y.Doc()));
  business.destroy();
});
test('concurrent additions and edges converge, and deletion racing a group does not break the session', t => {
  const {a, b, l, r} = setup(t);
  l.createShape({id: 'a', type: 'note'});
  r.createShape({id: 'b', type: 'note'});
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.equal(r.getState().nodes.length, 2);
  l.connectShapes('a', 'b', 'ab-1');
  r.connectShapes('a', 'b', 'ab-2');
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.equal(l.getSnapshot().connections.length, 1);
  l.groupShapes(['a', 'b'], 'g').setCurrentTool('pan');
  r.deleteShapes(['b']);
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.equal(l.getSnapshot().connections.length, 0);
  assert.equal(r.getCurrentToolId(), 'select');
  r.ungroupShapes(['g']);
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.equal(l.getShape('a').props.groupId, undefined);
  assert.equal(l.getSelectedIds().length, 0);
});
test('viewers receive live updates and disposed stores detach from the provider', t => {
  const {a, b, l} = setup(t);
  const store = createYjsStore(b, {readOnly: true});
  const viewer = createEditor({store});
  let updates = 0;
  viewer.subscribe(() => updates++);
  l.createShape({id: 'sample', type: 'text'});
  sync(a, b);
  viewer.select('sample').setCurrentTool('pan');
  assert.equal(viewer.getSelectedShapes()[0].id, 'sample');
  assert.equal(viewer.getState().canUndo, false);
  assert.throws(
    () => viewer.updateShape('sample', {title: 'invalid'}),
    /READ_ONLY/,
  );
  const before = updates;
  store.dispose();
  store.dispose();
  l.updateShape('sample', {title: 'new'});
  sync(a, b);
  assert.equal(updates, before);
  assert.throws(() => viewer.setCurrentTool('select'), /closed/);
  assert.equal(b.isDestroyed, false);
  const next = createYjsStore(b);
  assert.equal(next.getSnapshot().nodes[0].title, 'new');
  b.destroy();
  assert.throws(() => next.transact([]), /closed/);
  assert.throws(() => createYjsStore(b), /closed/);
});

test('verified moves reuse untouched objects, mixed edits re-read, and invalid remote data freezes until a complete repair', t => {
  const {a, b, l, r} = setup(t);
  l.createShapes([
    {type: 'text', id: 'a'},
    {type: 'note', id: 'b'},
  ]).connectShapes('a', 'b', 'ab');
  sync(a, b);
  const stable = r.getShape('b'),
    edges = r.getSnapshot().connections;
  l.moveShapes(['a'], 7, 9);
  sync(a, b);
  assert.equal(r.getShape('b'), stable);
  assert.equal(r.getSnapshot().connections, edges);
  assert.equal(r.getShape('a').x, 7);
  l.transact([
    {type: 'move_nodes', items: [{id: 'a', dx: 2}]},
    {type: 'update_node', id: 'b', patch: {title: 'changed'}},
  ]);
  sync(a, b);
  assert.equal(r.getShape('b').title, 'changed');
  assert.equal(r.getShape('a').x, 9);
  assert.throws(
    () =>
      r.transact([
        {type: 'replace_graph', graph: {nodes: [], connections: []}},
      ]),
    /SHARED_DOCUMENT/,
  );
  // Corrupt only a private QA replica to exercise the provider boundary.
  const copy = new Y.Doc();
  sync(copy, b);
  const errors = [];
  const store = createYjsStore(copy, {onError: error => errors.push(error)});
  const tested = createEditor({store});
  const row = copy.getMap('canvas').get('nodes').get('a');
  const good = row.get('placement');
  row.set('placement', {position: {x: 'oops', y: 0}});
  assert.equal(errors.length, 1);
  assert.equal(tested.getState().readOnly, true);
  assert.equal(tested.getShape('a').x, 9);
  assert.throws(() => tested.deleteShapes(['a']), /READ_ONLY/);
  row.set('placement', good);
  assert.equal(tested.getState().readOnly, false);
  assert.deepEqual(tested.getSnapshot(), r.getSnapshot());
  store.dispose();
  copy.destroy();
});
test('deleting a concurrent duplicate connection removes both physical records with personal undo', t => {
  const {a, b, l, r} = setup(t);
  l.createShapes([
    {id: 'a', type: 'note'},
    {id: 'b', type: 'note'},
  ]);
  sync(a, b);
  l.connectShapes('a', 'b', 'one');
  r.connectShapes('a', 'b', 'two');
  sync(a, b);
  const edge = l.getSnapshot().connections[0];
  assert.equal(l.getSnapshot().connections.length, 1);
  l.transact([{type: 'delete_connections', ids: [edge.id]}]);
  sync(a, b);
  assert.equal(r.getSnapshot().connections.length, 0);
  l.undo();
  sync(a, b);
  assert.deepEqual(l.getSnapshot(), r.getSnapshot());
  assert.equal(r.getSnapshot().connections.length, 1);
});

test('headless sync owns one connection and ignores stale retry after stop', async t => {
  const doc = createYjsDocument();
  t.after(() => doc.destroy());
  let attempts = 0;
  let released = 0;
  const session = createSyncSession({
    actorId: 'alice',
    roomId: 'shared',
    writable: true,
    connect({signal}) {
      attempts++;
      if (attempts === 1) throw new Error('unavailable');
      return {
        doc,
        dispose() {
          assert.ok(signal.aborted);
          released++;
        },
      };
    },
  });
  const states = [];
  const off = session.subscribe(() =>
    states.push(session.getSnapshot().status),
  );
  session.start();
  const first = session.getSnapshot();
  assert.equal(first.status, 'error');
  first.retry();
  session.start();
  await Promise.resolve();
  const ready = session.getSnapshot();
  assert.equal(ready.status, 'ready');
  assert.equal(attempts, 2);
  const editor = createEditor({store: ready.store});
  editor.createShape({id: 'note', type: 'note'});
  session.stop();
  first.retry();
  session.stop();
  assert.equal(attempts, 2);
  assert.equal(released, 1);
  assert.throws(() => editor.undo(), /closed/);
  assert.deepEqual(states, ['error', 'loading', 'ready', 'loading']);
  off();
  session.start();
  await Promise.resolve();
  assert.equal(session.getSnapshot().store.getSnapshot().nodes[0].id, 'note');
  session.stop();
  assert.equal(released, 2);
  assert.equal(states.length, 4);
});

test('cursor burst sends leading and latest states and cancels pending motion on dispose', async () => {
  const {createAwarenessPresence} = await import('@glowloom/canvas/sync');
  const states = [];
  const presence = createAwarenessPresence(
    {
      clientID: 1,
      getStates: () => new Map(),
      on() {},
      off() {},
      setLocalStateField(_, value) {
        states.push(value?.cursor?.x);
      },
    },
    {actorId: 'a', writable: true},
  );
  for (let x = 1; x <= 10; x++) presence.setCursor({x, y: 0});
  await new Promise(done => setTimeout(done, 55));
  assert.deepEqual(states, [undefined, 1, 10]);
  presence.setCursor({x: 11, y: 0});
  presence.dispose();
  await new Promise(done => setTimeout(done, 45));
  assert.equal(states.at(-1), undefined);
});
