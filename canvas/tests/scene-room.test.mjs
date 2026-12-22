import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Subject} from 'rxjs';
import {InstancePresenceRecordType} from '@tldraw/tlschema';
import {validateIndexKey, getIndexBetween} from '@tldraw/utils';
import {
  sceneIndex,
  sceneActivity,
  readSceneSnapshot,
} from '../dist/collaboration/scene.js';
import {SceneRooms} from '../dist/modules/runtime/engine/scene-room.js';
import {connectScene} from './scene-connect-fixture.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const shape = (id, x, z) => ({
  id,
  kind: 'text',
  x,
  y: 40,
  z,
  width: 320,
  height: 240,
});
const change = (n, fields = {}) => ({
  sequence: String(n),
  nodes: [],
  positions: [],
  edges: [],
  removed_edges: [],
  removed_nodes: [],
  reset: false,
  ...fields,
});
const snapshot = change(0, {
  reset: true,
  nodes: [shape('a', 1, 0), shape('b', 360, 1)],
  edges: [{id: 'r', source: 'a', target: 'b'}],
});
const patch = (clock, x) => ({
  type: 'push',
  clientClock: clock,
  diff: {'shape:a': ['patch', {x: ['put', x]}]},
});
function client(rooms, session, attrs = {}, resume = {}, defer = false) {
  const stream = new Subject(),
    inbox = [],
    errors = [];
  const subscription = rooms.sync(stream).subscribe({
    next: packet => {
      const m = JSON.parse(packet.server_json.toString());
      inbox.push(...(m.type === 'data' ? m.data : [m]));
    },
    error: e => errors.push(e.getError().message),
  });
  const send = m => stream.next({client_json: encode(m)});
  stream.next({
    join: {
      canvas_id: 'c',
      epoch: 'first',
      session_id: session,
      actor_id: 'actor-' + session,
      client_id: 'client-' + session,
      writable: true,
      snapshot,
      ...attrs,
    },
  });
  if (!defer) send({...connectScene('req-' + session, 7000), ...resume});
  return {
    send,
    inbox,
    errors,
    access: writable => stream.next({access: {writable}}),
    close: () => subscription.unsubscribe(),
    commit: c => stream.next({commit: c}),
  };
}
async function find(c, predicate) {
  const until = Date.now() + 1800;
  while (Date.now() < until) {
    const result = c.inbox.find(predicate);
    if (result) return result;
    await delay(10);
  }
  assert.fail(
    JSON.stringify({
      inbox: c.inbox.map(m => [m.type, m.clientClock, m.action]),
      errors: c.errors,
    }),
  );
}
const connect = c => find(c, m => m.type === 'connect');
const ack = (c, n) =>
  find(c, m => m.type === 'push_result' && m.clientClock === n);

test('binary snapshots retain exact bytes, reject invalid envelopes and cap allocations', () => {
  const header = {
    type: 'yjs_snapshot',
    yjs_state: {state: null, name: '场景\n🌏'},
  };
  const raw = Buffer.from([0, 10, 13, 255, 128, 11, 34]);
  const frame = (meta, payload = raw) =>
    Buffer.concat([encode(meta), Buffer.from('\n'), payload]);
  assert.deepEqual(readSceneSnapshot(frame(header)), {
    ...header,
    yjs_state: {...header.yjs_state, state: raw.toString('base64')},
  });
  for (const bytes of [
    encode(header),
    frame({...header, type: 'yjs_ack'}),
    frame({...header, yjs_state: {state: 'overlap'}}),
    frame(header, Buffer.alloc(0)),
    frame(header, Buffer.alloc((8 << 20) + 1)),
  ])
    assert.throws(() => readSceneSnapshot(bytes), /INVALID_SCENE_SNAPSHOT/);
});

test('a slow snapshot does not start the ten second SDK handshake timeout', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: Date.now()});
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'cold', {}, {}, true);
  a.access(false);
  t.mock.timers.tick(45_000);
  t.mock.timers.reset();
  a.commit(change(1, {positions: [{id: 'a', x: 53, y: 42}]}));
  a.send(connectScene('cold-request', 7000));
  assert.deepEqual(a.errors, []);
  const result = await connect(a);
  assert.equal(result.isReadonly, true);
  assert.equal(result.diff['shape:a'][1].x, 53);
  a.close();
});

test('an unpaired empty diff discards just its local clock and preserves committed records', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'large');
  await connect(a);
  a.commit(change(1, {positions: [{id: 'a', x: 63, y: 40}]}));
  a.send({type: 'push', clientClock: 1, diff: {}});
  assert.equal((await ack(a, 1)).action, 'discard');
  assert.deepEqual(a.errors, []);
  const seen = await connect(client(rooms, 'observe'));
  assert.equal(seen.diff['shape:a'][1].x, 63);
});

test('seat promotion and downgrade renegotiate the native session without leaving the room', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const member = client(rooms, 'waiting', {writable: false});
  const init = await connect(member);
  assert.equal(init.isReadonly, true);
  const {data} = await find(
    member,
    m => m.type === 'custom' && m.data.type === 'scene_room',
  );
  const rejoin = async (id, writable, clock) => {
    member.access(writable);
    assert.deepEqual(member.errors, []);
    await find(
      member,
      m =>
        m.type === 'custom' &&
        m.data.type === 'scene_access' &&
        m.data.writable === writable,
    );
    member.send({...connectScene(id, clock), roomId: data.id});
    const result = await find(
      member,
      m => m.type === 'connect' && m.connectRequestId === id,
    );
    assert.equal(result.isReadonly, !writable);
    assert.equal(result.hydrationType, 'wipe_presence');
  };
  await rejoin('promoted', true, init.serverClock);
  member.commit(
    change(1, {
      positions: [{id: 'a', x: 72, y: 40}],
      author_push: encode(patch(1, 72)),
    }),
  );
  const receipt = await ack(member, 1);
  assert.equal(receipt.action, 'commit');
  await rejoin('downgraded', false, receipt.serverClock);
  member.send(patch(2, 99));
  assert.equal((await ack(member, 2)).action, 'discard');
  const next = await connect(client(rooms, 'observer'));
  assert.equal(next.diff['shape:a'][1].x, 72);
});

test('a matching live room resumes from the SDK clock, a recreated room discards that clock', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'a');
  const init = await connect(a);
  const notice = await find(
    a,
    m => m.type === 'custom' && m.data.type === 'scene_room',
  );
  const resume = {roomId: notice.data.id, lastServerClock: init.serverClock};
  assert.ok(resume.roomId);
  a.commit(change(1, {positions: [{id: 'a', x: 55, y: 30}]}));
  const b = client(rooms, 'b', {}, resume);
  const delta = await connect(b);
  assert.equal(delta.hydrationType, 'wipe_presence');
  assert.equal(delta.diff['shape:a'][1].x, 55);
  assert.equal(delta.diff['shape:b'], undefined);
  a.close();
  b.close();
  const c = client(rooms, 'c', {}, resume);
  const full = await connect(c);
  assert.equal(full.hydrationType, 'wipe_all');
  assert.equal(full.diff['shape:b'][1].x, 360);
  c.close();
});

test('viewer activity, duplicate IDs and mismatched or nonfinite drag samples cannot move cards', () => {
  const p = {x: 3, y: 4};
  const sample = {
    kind: 'move',
    nodeIds: ['a'],
    positions: [{...p, url: 'private'}],
    origins: [p],
  };
  assert.deepEqual(sceneActivity(sample, true), {...sample, positions: [p]});
  assert.deepEqual(sceneActivity(sample, false), {
    kind: 'select',
    nodeIds: ['a'],
  });
  for (const patch of [
    {nodeIds: ['a', 'a']},
    {nodeIds: ['a', 'b']},
    {origins: []},
    {origins: [{x: NaN, y: 4}]},
    {positions: [{x: 3, y: Infinity}]},
    {positions: [{x: 1e9, y: 4}]},
    {kind: 'select'},
  ])
    assert.equal(sceneActivity({...sample, ...patch}, true), null);
});

test('native SDK accepts exactly a durable push and broadcasts its delta once in the same epoch', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'a'),
    b = client(rooms, 'b'),
    isolated = client(rooms, 'other', {epoch: 'second'});
  const init = await connect(a);
  assert.equal(init.hydrationType, 'wipe_all');
  assert.equal(init.diff['binding:r'][1].fromId, 'shape:a');
  assert.deepEqual(Object.keys(init.diff['shape:a'][1].props).sort(), [
    'h',
    'kind',
    'w',
  ]);
  const move = change(1, {positions: [{id: 'a', x: 91, y: 40}]});
  a.commit({...move, author_push: encode(patch(0, 91))});
  b.commit(move);
  assert.equal((await ack(a, 0)).action, 'commit');
  const isMove = m => m.type === 'patch' && m.diff['shape:a'];
  assert.deepEqual((await find(b, isMove)).diff['shape:a'], [
    'patch',
    {x: ['put', 91]},
  ]);
  assert.equal(b.inbox.filter(isMove).length, 1);
  assert.equal(isolated.inbox.some(isMove), false);
  // Reopening a different session with a stale checkpoint cannot rewind.
  const again = client(rooms, 'again');
  assert.equal((await connect(again)).diff['shape:a'][1].x, 91);
  again.commit(change(3));
  assert.deepEqual(again.errors, ['INVALID_SCENE_FRAME']);
  a.commit(change(2, {removed_nodes: ['a'], removed_edges: ['r']}));
  const joined = await connect(client(rooms, 'new'));
  assert.equal(joined.diff['shape:a'], undefined);
  assert.equal(joined.diff['binding:r'], undefined);
  a.close();
  b.close();
  isolated.close();
});
test('uncommitted and mismatched native writes cannot change room storage', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'a'),
    b = client(rooms, 'b', {writable: false});
  assert.equal((await connect(b)).isReadonly, true);
  a.send(patch(0, 700));
  b.send(patch(0, 800));
  assert.equal((await ack(a, 0)).action, 'discard');
  assert.equal((await ack(b, 0)).action, 'discard');
  const impossible = patch(1, 901);
  impossible.diff['shape:b'] = ['remove'];
  a.commit(
    change(1, {
      positions: [{id: 'a', x: 37, y: 40}],
      author_push: encode(impossible),
    }),
  );
  assert.equal((await ack(a, 1)).action, 'discard');
  const joined = await connect(client(rooms, 'next'));
  assert.equal(joined.diff['shape:a'][1].x, 37);
  assert.equal(joined.diff['shape:b'][1].x, 360);
  a.send({
    type: 'push',
    clientClock: 2,
    diff: {'shape:x': ['put', {typeName: 'asset', id: 'shape:x'}]},
  });
  assert.deepEqual(a.errors, ['INVALID_SCENE_FRAME']);
  b.send({
    type: 'push',
    clientClock: 1,
    diff: {'document:document': ['remove']},
  });
  assert.deepEqual(b.errors, ['INVALID_SCENE_FRAME']);
});
test('presence is derived from the authenticated stream and leaves immediately on disconnect', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'a'),
    b = client(rooms, 'b');
  await connect(a);
  await connect(b);
  const spoof = InstancePresenceRecordType.create({
    id: 'instance_presence:forged',
    userId: 'user:other',
    currentPageId: 'page:other',
    userName: 'fake',
    cursor: {x: 16, y: 28, type: 'default', rotation: 0},
    meta: {client: 'fake', url: 'private'},
  });
  a.send({type: 'push', clientClock: 0, presence: ['put', spoof]});
  const remote = await find(
    b,
    m => m.type === 'patch' && Object.values(m.diff).some(op => op[1]?.userId),
  );
  const [id, [, presence]] = Object.entries(remote.diff).find(
    ([, op]) => op[1]?.userId,
  );
  assert.equal(presence.userId, 'user:actor-a');
  assert.equal(presence.currentPageId, 'page:page');
  assert.deepEqual(presence.meta, {client: 'client-a'});
  assert.equal(presence.cursor.x, 16);
  a.close();
  await find(b, m => m.type === 'patch' && m.diff[id]?.[0] === 'remove');
  b.close();
  assert.equal(rooms.rooms.size, 0);
});

test('deterministic SDK order survives inserts, ties and min/max domain z indices', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const keys = [
    sceneIndex(-1_000_000, id),
    sceneIndex(-1, id),
    sceneIndex(0, id),
    sceneIndex(0, id.slice(0, -1) + '1'),
    sceneIndex(1, id),
    sceneIndex(1_000_000, id),
  ];
  for (const key of [...keys, sceneIndex(0, 'a-b_中文')]) validateIndexKey(key);
  for (let i = 1; i < keys.length; i++) {
    const between = getIndexBetween(keys[i - 1], keys[i]);
    assert.ok(keys[i - 1] < between && between < keys[i]);
  }
  assert.throws(() => sceneIndex(1_000_001, id), RangeError);
  assert.throws(() => sceneIndex(1.5, id), RangeError);
});

test('a new shape remains present through its first SDK acknowledgement and does not reindex siblings', async t => {
  const rooms = new SceneRooms();
  t.after(() => rooms.onModuleDestroy());
  const a = client(rooms, 'create'),
    b = client(rooms, 'observe');
  const init = await connect(a);
  await connect(b);
  const base = init.diff['shape:a'][1];
  for (const [clock, id] of ['aa', 'ab'].entries()) {
    const record = {
      ...base,
      id: 'shape:' + id,
      x: 200,
      index: sceneIndex(0, id),
    };
    const proposed =
      clock === 0
        ? record
        : {...record, index: 'a2', meta: {url: 'not shared'}, x: 399};
    a.commit(
      change(clock + 1, {
        nodes: [shape(id, 200, 0)],
        author_push: encode({
          type: 'push',
          clientClock: clock,
          diff: {[record.id]: ['put', proposed]},
        }),
      }),
    );
    const reply = await ack(a, clock);
    if (clock === 0) assert.equal(reply.action, 'commit');
    else
      assert.deepEqual(reply.action, {
        rebaseWithDiff: {[record.id]: ['put', record]},
      });
    const seen = await find(b, m => m.type === 'patch' && m.diff[record.id]);
    assert.deepEqual(seen.diff, {[record.id]: ['put', record]});
  }
  assert.equal(
    (await connect(client(rooms, 'late'))).diff['shape:a'][1].index,
    base.index,
  );
  a.close();
  b.close();
});
