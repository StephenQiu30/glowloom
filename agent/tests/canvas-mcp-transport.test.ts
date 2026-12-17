import {expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createCanvasMcpClient} from '../src/infrastructure/go-business/business-mcp.client.js';

it('uses fresh Canvas grants and rejects redirects without forwarding them', async () => {
  const issued = new Set<string>();
  const used = new Set<string>();
  let redirect = false;
  let redirected = 0;
  let initialized = 0;
  const server = createServer(async (request, response) => {
    if (request.url === '/internal/agent-business/canvas-grants') {
      if (request.headers.authorization !== 'Bearer fixture-business') {
        response.writeHead(401).end();
        return;
      }
      const grant = randomUUID();
      issued.add(grant);
      response
        .writeHead(200, {'Content-Type': 'application/json'})
        .end(JSON.stringify({grant_id: grant}));
      return;
    }
    if (request.url !== '/internal/canvas-mcp') {
      redirected++;
      response.writeHead(403).end();
      return;
    }
    const authorization = request.headers.authorization ?? '';
    const grant = authorization.slice('Bearer '.length);
    if (!issued.has(grant) || used.has(grant)) {
      response.writeHead(403).end();
      return;
    }
    used.add(grant);
    if (redirect) {
      response.writeHead(307, {Location: '/alternate'}).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(chunks).toString());
    if (message.method === 'initialize') initialized++;
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: message.params.protocolVersion,
            capabilities: {tools: {}},
            serverInfo: {name: 'canvas-fixture', version: '1'},
          }
        : {tools: [{name: 'inspect', inputSchema: {type: 'object'}}]};
    response
      .writeHead(200, {'Content-Type': 'application/json'})
      .end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}));
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No listener');
    const origin = 'http://127.0.0.1:' + address.port;
    const config = {
      businessOrigin: origin,
      canvasMcpOrigin: origin,
      businessToken: 'fixture-business',
    };
    const identity = {
      actorId: randomUUID(),
      orgId: randomUUID(),
      scopeId: randomUUID(),
      projectId: randomUUID(),
      runId: randomUUID(),
    };
    const client = createCanvasMcpClient(config, identity);
    try {
      const [first, second] = await Promise.all([
        client.listTools(),
        client.listTools(),
      ]);
      expect(Object.keys(first)).toEqual(['canvas_inspect']);
      expect(Object.keys(second)).toEqual(['canvas_inspect']);
      expect(initialized).toBe(1);
      expect(used.size).toBeGreaterThanOrEqual(3);
    } finally {
      await client.disconnect();
    }
    redirect = true;
    const rejecting = createCanvasMcpClient(config, identity);
    try {
      await expect(rejecting.listTools()).rejects.toThrow();
      expect(redirected).toBe(0);
    } finally {
      await rejecting.disconnect();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
