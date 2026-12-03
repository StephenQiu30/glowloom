import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { jsonSchema } from 'ai';
import { resourceDirectory } from '../src/config.js';
import { createDatabaseBundle } from '../src/database/connection.js';
import { PipelineRegistry } from '../src/mastra/pipeline-engine.js';
import { PromptRegistry } from '../src/observability/langfuse.js';
import { createAgentLogger } from '../src/observability/logger.js';
import { createAgentTeam } from '../src/pi/team.js';
import { InMemoryEventBus } from '../src/sessions/event-bus.js';
import { SessionService } from '../src/sessions/service.js';
import { SessionStore } from '../src/sessions/store.js';
import { DomainRegistry, domainTools } from '../src/skills/domains.js';
import { SkillRegistry } from '../src/skills/loader.js';
import { retryAssertion } from './test-mocks.js';

const root = resourceDirectory('capabilities');
const project = randomUUID();
const method = { id: 'proposal-questions', version: '1.0.0' };
const expert = { id: 'material-check', version: '1.0.0' };

it('validates standalone packages, referenced Skills, expert IDs and conflicting declarations', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'agent-domain-register-'));
  try {
    await cp(root, temp, { recursive: true });
    const registry = new DomainRegistry([temp]);
    await registry.validate();
    const { domain, skills } = await registry.select(
      method,
      project,
      '提案正文',
    );
    expect(domain.contract.experts).toEqual([]);
    expect(skills.map((item) => item.name)).toEqual(['brief-questions']);
    expect((await registry.select(expert, project, '素材说明')).skills).toEqual(
      [],
    );
    await expect(
      registry.select([method, expert], project, 'wrong'),
    ).rejects.toThrow('exactly one');
    await expect(
      registry.select({ ...method, version: '2.0.0' }, project, '旧版请求'),
    ).rejects.toThrow('version changed');
    await expect(new DomainRegistry([temp, temp]).validate()).rejects.toThrow(
      'Duplicate domain',
    );
    const file = path.join(temp, method.id, 'domain.json');
    const descriptor = JSON.parse(await readFile(file, 'utf8'));
    descriptor.contract.skills = ['unknown-method'];
    await writeFile(file, JSON.stringify(descriptor));
    await expect(registry.validate()).rejects.toThrow('Packaged Skills');
    descriptor.contract.skills = [];
    descriptor.contract.experts = [
      { id: 'duplicate', role: 'producer', instructions: 'demo' },
    ];
    await writeFile(file, JSON.stringify(descriptor));
    await expect(registry.validate()).rejects.toThrow();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('discovers an opt-in expert only for an authorized project and pins its displayed digest', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'agent-domain-catalog-'));
  try {
    await cp(root, temp, { recursive: true });
    const file = path.join(temp, expert.id, 'domain.json');
    const item = JSON.parse(await readFile(file, 'utf8'));
    item.access.projects = [project];
    await writeFile(file, JSON.stringify(item));
    const registry = new DomainRegistry([temp]);
    const catalog = await registry.catalogEntries(project);
    const entry = catalog.find(({ name }) => name === expert.id);
    expect(entry).toMatchObject({
      domain_kind: 'expert',
      version: expert.version,
    });
    if (!entry) throw new Error('Missing authorized catalog entry');
    const pins = [{ name: expert.id, digest: entry.digest }];
    const other = randomUUID();
    for (const scope of [undefined, other]) {
      expect(
        (await registry.catalogEntries(scope)).map((x) => x.name),
      ).not.toContain(expert.id);
    }
    const selected = await registry.selectBuiltin(pins, project, '请核查素材');
    expect(selected?.domain.contract.experts[0]?.id).toBe('material_reviewer');
    await expect(
      registry.selectBuiltin(pins, other, '请核查素材'),
    ).rejects.toThrow();
    await expect(
      registry.selectBuiltin(
        [{ ...pins[0], digest: '0'.repeat(64) }],
        project,
        '素材',
      ),
    ).rejects.toThrow();
    item.access.revokedVersions = [expert.version];
    await writeFile(file, JSON.stringify(item));
    expect(
      (await registry.catalogEntries(project)).map((x) => x.name),
    ).not.toContain(expert.id);
    await expect(
      registry.selectBuiltin(pins, project, '素材'),
    ).rejects.toThrow();
    if (!selected) throw new Error('Missing catalog selection');
    await expect(
      registry.reauthorize(selected.domain, project),
    ).rejects.toThrow();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('intersects live schema, effect, domain grant and optional delivery consent', async () => {
  const registry = new DomainRegistry([root]);
  const { domain } = await registry.select(expert, project, '核查');
  const current = await registry.reauthorize(domain, project);
  const tool = {
    mcp: { _meta: { effect: 'read' } },
    inputSchema: jsonSchema({
      type: 'object',
      additionalProperties: false,
      properties: { canvas_id: { type: 'string', format: 'uuid' } },
      required: ['canvas_id'],
    }),
  };
  const allowed = { glowloom_canvas_get: tool };
  const granted = await domainTools(domain, current, {
    ...allowed,
    glowloom_unknown: tool,
  });
  expect(Object.keys(granted.tools)).toEqual(['glowloom_canvas_get']);
  for (const candidate of [
    {},
    {
      glowloom_canvas_get: {
        ...tool,
        mcp: { _meta: { effect: 'write' } },
      },
    },
    {
      glowloom_canvas_get: {
        ...tool,
        inputSchema: jsonSchema({ type: 'object' }),
      },
    },
  ]) {
    await expect(domainTools(domain, current, candidate)).rejects.toThrow(
      'Unavailable',
    );
    expect(
      (await domainTools({ ...domain, allowPartial: true }, current, candidate))
        .missing,
    ).toEqual(['canvas_get']);
  }
  const required = {
    ...domain,
    allowPartial: true,
    contract: {
      ...domain.contract,
      tools: domain.contract.tools.map((item) => ({
        ...item,
        optional: false,
      })),
    },
  };
  await expect(domainTools(required, current, {})).rejects.toThrow(
    'Unavailable',
  );
  const paid = {
    ...required,
    contract: {
      ...required.contract,
      tools: required.contract.tools.map((item) => ({
        ...item,
        effect: 'billable' as const,
      })),
    },
  };
  await expect(
    domainTools(paid, paid.contract, {
      glowloom_canvas_get: {
        ...tool,
        mcp: { _meta: { effect: 'billable' } },
      },
    }),
  ).rejects.toThrow('Unavailable');
});

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
(dsn ? describe : describe.skip)(
  'domain admission, execution and retry in PostgreSQL',
  () => {
    const identity = { actorId: randomUUID(), projectId: project };
    const gatewayCalls: Array<{
      messages: Array<{ role: string; content: unknown }>;
      tools?: Array<{ function: { name: string } }>;
    }> = [];
    const canvasId = randomUUID();
    let exposeCanvas = false;
    let canvasReads = 0;
    let rejectRead = false;
    const dictionarySchema = {
      type: 'object',
      properties: { term: { type: 'string' } },
      required: ['term'],
      additionalProperties: false,
    };
    let dictionaryURL: string;
    let dictionaryCalls = 0;
    let revokeDictionary: (() => Promise<void>) | undefined;
    let beforeCanvasCall: (() => Promise<void>) | undefined;
    let temp: string;
    let globalRoot: string;
    let store: SessionStore;
    let service: SessionService;
    let createService: () => SessionService;
    const cleanup: Array<() => Promise<unknown>> = [];
    beforeAll(async () => {
      const url = new URL(dsn ?? '');
      if (
        url.hostname !== '127.0.0.1' ||
        url.username !== 'glowloom_agent' ||
        !url.pathname.endsWith('_test')
      )
        throw new Error('Expected isolated Agent test database');
      temp = await mkdtemp(path.join(tmpdir(), 'agent-domain-run-'));
      cleanup.push(() => rm(temp, { recursive: true, force: true }));
      globalRoot = await mkdtemp(path.join(tmpdir(), 'agent-domain-global-'));
      cleanup.push(() => rm(globalRoot, { recursive: true, force: true }));
      await cp(root, temp, { recursive: true });
      const db = createDatabaseBundle(url.href, 4);
      cleanup.push(() => db.close());
      const mock = createServer(async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405).end();
          return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (req.url === '/internal/agent-mcp' || req.url === '/film-mcp') {
          if (!body.id && body.id !== 0) {
            res.writeHead(202).end();
            return;
          }
          let result: unknown;
          if (body.method === 'initialize')
            result = {
              protocolVersion: body.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'domain-test', version: '1.0.0' },
            };
          else if (req.url === '/film-mcp' && body.method === 'tools/list')
            result = {
              tools: [
                {
                  name: 'lookup',
                  description: '查影视术语',
                  inputSchema: dictionarySchema,
                  annotations: { readOnlyHint: true },
                },
              ],
            };
          else if (
            req.url === '/film-mcp' &&
            body.method === 'tools/call' &&
            body.params.name === 'lookup'
          ) {
            dictionaryCalls++;
            result = {
              content: [
                {
                  type: 'text',
                  text: '词典回执：' + body.params.arguments.term,
                },
              ],
            };
          } else if (body.method === 'tools/list')
            result = {
              tools: exposeCanvas
                ? [
                    {
                      name: 'canvas_get',
                      description: 'Read scoped canvas',
                      inputSchema: {
                        type: 'object',
                        properties: {
                          canvas_id: { type: 'string', format: 'uuid' },
                        },
                        required: ['canvas_id'],
                      },
                      _meta: {
                        effect: 'read',
                        roles: [
                          'producer',
                          'script',
                          'art',
                          'storyboard',
                          'shot',
                          'voice',
                          'edit',
                          'qa',
                        ],
                      },
                    },
                  ]
                : [],
            };
          else if (
            body.method === 'tools/call' &&
            body.params.name === 'canvas_get'
          ) {
            if (body.params.arguments.canvas_id !== canvasId) {
              res.writeHead(400).end();
              return;
            }
            canvasReads++;
            result = rejectRead
              ? {
                  isError: true,
                  content: [{ type: 'text', text: 'content unavailable' }],
                }
              : {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: 'completed',
                        result: {
                          id: canvasId,
                          name: 'TEST-CANVAS-RECEIPT',
                          revision: 3,
                          nodes: [],
                          edges: [],
                        },
                      }),
                    },
                  ],
                };
          } else {
            res.writeHead(400).end();
            return;
          }
          res
            .writeHead(200, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
          return;
        }
        if (req.url !== '/internal/agent-gateway/chat/completions') {
          res.writeHead(404).end();
          return;
        }
        gatewayCalls.push(body);
        const tools =
          body.tools?.map(
            (tool: { function: { name: string } }) => tool.function.name,
          ) ?? [];
        const trustedCanvasId = /canvas_id=([0-9a-f-]{36})/.exec(
          JSON.stringify(body.messages[0]?.content),
        )?.[1];
        const invoke =
          !body.messages.some((m: { role: string }) => m.role === 'tool') &&
          [
            'delegate_material_reviewer',
            'glowloom_canvas_get',
            'mcp__film__lookup',
          ].find((name) => tools.includes(name));
        if (invoke === 'mcp__film__lookup') await revokeDictionary?.();
        if (invoke === 'glowloom_canvas_get' && beforeCanvasCall)
          await beforeCanvasCall();
        const message = invoke
          ? {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: randomUUID(),
                  type: 'function',
                  function: {
                    name: invoke,
                    arguments: JSON.stringify(
                      invoke === 'delegate_material_reviewer'
                        ? { task: '核对说明，返回标注。' }
                        : invoke === 'mcp__film__lookup'
                          ? { term: '悬念' }
                          : { canvas_id: trustedCanvasId },
                    ),
                  },
                },
              ],
            }
          : { role: 'assistant', content: '依据本轮提案给出核查结果' };
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            id: randomUUID(),
            model: body.model,
            choices: [
              {
                index: 0,
                message,
                finish_reason: invoke ? 'tool_calls' : 'stop',
              },
            ],
            usage: {
              prompt_tokens: 5,
              completion_tokens: 5,
              total_tokens: 10,
            },
          }),
        );
      }).listen(0, '127.0.0.1');
      await once(mock, 'listening');
      cleanup.push(
        () =>
          new Promise<void>((resolve, reject) =>
            mock.close((e) => (e ? reject(e) : resolve())),
          ),
      );
      const local = mock.address();
      if (!local || typeof local === 'string')
        throw new Error('Missing loopback port');
      const gateway = {
        businessOrigin: `http://127.0.0.1:${local.port}`,
        businessToken: 'test-token'.repeat(4),
        defaultModel: 'test',
      };
      dictionaryURL = gateway.businessOrigin + '/film-mcp';
      const logger = createAgentLogger('error');
      const skills = new SkillRegistry([globalRoot]);
      const team = createAgentTeam({
        storage: db.mastraStore,
        gatewayConfig: gateway,
        skills,
        pipelines: new PipelineRegistry(),
        prompts: new PromptRegistry(undefined, logger),
      });
      createService = () => {
        store = new SessionStore(db.db);
        return new SessionService({
          store,
          eventBus: new InMemoryEventBus(),
          agentTeam: team,
          skills,
          domains: new DomainRegistry([temp]),
          mcpConfig: gateway,
          mcpRegistryFile: path.join(temp, '.services.json'),
          logger,
          leaseMs: 30_000,
          recoveryPollMs: 5_000,
        });
      };
      service = createService();
    });
    afterAll(async () => {
      for (const close of cleanup.reverse()) await close();
    });

    async function session() {
      const session = await service.createSession({
        identity,
        requestId: randomUUID(),
        title: '领域契约验收',
        canvasId,
      });
      return {
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        goal: '本轮材料说明。',
        expectedExecutionRevision: 0,
      };
    }
    async function wait(runId: unknown, status: string) {
      return retryAssertion(
        async () => {
          const run = await service.getRun(identity, String(runId));
          expect(run.state.status).toBe(status);
          return run;
        },
        { timeout: 12000 },
      );
    }

    it('pins and replays a method, preserves old content on retry, rejects revoked access, and starts new runs on the new version', async () => {
      const start = await session();
      const catalog = await service.listBuiltinSkills();
      const published = catalog.find((item) => item.name === method.id);
      expect(published).toBeDefined();
      expect(catalog.some((item) => item.name === expert.id)).toBe(false);
      const manifest = {
        builtin_skills: [{ name: method.id, digest: published?.digest }],
      };
      const accepted = await service.startRun({ ...start, manifest });
      const first = await wait(accepted.root_run_id, 'completed');
      const pinned = first.events.find(
        (e) => e.event_type === 'run.accepted',
      )?.payload;
      expect(pinned).toMatchObject({
        domain_snapshot: {
          contract: { id: method.id, version: '1.0.0', experts: [] },
        },
        domain_resources: {
          skills: [
            {
              name: 'brief-questions',
              digest: expect.stringMatching(/^[a-f0-9]{64}$/),
            },
          ],
        },
      });
      expect(
        gatewayCalls
          .at(-1)
          ?.tools?.some((t) => t.function.name.startsWith('delegate_')),
      ).toBe(false);
      expect(JSON.stringify(gatewayCalls.at(-1)?.messages)).not.toContain(
        canvasId,
      );
      const file = path.join(temp, method.id, 'domain.json'),
        skillFile = path.join(
          temp,
          method.id,
          'skills',
          'brief-questions',
          'SKILL.md',
        );
      const definition = JSON.parse(await readFile(file, 'utf8'));
      definition.contract.version = '2.0.0';
      await writeFile(file, JSON.stringify(definition));
      await writeFile(
        skillFile,
        (await readFile(skillFile, 'utf8')) + '\n第二版专有规则。',
      );
      service = createService();
      expect(
        (await service.getRun(identity, first.root_run_id)).events[0]?.payload
          .domain_resources,
      ).toEqual(pinned?.domain_resources);
      const retry = {
        ...start,
        requestId: randomUUID(),
        expectedExecutionRevision: 1,
        retryOfRunId: first.root_run_id,
        manifest: {},
      };
      const replay = await wait(
        (await service.startRun(retry)).root_run_id,
        'completed',
      );
      expect(replay.events[0]?.payload.domain_snapshot).toEqual(
        pinned?.domain_snapshot,
      );
      expect(replay.events[0]?.payload.domain_resources).toEqual(
        pinned?.domain_resources,
      );
      expect(JSON.stringify(gatewayCalls.at(-1))).not.toContain(
        '第二版专有规则',
      );
      const fresh = await wait(
        (
          await service.startRun({
            ...(await session()),
            manifest: { domain_package: { ...method, version: '2.0.0' } },
          })
        ).root_run_id,
        'completed',
      );
      expect(fresh.events[0]?.payload.domain_resources).not.toEqual(
        pinned?.domain_resources,
      );
      expect(JSON.stringify(gatewayCalls.at(-1))).toContain('第二版专有规则');
      definition.access = {
        revokedVersions: ['1.0.0'],
        projects: [randomUUID()],
      };
      await writeFile(file, JSON.stringify(definition));
      await expect(
        service.startRun({
          ...retry,
          requestId: randomUUID(),
          expectedExecutionRevision: 2,
        }),
      ).rejects.toThrow('unavailable in this project');
      expect((await service.startRun({ ...start, manifest })).root_run_id).toBe(
        first.root_run_id,
      );
      expect(
        (await service.listBuiltinSkills()).some(
          (item) => item.name === method.id,
        ),
      ).toBe(false);
      await expect(
        service.startRun({
          ...(await session()),
          manifest: { domain_package: { ...method, version: '2.0.0' } },
        }),
      ).rejects.toThrow('unavailable in this project');
    }, 30000);

    it('declines ambiguous runs and returns only the selected expert under explicit partial consent', async () => {
      const start = await session();
      await expect(
        service.startRun({
          ...start,
          manifest: { domain_package: [expert, method] },
        }),
      ).rejects.toThrow('exactly one');
      await expect(
        service.startRun({
          ...start,
          manifest: {
            domain_package: expert,
            skill_names: ['brief-questions'],
          },
        }),
      ).rejects.toThrow('explicit selection');
      await expect(
        service.startRun({ ...start, manifest: { domain_snapshot: {} } }),
      ).rejects.toThrow('assigned by the host');
      const calls = gatewayCalls.length;
      const failed = await wait(
        (
          await service.startRun({
            ...start,
            manifest: { domain_package: expert },
          })
        ).root_run_id,
        'failed',
      );
      expect(failed.state.error_code).toBe('domain_dependency_unavailable');
      expect(gatewayCalls).toHaveLength(calls);
      const manual = await wait(
        (
          await service.startRun({
            ...(await session()),
            manifest: { domain_package: { ...expert, allow_partial: true } },
          })
        ).root_run_id,
        'completed',
      );
      expect(manual.events).toContainEqual(
        expect.objectContaining({
          event_type: 'domain.partial',
          payload: expect.objectContaining({
            missing_tools: ['canvas_get'],
          }),
        }),
      );
      expect(manual.events[0]?.payload.domain_resources).toMatchObject({
        experts: [
          {
            id: 'material_reviewer',
            role: 'continuity_reviewer',
            prompt_digest: expect.any(String),
          },
        ],
      });
      const delegation = gatewayCalls
        .slice(calls)
        .map((r) => r.tools?.map((t) => t.function.name) ?? []);
      expect(delegation).toHaveLength(3);
      expect(delegation[0]).toEqual(['delegate_material_reviewer']);
      expect(delegation[1]).toEqual([]);
      expect(JSON.stringify(gatewayCalls[calls + 1]?.messages)).toContain(
        '比对素材说明',
      );
    }, 30000);

    it('passes an authorized MCP receipt to the named expert and stops a tool granted before revocation', async () => {
      const file = path.join(temp, expert.id, 'domain.json');
      const original = await readFile(file, 'utf8');
      exposeCanvas = true;
      try {
        const start = { ...(await session()), goal: '审核当前画布' };
        const run = await wait(
          (
            await service.startRun({
              ...start,
              manifest: { domain_package: expert },
            })
          ).root_run_id,
          'completed',
        );
        expect(
          run.events.some((event) => event.event_type === 'domain.partial'),
        ).toBe(false);
        expect(canvasReads).toBe(1);
        expect(
          gatewayCalls.some((call) =>
            JSON.stringify(call.messages).includes('TEST-CANVAS-RECEIPT'),
          ),
        ).toBe(true);
        beforeCanvasCall = async () => {
          const revoked = JSON.parse(original);
          revoked.access = { projects: [] };
          await writeFile(file, JSON.stringify(revoked));
        };
        const aborted = await wait(
          (
            await service.startRun({
              ...(await session()),
              manifest: { domain_package: expert },
            })
          ).root_run_id,
          'failed',
        );
        expect(aborted.state.error_code).toBe('domain_access_revoked');
        expect(canvasReads).toBe(1);
        expect(aborted.messages_page.items).toHaveLength(0);
      } finally {
        exposeCanvas = false;
        beforeCanvasCall = undefined;
        await writeFile(file, original);
      }
    }, 30000);

    it('hot-registers an external tool for a studio expert and revokes it between inference and invocation', async () => {
      const id = 'film-reference-test';
      const directory = path.join(temp, id);
      const file = path.join(temp, '.services.json');
      const template = JSON.parse(
        await readFile(path.join(root, expert.id, 'domain.json'), 'utf8'),
      );
      template.contract.id = id;
      template.contract.title = '影视词典';
      template.contract.studioPhrases = ['查询影视词典'];
      template.contract.tools = [
        {
          name: 'lookup',
          server: 'film',
          effect: 'read',
          optional: false,
          inputSchema: dictionarySchema,
        },
      ];
      template.access = { projects: [project], discoverable: true };
      await mkdir(directory);
      await writeFile(
        path.join(directory, 'domain.json'),
        JSON.stringify(template),
      );
      const start = {
        ...(await session()),
        goal: '请查询影视词典',
        manifest: { studio_context: {} },
      };
      try {
        await writeFile(file, JSON.stringify({ servers: [] }));
        await expect(service.startRun(start)).rejects.toThrow(
          'mcp__film__lookup',
        );
        await writeFile(
          file,
          JSON.stringify({
            servers: [
              {
                id: 'film',
                url: dictionaryURL,
                projects: [project],
                tools: [{ name: 'lookup', roles: ['continuity_reviewer'] }],
              },
            ],
          }),
        );
        const from = gatewayCalls.length;
        const first = await wait(
          (await service.startRun(start)).root_run_id,
          'completed',
        );
        expect(first.events[0]?.payload.domain_snapshot).toMatchObject({
          contract: { id },
          mcpBindings: { film: expect.stringMatching(/^[a-f0-9]{64}$/) },
        });
        expect(dictionaryCalls).toBe(1);
        const calls = gatewayCalls.slice(from);
        expect(calls[0]?.tools?.map((t) => t.function.name)).toEqual([
          'delegate_material_reviewer',
        ]);
        expect(calls[1]?.tools?.map((t) => t.function.name)).toEqual([
          'mcp__film__lookup',
        ]);
        expect(JSON.stringify(calls[2]?.messages)).toContain('词典回执');
        revokeDictionary = () =>
          writeFile(file, JSON.stringify({ servers: [] }));
        const aborted = await wait(
          (
            await service.startRun({
              ...start,
              ...(await session()),
              goal: start.goal,
            })
          ).root_run_id,
          'failed',
        );
        expect(aborted.state.error_code).toBe('domain_access_revoked');
        expect(dictionaryCalls).toBe(1);
      } finally {
        revokeDictionary = undefined;
        await rm(directory, { recursive: true, force: true });
      }
    }, 30000);

    it('blocks a discovered dependency rejected at execution and records a partial delivery only with consent', async () => {
      exposeCanvas = true;
      rejectRead = true;
      try {
        const start = await session();
        const denied = await wait(
          (
            await service.startRun({
              ...start,
              goal: '核查当前画布',
              manifest: { domain_package: expert },
            })
          ).root_run_id,
          'failed',
        );
        expect(denied.state.error_code).toBe('domain_dependency_unavailable');
        expect(denied.messages_page.items).toHaveLength(0);
        const partial = await wait(
          (
            await service.startRun({
              ...(await session()),
              goal: '核查当前画布',
              manifest: { domain_package: { ...expert, allow_partial: true } },
            })
          ).root_run_id,
          'completed',
        );
        expect(partial.events).toContainEqual(
          expect.objectContaining({
            event_type: 'domain.partial',
            payload: expect.objectContaining({
              reason: 'tool_failed',
              missing_tools: ['canvas_get'],
            }),
          }),
        );
        expect(partial.events.at(-1)?.payload.missing_tools).toEqual([
          'canvas_get',
        ]);
      } finally {
        exposeCanvas = false;
        rejectRead = false;
      }
    }, 30000);

    it('rejects a conflicting public Skill name and keeps a domain using a historical canvas Skill name read-only', async () => {
      const id = 'chapter-asset-extraction';
      const pack = path.join(temp, id);
      const skill = path.join(pack, 'skills', id);
      const global = path.join(globalRoot, id);
      const lookup = jest.spyOn(store, 'canvasDraftTarget');
      try {
        await mkdir(skill, { recursive: true });
        await mkdir(global, { recursive: true });
        const contract = JSON.parse(
          await readFile(path.join(root, method.id, 'domain.json'), 'utf8'),
        ).contract;
        contract.id = id;
        contract.skills = [id];
        await writeFile(
          path.join(pack, 'domain.json'),
          JSON.stringify({ contract, access: {} }),
        );
        const body = `---\nname: ${id}\ndescription: Isolated name collision fixture.\ncatalog-title: Global fixture\n---\n\nReview only the current input.\n`;
        await writeFile(path.join(skill, 'SKILL.md'), body);
        const entry = (await service.listBuiltinSkills()).find(
          (item) => item.name === id,
        );
        expect(entry).toBeDefined();
        const pins = [{ name: id, digest: entry?.digest }];
        await writeFile(path.join(global, 'SKILL.md'), body);
        expect(
          (await service.listBuiltinSkills()).some((item) => item.name === id),
        ).toBe(false);
        await expect(
          service.startRun({
            ...(await session()),
            manifest: { builtin_skills: pins },
          }),
        ).rejects.toThrow('Ambiguous public method name');
        await rm(global, { recursive: true });
        const result = await wait(
          (
            await service.startRun({
              ...(await session()),
              manifest: { builtin_skills: pins },
            })
          ).root_run_id,
          'completed',
        );
        expect(result.events[0]?.payload.domain_snapshot).toMatchObject({
          contract: { id },
        });
        expect(lookup).not.toHaveBeenCalled();
      } finally {
        lookup.mockRestore();
        await rm(pack, { recursive: true, force: true });
        await rm(global, { recursive: true, force: true });
      }
    }, 30000);

    it('rejects malformed input and output and preserves legacy runs without a domain pin', async () => {
      const start = await session();
      const legacy = await wait(
        (await service.startRun({ ...start, manifest: {} })).root_run_id,
        'completed',
      );
      expect(legacy.events[0]?.payload.domain_snapshot).toBeUndefined();
      await expect(
        service.startRun({
          ...start,
          requestId: randomUUID(),
          expectedExecutionRevision: 1,
          retryOfRunId: legacy.root_run_id,
          manifest: { domain_package: expert },
        }),
      ).rejects.toThrow('cannot add a domain');
      const retry = await wait(
        (
          await service.startRun({
            ...start,
            requestId: randomUUID(),
            expectedExecutionRevision: 1,
            retryOfRunId: legacy.root_run_id,
            manifest: {},
          })
        ).root_run_id,
        'completed',
      );
      expect(retry.events[0]?.payload.domain_snapshot).toBeUndefined();
      const file = path.join(temp, expert.id, 'domain.json');
      const definition = JSON.parse(await readFile(file, 'utf8'));
      definition.contract.version = '2.0.0';
      definition.contract.input.type = 'json-string-list';
      definition.contract.output.type = 'json-string-list';
      await writeFile(file, JSON.stringify(definition));
      const manifest = {
        domain_package: { ...expert, version: '2.0.0', allow_partial: true },
      };
      await expect(
        service.startRun({ ...(await session()), manifest }),
      ).rejects.toThrow('Expected json-string-list');
      const invalid = await wait(
        (
          await service.startRun({
            ...(await session()),
            goal: '["素材声明"]',
            manifest,
          })
        ).root_run_id,
        'failed',
      );
      expect(invalid.state.error_code).toBe('domain_contract_mismatch');
      expect(invalid.messages_page.items).toHaveLength(0);
    }, 30000);
  },
);
