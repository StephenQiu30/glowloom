import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import {
  createCanvasDocument,
  readCanvasDocument,
  canvasUndoManager,
  applyCanvasHistory,
} from '../dist/document/model.js';
import {CollaborationSession} from '../dist/collaboration/session.js';
import {
  archiveRecovery,
  recoveryFields,
} from '../dist/collaboration/recovery.js';

const value = {
  title: '画布',
  graph: {schemaVersion: 2, nodes: [], connections: []},
};
const binary = bytes => Buffer.from(bytes).toString('base64');
test('a large fresh join can yield without observing, editing or reusing partial replicas', async () => {
  const server = createCanvasDocument(value);
  const update = binary(Y.encodeStateAsUpdate(server));
  server.destroy();
  const options = {
    scope: {actorKey: 'USER:1', canvasId: '10', sessionId: 'window-a'},
    initial: {
      epoch: '1',
      update,
      commitSeq: '0',
      contentRevision: '1',
      graphHash: 'hash',
    },
    storage: 'memory',
    transport: {},
  };
  const prepare = resume =>
    CollaborationSession.prepareSnapshot(update, resume);
  for (let stop = 1; stop <= 4; stop++) {
    let step = 0;
    assert.equal(await prepare(async () => ++step < stop), undefined);
    assert.equal(step, stop);
  }
  const discarded = await prepare(async () => true);
  discarded.destroy();
  assert.throws(() => discarded.readSnapshot(), /INVALID_SNAPSHOT/);
  const prepared = await prepare(async () => true);
  const beforePublish = prepared.readSnapshot();
  assert.deepEqual(beforePublish, value);
  beforePublish.title = '私有预览';
  assert.throws(
    () =>
      new CollaborationSession({
        ...options,
        prepared,
        initial: {...options.initial, update: 'another'},
      }),
    /INVALID_SNAPSHOT/,
  );
  const session = new CollaborationSession({...options, prepared});
  assert.throws(() => prepared.readSnapshot(), /INVALID_SNAPSHOT/);
  prepared.destroy();
  try {
    assert.deepEqual(session.snapshot, value);
    assert.throws(
      () => new CollaborationSession({...options, prepared}),
      /INVALID_SNAPSHOT/,
    );
    assert.equal(session.pending.length, 0);
    session.change({...session.snapshot, title: '新标题'});
    assert.equal(session.snapshot.title, '新标题');
    assert.ok(session.pending.length);
    assert.equal(session.confirmed.update, update);
  } finally {
    session.destroy();
  }
});
test('an automatic media fit can be recomputed after rejection without discarding a later human edit', async () => {
  const media = {
    ...value,
    graph: {
      ...value.graph,
      nodes: [
        {
          id: 'picture',
          type: 'image',
          title: 'picture',
          position: {x: 4, y: 6},
          width: 320,
          height: 320,
        },
      ],
    },
  };
  const f = fixture(
    {
      submit: async () => {
        throw Object.assign(new Error('conflict'), {
          definitive: true,
          code: 'FIELD_CONFLICT',
        });
      },
    },
    media,
  );
  const undo = canvasUndoManager(f.session.doc);
  try {
    const sizes = new Map([['picture', {width: 320, height: 180}]]);
    assert.equal(f.session.fitMedia('1', sizes), false);
    assert.equal(
      f.session.fitMedia(
        '0',
        new Map([...sizes, ['absent', {width: 3, height: 5}]]),
      ),
      false,
    );
    assert.equal(
      f.session.fitMedia(
        '0',
        new Map([['picture', {width: 321, height: 180}]]),
      ),
      false,
    );
    assert.equal(f.session.status, 'CLEAN');
    assert.equal(f.session.fitMedia('0', sizes), true);
    assert.equal(f.session.fitMedia('0', sizes), false);
    assert.equal(undo.canUndo(), false);
    assert.equal(f.session.snapshot.graph.nodes[0].height, 180);
    assert.equal(f.session.record().intents[0].originalOnly, true);
    f.session.moveNodes(new Map([['picture', {x: 91, y: 76}]]));
    assert.equal(undo.canUndo(), true);
    await assert.rejects(f.session.flush(), /conflict/);
    const archived = archiveRecovery(f.session.record(), f.session.confirmed);
    const fields = recoveryFields(archived.recoverySources[0], media);
    assert.deepEqual(
      fields.map(field => field.field),
      ['placement'],
    );
    assert.deepEqual(fields[0].after.value.position, {x: 91, y: 76});
  } finally {
    undo.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});
test('simultaneous drops keep the accepted position until explicit recovery and undo back to that position', async () => {
  for (const client of [51, 53, 50, 54]) {
    // A second drag based on the old screen is not consent to overwrite an
    // unseen peer. Retain the last release, independent of Yjs client order.
    const repeated = client === 50 || client === 54;
    const desired = repeated ? {x: 126, y: 30} : {x: 82, y: 17};
    const requests = [];
    const start = {
      title: 'same',
      graph: {
        schemaVersion: 2,
        nodes: [{id: 'a', type: 'text', position: {x: 1, y: 1}}],
        connections: [],
      },
    };
    const f = fixture(
      {
        submit: async request => {
          requests.push(request);
          if (requests.length === 1) {
            if (repeated) {
              f.session.moveNodes(new Map([['a', {x: 115, y: 29}]]), '0');
              f.session.moveNodes(new Map([['a', desired]]), '0');
            }
            let delta;
            f.server.once('update', bytes => {
              delta = binary(bytes);
            });
            f.server
              .getMap('canvas')
              .get('nodes')
              .get('a')
              .set('placement', {position: {x: 37, y: 20}});
            await f.session.receive({
              ...f.session.head,
              commitSeq: '1',
              contentRevision: '2',
              graphHash: 'peer',
              update: delta,
            });
            assert.equal(f.session.pendingRootMove, 'a');
            const receipt = {
              ...request,
              ...f.session.head,
              status: 'rejected',
              code: 'FIELD_CONFLICT',
            };
            throw Object.assign(new Error('stale'), {
              code: 'FIELD_CONFLICT',
              definitive: true,
              originalOutcome: 'REJECTED',
              receipt,
            });
          }
          Y.applyUpdate(f.server, Buffer.from(request.update, 'base64'));
          return {
            ...request,
            commitSeq: String(requests.length),
            contentRevision: String(requests.length + 1),
            graphHash: 'accepted',
            effect: 'VISIBLE_CHANGE',
          };
        },
      },
      start,
    );
    let s = f.session;
    f.server.clientID = 52;
    s.doc.clientID = client;
    let undo;
    try {
      s.moveNodes(new Map([['a', {x: 82, y: 17}]]), '0');
      assert.equal(await s.flush(), null);
      assert.equal(s.status, 'CLEAN');
      assert.equal(s.protected, true);
      assert.deepEqual(s.snapshot, s.committedSnapshot);
      assert.equal(requests.length, 1);
      assert.deepEqual(readCanvasDocument(f.server).graph.nodes[0].position, {
        x: 37,
        y: 20,
      });
      const initial = s.confirmed;
      const recovery = f.records.at(-1);
      const source = recovery.recoverySources[0];
      assert.equal(source.confirmed.update, undefined);
      assert.equal(source.sealed.reviewPlacement, true);
      assert.equal(source.sealed.snapshot.graph.nodes.length, 1);
      assert.deepEqual(source.sealed.snapshot.graph.nodes[0].position, desired);
      assert.equal(recovery.pending.length, 0);
      const fields = recoveryFields(source, s.committedSnapshot);
      assert.equal(fields.length, 1);
      assert.deepEqual(fields[0].current.value.position, {x: 37, y: 20});
      assert.deepEqual(fields[0].after.value.position, desired);
      assert.deepEqual(fields[0].before.value.position, {x: 1, y: 1});
      if (client > 52) {
        const {transport, journal, scope} = s;
        s.destroy();
        s = new CollaborationSession({
          initial,
          recovery,
          transport,
          journal,
          scope,
        });
      }
      assert.equal(s.status, 'CLEAN');
      assert.equal(s.recoverySources.length, 1);
      undo = canvasUndoManager(s.doc);
      await s.applyRecovery(source.id, fields);
      undo.stopCapturing();
      await s.flush();
      assert.equal(requests[1].reviewSeq, '1');
      assert.equal(s.status, 'CLEAN');
      assert.equal(requests.length, 2);
      assert.notEqual(requests[1].updateId, requests[0].updateId);
      assert.notEqual(requests[1].payloadHash, requests[0].payloadHash);
      assert.deepEqual(
        requests.map(v => v.guard.baseSeq),
        ['0', '1'],
      );
      assert.deepEqual(s.snapshot.graph.nodes[0].position, desired);
      assert.deepEqual(s.committedSnapshot, s.snapshot);
      assert.deepEqual(readCanvasDocument(f.server), s.snapshot);
      assert.equal(s.pending.length, 0);
      for (const [command, x] of [
        ['undo', 37],
        ['redo', desired.x],
      ]) {
        applyCanvasHistory(s.doc, undo, command, {
          epoch: s.head.epoch,
          sourceCommitSeq: s.head.commitSeq,
        });
        assert.equal(s.snapshot.graph.nodes[0].position.x, x);
        await s.flush();
        assert.deepEqual(readCanvasDocument(f.server), s.snapshot);
        assert.equal(s.status, 'CLEAN');
      }
    } finally {
      undo?.destroy();
      s.destroy();
      f.server.destroy();
    }
  }
});

test('only a proven opposite layout change permits one fresh request after a bound field rejection', async t => {
  for (const mode of [
    'move',
    'fit',
    'later move',
    'unknown retry',
    'old hash',
    'other update',
    'other epoch',
    'not current',
    'other binding',
    'same field',
    'snapshot',
    'ordinary resize',
    'second rejection',
  ]) {
    await t.test(mode, async () => {
      const writes = [];
      const media = {
        title: 'fit',
        graph: {
          schemaVersion: 2,
          nodes: [
            {
              id: 'a',
              type: 'image',
              position: {x: 4, y: 5},
              width: 160,
              height: 100,
            },
          ],
          connections: [],
        },
      };
      const localFit = mode === 'fit' || mode === 'ordinary resize';
      const f = fixture(
        {
          submit: async request => {
            writes.push(request);
            if (writes.length === 1) {
              const row = f.server.getMap('canvas').get('nodes').get('a');
              let update;
              f.server.once('update', bytes => {
                update = binary(bytes);
              });
              f.server.transact(() => {
                if (localFit || mode === 'same field')
                  row.set('placement', {position: {x: 33, y: 44}});
                else row.set('size', {width: 160, height: 90});
                if (mode === 'other binding')
                  row.get('data').set('title', 'other');
              });
              await f.session.receive({
                ...f.session.head,
                commitSeq: '1',
                contentRevision: '2',
                graphHash: 'changed',
                update,
                snapshot: mode === 'snapshot',
              });
              if (mode === 'later move')
                f.session.moveNodes(new Map([['a', {x: 150, y: 67}]]));
            }
            if (writes.length === 1 || mode === 'second rejection') {
              const receipt = {
                ...request,
                ...f.session.head,
                status: 'rejected',
                code: 'FIELD_CONFLICT',
              };
              if (mode === 'old hash') receipt.payloadHash = 'wrong';
              if (mode === 'other update') receipt.updateId = 'other';
              if (mode === 'other epoch') receipt.epoch = 'other';
              if (mode === 'not current') receipt.graphHash = 'other';
              throw Object.assign(new Error('conflict'), {
                definitive: true,
                code: 'FIELD_CONFLICT',
                originalOutcome: 'REJECTED',
                receipt,
              });
            }
            assert.equal(f.records.at(-1).inFlight.updateId, request.updateId);
            if (mode === 'unknown retry') throw new Error('interrupted');
            Y.applyUpdate(f.server, Buffer.from(request.update, 'base64'));
            return {
              ...request,
              commitSeq: '2',
              contentRevision: '3',
              graphHash: 'accepted',
              effect: 'VISIBLE_CHANGE',
            };
          },
        },
        media,
      );
      try {
        const session = f.session;
        if (mode === 'fit')
          session.fitMedia('0', new Map([['a', {width: 160, height: 90}]]));
        else if (mode === 'ordinary resize') {
          const next = session.snapshot;
          next.graph.nodes[0].height = 90;
          session.change(next);
        } else session.moveNodes(new Map([['a', {x: 33, y: 44}]]));
        if (['move', 'fit', 'later move'].includes(mode)) {
          const doc = session.doc;
          await session.flush();
          assert.equal(session.doc, doc);
          assert.equal(
            session.status,
            mode === 'later move' ? 'DIRTY' : 'CLEAN',
          );
          const current = session.snapshot.graph.nodes[0];
          assert.equal(current.height, 90);
          assert.equal(current.position.x, mode === 'later move' ? 150 : 33);
          assert.equal(session.committedSnapshot.graph.nodes[0].position.x, 33);
          assert.deepEqual(
            session.committedSnapshot,
            readCanvasDocument(f.server),
          );
        } else if (mode === 'same field') {
          // Both editors landed at precisely the same coordinates.
          assert.equal(await session.flush(), null);
          assert.equal(writes.length, 1);
          assert.equal(session.status, 'CLEAN');
          assert.deepEqual(session.recoverySources, []);
          assert.deepEqual(session.snapshot, readCanvasDocument(f.server));
          return;
        } else if (mode === 'unknown retry') {
          await assert.rejects(session.flush(), /interrupted/);
          assert.equal(session.status, 'UNKNOWN');
          assert.deepEqual(session.inFlight, writes[1]);
        } else {
          await assert.rejects(session.flush(), /conflict/);
          assert.equal(session.status, 'REJECTED');
          assert.equal(writes.length, mode === 'second rejection' ? 2 : 1);
          if (mode !== 'second rejection') return;
        }
        assert.equal(writes.length, 2);
        assert.notEqual(writes[0].updateId, writes[1].updateId);
        assert.equal(writes[0].payloadHash, writes[1].payloadHash);
        assert.equal(writes[0].update, writes[1].update);
        assert.deepEqual(
          writes.map(w => w.guard.baseSeq),
          ['0', '1'],
        );
      } finally {
        f.session.destroy();
        f.server.destroy();
      }
    });
  }
});

test('a manual resize supersedes automatic size intent and stays recoverable', () => {
  const media = {
    ...value,
    graph: {
      ...value.graph,
      nodes: [
        {
          id: 'clip',
          type: 'video',
          title: 'clip',
          position: {x: 2, y: 3},
          width: 180,
          height: 180,
        },
      ],
    },
  };
  const f = fixture({}, media);
  try {
    assert.equal(
      f.session.fitMedia('0', new Map([['clip', {width: 120, height: 180}]])),
      true,
    );
    const next = f.session.snapshot;
    next.graph.nodes[0].width = 165;
    f.session.change(next);
    const [size] = f.session.record().intents;
    assert.equal(size.field, 'size');
    assert.ok(!size.originalOnly);
    assert.equal(size.after.value.width, 165);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});
test('detached text is private, identity fenced and bounded; unresolved original submissions cannot be reclassified', () => {
  const f = fixture();
  try {
    const old = f.session.record();
    old.scope.sessionId = 'old-editor';
    const text = {
      schemaVersion: 1,
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{type: 'text', text: 'private tail'}],
          },
        ],
      },
    };
    const wrongActor = structuredClone(old);
    wrongActor.scope.actorKey = 'USER:2';
    assert.equal(
      f.session.retainDetachedText(wrongActor, 'n', text),
      undefined,
    );
    const unknown = structuredClone(old);
    unknown.inFlight = {updateId: 'original-unknown'};
    assert.equal(f.session.retainDetachedText(unknown, 'n', text), undefined);
    const original = structuredClone(old);
    const id = f.session.retainDetachedText(old, 'n', text);
    assert.ok(id);
    assert.deepEqual(old, original);
    assert.deepEqual(f.session.recoverySources[0].textDrafts.n, text);
    assert.equal(f.session.retainDetachedText(old, 'n', text), id);
    assert.equal(f.session.recoverySources.length, 1);
    assert.equal(f.requests.length, 0);
    assert.equal(f.session.pending.length, 0);
    assert.deepEqual(readCanvasDocument(f.session.doc), value);
    for (let index = 1; index < 16; index++) {
      const record = structuredClone(old);
      record.scope.sessionId = 'old-editor-' + index;
      assert.ok(f.session.retainDetachedText(record, 'n', text));
    }
    old.scope.sessionId = 'over-budget';
    assert.equal(f.session.retainDetachedText(old, 'n', text), undefined);
    assert.equal(f.session.recoverySources.length, 16);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});
test('an unresolved restore command survives a clean graph and refresh without being replayed by the CRDT queue', async () => {
  const f = fixture();
  try {
    const control = {
      operation: 'RESTORE',
      status: 'UNKNOWN',
      body: {
        canvasId: '10',
        commandId: crypto.randomUUID(),
        expectedEpoch: 'epoch',
        expectedCommitSeq: '0',
        expectedRevision: '1',
        expectedProjectBindingRevision: '0',
        snapshotId: '20',
      },
    };
    f.session.setControl(control);
    await f.session.protect();
    assert.deepEqual(f.records.at(-1).control, control);
    assert.equal(f.session.status, 'CLEAN');
    assert.equal(await f.session.flush(), null);
    assert.equal(f.requests.length, 0);
    const restored = new CollaborationSession({
      scope: f.session.scope,
      initial: f.session.confirmed,
      recovery: f.records.at(-1),
      journal: f.session.journal,
      transport: f.session.transport,
    });
    try {
      assert.deepEqual(restored.control, control);
    } finally {
      restored.destroy();
    }
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});
function fixture(overrides = {}, initialValue = value, epoch = 'epoch') {
  const server = createCanvasDocument(initialValue);
  const records = [],
    requests = [];
  let blocked = false,
    commits = 0;
  const session = new CollaborationSession({
    scope: {actorKey: 'USER:1', canvasId: '10', sessionId: 'window-a'},
    initial: {
      epoch,
      commitSeq: '0',
      contentRevision: '1',
      graphHash: 'hash',
      update: binary(Y.encodeStateAsUpdate(server)),
    },
    journal: {put: async record => records.push(structuredClone(record))},
    transport: {
      query: async () => null,
      submit: async request => {
        requests.push(structuredClone(request));
        if (blocked) throw new Error('network');
        Y.applyUpdate(server, Buffer.from(request.update, 'base64'));
        commits++;
        return {
          ...request,
          commitSeq: String(commits),
          contentRevision: String(commits + 1),
          graphHash: 'next',
          effect: 'VISIBLE_CHANGE',
        };
      },
      ...overrides,
    },
  });
  return {
    server,
    session,
    records,
    requests,
    block: next => {
      blocked = next;
    },
  };
}
test('journal and committed snapshots are isolated across an echoed delta and receipt', async () => {
  const f = fixture();
  try {
    const initial = f.session.committedSnapshot;
    initial.title = 'external mutation';
    f.session.change({...f.session.snapshot, title: 'local'});
    const journal = f.session.record();
    assert.equal(journal.snapshot.title, 'local');
    journal.snapshot.title = 'external mutation';
    assert.equal(f.session.record().snapshot.title, 'local');
    assert.equal(f.session.committedSnapshot.title, value.title);
    const receipt = await f.session.flush();
    assert.equal(f.session.committedSnapshot.title, 'local');
    await f.session.receive(receipt);
    assert.equal(f.session.record().snapshot.title, 'local');
    f.server.getMap('canvas').set('title', 'next peer');
    await f.session.receive({
      ...receipt,
      commitSeq: '2',
      update: binary(Y.encodeStateAsUpdate(f.server)),
    });
    assert.equal(f.session.committedSnapshot.title, 'next peer');
    assert.equal(f.session.record().snapshot.title, 'next peer');
    assert.equal(f.session.pending.length, 0);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('read-only result resolution cannot replay an uncertain original even when its receipt is not yet found', async () => {
  const f = fixture();
  try {
    f.session.change({
      ...f.session.snapshot,
      title: 'private before revocation',
    });
    f.block(true);
    await assert.rejects(f.session.flush(), /network/);
    const original = structuredClone(f.session.inFlight);
    await assert.rejects(
      f.session.flush({queryOnly: true}),
      error => error.code === 'ORIGINAL_UNCONFIRMED',
    );
    assert.deepEqual(f.session.inFlight, original);
    assert.equal(f.requests.length, 1);
    assert.equal(f.session.automaticReplayAttempts, 0);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('automatic unknown replay is query-first, persisted before sending and cannot replenish its budget on refresh', async () => {
  let queries = 0,
    submissions = 0;
  const f = fixture({
    query: async () => {
      queries++;
      return null;
    },
    submit: async () => {
      submissions++;
      if (submissions > 1)
        assert.equal(f.records.at(-1).automaticReplayAttempts, submissions - 1);
      throw new Error('lost result');
    },
  });
  let resumed;
  try {
    f.session.change({...f.session.snapshot, title: 'private draft'});
    await assert.rejects(f.session.flush(), /lost result/);
    const original = structuredClone(f.session.inFlight);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await assert.rejects(f.session.flush({automatic: true}), /lost result/);
      assert.equal(queries, attempt * 3);
      assert.equal(submissions, attempt + 1);
      assert.deepEqual(f.session.inFlight, original);
    }
    resumed = new CollaborationSession({
      scope: f.session.scope,
      initial: f.session.confirmed,
      recovery: f.session.record(),
      journal: f.session.journal,
      transport: f.session.transport,
    });
    await assert.rejects(resumed.flush({automatic: true}), /REPLAY_BUDGET/);
    assert.equal(submissions, 3);
    assert.equal(resumed.status, 'UNKNOWN');
    assert.deepEqual(resumed.inFlight, original);
    resumed.journal.put = async () => {
      throw new Error('quota');
    };
    resumed.automaticReplayAttempts = 0;
    await assert.rejects(
      resumed.flush({automatic: true}),
      /RECOVERY_UNPROTECTED/,
    );
    assert.equal(
      submissions,
      3,
      'automatic replay cannot bypass a failed counter transaction',
    );
  } finally {
    resumed?.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test("accepted bytes that lose a competing single-value field preserve the user's semantic input for local recovery", async () => {
  const f = fixture(
    {},
    {
      title: 'canvas',
      graph: {
        schemaVersion: 2,
        connections: [],
        nodes: [
          {
            id: 'n',
            type: 'text',
            nodeTypeVersion: 1,
            title: 'original',
            position: {x: 0, y: 0},
            width: 200,
            height: 100,
          },
        ],
      },
    },
  );
  try {
    f.session.doc.clientID = 1;
    const local = structuredClone(f.session.snapshot);
    local.graph.nodes[0].title = 'my intended title';
    f.session.change(local);
    const vector = Y.encodeStateVector(f.server);
    f.server.clientID = 2;
    f.server
      .getMap('canvas')
      .get('nodes')
      .get('n')
      .get('data')
      .set('title', 'accepted peer title');
    await f.session.receive({
      epoch: 'epoch',
      commitSeq: '1',
      contentRevision: '2',
      graphHash: 'peer',
      update: binary(Y.encodeStateAsUpdate(f.server, vector)),
    });
    assert.equal(
      f.session.snapshot.graph.nodes[0].title,
      'accepted peer title',
    );
    f.session.transport.submit = async request => {
      Y.applyUpdate(f.server, Buffer.from(request.update, 'base64'));
      return {
        ...request,
        commitSeq: '2',
        contentRevision: '2',
        graphHash: 'peer',
        effect: 'CAUSAL_CHANGE',
      };
    };
    await f.session.flush();
    assert.equal(
      f.session.status,
      'REJECTED',
      'durable receipt cannot pretend all visible intent prevailed',
    );
    assert.equal(
      f.session.inFlight,
      null,
      'the original outcome is known and must never be replayed',
    );
    assert.equal(f.session.sealed.reason, 'UNAPPLIED_FIELDS');
    assert.equal(
      f.session.sealed.snapshot.graph.nodes[0].title,
      'my intended title',
    );
    assert.equal(
      f.session.snapshot.graph.nodes[0].title,
      'accepted peer title',
    );
    assert.equal(f.session.sealed.originalOutcome, 'COMMITTED');
    assert.equal(f.session.sealed.intents[0].field, 'title');
    assert.deepEqual(f.records.at(-1).sealed.intents, f.session.sealed.intents);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('a losing local field remains recoverable when its node is deleted before the original update is sent', async () => {
  const f = fixture(
    {},
    {
      title: 'canvas',
      graph: {
        schemaVersion: 2,
        connections: [],
        nodes: [
          {
            id: 'n',
            type: 'text',
            nodeTypeVersion: 1,
            title: 'original',
            position: {x: 0, y: 0},
            width: 200,
            height: 100,
          },
        ],
      },
    },
  );
  try {
    f.session.doc.clientID = 1;
    const local = structuredClone(f.session.snapshot);
    local.graph.nodes[0].title = 'private intent';
    f.session.change(local);
    let vector = Y.encodeStateVector(f.server);
    f.server.clientID = 2;
    f.server
      .getMap('canvas')
      .get('nodes')
      .get('n')
      .get('data')
      .set('title', 'peer');
    await f.session.receive({
      epoch: 'epoch',
      commitSeq: '1',
      contentRevision: '2',
      graphHash: 'peer',
      update: binary(Y.encodeStateAsUpdate(f.server, vector)),
    });
    vector = Y.encodeStateVector(f.server);
    f.server.getMap('canvas').get('nodes').delete('n');
    await f.session.receive({
      epoch: 'epoch',
      commitSeq: '2',
      contentRevision: '3',
      graphHash: 'deleted',
      update: binary(Y.encodeStateAsUpdate(f.server, vector)),
    });
    assert.equal(f.session.status, 'REJECTED');
    assert.equal(
      f.session.sealed.snapshot.graph.nodes[0].title,
      'private intent',
    );
    assert.equal(f.session.sealed.snapshot.graph.nodes[0].width, 200);
    assert.equal(f.session.sealed.intents[0].after.value, 'private intent');
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('undoing a field while its first value is in flight keeps a separate semantic intent for the later batch', async () => {
  const f = fixture(
    {},
    {
      title: 'canvas',
      graph: {
        schemaVersion: 2,
        connections: [],
        nodes: [
          {
            id: 'n',
            type: 'text',
            nodeTypeVersion: 1,
            title: 'original',
            position: {x: 0, y: 0},
            width: 200,
            height: 100,
          },
        ],
      },
    },
  );
  let release, started;
  const held = new Promise(resolve => {
    release = resolve;
  });
  const beginning = new Promise(resolve => {
    started = resolve;
  });
  const submit = f.session.transport.submit;
  f.session.transport.submit = async request => {
    started();
    await held;
    return submit(request);
  };
  try {
    const moved = structuredClone(f.session.snapshot);
    moved.graph.nodes[0].position.x = 10;
    f.session.change(moved);
    const saving = f.session.flush();
    await beginning;
    const undone = structuredClone(f.session.snapshot);
    undone.graph.nodes[0].position.x = 0;
    f.session.change(undone);
    release();
    await saving;
    assert.equal(f.session.status, 'DIRTY');
    const intent = f.session
      .record()
      .intents.find(value => value.field === 'placement');
    assert.equal(intent.after.value.position.x, 0);
    assert.equal(intent.before.value.position.x, 10);
    await f.session.flush();
    assert.equal(f.session.status, 'CLEAN');
  } finally {
    release();
    f.session.destroy();
    f.server.destroy();
  }
});

test('a later peer edit is never mistaken for an unapplied original when its immutable business snapshot proves acceptance', async () => {
  const f = fixture();
  let reads = 0,
    accepted;
  try {
    f.session.change({...f.session.snapshot, title: 'accepted original'});
    f.session.transport.submit = async request => {
      Y.applyUpdate(f.server, Buffer.from(request.update, 'base64'));
      accepted = readCanvasDocument(f.server);
      f.server.getMap('canvas').set('title', 'later peer edit');
      await f.session.receive({
        epoch: 'epoch',
        commitSeq: '2',
        contentRevision: '3',
        graphHash: 'later',
        snapshot: true,
        update: binary(Y.encodeStateAsUpdate(f.server)),
      });
      return {
        ...request,
        commitSeq: '1',
        contentRevision: '2',
        graphHash: 'original',
        effect: 'VISIBLE_CHANGE',
        snapshotId: '123',
      };
    };
    f.session.transport.confirmedSnapshot = async receipt => {
      reads++;
      assert.equal(receipt.snapshotId, '123');
      return accepted;
    };
    await f.session.flush();
    assert.equal(reads, 1);
    assert.equal(f.session.status, 'CLEAN');
    assert.equal(f.session.sealed, null);
    assert.equal(f.session.snapshot.title, 'later peer edit');
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('refresh while checking an accepted prefix preserves its known receipt and never queries or resends that update', async () => {
  const f = fixture();
  let release, proofStarted, accepted, resumed;
  const held = new Promise(resolve => {
    release = resolve;
  });
  const started = new Promise(resolve => {
    proofStarted = resolve;
  });
  try {
    f.session.change({...f.session.snapshot, title: 'accepted original'});
    f.session.transport.submit = async request => {
      Y.applyUpdate(f.server, Buffer.from(request.update, 'base64'));
      accepted = readCanvasDocument(f.server);
      f.server.getMap('canvas').set('title', 'later peer edit');
      await f.session.receive({
        epoch: 'epoch',
        commitSeq: '2',
        contentRevision: '3',
        graphHash: 'later',
        snapshot: true,
        update: binary(Y.encodeStateAsUpdate(f.server)),
      });
      return {
        ...request,
        commitSeq: '1',
        contentRevision: '2',
        graphHash: 'original',
        effect: 'VISIBLE_CHANGE',
        snapshotId: '123',
      };
    };
    f.session.transport.confirmedSnapshot = async () => {
      proofStarted();
      await held;
      return accepted;
    };
    const saving = f.session.flush();
    await started;
    const record = await f.session.persist();
    assert.equal(record.acceptedReceipt.snapshotId, '123');
    assert.equal(record.inFlight.updateId, record.acceptedReceipt.updateId);
    let requests = 0;
    resumed = new CollaborationSession({
      scope: f.session.scope,
      initial: f.session.confirmed,
      recovery: record,
      journal: f.session.journal,
      transport: {
        query: async () => {
          requests++;
          throw Error('must not query');
        },
        submit: async () => {
          requests++;
          throw Error('must not resend');
        },
        confirmedSnapshot: async () => accepted,
      },
    });
    await resumed.flush();
    assert.equal(requests, 0);
    assert.equal(resumed.status, 'CLEAN');
    assert.equal(resumed.snapshot.title, 'later peer edit');
    release();
    await saving;
  } finally {
    release();
    resumed?.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});
test('a pending explicit undo can follow its own acknowledged delete without sealing or using a stale restoration watermark', async () => {
  const node = {
    id: 'n',
    type: 'text',
    nodeTypeVersion: 1,
    title: 'text',
    position: {x: 0, y: 0},
    width: 200,
    height: 100,
  };
  const epoch = crypto.randomUUID();
  const f = fixture(
    {},
    {...value, graph: {...value.graph, nodes: [node]}},
    epoch,
  );
  const undo = canvasUndoManager(f.session.doc);
  let release, submitted;
  const started = new Promise(resolve => {
    submitted = resolve;
  });
  const held = new Promise(resolve => {
    release = resolve;
  });
  const originalSubmit = f.session.transport.submit;
  let first = true;
  f.session.transport.submit = async request => {
    if (first) {
      first = false;
      submitted();
      await held;
    }
    return originalSubmit(request);
  };
  try {
    f.session.change(value);
    const saving = f.session.flush();
    await started;
    applyCanvasHistory(f.session.doc, undo, 'undo', {epoch, commitSeq: '0'});
    const moved = structuredClone(f.session.snapshot);
    moved.graph.nodes[0].position.x = 10;
    f.session.change(moved);
    release();
    await saving;
    assert.equal(f.session.sealed, null);
    assert.equal(f.session.status, 'DIRTY');
    assert.equal(
      f.session.doc.getMap('canvas').get('restoration').sourceCommitSeq,
      '1',
    );
    await f.session.flush();
    assert.equal(f.session.status, 'CLEAN');
    assert.equal(readCanvasDocument(f.server).graph.nodes[0].position.x, 10);
  } finally {
    release();
    undo.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});
test('a remote deletion preserves IME text that has reached the DOM but not a Yjs transaction, including a late composition tail', async () => {
  const node = {
    id: 'n',
    type: 'text',
    nodeTypeVersion: 1,
    title: 'text',
    position: {x: 0, y: 0},
    width: 200,
    height: 100,
  };
  const f = fixture({}, {...value, graph: {...value.graph, nodes: [node]}});
  const draft = text => ({
    schemaVersion: 1,
    content: {
      type: 'doc',
      content: [{type: 'paragraph', content: [{type: 'text', text}]}],
    },
  });
  try {
    f.session.setTextDraft('n', draft('组合输入中'), node);
    const vector = Y.encodeStateVector(f.server);
    f.server.getMap('canvas').get('nodes').delete('n');
    await f.session.receive({
      epoch: 'epoch',
      commitSeq: '1',
      contentRevision: '2',
      graphHash: 'deleted',
      update: binary(Y.encodeStateAsUpdate(f.server, vector)),
    });
    assert.equal(f.session.status, 'REJECTED');
    assert.equal(
      f.session.sealed.snapshot.graph.nodes[0].textDocument.content.content[0]
        .content[0].text,
      '组合输入中',
    );
    f.session.setTextDraft('n', draft('组合输入中文'), node);
    await f.session.protect();
    assert.equal(
      f.records.at(-1).sealed.snapshot.graph.nodes[0].textDocument.content
        .content[0].content[0].text,
      '组合输入中文',
    );
    assert.equal(f.session.snapshot.graph.nodes.length, 0);
    assert.equal(f.requests.length, 0);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('unknown result retains original frozen bytes and later input until its own ACK', async () => {
  const f = fixture();
  try {
    f.session.change({...value, title: '甲'});
    f.block(true);
    await assert.rejects(f.session.flush(), /network/);
    assert.equal(f.session.status, 'UNKNOWN');
    const original = structuredClone(f.requests[0]);
    f.session.change({...value, title: '甲乙'});
    f.block(false);
    await f.session.flush();
    assert.deepEqual(f.requests[1], original);
    assert.equal(f.session.status, 'DIRTY');
    await f.session.flush();
    assert.equal(f.session.status, 'CLEAN');
    assert.equal(readCanvasDocument(f.server).title, '甲乙');
    assert.equal(f.records[0].inFlight.update, original.update);
    assert.notEqual(f.requests[2].updateId, original.updateId);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});
test('a denied original-result query cannot prove that an unknown write was rejected', async () => {
  const f = fixture();
  try {
    f.session.change({...value, title: 'unknown'});
    f.block(true);
    await assert.rejects(f.session.flush(), /network/);
    const original = structuredClone(f.session.inFlight);
    f.session.transport.query = async () => {
      throw Object.assign(new Error('access lost'), {definitive: true});
    };
    await assert.rejects(f.session.flush(), /access lost/);
    assert.equal(f.session.status, 'UNKNOWN');
    assert.deepEqual(f.session.inFlight, original);
    assert.equal(f.session.sealed, null);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('a definitively denied replay keeps the unknown original queryable and never replays its dependent chain', async () => {
  const f = fixture();
  try {
    f.session.change({...value, title: 'original'});
    f.block(true);
    await assert.rejects(f.session.flush(), /network/);
    const original = structuredClone(f.session.inFlight);
    f.session.change({...value, title: 'later'});
    let replays = 0;
    f.session.transport.submit = async () => {
      replays++;
      throw Object.assign(new Error('replay denied'), {
        definitive: true,
        code: 'IMMUTABLE_FIELD',
      });
    };
    await assert.rejects(f.session.flush(), /replay denied/);
    assert.equal(f.session.status, 'UNKNOWN');
    assert.equal(f.session.inFlight.updateId, original.updateId);
    assert.equal(f.session.sealed.snapshot.title, 'later');
    await assert.rejects(f.session.flush(), /ORIGINAL_UNCONFIRMED/);
    assert.equal(replays, 1);
    Y.applyUpdate(f.server, Buffer.from(original.update, 'base64'));
    f.session.transport.query = async () => ({
      ...original,
      commitSeq: '1',
      contentRevision: '2',
      graphHash: 'accepted',
      effect: 'VISIBLE_CHANGE',
    });
    await f.session.flush();
    assert.equal(f.session.inFlight, null);
    assert.equal(f.session.status, 'REJECTED');
    assert.equal(f.session.snapshot.title, 'original');
    assert.equal(f.session.sealed.snapshot.title, 'later');
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('committed remote content never enters the local send queue', async () => {
  const f = fixture();
  try {
    const before = Y.encodeStateVector(f.server);
    f.server.getMap('canvas').set('title', '远端');
    await f.session.receive({
      epoch: 'epoch',
      commitSeq: '1',
      contentRevision: '2',
      graphHash: 'remote',
      update: binary(Y.encodeStateAsUpdate(f.server, before)),
    });
    assert.equal(f.session.snapshot.title, '远端');
    assert.equal(f.session.status, 'CLEAN');
    await f.session.flush();
    assert.equal(f.requests.length, 0);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('business rejection seals the dependent local chain before replacing the polluted document', async () => {
  const f = fixture({
    submit: async () => {
      throw Object.assign(new Error('invalid'), {
        definitive: true,
        code: 'INVALID_GRAPH',
      });
    },
  });
  try {
    const polluted = f.session.doc;
    f.session.change({...value, title: '被拒稿'});
    await assert.rejects(f.session.flush(), /invalid/);
    assert.equal(f.session.status, 'REJECTED');
    assert.notEqual(f.session.doc, polluted);
    assert.equal(f.session.snapshot.title, '画布');
    assert.equal(f.records.at(-1).sealed.snapshot.title, '被拒稿');
    assert.throws(
      () => f.session.change({...value, title: '不能继续'}),
      /RECOVERY_REQUIRED/,
    );
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('unavailable journal preserves online saving without claiming local protection', async () => {
  const f = fixture();
  try {
    f.session.journal.put = async () => {
      throw new Error('quota');
    };
    f.session.change({...value, title: '本地'});
    await f.session.flush();
    assert.equal(f.requests.length, 1);
    assert.equal(f.session.protected, false);
    assert.equal(f.session.snapshot.title, '本地');
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('restored pending edits wait for the journal even with parallel fresh saves enabled', async () => {
  const f = fixture();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.session.change({...value, title: '刷新后恢复的本机草稿'});
  const restored = new CollaborationSession({
    scope: f.session.scope,
    initial: f.session.confirmed,
    recovery: f.session.record(),
    transport: f.session.transport,
    allowParallelDraftWrite: true,
    journal: {
      put: async () => {
        started.resolve();
        await release.promise;
      },
    },
  });
  const flushed = restored.flush();
  try {
    await started.promise;
    assert.equal(restored.parallelSubmission, false);
    assert.equal(f.requests.length, 0);
    release.resolve();
    await flushed;
    assert.equal(f.requests.length, 1);
    assert.equal(restored.status, 'CLEAN');
  } finally {
    release.resolve();
    restored.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('refresh queries the frozen original and keeps a sealed draft out of the fresh document', async () => {
  const f = fixture({
    submit: async () => {
      throw Object.assign(new Error('rejected'), {
        definitive: true,
        code: 'INVALID_GRAPH',
      });
    },
  });
  let restored;
  try {
    f.session.change({...value, title: '封存'});
    await assert.rejects(f.session.flush());
    restored = new CollaborationSession({
      scope: f.session.scope,
      initial: f.session.confirmed,
      recovery: f.records.at(-1),
      journal: f.session.journal,
      transport: f.session.transport,
    });
    assert.equal(restored.status, 'REJECTED');
    assert.equal(restored.snapshot.title, '画布');
  } finally {
    restored?.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('ACK persistence failure preserves the known durable result without resending', async () => {
  const f = fixture();
  try {
    f.session.change({...value, title: '已提交'});
    const save = f.session.journal.put;
    f.session.journal.put = async record => {
      if (!record.inFlight) throw new Error('quota after ACK');
      return save(record);
    };
    await f.session.flush();
    assert.equal(f.session.status, 'CLEAN');
    assert.equal(f.session.protected, false);
    await f.session.flush();
    assert.equal(f.requests.length, 1);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('a crash while hashing preserves unsent bytes as pending and recovery continues its persisted generation', async () => {
  const f = fixture();
  let restored;
  try {
    f.session.change({...value, title: '未发送稿'});
    const sending = f.session.flush();
    const crash = f.session.record();
    assert.equal(crash.inFlight, null);
    assert.equal(crash.pending.length, 1);
    await sending;
    restored = new CollaborationSession({
      scope: f.session.scope,
      initial: f.session.confirmed,
      recovery: {...crash, generation: 7},
      journal: f.session.journal,
      transport: f.session.transport,
    });
    assert.equal(restored.generation, 7);
    assert.equal(restored.snapshot.title, '未发送稿');
  } finally {
    restored?.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('remote deletion seals a readable preimage of unconfirmed node edits instead of silently acknowledging hidden CRDT changes', async () => {
  const source = {
    ...value,
    graph: {
      ...value.graph,
      nodes: [
        {
          id: 'n',
          type: 'group',
          nodeTypeVersion: 1,
          title: '原节点',
          position: {x: 0, y: 0},
          width: 320,
          height: 200,
          zIndex: 0,
        },
      ],
    },
  };
  const f = fixture({}, source);
  try {
    const local = structuredClone(source);
    local.graph.nodes[0].title = '未确认输入';
    f.session.change(local);
    const before = Y.encodeStateVector(f.server);
    f.server.getMap('canvas').get('nodes').delete('n');
    await f.session.receive({
      epoch: 'epoch',
      commitSeq: '1',
      contentRevision: '2',
      graphHash: 'deleted',
      update: binary(Y.encodeStateAsUpdate(f.server, before)),
    });
    assert.equal(f.session.snapshot.graph.nodes.length, 0);
    assert.equal(f.session.status, 'REJECTED');
    assert.equal(
      f.records.at(-1).sealed.snapshot.graph.nodes[0].title,
      '未确认输入',
    );
    await assert.rejects(f.session.flush(), /RECOVERY_REQUIRED/);
    assert.equal(f.requests.length, 0);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('clean peer deltas retire journal state without cloning the graph and still expose an exact checkpoint on demand', async () => {
  const f = fixture();
  const retired = [];
  f.session.journal.clear = async (scope, generation) =>
    retired.push([scope.epoch, generation]);
  const previous = f.session.confirmed;
  try {
    f.server.getMap('canvas').set('title', 'peer');
    await f.session.receive({
      ...previous,
      commitSeq: '1',
      contentRevision: '2',
      update: binary(Y.encodeStateAsUpdate(f.server)),
    });
    assert.equal(retired.length, 1);
    assert.equal(f.records.length, 0);
    assert.equal(previous.commitSeq, '0');
    assert.equal(f.session.head.commitSeq, '1');
    assert.equal(
      f.session.record().confirmed.update,
      binary(Y.encodeStateAsUpdate(f.server)),
    );
    f.session.change({...f.session.snapshot, title: 'pending'});
    await f.session.protect();
    assert.equal(f.records.length, 1);
    assert.equal(retired.length, 1);
  } finally {
    f.session.destroy();
    f.server.destroy();
  }
});

test('compact recovery retains a peer fit, the frozen automatic request and the human move behind it', async () => {
  const f = fixture(
    {},
    {
      title: 'media',
      graph: {
        schemaVersion: 2,
        connections: [],
        nodes: [
          {
            id: 'a',
            type: 'image',
            position: {x: 1, y: 2},
            width: 160,
            height: 100,
            title: 'p'.repeat(110000),
          },
          {
            id: 'b',
            type: 'video',
            position: {x: 9, y: 9},
            width: 160,
            height: 100,
          },
        ],
      },
    },
  );
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const patches = [],
    writes = [],
    signals = [];
  const initial = f.session.confirmed;
  const session = new CollaborationSession({
    scope: f.session.scope,
    initial,
    journal: {
      positions: () => async patch => patches.push(patch),
      put: async record => writes.push(record),
      clear: async () => {},
    },
    transport: {
      submit: async () => {
        throw new Error('network');
      },
      query: async () => null,
    },
    changed: (_, __, moves, history, sizes) => {
      if (sizes) {
        assert.equal(moves, undefined);
        assert.equal(history, undefined);
        signals.push([...sizes.keys()]);
        for (const size of sizes.values()) size.height = 13;
      }
    },
  });
  try {
    let delta;
    f.server.once('update', b => {
      delta = binary(b);
    });
    f.server
      .getMap('canvas')
      .get('nodes')
      .get('b')
      .set('size', {width: 160, height: 90});
    await session.receive({
      ...initial,
      update: delta,
      commitSeq: '1',
      contentRevision: '2',
    });
    assert.equal(
      session.fitMedia('1', new Map([['a', {width: 160, height: 80}]])),
      true,
    );
    assert.deepEqual(signals, [['b'], ['a']]);
    const sending = session.flush();
    assert.equal(session.record().intents[0].originalOnly, true);
    await assert.rejects(sending, /network/);
    session.moveNodes(new Map([['a', {x: 52, y: 93}]]));
    assert.equal(await session.protect(), true);
    assert.equal(writes.length, 0);
    const patch = patches.at(-1);
    assert.deepEqual(patch.tail, [delta]);
    assert.ok(JSON.stringify(patch).length < 4096);
    const restored = restorePositionRecord(initial.update, patch);
    assert.deepEqual(restored.inFlight, session.inFlight);
    assert.equal(restored.inFlightIntents[0].originalOnly, true);
    assert.equal(restored.intents[0].field, 'placement');
    assert.equal(restored.intents[0].originalOnly, undefined);
    assert.deepEqual(restored.snapshot, session.snapshot);
    assert.equal(
      restored.snapshot.graph.nodes.find(n => n.id === 'b').height,
      90,
    );
    assert.equal(
      restored.snapshot.graph.nodes.find(n => n.id === 'a').height,
      80,
    );
    assert.deepEqual(
      restored.snapshot.graph.nodes.find(n => n.id === 'a').position,
      {x: 52, y: 93},
    );
  } finally {
    session.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('a remote append reuses only the unchanged prefix and can recover the next private move', async () => {
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const {applyCanvasChanges} = await import('../dist/document/model.js');
  const node = id => ({id, type: 'text', title: id, position: {x: 0, y: 0}});
  const server = createCanvasDocument({
    ...value,
    graph: {...value.graph, nodes: [node('z')]},
  });
  const initial = {
    epoch: '1',
    commitSeq: '0',
    contentRevision: '1',
    graphHash: 'hash',
    update: binary(Y.encodeStateAsUpdate(server)),
  };
  const patches = [],
    checked = [];
  const session = new CollaborationSession({
    scope: {actorKey: 'USER:1', canvasId: '10', sessionId: 'window-a'},
    initial,
    journal: {
      positions: () =>
        Object.assign(async p => patches.push(p), {
          acceptNodes(rows) {
            checked.push(...rows.map(r => r.id));
            return true;
          },
        }),
      clear: async () => {},
      put: async () => {},
    },
    transport: {},
  });
  async function remote(seq, edit) {
    const before = readCanvasDocument(server);
    const after = structuredClone(before);
    edit(after.graph.nodes);
    const vector = Y.encodeStateVector(server);
    applyCanvasChanges(server, before, after);
    const revision = session.projectionRevision;
    await session.receive({
      ...initial,
      commitSeq: String(seq),
      contentRevision: String(seq + 1),
      update: binary(Y.encodeStateAsUpdate(server, vector)),
    });
    assert.deepEqual(session.committedSnapshot, readCanvasDocument(server));
    assert.deepEqual(session.snapshot, readCanvasDocument(session.doc));
    return session.nodeChangesSince(revision);
  }
  try {
    const rows = await remote(1, nodes => nodes.push(node('b'), node('a')));
    assert.deepEqual(rows, [
      {slot: 1, node: node('b')},
      {slot: 2, node: node('a')},
    ]);
    rows[0].node.title = 'outside';
    assert.equal(session.snapshot.graph.nodes[1].title, 'b');
    await remote(2, nodes =>
      nodes.push({...node('c'), title: 'x'.repeat(9000)}),
    );
    assert.deepEqual(new Set(checked), new Set(['a', 'b', 'c']));
    const moved = session.snapshot;
    moved.graph.nodes[0].position.x = 47;
    session.change(moved);
    await session.protect();
    const restored = restorePositionRecord(initial.update, patches.at(-1));
    assert.deepEqual(restored.snapshot, moved);
    assert.equal(
      restored.confirmed.update,
      binary(Y.encodeStateAsUpdate(server)),
    );
    // Reordering, deletion and changes under an existing row need the full graph.
    assert.equal(
      await remote(3, nodes => nodes.unshift(node('first'))),
      undefined,
    );
    assert.equal(
      await remote(4, nodes => {
        nodes[1].title = 'peer';
        nodes.push(node('d'));
      }),
      undefined,
    );
    assert.equal(
      await remote(5, nodes => nodes.splice(-1, 1, node('e'))),
      undefined,
    );
    assert.equal(session.snapshot.graph.nodes[1].position.x, 47);
  } finally {
    session.destroy();
    server.destroy();
  }
});

test('bounded node transactions reuse a checked base and preserve the exact pending edit across reopen', async () => {
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const {applyCanvasChanges} = await import('../dist/document/model.js');
  const f = fixture(
    {},
    {
      ...value,
      graph: {
        ...value.graph,
        nodes: ['a', 'b', 'c'].map(id => ({
          id,
          type: 'text',
          position: {x: 0, y: 0},
          title: id === 'c' ? 'x'.repeat(100000) : id,
        })),
      },
    },
  );
  const initial = f.session.confirmed;
  const patches = [],
    full = [],
    validated = [];
  const session = new CollaborationSession({
    scope: f.session.scope,
    initial,
    journal: {
      positions: () =>
        Object.assign(async p => patches.push(p), {
          acceptNodes(rows) {
            validated.push(...rows.map(r => r.id));
            return !rows.some(r => r.title === 'unsupported');
          },
        }),
      clear: async () => {},
      put: async p => full.push(p),
    },
    transport: {
      submit: async () => {
        throw new Error('network');
      },
      query: async () => null,
    },
  });
  try {
    const peer = readCanvasDocument(f.server);
    const changed = structuredClone(peer);
    changed.graph.nodes[1].title = 'peer';
    let delta;
    f.server.once('update', u => {
      delta = binary(u);
    });
    applyCanvasChanges(f.server, peer, changed);
    const first = session.projectionRevision;
    await session.receive({
      ...initial,
      commitSeq: '1',
      contentRevision: '2',
      update: delta,
    });
    const rows = session.nodeChangesSince(first);
    assert.deepEqual(rows, [{slot: 1, node: changed.graph.nodes[1]}]);
    rows[0].node.title = 'detached';
    assert.deepEqual(session.snapshot, changed);
    const next = session.projectionRevision;
    const after = session.snapshot;
    after.graph.nodes[0].title = 'local';
    session.change(after);
    assert.equal(session.nodeChangesSince(first), undefined);
    assert.deepEqual(session.nodeChangesSince(next), [
      {slot: 0, node: after.graph.nodes[0]},
    ]);
    await assert.rejects(session.flush(), /network/);
    assert.equal(full.length, 0);
    assert.ok(
      validated.includes('a') &&
        validated.includes('b') &&
        !validated.includes('c'),
    );
    assert.ok(JSON.stringify(patches.at(-1)).length < 4096);
    const restored = restorePositionRecord(initial.update, patches.at(-1));
    assert.deepEqual(restored.snapshot, after);
    assert.deepEqual(restored.inFlight, session.inFlight);
    assert.deepEqual(
      restored.inFlightIntents,
      session.record().inFlightIntents,
    );
    assert.equal(
      restored.confirmed.update,
      binary(Y.encodeStateAsUpdate(f.server)),
    );
    after.graph.nodes[0].title = 'unsupported';
    session.change(after);
    await session.protect();
    assert.deepEqual(full.at(-1).snapshot, after);
    const structural = session.projectionRevision;
    after.graph.nodes.reverse();
    session.change(after);
    assert.equal(session.nodeChangesSince(structural), undefined);
    assert.deepEqual(session.snapshot, readCanvasDocument(session.doc));
  } finally {
    session.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('an interrupted compact position journal recreates the same checkpoint, intent, and frozen identity after peer changes', async () => {
  const initialValue = {
    title: 'recover',
    graph: {
      schemaVersion: 2,
      nodes: [
        {
          id: 'n',
          type: 'text',
          position: {x: 0, y: 0},
          title: 'a'.repeat(110000),
        },
      ],
      connections: [],
    },
  };
  const f = fixture({}, initialValue);
  const records = [],
    patches = [];
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const initial = f.session.confirmed;
  const session = new CollaborationSession({
    scope: f.session.scope,
    initial,
    journal: {
      positions: () => async rec => patches.push(rec),
      put: async rec => records.push(rec),
      clear: async () => {},
    },
    transport: {
      submit: async () => {
        throw new Error('network');
      },
      query: async () => null,
    },
  });
  try {
    const peer = readCanvasDocument(f.server);
    const moved = structuredClone(peer);
    moved.graph.nodes[0].position.x = 100;
    let delta;
    f.server.once('update', value => {
      delta = binary(value);
    });
    const {applyCanvasChanges} = await import('../dist/document/model.js');
    applyCanvasChanges(f.server, peer, moved);
    await session.receive({
      ...initial,
      commitSeq: '1',
      contentRevision: '2',
      update: delta,
    });
    const after = session.snapshot;
    after.graph.nodes[0].position.x = 231;
    session.change(after);
    await assert.rejects(session.flush(), /network/);
    assert.ok(patches.length > 0);
    const patch = patches[0];
    assert.deepEqual(patch.tail, [delta]);
    assert.ok(JSON.stringify(patch).length < 4096);
    const restored = restorePositionRecord(initial.update, patch);
    assert.deepEqual(restored.snapshot, after);
    assert.equal(
      restored.confirmed.update,
      binary(Y.encodeStateAsUpdate(f.server)),
    );
    assert.deepEqual(restored.inFlight, session.inFlight);
    const reopened = new CollaborationSession({
      initial: restored.confirmed,
      scope: restored.scope,
      recovery: restored,
      journal: session.journal,
      transport: session.transport,
    });
    try {
      assert.equal(reopened.status, 'UNKNOWN');
      assert.deepEqual(reopened.snapshot, after);
      assert.deepEqual(reopened.inFlight, restored.inFlight);
    } finally {
      reopened.destroy();
    }
    // Simulate a second drag before the first receipt and a crash. Neither
    // the original identity nor the later intent may be replaced.
    const queued = session.snapshot;
    queued.graph.nodes[0].position.x = 305;
    session.change(queued);
    await session.protect();
    assert.equal(records.length, 0);
    const combined = restorePositionRecord(initial.update, patches.at(-1));
    assert.deepEqual(combined.inFlight, restored.inFlight);
    assert.equal(combined.pending.length, 1);
    assert.deepEqual(combined.snapshot, queued);
    assert.deepEqual(combined.intents, session.record().intents);
    assert.throws(() =>
      restorePositionRecord(initial.update, {
        ...patch,
        pending: Array(130).fill(delta),
      }),
    );
    session.setForms({local: 'form'});
    await session.protect();
    assert.equal(records.at(-1).forms.local, 'form');
  } finally {
    session.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('placement tracking preserves unrelated edits, new entities and the first preimage', () => {
  const f = fixture(
    {},
    {
      title: 'positions',
      graph: {
        schemaVersion: 2,
        nodes: [
          {id: 'a', type: 'text', title: 'A', position: {x: 0, y: 0}},
          {id: 'b', type: 'text', title: 'B', position: {x: 20, y: 1}},
        ],
        connections: [],
      },
    },
  );
  const s = f.session;
  try {
    const after = s.snapshot;
    after.graph.nodes[1].title = 'edited';
    after.graph.nodes.push({id: 'c', type: 'text', position: {x: 50, y: 0}});
    s.change(after);
    assert.ok(
      s.moveNodes(
        new Map([
          ['a', {x: 10, y: 0}],
          ['c', {x: 60, y: 0}],
        ]),
      ),
    );
    assert.ok(s.moveNodes(new Map([['a', {x: 15, y: 0}]])));
    const intents = s.record().intents;
    assert.equal(intents.length, 3);
    const a = intents.find(i => i.id === 'a');
    assert.equal(a.field, 'placement');
    assert.equal(a.before.value.position.x, 0);
    assert.equal(a.after.value.position.x, 15);
    assert.equal(intents.find(i => i.id === 'b').after.value, 'edited');
    assert.equal(intents.find(i => i.id === 'c').after.value.position.x, 60);
    assert.ok(s.moveNodes(new Map([['a', {x: 0, y: 0}]])));
    assert.equal(
      s.record().intents.some(i => i.id === 'a'),
      false,
    );
    assert.deepEqual(s.snapshot, readCanvasDocument(s.doc));
  } finally {
    s.destroy();
    f.server.destroy();
  }
});

test('moveNodes journals only changed placements even on a small canvas', async () => {
  const f = fixture(
    {},
    {
      title: 'drag',
      graph: {
        schemaVersion: 2,
        nodes: [
          {
            id: 'a',
            type: 'text',
            title: 'a',
            position: {x: 1, y: 2},
            parentId: null,
          },
          {id: 'b', type: 'text', position: {x: 3, y: 4}},
        ],
        connections: [],
      },
    },
  );
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const patches = [];
  const initial = f.session.confirmed;
  assert.ok(initial.update.length < 128 * 1024);
  const session = new CollaborationSession({
    scope: f.session.scope,
    initial,
    journal: {
      positions: () => async rec => patches.push(rec),
      put: async () => assert.fail('full journal for a pending position'),
    },
    transport: f.session.transport,
  });
  try {
    const a = {x: 31, y: 42};
    for (const bad of [
      new Map([
        ['a', a],
        ['c', a],
      ]),
      new Map([['a', {x: Infinity, y: 0}]]),
    ]) {
      assert.equal(session.moveNodes(bad), false);
      assert.equal(session.pending.length, 0);
      assert.equal(session.snapshot.graph.nodes[0].position.x, 1);
    }
    assert.ok(
      session.moveNodes(
        new Map([
          ['a', a],
          ['b', {x: -2, y: 15}],
        ]),
        '0',
      ),
    );
    a.x = 99;
    assert.equal(
      session.snapshot.graph.nodes.find(n => n.id === 'a').position.x,
      31,
    );
    assert.equal(session.pending.length, 1);
    assert.equal(await session.protect(), true);
    const restored = restorePositionRecord(initial.update, patches[0]);
    assert.equal(restored.inFlight, null);
    assert.equal(restored.pending.length, 1);
    assert.equal(restored.pendingBaseSeq, '0');
    assert.equal(restored.intents.length, 2);
    assert.deepEqual(restored.snapshot, session.snapshot);
    assert.throws(() =>
      restorePositionRecord(initial.update, {...patches[0], pending: []}),
    );
  } finally {
    session.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('a remote placement exposes only integrated rows and a duplicate cannot reuse the previous change', async () => {
  const f = fixture(
    {},
    {
      title: 'remote',
      graph: {
        schemaVersion: 2,
        nodes: ['a', 'b', 'c'].map(id => ({
          id,
          type: 'text',
          position: {x: 0, y: 0},
        })),
        connections: [],
      },
    },
  );
  const {applyNodePositions} = await import('../dist/document/model.js');
  const initial = f.session.confirmed;
  const observed = [];
  const s = new CollaborationSession({
    scope: f.session.scope,
    initial,
    storage: 'memory',
    transport: f.session.transport,
    changed(_session, _protected, positions) {
      observed.push(positions);
    },
  });
  try {
    s.moveNodes(new Map([['b', {x: 10, y: 15}]]));
    assert.equal(s.committedSnapshot.graph.nodes[1].position.x, 0);
    const vector = Y.encodeStateVector(f.server);
    assert.ok(
      applyNodePositions(
        f.server,
        new Map([
          ['c', {x: 7, y: 8}],
          ['a', {x: -3, y: 0}],
        ]),
      ),
    );
    const update = {
      ...initial,
      commitSeq: '1',
      contentRevision: '2',
      update: binary(Y.encodeStateAsUpdate(f.server, vector)),
    };
    await s.receive(update, false);
    const moves = observed.at(-1);
    assert.deepEqual(
      [...moves],
      [
        ['a', {x: -3, y: 0}],
        ['c', {x: 7, y: 8}],
      ],
    );
    moves.get('a').x = 99;
    assert.equal(s.snapshot.graph.nodes[0].position.x, -3);
    assert.equal(s.snapshot.graph.nodes[1].position.x, 10);
    assert.deepEqual(s.committedSnapshot, readCanvasDocument(f.server));
    await s.receive(update, false);
    assert.equal(observed.at(-1), undefined);
    assert.equal(s.pending.length, 1);
  } finally {
    s.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('continuous peer moves fold confirmed clocks twice without replacing the journal base or losing queued input', async () => {
  const f = fixture(
    {},
    {
      title: 'held',
      graph: {
        schemaVersion: 2,
        nodes: [
          {
            id: 'a',
            type: 'text',
            title: 'a'.repeat(110000),
            position: {x: 0, y: 0},
          },
        ],
        connections: [],
      },
    },
  );
  const {applyNodePositions} = await import('../dist/document/model.js');
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const initial = f.session.confirmed;
  const patches = [];
  let bases = 0;
  const session = new CollaborationSession({
    scope: f.session.scope,
    initial,
    journal: {
      positions: () => {
        bases++;
        return async patch => patches.push(patch);
      },
      put: async () => assert.fail('full journal during continuous movement'),
    },
    transport: f.session.transport,
  });
  try {
    for (let i = 1; i <= 259; i++) {
      let delta;
      f.server.once('update', value => {
        delta = binary(value);
      });
      assert.ok(applyNodePositions(f.server, new Map([['a', {x: i, y: -i}]])));
      await session.receive(
        {
          ...initial,
          commitSeq: String(i),
          contentRevision: String(i + 1),
          update: delta,
        },
        false,
      );
    }
    assert.ok(session.moveNodes(new Map([['a', {x: 1000, y: 2000}]]), '259'));
    assert.equal(await session.protect(), true);
    assert.equal(bases, 1);
    const patch = patches.at(-1);
    assert.equal(patch.tail.length, 3);
    const restored = restorePositionRecord(initial.update, patch);
    assert.equal(
      restored.confirmed.update,
      binary(Y.encodeStateAsUpdate(f.server)),
    );
    assert.equal(restored.pendingBaseSeq, '259');
    assert.equal(restored.pending.length, 1);
    assert.deepEqual(restored.snapshot, session.snapshot);
  } finally {
    session.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});
test('a later root drop survives a rejected in-flight drop without replaying its clocks', async () => {
  for (const client of [51, 53]) {
    const requests = [];
    const start = {
      title: 'move',
      graph: {
        schemaVersion: 2,
        nodes: [{id: 'a', type: 'text', position: {x: 1, y: 1}}],
        connections: [],
      },
    };
    const f = fixture(
      {
        submit: async request => {
          requests.push(request);
          if (requests.length === 1) {
            f.session.moveNodes(new Map([['a', {x: 115, y: 29}]]));
            f.session.moveNodes(new Map([['a', {x: 126, y: 30}]]));
            let delta;
            f.server.once('update', bytes => {
              delta = binary(bytes);
            });
            f.server
              .getMap('canvas')
              .get('nodes')
              .get('a')
              .set('placement', {position: {x: 37, y: 20}});
            await f.session.receive({
              ...f.session.head,
              commitSeq: '1',
              contentRevision: '2',
              graphHash: 'peer',
              update: delta,
            });
            const receipt = {
              ...request,
              ...f.session.head,
              status: 'rejected',
              code: 'FIELD_CONFLICT',
            };
            throw Object.assign(new Error('stale'), {
              code: 'FIELD_CONFLICT',
              definitive: true,
              originalOutcome: 'REJECTED',
              receipt,
            });
          }
          Y.applyUpdate(f.server, Buffer.from(request.update, 'base64'));
          return {
            ...request,
            commitSeq: '2',
            contentRevision: '3',
            graphHash: 'accepted',
            effect: 'VISIBLE_CHANGE',
          };
        },
      },
      start,
    );
    const s = f.session;
    f.server.clientID = 52;
    s.doc.clientID = client;
    try {
      s.moveNodes(new Map([['a', {x: 82, y: 17}]]));
      await s.flush();
      assert.equal(s.status, 'DIRTY');
      assert.equal(s.protected, true);
      assert.deepEqual(s.snapshot.graph.nodes[0].position, {x: 126, y: 30});
      assert.equal(s.committedSnapshot.graph.nodes[0].position.x, 37);
      assert.equal(s.recoverySources.length, 0);
      assert.equal(f.records.at(-1).inFlight, null);
      assert.equal(f.records.at(-1).pending.length, 1);
      await s.flush();
      assert.equal(requests.length, 2);
      assert.notEqual(requests[1].updateId, requests[0].updateId);
      assert.notEqual(requests[1].update, requests[0].update);
      assert.equal(requests[1].guard.baseSeq, '1');
      assert.equal(s.status, 'CLEAN');
      assert.deepEqual(s.snapshot, s.committedSnapshot);
      assert.deepEqual(readCanvasDocument(f.server).graph.nodes[0].position, {
        x: 126,
        y: 30,
      });
      assert.equal(f.server.store.pendingStructs, null);
      assert.equal(f.server.store.pendingDs, null);
    } finally {
      s.destroy();
      f.server.destroy();
    }
  }
});

test('out-and-back drops keep the incremental journal and guard their own target without inventing an intent', async () => {
  const {restorePositionRecord} =
    await import('../dist/collaboration/session.js');
  const f = fixture(
    {},
    {
      title: 'drag',
      graph: {
        schemaVersion: 2,
        nodes: ['a', 'b'].map(id => ({
          id,
          type: 'text',
          position: {x: 0, y: 0},
        })),
        connections: [],
      },
    },
  );
  const initial = f.session.confirmed;
  const patches = [],
    writes = [];
  const started = Promise.withResolvers(),
    proceed = Promise.withResolvers();
  const session = new CollaborationSession({
    scope: f.session.scope,
    initial,
    journal: {
      positions: () => async value => patches.push(value),
      put: async value => writes.push(value),
      clear: async () => {},
    },
    transport: {
      ...f.session.transport,
      submit: async request => {
        started.resolve();
        await proceed.promise;
        return f.session.transport.submit(request);
      },
    },
  });
  const backAndForth = id => {
    for (const x of [28, 56, 28, 0])
      assert.ok(session.moveNodes(new Map([[id, {x, y: 0}]])));
  };
  const merge = id =>
    session.canMergePeerPositions(new Map([[id, {x: 25, y: 3}]]));
  try {
    backAndForth('a');
    assert.deepEqual(session.record().intents, []);
    assert.equal(await session.protect(), true);
    assert.equal(writes.length, 0);
    assert.equal(merge('a'), false);
    assert.equal(merge('b'), true);
    const send = session.flush();
    await started.promise;
    assert.equal(merge('a'), false);
    assert.equal(merge('b'), true);
    backAndForth('a');
    assert.equal(await session.protect(), true);
    assert.equal(writes.length, 0);
    const restored = restorePositionRecord(initial.update, patches.at(-1));
    assert.equal(restored.inFlight.updateId, session.inFlight.updateId);
    assert.equal(restored.pending.length, 4);
    assert.deepEqual(restored.snapshot, session.snapshot);
    assert.deepEqual(restored.intents, []);
    proceed.resolve();
    await send;
    session.setForms({local: 'mixed'});
    await session.protect();
    assert.equal(writes.at(-1).forms.local, 'mixed');
  } finally {
    proceed.resolve();
    session.destroy();
    f.session.destroy();
    f.server.destroy();
  }
});

test('on reconnect, a net-zero local move is still a destination and its exact echoed predecessor needs no full version read', async () => {
  const f = fixture(
    {},
    {
      title: 'resume',
      graph: {
        schemaVersion: 2,
        nodes: ['a', 'b'].map(id => ({
          id,
          type: 'text',
          position: {x: 0, y: 0},
        })),
        connections: [],
      },
    },
  );
  const {session} = f;
  const move = x => session.moveNodes(new Map([['a', {x, y: 0}]]));
  const submit = session.transport.submit;
  let history = 0;
  session.transport.confirmedSnapshot = async () => {
    history++;
    throw Error('no version transfer expected');
  };
  try {
    session.transport.submit = async request => {
      const receipt = await submit(request);
      move(36);
      move(24);
      await session.receive(receipt, false);
      const vector = Y.encodeStateVector(f.server);
      f.server.getMap('canvas').set('title', 'concurrent title');
      await session.receive(
        {
          epoch: 'epoch',
          commitSeq: '2',
          contentRevision: '3',
          graphHash: 'peer',
          update: binary(Y.encodeStateAsUpdate(f.server, vector)),
        },
        false,
      );
      return receipt;
    };
    move(24);
    await session.flush();
    assert.equal(history, 0);
    assert.equal(session.status, 'DIRTY');
    assert.deepEqual(
      [...session.unconfirmedPlacements()],
      [['a', {x: 24, y: 0}]],
    );
    assert.equal(session.snapshot.title, 'concurrent title');
    assert.equal(session.head.commitSeq, '2');
  } finally {
    session.destroy();
    f.server.destroy();
  }
});

test('a canonicalized placement uses only the authenticated update id and exact accepted prefix', async () => {
  for (const mode of [
    'own',
    'foreign',
    'wrong-hash',
    'wrong-bytes',
    'missing',
  ]) {
    const f = fixture(
      {},
      {
        title: 'normalized',
        graph: {
          schemaVersion: 2,
          nodes: [{id: 'a', type: 'text', position: {x: 0, y: 0}}],
          connections: [],
        },
      },
    );
    const {session, server} = f;
    const submit = session.transport.submit;
    let reads = 0;
    try {
      session.transport.submit = async request => {
        const receipt = await submit(request);
        const canonical = binary(Y.encodeStateAsUpdate(server));
        assert.notEqual(canonical, request.update);
        const approved = session.snapshot;
        session.transport.confirmedSnapshot = async () => {
          reads++;
          return approved;
        };
        session.moveNodes(new Map([['a', {x: 0, y: 0}]]));
        await session.receive(
          {
            ...receipt,
            update: canonical,
            ownUpdateId:
              mode === 'foreign'
                ? 'other'
                : mode === 'missing'
                  ? undefined
                  : request.updateId,
            graphHash: mode === 'wrong-hash' ? 'different' : receipt.graphHash,
          },
          false,
        );
        const vector = Y.encodeStateVector(server);
        server.getMap('canvas').set('title', 'peer change');
        await session.receive(
          {
            epoch: 'epoch',
            commitSeq: '2',
            contentRevision: '3',
            graphHash: 'peer',
            update: binary(Y.encodeStateAsUpdate(server, vector)),
          },
          false,
        );
        return {
          ...receipt,
          update: mode === 'wrong-bytes' ? request.update : canonical,
        };
      };
      session.moveNodes(new Map([['a', {x: 24, y: 8}]]));
      await session.flush();
      assert.equal(reads, mode === 'own' ? 0 : 1, mode);
      assert.equal(session.status, 'DIRTY');
      assert.equal(session.snapshot.title, 'peer change');
      assert.deepEqual(session.snapshot.graph.nodes[0].position, {x: 0, y: 0});
    } finally {
      session.destroy();
      server.destroy();
    }
  }
});

test('while checking a lost receipt, allow incremental peer positions only outside the frozen and pending drops', async () => {
  const f = fixture(
    {},
    {
      title: 'resume',
      graph: {
        schemaVersion: 2,
        nodes: ['a', 'b', 'c'].map(id => ({
          id,
          type: 'text',
          position: {x: 0, y: 0},
        })),
        connections: [],
      },
    },
  );
  const {session} = f;
  const position = id => new Map([[id, {x: 21, y: 8}]]);
  try {
    session.moveNodes(position('a'));
    f.block(true);
    await assert.rejects(session.flush(), /network/);
    session.moveNodes(position('b'));
    assert.equal(session.status, 'UNKNOWN');
    assert.equal(session.canMergePeerPositions(position('a')), false);
    assert.equal(session.canMergePeerPositions(position('b')), false);
    assert.equal(session.canMergePeerPositions(position('c')), true);
    session.setForms({field: 'unsaved'});
    assert.equal(session.canMergePeerPositions(position('c')), false);
  } finally {
    session.destroy();
    f.server.destroy();
  }
});

test('commit queue coalesces notifications and only queries an outstanding write after permission loss', async () => {
  const {CanvasCommitQueue} = await import('@glowloom/canvas');
  const calls = [];
  const session = {
    pending: [{}],
    status: 'DIRTY',
    textDrafts: {},
    async flush(options) {
      calls.push(options);
    },
  };
  const queue = new CanvasCommitQueue({
    state: () => ({
      session,
      online: true,
      writable: false,
      paused: false,
      replacing: false,
    }),
    accepted() {},
    render() {},
    failed(_, cause) {
      throw cause;
    },
  });
  queue.schedule();
  await Promise.resolve();
  assert.deepEqual(calls, []);
  session.inFlight = {updateId: 'original'};
  queue.schedule();
  queue.schedule();
  await Promise.resolve();
  session.status = 'CLEAN';
  session.inFlight = null;
  await Promise.resolve();
  assert.deepEqual(calls, [{queryOnly: true}]);
  assert.equal(queue.busy, false);
});
