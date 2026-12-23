import {Server} from '@hocuspocus/server';
import {CanvasChannel, CanvasRequests} from '@glowloom/canvas';
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HocuspocusProviderWebsocket} from '@hocuspocus/provider';
import {createCanvasServer} from '@glowloom/canvas/server';
import {createHocuspocusConnector} from '@glowloom/canvas';
import {createYjsDocument, createSyncSession} from '@glowloom/canvas';
import {createEditor} from '@glowloom/canvas';
import {encodeStateAsUpdate} from 'yjs';

async function until(predicate) {
  for (let i = 0; i < 250; i++) {
    if (predicate()) return;
    await wait(20);
  }
  assert.fail(String(predicate));
}

test('official provider shares a socket, enforces room roles and separates sync from SQLite persistence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-hocuspocus-'));
  const file = join(dir, 'db.sqlite');
  let db = new DatabaseSync(file);
  db.exec('create table docs(name text primary key, state blob)');
  const read = name =>
    db.prepare('select state from docs where name=?').get(name)?.state;
  const seed = createYjsDocument();
  const initial = encodeStateAsUpdate(seed);
  seed.destroy();
  const gate = Promise.withResolvers();
  let saving = false;
  const sessions = [],
    sockets = [];
  async function start() {
    const server = createCanvasServer({
      port: 0,
      debounce: 30,
      maxDebounce: 100,
      async authorize({documentName, token}) {
        if (!['alice', 'bob'].includes(token)) return false;
        return documentName === 'b' && token === 'bob'
          ? 'readonly'
          : 'read-write';
      },
      database: {
        fetch: async ({documentName}) => read(documentName) ?? initial,
        async store({documentName, state}) {
          if (documentName === 'a') {
            saving = true;
            await gate.promise;
          }
          db.prepare('insert or replace into docs values(?,?)').run(
            documentName,
            state,
          );
        },
      },
    });
    await server.listen();
    return server;
  }
  let server = await start();
  async function stop() {
    for (const session of sessions.splice(0)) session.stop();
    for (const socket of sockets.splice(0)) socket.destroy();
    await server.destroy();
    db.close();
  }
  t.after(async () => {
    gate.resolve();
    await stop();
    await rm(dir, {recursive: true, force: true});
  });
  function user(actorId) {
    const socket = new HocuspocusProviderWebsocket({
      url: 'ws://127.0.0.1:' + server.address.port,
    });
    sockets.push(socket);
    const connect = createHocuspocusConnector({
      socket,
      key: actorId,
      token: () => actorId,
    });
    return roomId => {
      const session = createSyncSession({
        roomId,
        actorId,
        writable: true,
        connect,
      });
      sessions.push(session);
      session.start();
      return session;
    };
  }
  const alice = user('alice'),
    bob = user('bob');
  const a = alice('a'),
    b = alice('b'),
    peer = bob('a'),
    viewer = bob('b');
  await until(() => sessions.every(s => s.getSnapshot().status === 'ready'));
  assert.equal(
    await new Promise(done =>
      server.httpServer.getConnections((_, n) => done(n)),
    ),
    2,
  );
  const editor = s => createEditor({store: s.getSnapshot().store});
  const left = editor(a),
    right = editor(peer);
  assert.throws(
    () => editor(viewer).createShape({type: 'note', id: 'bad'}),
    /READ_ONLY/,
  );
  left.createShape({id: 'n', type: 'note', title: 'saved'});
  assert.equal(a.getSnapshot().hasUnsyncedChanges, true);
  await until(
    () =>
      saving &&
      right.getShape('n')?.title === 'saved' &&
      a.getSnapshot().hasUnsyncedChanges === false,
  );
  assert.equal(read('a'), undefined);
  gate.resolve();
  await until(() => read('a'));
  a.stop();
  editor(b).createShape({id: 'n', type: 'note', title: 'other'});
  await until(
    () =>
      viewer.getSnapshot().store.getSnapshot().nodes[0]?.title === 'other' &&
      read('b'),
  );
  await stop();
  db = new DatabaseSync(file);
  server = await start();
  const reload = user('alice')('a');
  await until(() => reload.getSnapshot().status === 'ready');
  assert.equal(editor(reload).getShape('n').title, 'saved');
});

test('shared transport isolates same-room subscriptions and cancelled token requests', async t => {
  const seed = createYjsDocument();
  const bytes = encodeStateAsUpdate(seed);
  seed.destroy();
  let grants = 0;
  const server = createCanvasServer({
    port: 0,
    authorize: async () => {
      grants++;
      return 'read-write';
    },
    database: {fetch: async () => bytes, store: async () => {}},
  });
  await server.listen();
  const socket = new HocuspocusProviderWebsocket({
    url: 'ws://127.0.0.1:' + server.address.port,
  });
  const slow = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const connect = createHocuspocusConnector({
    socket,
    key: 'shared',
    token: ({actorId}) => {
      if (actorId === 'slow') {
        entered.resolve();
        return slow.promise;
      }
      return actorId;
    },
  });
  const controller = new AbortController();
  const request = {
    roomId: 'shared',
    actorId: 'user',
    signal: controller.signal,
  };
  const rooms = [];
  t.after(async () => {
    slow.resolve('late');
    for (const room of rooms) room.dispose();
    socket.destroy();
    await server.destroy();
  });
  await assert.rejects(connect({...request, roomId: 'a\0b'}), /Invalid room/);
  const joining = connect({...request, actorId: 'slow'});
  await entered.promise;
  controller.abort();
  await assert.rejects(joining, {name: 'AbortError'});
  slow.resolve('late');
  const open = () =>
    connect({...request, signal: new AbortController().signal});
  rooms.push(await open());
  rooms.push(await open());
  assert.equal(grants, 2);
  rooms[0].dispose();
  rooms.push(await open());
  assert.equal(grants, 3);
  assert.equal(rooms[1].connection.status(), 'online');
  assert.equal(rooms[2].connection.status(), 'online');
});

test('command rooms order host replies, ignore local awareness and keep credentials scoped', async t => {
  const server = new Server({
    address: '127.0.0.1',
    port: 0,
    quiet: true,
    async onAuthenticate({token, connectionConfig}) {
      connectionConfig.readOnly = true;
      return {actor: token};
    },
    async beforeHandleAwareness({states, context}) {
      for (const [id, state] of states)
        if (state.canvas)
          states.set(id, {
            canvas: {
              ...state.canvas,
              actorId: context.actor,
              clientId: context.actor,
              updatedAt: '1',
            },
          });
    },
    async onStateless({connection, payload}) {
      connection.sendStateless(payload);
    },
  });
  await server.listen();
  const rooms = [],
    errors = [],
    applied = [],
    gate = Promise.withResolvers();
  t.after(async () => {
    gate.resolve();
    for (const room of rooms) room.close();
    await server.destroy();
  });
  const updates = new Map();
  for (const actor of ['alice', 'bob']) {
    rooms.push(
      new CanvasChannel({
        url: 'ws://127.0.0.1:' + server.address.port,
        roomId: 'one',
        token: () => actor,
        onMessage: payload => async current => {
          const {seq} = JSON.parse(payload);
          if (seq === 1) await gate.promise;
          if (current()) applied.push([actor, seq]);
        },
        onAuthenticationFailed: reason => errors.push(reason),
        onError: error => errors.push(error),
        onPresence: () => updates.set(actor, (updates.get(actor) ?? 0) + 1),
        onRetire() {},
        onDisconnect() {},
      }),
    );
  }
  await until(() => rooms.every(room => room.connected));
  const [a, b] = rooms;
  a.send({seq: 1});
  a.send({seq: 2});
  const local = updates.get('alice');
  a.publishPresence({
    cursor: {x: 4, y: 9},
    activity: {kind: 'select', nodeIds: ['node']},
  });
  assert.equal(updates.get('alice'), local);
  await until(() => b.presence().get('alice')?.cursor?.x === 4);
  assert.equal(b.presence().get('alice').actorId, 'alice');
  assert.deepEqual(applied, []);
  gate.resolve();
  await until(() => applied.length === 2);
  assert.deepEqual(applied, [
    ['alice', 1],
    ['alice', 2],
  ]);
  a.close();
  await until(() => !b.presence().has('alice'));
  assert.throws(() => a.send({seq: 3}), /disconnected/);
  assert.deepEqual(errors, []);
});

test('pending host requests settle once and release IDs on timeout, send failure and cancellation', async () => {
  const pending = new CanvasRequests();
  const request = (send = () => {}) =>
    pending.request('one', send, 10, () => new Error('timed out'));
  const first = request();
  await assert.rejects(request(), /Duplicate/);
  assert.equal(pending.resolve('one', 42), true);
  assert.equal(pending.resolve('one', 43), false);
  assert.equal(await first, 42);
  await assert.rejects(
    request(() => {
      throw new Error('send failed');
    }),
    /send failed/,
  );
  await assert.rejects(request(), /timed out/);
  const last = request();
  pending.cancel(new Error('closed'));
  await assert.rejects(last, /closed/);
  assert.equal(pending.size, 0);
});
