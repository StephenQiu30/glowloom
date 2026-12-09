import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:net';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import {
  resolveRuntimeProtoPath,
  startCanvasHybridServer,
} from '../dist/main.js';
import {RuntimeService} from '../dist/modules/runtime/runtime.service.js';
import {
  digest,
  MAX_UPDATE_BYTES,
} from '../dist/modules/runtime/engine/admission.js';

const token = 'canvas-grpc-test-token-at-least-32-bytes-long';

test('Canvas gRPC enforces Bearer auth and shares payload validation with HTTP', async t => {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = `127.0.0.1:${socket.address().port}`;
  await new Promise(resolve => socket.close(resolve));
  const {
    app,
    httpAddress: origin,
    close,
  } = await startCanvasHybridServer({
    token,
    maxConcurrent: 1,
    host: '127.0.0.1',
    port: 0,
    grpcAddress: address,
  });
  t.after(close);

  const def = protoLoader.loadSync(resolveRuntimeProtoPath(), {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const loaded = grpc.loadPackageDefinition(def);
  const client = new loaded.glowloom.canvas.CanvasRuntime(
    address,
    grpc.credentials.createInsecure(),
  );
  const meta = new grpc.Metadata();
  meta.add('authorization', `Bearer ${token}`);
  const call = (name, data, metadata = meta) =>
    new Promise((resolve, reject) =>
      client[name](data, metadata, (err, resp) =>
        err ? reject(err) : resolve(resp),
      ),
    );
  const send = (name, payload, updateBytes) =>
    call(name, {
      payload_json: Buffer.from(JSON.stringify(payload)),
      update_bytes: updateBytes,
    });
  const documentId = randomUUID();
  const input = {
    documentId,
    epoch: randomUUID(),
    writerTerm: '1',
    commitSeq: '0',
    document: {
      id: documentId,
      project_id: randomUUID(),
      name: '画布',
      schema_version: 1,
      operation_version: 1,
      nodes: [],
      edges: [],
    },
  };
  try {
    assert.deepEqual(await call('CheckHealth', {}, new grpc.Metadata()), {
      status: 'ok',
    });
    await assert.rejects(
      call(
        'Initialize',
        {payload_json: Buffer.from('{}')},
        new grpc.Metadata(),
      ),
      {code: grpc.status.UNAUTHENTICATED},
    );
    await assert.rejects(
      call('Initialize', {payload_json: Buffer.from('not-json')}),
      {code: grpc.status.INVALID_ARGUMENT},
    );

    const release = app.get(RuntimeService).tryAcquire();
    assert.ok(release);
    try {
      await assert.rejects(send('Initialize', input), {
        code: grpc.status.RESOURCE_EXHAUSTED,
      });
      const busy = await fetch(`${origin}/v1/initialize`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`},
        body: JSON.stringify(input),
      });
      assert.equal(busy.status, 503);
      assert.deepEqual(await busy.json(), {code: 'BUSY', definitive: false});
    } finally {
      release();
    }

    const initial = await send('Initialize', input);
    const {state} = JSON.parse(initial.payload_json);
    const delta = Buffer.from([0, 0]);
    const prepare = {
      ...input,
      state,
      updateId: randomUUID(),
      payloadHash: digest(delta),
    };
    const accepted = await send('Prepare', prepare, delta);
    assert.equal(JSON.parse(accepted.payload_json).effect, 'NO_CHANGE');

    const overLimit = Buffer.alloc(MAX_UPDATE_BYTES + 1);
    for (const [action, payload, code, binary] of [
      ['Initialize', null, 'INVALID_BINDING'],
      ['Prepare', [], 'INVALID_BINDING', delta],
      ['Initialize', {...input, writerTerm: 1}, 'INVALID_BINDING'],
      [
        'Initialize',
        {...input, document: {...input.document, nodes: [null]}},
        'UNSUPPORTED_SERVICE_DOCUMENT',
      ],
      [
        'Commands',
        {...input, state, updateId: randomUUID(), projection: []},
        'INVALID_COMMAND_PROJECTION',
      ],
      [
        'Prepare',
        {...prepare, update: delta.toString('base64'), restorationNodes: {}},
        'INVALID_RESTORATION',
        delta,
      ],
      [
        'Prepare',
        {...prepare, update: overLimit.toString('base64')},
        'INVALID_UPDATE',
        overLimit,
      ],
    ]) {
      const response = await send(action, payload, binary);
      assert.equal(response.error_code, code);
      assert.equal(response.definitive, true);
      const httpResponse = await fetch(`${origin}/v1/${action.toLowerCase()}`, {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`},
        body: JSON.stringify(payload),
      });
      assert.equal(httpResponse.status, 422);
      assert.deepEqual(await httpResponse.json(), {code, definitive: true});
    }
  } finally {
    client.close();
  }
});
