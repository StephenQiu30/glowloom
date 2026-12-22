import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEditor,
  canvasPoint,
  zoomAt,
  visibleCanvas,
} from '../dist/editor/editor.js';
const shape = {
  id: 'a',
  type: 'note',
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  props: {text: 'hello'},
};
test('the host owns custom properties without implicit field updates', () => {
  const editor = createEditor();
  editor.createShape(shape).updateShape('a', {props: {prompt: 'first'}});
  const props = editor.getSnapshot().shapes[0].props;
  assert.equal(props.prompt, 'first');
  assert.equal(Object.hasOwn(props, 'composerContent'), false);
  editor.updateShape('a', {props: {prompt: {value: 'second'}}});
  assert.deepEqual(editor.getSnapshot().shapes[0].props.prompt, {
    value: 'second',
  });
});
test('immutable edits, selection, undo, redo and atomic import', () => {
  const editor = createEditor();
  let changes = 0;
  const stop = editor.subscribe(() => changes++);
  editor.createShape(shape).select('a').updateShape('a', {x: 10});
  assert.equal(editor.getSnapshot().shapes[0].x, 10);
  editor.undo();
  assert.equal(editor.getSnapshot().shapes[0].x, 0);
  editor.redo().deleteShapes().undo();
  assert.equal(editor.getSnapshot().shapes[0].x, 10);
  const before = editor.getSnapshot();
  assert.throws(() =>
    editor.loadSnapshot({version: 1, shapes: [shape, shape]}),
  );
  assert.throws(() => editor.updateShape('a', {width: -1}));
  assert.deepEqual(editor.getSnapshot(), before);
  stop();
  const count = changes;
  editor.loadSnapshot(before).undo();
  assert.equal(changes, count);
  assert.deepEqual(editor.getSnapshot(), before);
});
test('zoom preserves the world point under cursor', () => {
  const camera = {x: 20, y: 40, k: 2},
    anchor = {x: 150, y: 200};
  assert.deepEqual(
    canvasPoint(anchor, zoomAt(camera, anchor, 4)),
    canvasPoint(anchor, camera),
  );
});

test('Infinite Canvas commands preserve graph, membership and connections in one history step', () => {
  const editor = createEditor();
  editor.createShape(shape).createShape({...shape, id: 'b', x: 110});
  editor.connectShapes('a', 'b', 'ab');
  editor.groupShapes(['a', 'b'], 'g');
  editor.moveShapes(['g'], 20, 10);
  assert.equal(editor.getShape('b').x, 130);
  editor.undo();
  assert.equal(editor.getShape('b').x, 110);
  const saved = editor.getSnapshot();
  assert.equal(saved.connections[0].id, 'ab');
  assert.equal(editor.getShape('a').props.groupId, 'g');
  editor.deleteShapes(['b']);
  assert.equal(editor.getSnapshot().connections.length, 0);
  editor.loadSnapshot(saved).ungroupShapes(['g']);
  assert.equal(editor.getShape('g'), undefined);
  assert.equal(editor.getShape('a').props.groupId, undefined);
  assert.equal(editor.getSnapshot().connections[0].id, 'ab');
});

test('a failing transaction does not partially change history or selection', () => {
  const editor = createEditor();
  editor.createShape(shape).select('a');
  const before = editor.getState();
  assert.throws(() =>
    editor.transact([
      {type: 'move_nodes', items: [{id: 'a', dx: 30}]},
      {
        type: 'connect_nodes',
        connection: {id: 'ab', fromNodeId: 'a', toNodeId: 'missing'},
      },
    ]),
  );
  assert.equal(editor.getState(), before);
  assert.equal(editor.getSnapshot(), editor.getSnapshot());
  assert.throws(() => editor.updateShape('a', {props: {text: () => 0}}));
  assert.throws(() => editor.updateShape('a', {x: Infinity}));
  assert.equal(editor.getState(), before);
  editor.undo();
  assert.equal(editor.getSnapshot().shapes.length, 0);
});

test('clipboard remaps internal edges and group membership atomically', () => {
  const editor = createEditor();
  editor
    .createShapes([
      shape,
      {...shape, id: 'b', x: 115},
      {...shape, id: 'c', x: 330},
    ])
    .groupShapes(['a', 'b'], 'g')
    .connectShapes('a', 'b', 'ab')
    .connectShapes('c', 'a', 'ca')
    .select('g');
  const original = editor.getSnapshot();
  const fragment = editor.copyShapes();
  assert.equal(fragment.nodes.length, 3);
  assert.equal(fragment.connections.length, 1);
  editor.pasteShapes(fragment, {x: 800, y: 300});
  const group = editor.getSelectedShapes()[0];
  const members = editor
    .getSnapshot()
    .shapes.filter(n => n.props.groupId === group.id);
  const edges = editor.getSnapshot().connections;
  assert.equal(group.type, 'group');
  assert.notEqual(group.id, 'g');
  assert.equal(members.length, 2);
  assert.equal(edges.length, 3);
  assert.equal(edges[2].fromNodeId, members[0].id);
  assert.equal(edges[2].toNodeId, members[1].id);
  editor.undo();
  assert.deepEqual(editor.getSnapshot(), original);
  editor.undo();
  assert.equal(editor.getSnapshot().connections.length, 1);
  const target = createEditor().pasteShapes(editor.copyShapes(['b']));
  assert.equal(target.getSelectedShapes()[0].props.groupId, undefined);
});
test('plugin scope isolates commands, listeners, errors and cleanup between editors', async () => {
  const left = createEditor(),
    right = createEditor();
  const log = [];
  let signal, late;
  const plugin = {
    id: 'board',
    nodes: [
      {
        type: 'note',
        component: () => null,
        defaultSize: {width: 130, height: 160},
        getDefaultProps: () => ({color: 'white'}),
      },
    ],
    commands: [
      {
        id: 'add',
        title: '新建',
        locations: ['canvas.toolbar'],
        input: {
          parse(x) {
            if (typeof x !== 'string') throw new Error('invalid');
            return x.trim();
          },
        },
        enabled: (e, id) => !e.getShape(id),
        run: (e, id) => {
          e.createShape({id, type: 'note'});
          return id;
        },
      },
      {
        id: 'pending',
        run: () =>
          new Promise(r => {
            late = r;
          }),
      },
    ],
    setup(ctx) {
      signal = ctx.signal;
      ctx.on(' ping ', value => log.push(value));
      ctx.listen((current, prior) => {
        if (current.nodes !== prior.nodes) log.push('committed');
      });
      ctx.onCleanup(() => log.push('first'));
      return () => log.push('last');
    },
  };
  const stop = left.plugins.activate(plugin);
  assert.throws(() => left.plugins.activate(plugin), /Duplicate/);
  assert.throws(
    () =>
      left.plugins.activate({
        id: 'clash',
        commands: [
          {id: 'other', run() {}},
          {id: 'add', run() {}},
        ],
      }),
    /Duplicate/,
  );
  assert.throws(() => left.plugins.run('other'), /Unknown/);
  assert.equal(left.plugins.canRun('add', 3), false);
  assert.equal(left.plugins.canRun('add', 'a'), true);
  assert.equal(right.plugins.canRun('add', 'a'), false);
  assert.equal(left.plugins.run('add', ' a '), 'a');
  assert.equal(left.plugins.canRun('add', 'a'), false);
  assert.throws(() => left.plugins.run('add', 'a'), /disabled/);
  assert.equal(left.getShape('a').width, 130);
  assert.equal(left.getShape('a').props.color, 'white');
  right.plugins.events.emit(' ping ', 'other');
  left.plugins.events.emit(' ping ', 'local');
  const result = left.plugins.run('pending');
  stop();
  late('stale');
  await assert.rejects(result, /PLUGIN_INACTIVE/);
  left.plugins.events.emit(' ping ', 'late');
  left.deleteShapes(['a']);
  stop();
  assert.equal(signal.aborted, true);
  assert.deepEqual(log, ['committed', 'local', 'last', 'first']);
  assert.equal(left.plugins.getCommands().length, 0);
  assert.equal(left.plugins.nodes.isRegisteredNodeType('note'), false);
  assert.throws(
    () =>
      left.plugins.activate({
        ...plugin,
        setup(ctx) {
          ctx.on('ghost', () => log.push('leaked'));
          throw new Error('failed');
        },
      }),
    /failed/,
  );
  left.plugins.events.emit('ghost');
  assert.equal(log.length, 4);
  const retry = left.plugins.activate(plugin);
  retry();
});
test('view changes do not invalidate the graph, write history, or allow invalid zoom or metadata', () => {
  const editor = createEditor().createShape(shape);
  editor.updateViewportSize(800, 600);
  const saved = editor.getSnapshot();
  editor.selectAll().setCurrentTool('pan').zoomToSelection().zoomIn().zoomOut();
  assert.equal(editor.getCurrentToolId(), 'pan');
  assert.deepEqual(editor.getViewportCenter(), {x: 50, y: 25});
  assert.equal(editor.getSnapshot(), saved);
  const bad = {};
  bad.cycle = bad;
  for (const value of [
    new Date(),
    bad,
    NaN,
    {invalid: Infinity},
    ['valid', undefined],
  ]) {
    assert.throws(() => editor.updateShape('a', {props: {value}}));
  }
  assert.throws(() => editor.setCurrentTool('unknown'));
  assert.throws(() => editor.setCamera({x: 1, y: 0, k: 0}));
  assert.equal(editor.getSnapshot(), saved);
  editor.undo();
  assert.equal(editor.getState().nodes.length, 0);
  assert.equal(editor.getCurrentToolId(), 'pan');
  assert.equal(editor.getState().canUndo, false);
  const store = editor.store;
  assert.throws(() => createEditor({store, readOnly: true}), /supplied store/);
  store.dispose();
  assert.throws(() => editor.select(), /closed/);
  assert.throws(() => editor.subscribe(() => {}), /closed/);
});

test('view culling keeps a crossing edge even when both endpoints are offscreen', () => {
  const nodes = Array.from({length: 1000}, (_, i) => ({
    id: String(i),
    type: 'note',
    title: '',
    position: {x: (i - 1) * 1500, y: 0},
    width: 90,
    height: 42,
  }));
  const connections = [
    {id: 'cross', fromNodeId: '0', toNodeId: '2'},
    {id: 'far', fromNodeId: '2', toNodeId: '3'},
  ];
  const state = {
    nodes,
    connections,
    selection: [],
    viewport: {x: 0, y: 0, k: 1},
  };
  const size = {width: 1024, height: 768};
  const view = visibleCanvas(state, size);
  assert.deepEqual(
    view.nodes.map(n => n.id),
    ['1'],
  );
  assert.deepEqual(
    view.connections.map(e => e.id),
    ['cross'],
  );
  assert.equal(
    visibleCanvas({...state, selection: ['991']}, size).nodes.length,
    2,
  );
  assert.equal(
    visibleCanvas({...state, selection: nodes.map(n => n.id)}, size).nodes
      .length,
    1,
  );
});
