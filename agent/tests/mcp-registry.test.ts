import {expect, it} from '@jest/globals';
import type {MCPClient} from '../src/infrastructure/go-business/business-mcp.client.js';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer, type IncomingHttpHeaders} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {McpServiceRegistry} from '../src/modules/mcp/mcp-registry.loader.js';
import {allowsRole} from '../src/modules/pi/pi-producer.service.js';
import {
  domainTools,
  type DomainSnapshot,
} from '../src/modules/skill/skill-domains.loader.js';

it('loads two project-approved MCP services with the same tool name, intersects live schemas and denies revoked bindings', async () => {
  const project = randomUUID();
  const folder = await mkdtemp(path.join(tmpdir(), 'film-mcp-'));
  const file = path.join(folder, 'servers.json');
  const registry = new McpServiceRegistry(file);
  const received: {url: string | undefined; headers: IncomingHttpHeaders}[] =
    [];
  const schema = {
    type: 'object' as const,
    properties: {term: {type: 'string'}},
    required: ['term'],
    additionalProperties: false,
  };
  const mock = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.id == null) {
      res.writeHead(202).end();
      return;
    }
    let result: unknown;
    if (body.method === 'initialize')
      result = {
        protocolVersion: body.params.protocolVersion,
        capabilities: {tools: {}},
        serverInfo: {name: 'reference', version: '1'},
      };
    else if (body.method === 'tools/list')
      result = {
        tools: ['lookup', 'unregistered', 'mutate'].map(name => ({
          name,
          description: '查询术语',
          inputSchema: schema,
          _meta: {replay: 'safe'},
          annotations: {readOnlyHint: name !== 'mutate'},
        })),
      };
    else if (body.method === 'tools/call') {
      received.push({url: req.url, headers: req.headers});
      result = {
        content: [
          {type: 'text', text: req.url + ' ' + body.params.arguments.term},
        ],
      };
    } else {
      res.writeHead(400).end();
      return;
    }
    res
      .writeHead(200, {'Content-Type': 'application/json'})
      .end(JSON.stringify({jsonrpc: '2.0', id: body.id, result}));
  }).listen(0, '127.0.0.1');
  const clients: MCPClient[] = [];
  const tokenName =
    'GLOWLOOM_EXTERNAL_MCP_' + randomUUID().replaceAll('-', '').toUpperCase();
  process.env[tokenName] = 'fixture-film-token';
  try {
    await once(mock, 'listening');
    const endpoint = mock.address();
    if (!endpoint || typeof endpoint === 'string')
      throw new Error('Missing listener');
    const servers = ['film', 'story'].map(id => ({
      id,
      url: 'http://127.0.0.1:' + endpoint.port + '/' + id,
      projects: [project],
      tools: ['lookup', 'mutate'].map(name => ({
        name,
        roles: ['continuity_reviewer'],
        ...(id === 'story' ? {replay: 'safe'} : {}),
      })),
      ...(id === 'film' ? {bearerEnv: tokenName} : {}),
    }));
    const dependencies = servers.map(service => ({
      name: 'lookup',
      server: service.id,
      effect: 'read' as const,
      optional: false,
      inputSchema: schema,
    }));
    const contract: DomainSnapshot['contract'] = {
      id: 'material-check',
      title: '素材说明核查',
      version: '1.0.0',
      source: 'Glowloom',
      appliesTo: '核查术语',
      excludes: '修改作品',
      input: {type: 'text', description: '术语问题'},
      output: {type: 'text', description: '核查结论'},
      scope: 'current-project',
      skills: [],
      experts: [
        {
          id: 'material_reviewer',
          role: 'continuity_reviewer',
          instructions: '独立核查术语',
        },
      ],
      tools: dependencies,
    };
    const base: DomainSnapshot = {
      contract,
      digest: 'a'.repeat(64),
      allowPartial: false,
    };
    await writeFile(file, JSON.stringify({servers: []}));
    await expect(registry.pin(contract, project, false)).rejects.toThrow();
    await writeFile(file, JSON.stringify({servers}));
    await expect(registry.pin(contract, randomUUID(), false)).rejects.toThrow();
    const pins = await registry.pin(contract, project, false);
    if (!pins) throw new Error('Missing pins');
    const domain = {...base, contract, mcpBindings: pins};
    const admitted = {
      ...domain,
      contract: {
        ...contract,
        tools: dependencies.map(dep => ({
          ...dep,
          inputSchema: {type: 'object' as const, not: {}},
        })),
      },
    };
    await registry.pinExternalSchemas(admitted, project, 2000);
    expect(admitted.contract.tools.map(t => t.inputSchema)).toEqual([
      schema,
      schema,
    ]);
    const live = await registry.discover(domain, project, clients, 2000);
    expect(live.mcp__film__lookup?.mcp._meta).toMatchObject({replay: 'unsafe'});
    expect(live.mcp__story__lookup?.mcp._meta).toMatchObject({replay: 'safe'});
    const shadowed: Record<string, unknown> = {
      ...live,
      glowloom_mcp__film__lookup: live.mcp__film__lookup,
    };
    delete shadowed.mcp__film__lookup;
    await expect(domainTools(domain, contract, shadowed)).rejects.toThrow(
      'mcp__film__lookup',
    );
    const {tools} = await domainTools(domain, contract, live);
    expect(Object.keys(tools).sort()).toEqual([
      'mcp__film__lookup',
      'mcp__story__lookup',
    ]);
    for (const tool of Object.values(tools)) {
      expect(allowsRole('lookup', tool, 'producer')).toBe(false);
      expect(allowsRole('lookup', tool, 'continuity_reviewer')).toBe(true);
      if (
        !tool ||
        typeof tool !== 'object' ||
        !('execute' in tool) ||
        typeof tool.execute !== 'function'
      )
        throw new Error('Missing callable tool');
      await registry.authorize(pins, project);
      expect(
        JSON.stringify(
          await tool.execute({term: '悬念'}, {toolCallId: randomUUID()}),
        ),
      ).toContain('悬念');
    }
    expect(received.map(r => r.url).sort()).toEqual(['/film', '/story']);
    for (const {url, headers} of received) {
      expect(headers.authorization).toBe(
        url === '/film' ? 'Bearer fixture-film-token' : undefined,
      );
      expect(
        Object.keys(headers).some(
          key => key.startsWith('x-glowloom-') || key === 'x-agent-audience',
        ),
      ).toBe(false);
    }
    const changed = {
      ...contract,
      tools: [
        {
          ...dependencies[0]!,
          inputSchema: {type: 'object' as const, properties: {}},
        },
      ],
    };
    await expect(
      domainTools({...domain, contract: changed}, changed, live),
    ).rejects.toThrow('Unavailable');
    const mutate = {
      ...contract,
      tools: [{...dependencies[0]!, name: 'mutate'}],
    };
    expect(
      await registry.discover(
        {...domain, contract: mutate},
        project,
        clients,
        2000,
      ),
    ).toEqual({});
    await writeFile(file, JSON.stringify({servers: servers.slice(1)}));
    await expect(registry.authorize(pins, project)).rejects.toThrow('撤权');
    await expect(registry.pin(contract, project, false)).rejects.toThrow(
      'mcp__film__lookup',
    );
    expect(
      await registry.pin(
        {
          ...contract,
          tools: dependencies.map(d => ({...d, optional: true})),
        },
        project,
        true,
      ),
    ).toEqual({story: pins.story});
  } finally {
    delete process.env[tokenName];
    await Promise.allSettled(clients.map(client => client.disconnect()));
    await new Promise<void>(resolve => mock.close(() => resolve()));
    await rm(folder, {force: true, recursive: true});
  }
}, 20_000);
