import {expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createCanvasImageAgent} from '../src/modules/delegation/canvas-image-agent.client.js';
import type {OperationCheckpoint} from '../src/infrastructure/go-business/operation-receipt.client.js';

const extension = 'https://glowloom.dev/extensions/canvas-image-target/v1';
const skill = 'resolve-image-target';
const cardPath = '/.well-known/agent-card.json';
const base = '/internal/canvas-a2a';
const sendPath = base + '/message:send';
const mediaType = 'application/a2a+json';
const modes = ['application/json'];
const secret = 'fixture-business';

async function fixture() {
  const runId = randomUUID(),
    canvasId = randomUUID(),
    receiptId = randomUUID();
  const call: OperationCheckpoint = {
    key: 'only-for-the-journal',
    owner: 'canvas',
    name: 'create_scene',
    callId: randomUUID(),
    inputHash: 'c'.repeat(64),
    contractVersion: 'v1',
  };
  const id = call.callId + '.' + call.inputHash,
    taskPath = base + '/tasks/' + id;
  const controller = new AbortController();
  const data = {
    canvasId,
    receiptId,
    promptNodeId: randomUUID(),
    nodeId: randomUUID(),
    revision: '11',
    commitSeq: '15',
  };
  const task = (result: unknown) => ({
    id,
    contextId: runId,
    status: {state: 'TASK_STATE_COMPLETED'},
    artifacts: [
      {
        artifactId: receiptId,
        name: skill,
        parts: [{mediaType: 'application/json', data: result}],
      },
    ],
  });
  const card = {
    name: 'Glowloom Canvas',
    version: '1.0.0',
    supportedInterfaces: [
      {url: '', protocolBinding: 'HTTP+JSON', protocolVersion: '1.0'},
    ],
    defaultInputModes: modes,
    defaultOutputModes: modes,
    securitySchemes: {bearer: {httpAuthSecurityScheme: {scheme: 'Bearer'}}},
    security: [{bearer: []}],
    capabilities: {
      extensions: [
        {uri: extension, required: true, params: {readOnly: true, version: 1}},
      ],
    },
    skills: [{id: skill}],
  };
  const options = {sendStatus: 200, abort: false, redirect: false, read: data};
  const grants: string[] = [],
    paths: string[] = [],
    used: string[] = [],
    payloads: unknown[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString();
    const auth = req.headers.authorization;
    if (req.url === '/internal/agent-business/canvas-grants') {
      if (
        auth !== 'Bearer ' + secret ||
        req.headers['x-agent-audience'] !== 'agent-business' ||
        body !== JSON.stringify({run_id: runId})
      ) {
        res.writeHead(401).end();
        return;
      }
      const grant_id = randomUUID();
      grants.push('Bearer ' + grant_id);
      res
        .writeHead(200, {'Content-Type': 'application/json'})
        .end(JSON.stringify({grant_id}));
      return;
    }
    paths.push(req.url!);
    if (
      !auth ||
      !grants.includes(auth) ||
      used.includes(auth) ||
      req.headers['a2a-version'] !== '1.0' ||
      req.headers['a2a-extensions'] !== extension ||
      (req.method === 'POST' && req.headers['content-type'] !== mediaType)
    ) {
      res.writeHead(403).end();
      return;
    }
    used.push(auth);
    if (req.url === cardPath && req.method === 'GET') {
      if (options.redirect) {
        res.writeHead(307, {Location: '/foreign'}).end();
        return;
      }
      res
        .writeHead(200, {'Content-Type': 'application/json'})
        .end(JSON.stringify(card));
      return;
    }
    if (req.url === sendPath && req.method === 'POST') {
      payloads.push(JSON.parse(body));
      if (options.abort) {
        controller.abort();
        res.end();
        return;
      }
      res
        .writeHead(options.sendStatus, {'Content-Type': mediaType})
        .end(JSON.stringify({task: task(data)}));
      return;
    }
    if (req.url === taskPath && req.method === 'GET') {
      res
        .writeHead(200, {'Content-Type': mediaType})
        .end(JSON.stringify(task(options.read)));
      return;
    }
    if (req.url === taskPath + ':cancel' && req.method === 'POST') {
      res.writeHead(400).end('TASK_NOT_CANCELABLE');
      return;
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  const origin = 'http://127.0.0.1:' + address.port;
  card.supportedInterfaces[0]!.url = origin + base;
  const agent = createCanvasImageAgent(
    {businessOrigin: origin, canvasMcpOrigin: origin, businessToken: secret},
    {runId},
  );
  return {
    options,
    taskPath,
    grants,
    used,
    paths,
    card,
    call,
    data,
    payloads,
    runId,
    canvasId,
    discover: () => agent.discover(controller.signal),
    resolve: (op = call) =>
      agent.resolve(canvasId, op, receiptId, controller.signal),
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
it.each([200, 503])(
  'uses per-request grants and a single receipt lookup even if message:send returns %i',
  async status => {
    const f = await fixture();
    try {
      f.options.sendStatus = status;
      await f.discover();
      await f.discover();
      expect(await f.resolve()).toEqual({
        ...f.data,
        revision: 11,
        commitSeq: 15,
      });
      expect(f.paths).toEqual([cardPath, sendPath, f.taskPath]);
      expect(f.used).toEqual(f.grants);
      expect(f.payloads).toEqual([
        {
          message: {
            role: 'ROLE_USER',
            messageId: f.call.callId,
            contextId: f.runId,
            parts: [
              {
                mediaType: 'application/json',
                data: {
                  skill,
                  canvasId: f.canvasId,
                  inputHash: f.call.inputHash,
                },
              },
            ],
          },
        },
      ]);
    } finally {
      f.close();
    }
  },
);
it.each(['origin', 'version', 'write', 'redirect'])(
  'stops before any message for a mismatched card or %s',
  async problem => {
    const f = await fixture();
    try {
      if (problem === 'origin')
        f.card.supportedInterfaces[0]!.url = 'https://example.invalid/other';
      if (problem === 'version')
        f.card.supportedInterfaces[0]!.protocolVersion = '0.3';
      if (problem === 'write')
        f.card.capabilities.extensions[0]!.params.readOnly = false;
      if (problem === 'redirect') f.options.redirect = true;
      await expect(f.discover()).rejects.toThrow();
      await expect(f.resolve()).rejects.toThrow();
      expect(f.paths).toEqual([cardPath]);
    } finally {
      f.close();
    }
  },
);
it('rejects a different receipt, canvas, node, snapshot or checkpoint without ever accepting an order', async () => {
  const f = await fixture();
  try {
    await f.discover();
    await expect(
      f.resolve({...f.call, name: 'delete_elements'}),
    ).rejects.toThrow();
    expect(f.paths).toEqual([cardPath]);
    for (const change of [
      {receiptId: randomUUID()},
      {canvasId: randomUUID()},
      {nodeId: randomUUID()},
      {revision: '12'},
      {commitSeq: '0'},
    ]) {
      f.options.read = {...f.data, ...change};
      await expect(f.resolve()).rejects.toThrow();
    }
  } finally {
    f.close();
  }
});
it('never recovers an explicit denial by looking up a task', async () => {
  const f = await fixture();
  try {
    f.options.sendStatus = 403;
    await f.discover();
    await expect(f.resolve()).rejects.toThrow();
    expect(f.paths).toEqual([cardPath, sendPath]);
  } finally {
    f.close();
  }
});
it('reconciles a cancellation against the same already terminal task without resending', async () => {
  const f = await fixture();
  try {
    f.options.abort = true;
    await f.discover();
    await expect(f.resolve()).rejects.toThrow();
    expect(f.paths).toEqual([
      cardPath,
      sendPath,
      f.taskPath + ':cancel',
      f.taskPath,
    ]);
    expect(f.grants).toEqual(f.used);
  } finally {
    f.close();
  }
});
