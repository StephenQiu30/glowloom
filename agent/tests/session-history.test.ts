import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {retryAssertion} from '@tests/test-mocks.js';
import {afterAll, beforeAll, describe, expect, it, jest} from '@jest/globals';
import {NestFactory} from '@nestjs/core';
import {createModels} from '@earendil-works/pi-ai/models';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {AppModule} from '@/app.module.js';
import {
  piStepIdentity,
  runIdentifier,
} from '@/infrastructure/identity/run-identifier.helper.js';
import {studioAssignment} from '@/modules/agent/studio-specialist.helper.js';
import {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {createPrismaDatabaseBundle} from '@/infrastructure/prisma/prisma.service.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {PipelineRegistry} from '@/modules/orchestration/pipelines/pipeline-engine.service.js';
import {createAgentTeam} from '@/modules/pi/pi-team.service.js';
import {PiHarnessPoolService} from '@/modules/harness/pi-harness-pool.service.js';
import {
  createEventBus,
  InMemoryEventBus,
  type RunEventBus,
} from '@/modules/session/session-event-bus.service.js';
import {SessionStore} from '@/modules/session/session.repository.js';
import {SessionService} from '@/modules/session/session.service.js';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '@/config/agent.config.js';
import {DynamicSkillRegistryService} from '@/modules/skill/skill-registry.service.js';
import {FsSkillProvider} from '@/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '@/modules/skill/skill-parser.service.js';
import {SkillRegistry} from '@/modules/skill/skill-definition.loader.js';
import {GatewayIngressRepository} from '@/modules/gateway/gateway-ingress.repository.js';
import {fixtureProvider} from '@tests/pi-provider-fixture.js';

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
(dsn ? describe : describe.skip)('Owner-scoped conversation history', () => {
  let db: ReturnType<typeof createPrismaDatabaseBundle>;
  let writer: ReturnType<typeof createPrismaDatabaseBundle>;
  let service: SessionService;
  const events = new InMemoryEventBus();
  let createService: (bus?: RunEventBus) => SessionService;
  let app: NestFastifyApplication;
  let base: string;
  const modelInputs: string[] = [];
  let streamGate:
    | {
        start: Promise<void>;
        finish: Promise<void>;
        prefix?: string;
        onClose?: () => void;
      }
    | undefined;
  let canReadStudio = true;
  const episode = {
    version_id: randomUUID(),
    revision: 'a'.repeat(64),
    episode_no: 60,
    episode_id: randomUUID(),
    body: '本集唯一原文：姐姐和弟弟在山顶放纸风车。',
  };
  const otherEpisode = {
    ...episode,
    episode_no: 59,
    episode_id: randomUUID(),
    body: '第 59 集，海边的航标灯亮了。',
  };
  const progress = {scenes: 0, verified: 0, failed: 0, unassigned: 0};
  const studio = {
    canvas_id: null,
    script_available: true,
    has_more: false,
    operations: [],
    script: {
      ...progress,
      version_id: episode.version_id,
      revision: episode.revision,
      episodes: 60,
      missing_structures: 1,
      pending: 0,
      complete: false,
    },
    episode_progress: [
      {
        ...progress,
        episode_no: 60,
        episode_id: episode.episode_id,
        structured: false,
      },
    ],
  };
  const studioTool = {
    name: 'studio_status',
    inputSchema: {type: 'object'},
    _meta: {
      effect: 'read',
      'glowloom.dev/capability': {
        capability_id: 'studio_status',
        contract_version: 'v1',
        effect: 'read',
        replay: 'safe',
      },
    },
  };
  let reviewing = false;
  const reviewCalls: string[] = [];
  const reviewTools = ['search_project_evidence', 'read_project_evidence'].map(
    name => ({
      ...studioTool,
      name,
      _meta: {
        ...studioTool._meta,
        roles: ['producer', 'continuity_reviewer'],
        'glowloom.dev/capability': {
          ...studioTool._meta['glowloom.dev/capability'],
          capability_id: name,
        },
      },
    }),
  );
  function reviewResult(tool: string, args: Record<string, unknown>) {
    reviewCalls.push(tool);
    if (args.occurrences)
      return {
        status: 'ok',
        items: [],
        occurrences: {
          script_version_id: episode.version_id,
          revision: '1',
          coverage: {complete: false},
          items: [],
        },
      };
    const first =
      args.query === '第59集' ||
      [args.id, args.query].includes(otherEpisode.episode_id);
    const ep = first ? otherEpisode : episode;
    const open = tool === 'read_project_evidence';
    const passage = open || args.episode_id;
    return {
      status: 'ok',
      items: [
        {
          kind: passage ? 'episode_passage' : 'episode',
          id: ep.episode_id,
          part: 1,
          parent_id: ep.version_id,
          title: 'EPISODE ' + ep.episode_no,
          version: ep.revision,
          excerpt: open ? ep.body : '搜索摘要不可作为正文',
        },
      ],
    };
  }
  const mock = createServer(async (request, response) => {
    if (request.url === '/internal/agent-mcp') {
      if (request.method !== 'POST') {
        response.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const {method, id, params} = JSON.parse(Buffer.concat(chunks).toString());
      if (id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const result =
        method === 'initialize'
          ? {
              protocolVersion: params.protocolVersion,
              serverInfo: {name: 'owner', version: '1'},
              capabilities: {tools: {}},
            }
          : method === 'tools/list'
            ? {
                tools: reviewing
                  ? reviewTools
                  : canReadStudio
                    ? [studioTool]
                    : [],
              }
            : {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      status: 'completed',
                      result: reviewing
                        ? reviewResult(params.name, params.arguments)
                        : params.arguments?.read_episode === 59
                          ? otherEpisode
                          : params.arguments?.read_episode
                            ? episode
                            : studio,
                    }),
                  },
                ],
              };
      response
        .writeHead(200, {'Content-Type': 'application/json'})
        .end(JSON.stringify({id, jsonrpc: '2.0', result}));
      return;
    }
    if (request.url !== '/api/ai/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString()) as {
      model: string;
      messages: unknown[];
    };
    const transcript = JSON.stringify(input.messages);
    modelInputs.push(transcript);
    const text = reviewing
      ? JSON.stringify({
          findings: [
            {
              judgment: 'supported',
              statement: '前集在海边，后集在山顶。',
              citations: ['E1', 'E2'],
            },
          ],
        })
      : transcript.includes('第二镜')
        ? '纸风车转过半圈。'
        : '逆光下，纸风车缓慢转动。';
    const id = randomUUID();
    const gate = streamGate;
    response.writeHead(200, {'Content-Type': 'text/event-stream'});
    if (gate) {
      streamGate = undefined;
      if (gate.onClose) response.once('close', gate.onClose);
      await gate.start;
      const first = JSON.stringify({
        id,
        model: input.model,
        choices: [
          {
            index: 0,
            delta: {role: 'assistant', content: gate.prefix ?? '风吹过山顶，'},
            finish_reason: null,
          },
        ],
      });
      response.write('data: ' + first + '\n\n');
      await gate.finish;
    }
    const event = JSON.stringify({
      id,
      model: input.model,
      choices: [
        {
          index: 0,
          delta: {role: 'assistant', content: text},
          finish_reason: 'stop',
        },
      ],
      usage: {prompt_tokens: 30, completion_tokens: 20, total_tokens: 50},
    });
    response.end('data: ' + event + '\n\ndata: [DONE]\n\n');
  });
  const token = randomUUID();
  const headers = {
    authorization: 'Bearer ' + token,
    'x-agent-audience': 'agent',
  };
  const identity = () => ({
    actorId: randomUUID(),
    orgId: randomUUID(),
    scopeId: randomUUID(),
    projectId: randomUUID(),
  });
  const wire = (id: ReturnType<typeof identity>) => ({
    actor_id: id.actorId,
    org_id: id.orgId,
    scope_id: id.scopeId,
    project_id: id.projectId,
  });
  const draft = (id: ReturnType<typeof identity>) =>
    service.createSession({
      identity: id,
      requestId: randomUUID(),
      title: '对话',
    });
  const patch = (
    id: ReturnType<typeof identity>,
    sid: string,
    fields: Record<string, unknown>,
  ) =>
    fetch(base + '/' + sid, {
      method: 'PATCH',
      headers: {...headers, 'Content-Type': 'application/json'},
      body: JSON.stringify({...wire(id), ...fields}),
    });
  const seedRun = (
    sessionId: string,
    revision: number,
    status = 'completed',
    errorCode?: string,
  ) =>
    db.db.serviceRun.create({
      data: {
        id: randomUUID(),
        sessionId,
        submissionId: randomUUID(),
        requestId: randomUUID(),
        contentHash: 'a'.repeat(64),
        acceptedRevision: BigInt(revision),
        goal: 'private compiled context',
        input: {plain_text: '要求 ' + revision},
        promptRevisions: {},
        manifest: {},
        status,
        ...(errorCode ? {errorCode} : {}),
      },
    });

  beforeAll(async () => {
    const url = new URL(dsn!);
    if (
      url.hostname !== '127.0.0.1' ||
      url.username !== 'glowloom_agent' ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use a restricted, isolated Agent test database');
    const gateway = new URL(
      process.env.GLOWLOOM_TEST_GATEWAY_RUNTIME_DB_DSN ?? '',
    );
    if (
      gateway.host !== url.host ||
      gateway.pathname !== url.pathname ||
      gateway.username !== 'glowloom_gateway'
    )
      throw new Error(
        'Use the restricted gateway role on the same test database',
      );
    db = createPrismaDatabaseBundle(url.toString(), 4);
    writer = createPrismaDatabaseBundle(gateway.toString(), 2);
    await new GatewayIngressRepository(writer.db).assertRestrictedRole();
    await expect(
      new GatewayIngressRepository(db.db).assertRestrictedRole(),
    ).rejects.toThrow('Gateway requires isolated database permissions');
    const logger = createAgentLogger('error');
    const skills = new SkillRegistry();
    const builtin = new FsSkillProvider(
      [resourceDirectory(BUILTIN_SKILL_DIRECTORY)],
      'builtin',
      new SkillParserService(),
    );
    const reviewers = (await builtin.list()).filter(
      pkg => pkg.name === 'episode-continuity-review',
    );
    const dynamicSkills = new DynamicSkillRegistryService({
      localOverride: true,
      localProvider: {
        providerName: 'test',
        list: async () => (reviewing ? reviewers : []),
      },
    });
    mock.listen(0, '127.0.0.1');
    await once(mock, 'listening');
    const address = mock.address();
    if (!address || typeof address === 'string')
      throw new Error('Fixture listener unavailable');
    const config = {
      businessOrigin: 'http://127.0.0.1:' + address.port,
      businessToken: 'test'.repeat(8),
      defaultModel: 'test-model',
    };
    const agentTeam = createAgentTeam({
      defaultModel: config.defaultModel,
      defaultStreamFactory: fixtureProvider(config),
      skills,
      prompts: new PromptRegistry(undefined, logger),
      pipelines: new PipelineRegistry(),
    });
    createService = (eventBus = new InMemoryEventBus()) =>
      new SessionService({
        store: new SessionStore(db.db),
        agentTeam,
        eventBus,
        skills,
        dynamicSkills,
        logger,
        mcpConfig: config,
        leaseMs: 30000,
        recoveryPollMs: 5000,
      });
    service = createService(events);
    service.attachContextMemory(new ContextMemoryRepository(db.db));
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule.register({
        service,
        serviceToken: token,
        healthState: {draining: false},
      }),
      new FastifyAdapter({logger: false}),
      {logger: false},
    );
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()) + '/internal/agent/sessions';
  });
  afterAll(async () => {
    await app?.close();
    await service?.stopRecovery();
    await writer?.close();
    await db?.close();
    if (mock.listening)
      await new Promise<void>(resolve => mock.close(() => resolve()));
  });

  const submitTo =
    (owner: ReturnType<typeof identity>, session: {id: string}) =>
    async (
      goal: string,
      expected: number,
      manifest: Record<string, unknown> = {},
      retryOf?: string,
    ) => {
      const body = JSON.stringify({
        ...wire(owner),
        request_id: randomUUID(),
        goal,
        manifest,
        ...(retryOf ? {retry_of_run_id: retryOf} : {}),
        input: {schema_version: 1, plain_text: goal, media_pins: []},
        expected_execution_revision: expected,
      });
      const post = async () => {
        const response = await fetch(base + '/' + session.id + '/runs', {
          method: 'POST',
          headers: {...headers, 'Content-Type': 'application/json'},
          body,
        });
        const accepted = (await response.json()) as {
          root_run_id: string;
          execution_revision: number;
        };
        expect(response.status).toBe(202);
        return accepted;
      };
      const receipt = await post();
      expect((await post()).root_run_id).toBe(receipt.root_run_id);
      return receipt;
    };
  const sendTo =
    (owner: ReturnType<typeof identity>, session: {id: string}) =>
    async (...args: Parameters<ReturnType<typeof submitTo>>) => {
      const receipt = await submitTo(owner, session)(...args);
      await retryAssertion(
        async () => {
          const view = await service.getRun(owner, receipt.root_run_id);
          expect(view.state).toMatchObject({status: 'completed'});
        },
        {timeout: 8000},
      );
      return service.getRun(owner, receipt.root_run_id);
    };
  it.each(['producer', 'episode'])(
    'streams a public %s answer and opens its inbox before the final chunk',
    async route => {
      const owner = identity();
      const session = await draft(owner);
      const first = Promise.withResolvers<void>();
      const tail = Promise.withResolvers<void>();
      streamGate = {start: first.promise, finish: tail.promise};
      const parts: unknown[] = [];
      const published = jest.spyOn(events, 'publish');
      let unsubscribe: (() => void) | undefined;
      try {
        const {root_run_id: id} = await submitTo(owner, session)(
          route === 'episode'
            ? '解析剧本第 60 集，梳理人物。'
            : '写一句山顶的风景。',
          0,
          route === 'episode'
            ? {studio_context: {episode_id: episode.episode_id}}
            : {},
        );
        unsubscribe = service.subscribeRunEvents(id, event => {
          if (event.event === 'assistant.text.delta') parts.push(event.data);
        });
        first.resolve();
        await retryAssertion(
          async () => {
            expect(parts).toEqual([
              expect.objectContaining({delta: '风吹过山顶，', offset: 0}),
            ]);
          },
          {timeout: 2500},
        );
        const live = await service.getRun(owner, id);
        expect(parts[0]).not.toHaveProperty('delegation_id');
        if (route === 'episode') {
          const tools = published.mock.calls
            .map(([event]) => event)
            .filter(
              event => event.runId === id && event.event.startsWith('tool.'),
            );
          expect(tools.map(event => event.event)).toEqual([
            'tool.started',
            'tool.completed',
            'tool.started',
            'tool.completed',
          ]);
          expect(tools[1]!.data).toMatchObject({
            tool_name: 'studio_status',
            is_error: false,
          });
          expect(JSON.stringify(tools)).not.toMatch(
            /read_episode|纸风车|episode_id/,
          );
        }
        expect(live.state.status).toBe('running');
        expect(live.events.map(e => e.event_type)).toContain(
          'run.input.opened',
        );
        expect(live.messages_page.items.some(m => m.kind === 'assistant')).toBe(
          false,
        );
        tail.resolve();
        await retryAssertion(
          async () => {
            const result = await service.getRun(owner, id);
            expect(result.state.status).toBe('completed');
            expect(
              result.events.find(e => e.event_type === 'run.completed')
                ?.payload,
            ).toMatchObject({
              pi_turns: {items: [expect.objectContaining({stop: 'stop'})]},
            });
            expect(
              result.messages_page.items
                .filter(m => m.kind === 'assistant')
                .map(m => m.content),
            ).toEqual(['风吹过山顶，逆光下，纸风车缓慢转动。']);
          },
          {timeout: 5000},
        );
      } finally {
        published.mockRestore();
        first.resolve();
        tail.resolve();
        streamGate = undefined;
        unsubscribe?.();
      }
    },
    15000,
  );
  it('recovers a long filtered prefix over authenticated SSE before the provider resumes', async () => {
    const owner = identity();
    const session = await draft(owner);
    const first = Promise.withResolvers<void>();
    const tail = Promise.withResolvers<void>();
    const prefix = '云层🌤️'.repeat(800);
    streamGate = {
      start: first.promise,
      finish: tail.promise,
      prefix: '<think>不可公开</think>' + prefix,
    };
    const controller = new AbortController();
    let unsubscribe: (() => void) | undefined;
    try {
      const {root_run_id: id} = await submitTo(owner, session)('写山岚。', 0);
      let seen = 0;
      unsubscribe = service.subscribeRunEvents(id, event => {
        if (event.event === 'assistant.text.delta') seen++;
      });
      first.resolve();
      await retryAssertion(async () => expect(seen).toBe(1), {timeout: 2500});
      const live = await service.getRun(owner, id);
      const events = base.replace(/sessions$/, 'runs/') + id + '/events?';
      const connect = (actor: typeof owner) =>
        fetch(events + new URLSearchParams(wire(actor)), {
          headers: {...headers, 'Last-Event-ID': live.snapshot_cursor},
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(3000),
          ]),
        });
      const denied = await connect({...owner, actorId: randomUUID()});
      expect(denied.ok).toBe(false);
      expect(seen).toBe(1);
      const connected = await connect(owner);
      expect(connected.ok).toBe(true);
      const reader = connected
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      let received = '';
      while (!received.includes(prefix)) {
        const part = await reader.read();
        if (part.done) break;
        received += part.value;
      }
      expect(received).toContain('id: ephemeral:');
      expect(received).toContain('event: assistant.text.delta');
      expect(received).toContain(prefix);
      expect(received).not.toContain('不可公开');
      expect((await service.getRun(owner, id)).snapshot_cursor).toBe(
        live.snapshot_cursor,
      );
      tail.resolve();
      await retryAssertion(
        async () => {
          expect((await service.getRun(owner, id)).state.status).toBe(
            'completed',
          );
        },
        {timeout: 5000},
      );
    } finally {
      unsubscribe?.();
      controller.abort();
      first.resolve();
      tail.resolve();
      streamGate = undefined;
    }
  }, 15000);
  it('replays a paused answer and interrupts its provider across separate workers', async () => {
    const url = process.env.GLOWLOOM_TEST_GATEWAY_REDIS_URL;
    const logger = createAgentLogger('error');
    const primary = createEventBus(url, logger);
    const secondary = url ? createEventBus(url, logger) : primary;
    const executor = createService(primary);
    const viewer = createService(secondary);
    const owner = identity();
    const session = await draft(owner);
    const gate = Promise.withResolvers<void>();
    let closed = false;
    streamGate = {
      start: Promise.resolve(),
      finish: gate.promise,
      onClose: () => {
        closed = true;
      },
    };
    let unsubscribe: (() => void) | undefined;
    try {
      const run = await executor.startRun({
        identity: owner,
        sessionId: session.id,
        requestId: randomUUID(),
        goal: '写山岚。',
        manifest: {},
        expectedExecutionRevision: 0,
      });
      const id = String(run.root_run_id);
      const frames: unknown[] = [];
      unsubscribe = viewer.subscribeRunEvents(id, event => {
        if (event.event === 'assistant.text.delta') frames.push(event.data);
      });
      await retryAssertion(
        async () => {
          await viewer.listRunEventsAfter(owner, id);
          expect(frames).toContainEqual(
            expect.objectContaining({replay: true, delta: '风吹过山顶，'}),
          );
        },
        {timeout: 4000},
      );
      expect(closed).toBe(false);
      await viewer.applyDecision({
        identity: owner,
        runId: id,
        action: 'stop',
        authorizationRevision: 2,
        decisionId: randomUUID(),
        payload: {},
      });
      // Do not wait for the next 10s lease renewal or another provider token.
      await retryAssertion(async () => expect(closed).toBe(true), {
        timeout: 2500,
      });
      const stopped = await viewer.getRun(owner, id);
      expect(stopped.state.status).toBe('cancelled');
      expect(
        stopped.messages_page.items.some(
          message => message.kind === 'assistant',
        ),
      ).toBe(false);
    } finally {
      unsubscribe?.();
      gate.resolve();
      streamGate = undefined;
      await Promise.all([viewer.stopRecovery(), executor.stopRecovery()]);
      await Promise.all(
        [...new Set([primary, secondary])].map(bus => bus.close()),
      );
    }
  }, 15000);
  it('receipts a queued question before its first live words and replays both reader answers in order', async () => {
    const owner = identity();
    const session = await draft(owner);
    const first = Promise.withResolvers<void>();
    const tail = Promise.withResolvers<void>();
    streamGate = {start: Promise.resolve(), finish: first.promise};
    const request = randomUUID();
    let unsubscribe: (() => void) | undefined;
    try {
      const {root_run_id: id} = await submitTo(owner, session)(
        '解析剧本第 60 集，梳理人物。',
        0,
        {studio_context: {episode_id: episode.episode_id}},
      );
      await retryAssertion(
        async () => {
          expect(streamGate).toBeUndefined();
        },
        {timeout: 3000},
      );
      const live = await service.getRun(owner, id);
      const attempt = live.events.find(e => e.event_type === 'run.input.opened')
        ?.payload.attempt;
      expect(typeof attempt).toBe('string');
      const scope = {...owner, sessionId: session.id, runId: id};
      const follow = {
        attempt: String(attempt),
        request_id: request,
        mode: 'follow_up' as const,
        content: '第二镜呢？',
      };
      await service.submitRunInput(scope, follow, false);
      const facts: string[] = [];
      unsubscribe = service.subscribeRunEvents(id, ({event, data}) => {
        if (event === 'run.input.included' && data.attempt === attempt)
          facts.push('included/' + String(data.message_id));
        if (event === 'assistant.text.delta' && data.delta === '风吹过山顶，')
          facts.push('text/' + String(data.message_id));
      });
      streamGate = {start: Promise.resolve(), finish: tail.promise};
      first.resolve();
      await retryAssertion(
        async () => {
          expect(facts.at(-1)).toMatch(/^text\//);
          expect(facts.at(-2)).toBe(
            facts.at(-1)?.replace('text/', 'included/'),
          );
        },
        {timeout: 3000},
      );
      tail.resolve();
      await retryAssertion(
        async () => {
          const result = await service.getRun(owner, id);
          expect(result.state.status).toBe('completed');
          expect(
            result.events.filter(e => e.event_type === 'run.input.included'),
          ).toHaveLength(1);
          expect(
            result.events.filter(e => e.event_type === 'run.input.closed'),
          ).toHaveLength(1);
          expect(
            result.events.find(e => e.event_type === 'run.completed')?.payload,
          ).toMatchObject({
            pi_turns: {
              items: [
                {inputIds: [], text: '风吹过山顶，逆光下，纸风车缓慢转动。'},
                {inputIds: [request]},
              ],
            },
          });
          expect(
            result.messages_page.items
              .filter(m => m.kind === 'assistant')
              .map(m => m.content),
          ).toEqual(['风吹过山顶，纸风车转过半圈。']);
        },
        {timeout: 5000},
      );
    } finally {
      first.resolve();
      tail.resolve();
      streamGate = undefined;
      unsubscribe?.();
    }
  }, 15000);
  it.each([
    '只读。',
    '区分已核对和自动建议，列出未读范围。不要写入项目，不生成媒体。',
  ])(
    'grounds the selected cross-episode Skill through two MCP version reads before the model request: %s',
    async constraint => {
      const owner = identity();
      const start = sendTo(owner, await draft(owner));
      const before = modelInputs.length;
      reviewCalls.length = 0;
      reviewing = true;
      try {
        const view = await start(
          '跨集审稿。比较第59集和第60集所在地点。' + constraint,
          0,
          {supports_pi_tools: false, studio_context: {}},
        );
        expect(reviewCalls).toEqual([
          ...Array.from({length: 2}, () => [
            'search_project_evidence',
            'search_project_evidence',
            'read_project_evidence',
          ]).flat(),
          ...(constraint.includes('已核对')
            ? ['search_project_evidence', 'search_project_evidence']
            : []),
        ]);
        expect(
          view.events.find(e => e.event_type === 'skill.applied'),
        ).toBeDefined();
        expect(
          view.events.find(e => e.event_type === 'delegation.completed')
            ?.payload,
        ).toMatchObject({role: 'continuity_reviewer', status: 'completed'});
        expect(modelInputs.length - before).toBe(1);
        expect(modelInputs.at(-1)).toContain(otherEpisode.body);
        expect(modelInputs.at(-1)).toContain(episode.body);
        expect(modelInputs.at(-1)).not.toContain('搜索摘要不可作为正文');
        expect(
          view.messages_page.items.find(m => m.kind === 'assistant')?.content,
        ).toContain('[E1] [E2]');
      } finally {
        reviewing = false;
      }
    },
    25000,
  );
  it('routes a chat-only run through real local Pi assignments and never simulates a quote or remote work', async () => {
    const owner = identity();
    const start = sendTo(owner, await draft(owner));
    const manifest = {supports_pi_tools: false, studio_context: {}};
    const before = modelInputs.length;
    const review = await start(
      '请协调剧本、美术、连戏三位专业 Agent 分别核查，再汇总。只在内部处理，不转交外部服务。',
      0,
      manifest,
    );
    const completed = review.events
      .filter(e => e.event_type === 'delegation.completed')
      .map(e => e.payload);
    expect(completed).toEqual(
      ['studio-script', 'studio-art', 'studio-continuity'].map(expert_id =>
        expect.objectContaining({
          expert_id,
          status: 'completed',
          tool_names: [],
        }),
      ),
    );
    expect(modelInputs.length - before).toBe(4);
    expect(modelInputs.at(-1)).toContain('编剧、美术、连戏');
    expect(modelInputs.at(-1)).toContain('剧中的归属称谓');
    expect(modelInputs.at(-1)).toContain('宿主已收到本轮内部委派的完成回执');
    expect(modelInputs[before]).not.toContain(
      '宿主已收到本轮内部委派的完成回执',
    );
    const quote = await start(
      '生成一张角色三视图，先给我本次一张的真实报价和可确认的创作方案。',
      review.state.execution_revision,
      manifest,
    );
    expect(
      quote.messages_page.items.filter(m => m.kind === 'assistant').at(-1)
        ?.content,
    ).toContain('没有取得真实报价');
    const remote = await start(
      '请通过 A2A 委派远程专家审稿。',
      quote.state.execution_revision,
      manifest,
    );
    expect(
      remote.messages_page.items.filter(m => m.kind === 'assistant').at(-1)
        ?.content,
    ).toContain('没有发送 A2A 请求');
    expect(modelInputs.length - before).toBe(4);
  }, 25000);
  it('sends the previous public question and answer once to the same local episode reader', async () => {
    const owner = identity();
    const session = await draft(owner);
    const start = sendTo(owner, session);
    const before = modelInputs.length;
    const firstGoal =
      '解析剧本第 60 集，按风车顺序梳理剧情。只给分析，不生成媒体。';
    const first = await start(firstGoal, 0, {
      studio_context: {episode_id: episode.episode_id},
    });
    const second = await start(
      '有哪些人物呢，人物之前的关系是什么呢',
      first.state.execution_revision,
    );
    expect(modelInputs).toHaveLength(before + 2);
    for (const [turn, run] of [first, second].entries()) {
      expect(
        run.events.find(e => e.event_type === 'delegation.started')?.payload,
      ).toMatchObject({
        expert_id: 'studio-script',
        step_id: 'episode:60',
      });
      const usage = run.events.filter(e => e.event_type === 'context.usage');
      expect(usage).toHaveLength(2);
      expect(usage[1]?.payload).toMatchObject({
        source: 'provider_usage',
        phase: 'answer',
        history_turns: turn,
        input_tokens: 30,
        output_tokens: 20,
        context_id: usage[0]?.payload.context_id,
      });
    }
    const sent = modelInputs.at(-1)!;
    expect(sent.split(firstGoal)).toHaveLength(2);
    expect(sent.split('逆光下，纸风车缓慢转动。')).toHaveLength(2);
    expect(sent.split(episode.body)).toHaveLength(2);
    expect((await service.getSession(owner, session.id)).run?.events).toEqual(
      second.events,
    );
  }, 25000);
  it('regenerates against the original parent without carrying answers from the superseded branch', async () => {
    const owner = identity();
    const start = sendTo(owner, await draft(owner));
    const first = await start('解析剧本第 60 集，按蓝风车顺序。', 0, {
      studio_context: {episode_id: episode.episode_id},
    });
    const question = '人物关系呢？以贝壳为标题。';
    const second = await start(question, first.state.execution_revision);
    const third = await start(
      '按银杏叶顺序列出角色出场。',
      second.state.execution_revision,
    );
    const retry = await start(
      question,
      third.state.execution_revision,
      {},
      second.root_run_id,
    );
    const sent = modelInputs.at(-1)!;
    expect(sent).toContain('蓝风车');
    expect(sent.split('贝壳')).toHaveLength(2);
    expect(sent.split('逆光下，纸风车缓慢转动。')).toHaveLength(2);
    expect(sent).not.toContain('银杏叶');
    expect(
      retry.events.filter(e => e.event_type === 'context.usage').at(-1)
        ?.payload,
    ).toMatchObject({history_turns: 1, episode_verified: true});
  }, 25000);
  it('retains the verified selection after a numbered question and rejects a superseded script version', async () => {
    const owner = identity();
    const session = await draft(owner);
    const start = sendTo(owner, session);
    const first = await start('解析剧本第 60 集，按纸风车顺序梳理。', 0, {
      studio_context: {episode_id: episode.episode_id},
    });
    // Explicit numbers intentionally clear inherited selections on admission.
    const numbered = await start(
      '第 60 集的人物关系呢？用银杏叶作小标题。',
      first.state.execution_revision,
    );
    expect(modelInputs.at(-1)).toContain('按纸风车顺序');
    const third = await start(
      '后者的动机是什么？',
      numbered.state.execution_revision,
    );
    expect(
      third.events.filter(e => e.event_type === 'context.usage').at(-1)
        ?.payload,
    ).toMatchObject({
      episode_verified: true,
      history_turns: 2,
    });
    const sent = modelInputs.at(-1)!;
    expect(sent.split('银杏叶')).toHaveLength(2);
    expect(sent.split(episode.body)).toHaveLength(2);
    const original = episode.version_id;
    try {
      studio.script.version_id = episode.version_id = randomUUID();
      const changed = await start(
        '还有哪些人物呢？',
        third.state.execution_revision,
      );
      expect(modelInputs.at(-1)).not.toMatch(/按纸风车顺序|银杏叶|后者的动机/);
      expect(
        changed.events.filter(e => e.event_type === 'context.usage').at(-1)
          ?.payload,
      ).toMatchObject({
        episode_verified: true,
        history_turns: 0,
      });
    } finally {
      studio.script.version_id = episode.version_id = original;
    }
  }, 25000);
  it('does not use a former answer in place of revoked studio access or replay the failed read', async () => {
    const owner = identity();
    const start = sendTo(owner, await draft(owner));
    const first = await start('解析剧本第 60 集，按纸风车顺序梳理。', 0, {
      studio_context: {episode_id: episode.episode_id},
    });
    let revision: number;
    try {
      canReadStudio = false;
      const revoked = await start(
        '有哪些人物呢？请按字母排序。',
        first.state.execution_revision,
      );
      revision = revoked.state.execution_revision;
      expect(modelInputs.at(-1)).toContain('无法核实');
      expect(modelInputs.at(-1)).not.toMatch(
        /按纸风车顺序|逆光下，纸风车|山顶放纸风车/,
      );
    } finally {
      canReadStudio = true;
    }
    const restored = await start('那她呢？', revision);
    expect(modelInputs.at(-1)).toContain(episode.body);
    expect(modelInputs.at(-1)).toContain('按纸风车顺序');
    expect(modelInputs.at(-1)).not.toContain('请按字母排序');
    expect(
      restored.events.filter(e => e.event_type === 'context.usage').at(-1)
        ?.payload,
    ).toMatchObject({
      history_turns: 1,
      episode_verified: true,
    });
  }, 25000);
  it('rechecks episode dialogue even when a formatting follow-up has no script keywords', async () => {
    const owner = identity();
    const start = sendTo(owner, await draft(owner));
    const first = await start('解析剧本第 60 集，按照纸风车顺序。', 0, {
      studio_context: {episode_id: episode.episode_id},
    });
    const reformatted = await start(
      '请把上面那段整理成一张表。',
      first.state.execution_revision,
    );
    expect(modelInputs.at(-1)).toContain('按照纸风车顺序');
    expect(modelInputs.at(-1)).toContain('逆光下，纸风车');
    expect(modelInputs.at(-1)).not.toContain(episode.body);
    expect(
      reformatted.events.filter(e => e.event_type === 'context.usage').at(-1)
        ?.payload,
    ).toMatchObject({history_turns: 1});
    try {
      canReadStudio = false;
      const denied = await start(
        '再精简一点。',
        reformatted.state.execution_revision,
      );
      expect(modelInputs.at(-1)).not.toMatch(
        /按照纸风车顺序|逆光下，纸风车|上面那段|山顶放纸风车/,
      );
      expect(
        denied.events.filter(e => e.event_type === 'context.usage').at(-1)
          ?.payload,
      ).toMatchObject({history_turns: 0});
    } finally {
      canReadStudio = true;
    }
  }, 25000);
  it('does not carry dialogue across episodes or fall back to old answers when the selected source is stale', async () => {
    const owner = identity();
    const start = sendTo(owner, await draft(owner));
    const first = await start('解析剧本第 60 集，按纸风车顺序梳理。', 0, {
      studio_context: {episode_id: episode.episode_id},
    });
    const next = await start(
      '解析剧本第 59 集，按地点分类。',
      first.state.execution_revision,
      {studio_context: {episode_id: otherEpisode.episode_id}},
    );
    const switched = modelInputs.at(-1)!;
    expect(switched).toContain(otherEpisode.body);
    expect(switched).not.toMatch(/按纸风车顺序|逆光下，纸风车/);
    expect(
      next.events.filter(e => e.event_type === 'context.usage').at(-1)?.payload,
    ).toMatchObject({
      history_turns: 0,
      episode_verified: true,
    });
    // The receipt for 59 does not belong to this newly selected episode.
    await start(
      '解析剧本第 59 集，人物关系呢？',
      next.state.execution_revision,
      {studio_context: {episode_id: episode.episode_id}},
    );
    const stale = modelInputs.at(-1)!;
    expect(stale).toContain('无法核实');
    expect(stale).not.toMatch(/按纸风车顺序|按地点分类|逆光下，纸风车|航标灯/);
  }, 25000);
  it('continues from a direct creation through two Pi turns, a duplicate send and a session reload', async () => {
    const owner = identity(),
      operationId = randomUUID();
    const session = await service.attachOperation({
      identity: owner,
      operationId,
      creationType: 'image',
      acceptedAt: '2025-12-26T00:00:00.000Z',
      title: '纸风车',
    });
    const start = sendTo(owner, session);
    const first = await start('请写风车的第一镜，只输出一句话。', 0);
    const assistant = first.messages_page.items.find(
      part => part.kind === 'assistant',
    );
    expect(assistant?.content).toContain('逆光下');
    const second = await start(
      '沿用光线，写第二镜。',
      first.state.execution_revision,
    );
    expect(
      second.messages_page.items.some(part =>
        String(part.content).includes('转过半圈'),
      ),
    ).toBe(true);
    expect(modelInputs.at(-1)).toContain('逆光下');
    expect(modelInputs.at(-1)).toContain('第一镜');
    const visible = await service.getSession(owner, session.id);
    expect(visible.run?.root_run_id).toBe(second.root_run_id);
    for (const [turn, snapshot] of [first, second].entries()) {
      const usage = snapshot.events.filter(
        e => e.event_type === 'context.usage',
      );
      expect(usage).toHaveLength(2);
      expect(usage[0]?.payload).toMatchObject({
        source: 'estimate',
        phase: 'assembled',
      });
      expect(usage[1]?.payload).toMatchObject({
        source: 'provider_usage',
        phase: 'answer',
        context_id: usage[0]?.payload.context_id,
        history_turns: turn,
        input_tokens: 30,
        output_tokens: 20,
      });
    }
    expect(visible.run?.events).toEqual(second.events);
    const page = await service.listRuns(owner, session.id, 20, undefined, true);
    expect(page.timeline?.map(item => item.id)).toEqual([
      operationId,
      first.root_run_id,
      second.root_run_id,
    ]);
    expect(page.items).toHaveLength(2);
  }, 25000);

  it('projects only an unambiguous final reader receipt on reload without changing stored events', async () => {
    const owner = identity();
    const session = await draft(owner);
    const {id: runId} = await seedRun(session.id, 1);
    const modelKey = 'test/reader';
    await db.db.serviceRun.update({
      where: {id: runId},
      data: {manifest: {model_key: modelKey}},
    });
    const {id, role, stepId, delegationId} = studioAssignment(
      runId,
      'script',
      60,
    );
    const assignment = {
      expert_id: id,
      role,
      step_id: stepId!,
      delegation_id: delegationId,
    };
    const estimate = {
      estimated_input_tokens: 4211,
      available_input_tokens: 1038336,
    };
    await db.db.serviceRunEvent.createMany({
      data: [
        {runId, seq: 1n, eventType: 'context.usage', payload: estimate},
        {runId, seq: 2n, eventType: 'delegation.started', payload: assignment},
        {
          runId,
          seq: 3n,
          eventType: 'delegation.completed',
          payload: {...assignment, status: 'completed', is_error: false},
        },
      ],
    });
    const usage = async () =>
      (await service.getRun(owner, runId)).events.find(
        e => e.event_type === 'context.usage',
      )?.payload;
    expect(await usage()).toEqual(estimate);
    const {requestLabel, idempotencyKey} = piStepIdentity(runId, 1, {
      delegationId,
    });
    const attemptId = randomUUID();
    const dispatch = {
      ...owner,
      runId,
      modelKey,
      protocol: 'stream_text',
      inputHash: 'b'.repeat(64),
      status: 'succeeded',
      requestId: runIdentifier(runId, requestLabel),
      idempotencyKey,
    };
    const counts = {
      source: 'provider_usage',
      inputTokens: 3939,
      outputTokens: 1010,
      totalTokens: 4949,
      cachedInputTokens: 400,
      cacheWriteTokens: 0,
    };
    const created = await writer.db.gatewayDispatch.create({
      data: {
        ...dispatch,
        id: randomUUID(),
        finalAttemptId: attemptId,
        settlementStatus: 'settled',
        attempts: {
          create: {
            id: attemptId,
            attemptNo: 1,
            channelId: randomUUID(),
            providerId: 'local',
            upstreamModelId: 'reader',
            credentialVersion: 'fixture',
            purchaseRevision: 0n,
            status: 'succeeded',
            finishReason: 'stop',
            normalizedUsage: counts,
          },
        },
      },
    });
    expect(await usage()).toEqual({
      ...estimate,
      source: 'provider_usage',
      phase: 'answer',
      input_tokens: 3939,
      output_tokens: 1010,
      cache_read_tokens: 400,
    });
    expect(
      (await db.db.serviceRunEvent.findFirstOrThrow({where: {runId, seq: 1n}}))
        .payload,
    ).toEqual(estimate);
    const where = {id: created.id};
    await writer.db.gatewayDispatch.update({
      where,
      data: {actorId: randomUUID()},
    });
    expect(await usage()).toEqual(estimate);
    await writer.db.gatewayDispatch.update({
      where,
      data: {actorId: owner.actorId, finalAttemptId: randomUUID()},
    });
    expect(await usage()).toEqual(estimate);
    await writer.db.gatewayDispatch.update({
      where,
      data: {finalAttemptId: attemptId},
    });
    for (const invalid of [
      {...counts, totalTokens: 4980},
      {...counts, source: 'missing'},
      {...counts, cachedInputTokens: 4000},
    ]) {
      await writer.db.gatewayAttempt.update({
        where: {id: attemptId},
        data: {normalizedUsage: invalid},
      });
      expect(await usage()).toEqual(estimate);
    }
    await writer.db.gatewayAttempt.update({
      where: {id: attemptId},
      data: {normalizedUsage: counts},
    });
    await writer.db.gatewayDispatch.create({
      data: {
        ...dispatch,
        id: randomUUID(),
        idempotencyKey: idempotencyKey + '/other',
      },
    });
    expect(await usage()).toEqual(estimate);
  });

  it('links a verified receipt once and paginates it between real turns', async () => {
    const owner = identity(),
      session = await draft(owner);
    const first = await seedRun(session.id, 1);
    await db.db.serviceRun.update({
      where: {id: first.id},
      data: {createdAt: new Date('2025-01-01T00:00:00Z')},
    });
    const post = (payload: Record<string, unknown>) =>
      fetch(new URL('/internal/agent/conversation-operations', base), {
        method: 'POST',
        headers: {...headers, 'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
      });
    const receipt = {
      ...wire(owner),
      session_id: session.id,
      operation_id: randomUUID(),
      accepted_at: '2025-01-02T00:00:00.000Z',
      creation_type: 'video',
      title: '风车',
    };
    const replies = await Promise.all([post(receipt), post(receipt)]);
    for (const r of replies) {
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({id: session.id, pinned: false});
    }
    expect((await post({...receipt, actor_id: randomUUID()})).status).toBe(404);
    const other = await draft(owner);
    expect((await post({...receipt, session_id: other.id})).status).toBe(409);
    const last = await seedRun(session.id, 2);
    const query = new URLSearchParams({
      ...wire(owner),
      limit: '2',
      include_operations: 'true',
    });
    const page = (await (
      await fetch(base + '/' + session.id + '/runs?' + query, {headers})
    ).json()) as {timeline: {id: string}[]; next_cursor: string};
    expect(page.timeline?.map(row => row.id)).toEqual([
      receipt.operation_id,
      last.id,
    ]);
    expect(page.next_cursor).toBe(receipt.operation_id);
    const earlier = await service.listRuns(
      owner,
      session.id,
      2,
      page.next_cursor,
      true,
    );
    expect(earlier.timeline?.map(row => row.id)).toEqual([first.id]);
    expect(earlier.items).toHaveLength(1);
    await expect(
      service.listRuns(owner, other.id, 2, page.next_cursor, true),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
    expect((await service.listRuns(owner, session.id)).items).toHaveLength(2);
    expect(
      (await service.listRuns(owner, session.id)).timeline,
    ).toBeUndefined();
    expect((await patch(owner, session.id, {action: 'delete'})).status).toBe(
      409,
    );
    const operations = async (actor: ReturnType<typeof identity>) =>
      (
        await fetch(
          base +
            '/' +
            session.id +
            '/operation-ids?' +
            new URLSearchParams(wire(actor)),
          {headers},
        )
      ).json();
    expect(await operations(owner)).toEqual({items: [receipt.operation_id]});
    expect(await operations(identity())).toEqual({items: []});
    // A new receipt arrived after the business side checked the first one.
    expect((await post({...receipt, operation_id: randomUUID()})).status).toBe(
      200,
    );
    expect(
      (
        await patch(owner, session.id, {
          action: 'delete',
          verified_operation_count: 1,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await patch(owner, session.id, {
          action: 'delete',
          verified_operation_count: 2,
        })
      ).status,
    ).toBe(200);
    expect(
      (await service.listRuns(owner, session.id, 5, undefined, true)).timeline,
    ).toEqual([]);
    expect((await post(receipt)).status).toBe(404);
  });

  it('only returns the original creation key inside the project session list', async () => {
    const owner = identity();
    const requestId = randomUUID();
    const session = await service.createSession({
      identity: owner,
      requestId,
      title: 'Book',
    });
    const page = await service.listSessions(owner);
    expect(page.items).toEqual([
      expect.objectContaining({id: session.id, request_id: requestId}),
    ]);
    expect(await service.getSession(owner, session.id)).not.toHaveProperty(
      'request_id',
    );
    expect((await service.listSessions(identity())).items).toHaveLength(0);
  });

  it('recovers the first direct submission and sorts microsecond ties without extra runs', async () => {
    const owner = identity(),
      operationId = randomUUID();
    const input = {
      identity: owner,
      operationId,
      creationType: 'image' as const,
      acceptedAt: '2026-01-01T00:00:00.000012Z',
      title: '风车',
    };
    const [session, replay] = await Promise.all([
      service.attachOperation(input),
      service.attachOperation(input),
    ]);
    expect(replay.id).toBe(session.id);
    expect((await service.listSessions(owner)).items).toHaveLength(1);
    const earlier = randomUUID();
    await service.attachOperation({
      ...input,
      sessionId: session.id,
      operationId: earlier,
      acceptedAt: '2026-01-01T00:00:00.000011Z',
    });
    const page = await service.listRuns(owner, session.id, 1, undefined, true);
    expect(page.items).toEqual([]);
    expect(page.next_cursor).toBe(operationId);
    expect(
      (await service.listRuns(owner, session.id, 1, page.next_cursor, true))
        .timeline?.[0]?.id,
    ).toBe(earlier);
    expect(
      (await service.getSession(owner, session.id)).execution_revision,
    ).toBe(0);
  });

  it('applies the Go history actions and rejects empty or conflicting patches', async () => {
    const owner = identity();
    const first = await draft(owner);
    const second = await draft(owner);
    const pin = await patch(owner, first.id, {action: 'pin'});
    expect(pin.status).toBe(200);
    expect(await pin.json()).toMatchObject({pinned: true});
    expect((await service.listSessions(owner, 1)).items[0]?.id).toBe(first.id);
    expect(
      await (await patch(owner, first.id, {action: 'unpin'})).json(),
    ).toMatchObject({pinned: false});
    expect(
      await (
        await patch(owner, first.id, {action: 'rename', title: '  纸风车  '})
      ).json(),
    ).toMatchObject({title: '纸风车'});
    for (const fields of [
      {},
      {action: 'rename'},
      {action: 'unknown'},
      {action: 'pin', pinned: false},
      {action: 'delete', title: 'x'},
    ]) {
      expect((await patch(owner, first.id, fields)).status).toBe(422);
    }
    expect(
      (
        await patch({...owner, actorId: randomUUID()}, first.id, {
          action: 'delete',
        })
      ).status,
    ).toBe(404);
    expect((await patch(owner, first.id, {action: 'delete'})).status).toBe(200);
    expect((await service.listSessions(owner)).items.map(s => s.id)).toEqual([
      second.id,
    ]);
    await expect(service.getSession(owner, first.id)).rejects.toMatchObject({
      code: 'session_not_found',
    });
    await expect(
      service.startRun({
        identity: owner,
        sessionId: first.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal: 'test',
        manifest: {},
      }),
    ).rejects.toMatchObject({code: 'session_not_found'});
  });

  it('blocks removal while running, waiting for confirmation or awaiting reconciliation', async () => {
    const owner = identity();
    for (const status of ['running', 'queued', 'waiting_approval', 'failed']) {
      const session = await draft(owner);
      await seedRun(
        session.id,
        1,
        status,
        status === 'failed' ? 'execution_outcome_unknown' : undefined,
      );
      expect((await patch(owner, session.id, {action: 'delete'})).status).toBe(
        409,
      );
      expect(
        (await service.getSession(owner, session.id)).run?.state.status,
      ).toBe(status);
    }
  });

  it('lists accepted conversations across authorized space projects without leaking other scopes or empty drafts', async () => {
    const owner = identity();
    const related = {...owner, projectId: randomUUID()};
    const otherActor = {...owner, actorId: randomUUID()};
    const empty = await draft(owner);
    const legacy = await draft(owner);
    await seedRun(legacy.id, 1, 'failed', 'execution_failed');
    const pinned = await service.attachOperation({
      identity: related,
      operationId: randomUUID(),
      creationType: 'image',
      acceptedAt: '2026-01-01T00:00:00.000012Z',
      title: '片头',
    });
    await db.db.serviceSession.update({
      where: {id: pinned.id},
      data: {pinned: true},
    });
    const recent = await draft(owner);
    await db.db.serviceSession.update({
      where: {id: recent.id},
      data: {lastInputAt: new Date()},
    });
    const hidden: string[] = [empty.id];
    for (const id of [
      otherActor,
      {...owner, orgId: randomUUID()},
      {...owner, scopeId: randomUUID()},
      owner,
    ]) {
      const item = await draft(id);
      hidden.push(item.id);
      await db.db.serviceSession.update({
        where: {id: item.id},
        data: {
          lastInputAt: new Date(),
          ...(id === owner ? {archivedAt: new Date()} : {}),
        },
      });
    }
    const query = {
      actor_id: owner.actorId,
      org_id: owner.orgId,
      scope_id: owner.scopeId,
      limit: '2',
    };
    const list = (extra: Record<string, string> = {}) =>
      fetch(
        new URL(
          'session-history?' + new URLSearchParams({...query, ...extra}),
          base,
        ),
        {headers},
      );
    const response = await list();
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      items: {id: string}[];
      next_cursor: string;
    };
    expect(page.items.map(s => s.id)).toEqual([pinned.id, recent.id]);
    expect(page.next_cursor).toBe(recent.id);
    const next = (await (
      await list({cursor: page.next_cursor})
    ).json()) as typeof page;
    expect(next.items.map(s => s.id)).toEqual([legacy.id]);
    expect(next.next_cursor).toBeUndefined();
    expect(JSON.stringify(next)).not.toContain('private compiled context');
    for (const cursor of hidden)
      expect((await list({cursor})).status).toBeGreaterThanOrEqual(400);
    for (const bad of [
      {scope_id: ''},
      {actor_id: ''},
      {org_id: ''},
      {project_id: owner.projectId},
      {limit: '51'},
    ]) {
      expect((await list(bad)).status).toBe(400);
    }
    expect((await service.listSessions(related)).items.map(s => s.id)).toEqual([
      pinned.id,
    ]);
    expect((await service.listSessions(owner)).items.map(s => s.id)).toContain(
      empty.id,
    );
  });

  it('pages sessions and runs without repeating the head or returning compiled goals', async () => {
    const owner = identity();
    const sessions = [];
    for (let i = 0; i < 4; i++) sessions.push(await draft(owner));
    const sid = sessions[0]!.id;
    await db.db.serviceSession.update({
      where: {id: sid},
      data: {lastInputAt: new Date()},
    });
    const query = new URLSearchParams({...wire(owner), limit: '2'});
    const page = (await (
      await fetch(base + '?' + query, {headers})
    ).json()) as {items: {id: string}[]; next_cursor: string};
    expect(page.next_cursor).toBeTruthy();
    expect(page.items[0]!.id).toBe(sid);
    const tail = await service.listSessions(owner, 2, page.next_cursor);
    expect(new Set([...page.items, ...tail.items].map(s => s.id)).size).toBe(4);
    expect(tail.next_cursor).toBeUndefined();
    await expect(
      service.listSessions(identity(), 2, page.next_cursor),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
    for (let i = 1; i <= 3; i++) await seedRun(sid, i);
    const latest = await service.listRuns(owner, sid, 2);
    expect(latest.items.map(x => x.input_excerpt)).toEqual([
      '要求 2',
      '要求 3',
    ]);
    expect(JSON.stringify(latest)).not.toContain('private compiled context');
    expect(latest.next_cursor).toBeTruthy();
    await seedRun(sid, 4);
    const older = await service.listRuns(owner, sid, 2, latest.next_cursor);
    expect(older.items.map(x => x.accepted_revision)).toEqual([1]);
    expect(older.next_cursor).toBeUndefined();
    await expect(
      service.listRuns(owner, sessions[1]!.id, 2, latest.next_cursor),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
  });

  it('loads the latest message window, preserves split messages and freezes the upper bound', async () => {
    const owner = identity();
    const session = await draft(owner);
    const {id: runId} = await seedRun(session.id, 1);
    const messageId = randomUUID();
    await db.db.servicePublicMessage.createMany({
      data: Array.from({length: 52}, (_, i) => ({
        runId,
        seq: BigInt(i < 3 ? 1 : i - 1),
        partIndex: i < 3 ? i : 0,
        messageId: i < 3 ? messageId : randomUUID(),
        kind: 'assistant',
        content: String(i),
      })),
    });
    const page = (await service.getRun(owner, runId)).messages_page;
    expect(page.items.length).toBe(50);
    expect(page.items.at(-1)?.content).toBe('51');
    expect(page.through).toBe('50:0');
    expect(page.next_cursor).toBe('1:2');
    const tail = await service.listMessages(
      owner,
      runId,
      50,
      page.next_cursor,
      page.through,
    );
    expect(tail.items.map(m => m.content)).toEqual(['0', '1']);
    expect(tail.next_cursor).toBeUndefined();
    expect((await service.getMessage(owner, runId, messageId)).content).toBe(
      '012',
    );
    const frozen = await service.listMessages(
      owner,
      runId,
      10,
      undefined,
      '1:1',
    );
    expect(frozen.items.map(m => m.content)).toEqual(['0', '1']);
    await expect(
      service.listMessages(owner, runId, 1, '1:2147483648'),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
  });

  it('serializes owner claims with withdrawal, even for already buffered input on a second worker', async () => {
    const owner = identity();
    const {id: sessionId} = await draft(owner);
    const {id: runId} = await seedRun(sessionId, 1, 'running');
    const scope = {...owner, sessionId, runId};
    const lease = randomUUID();
    const attempt = randomUUID();
    await db.db.serviceSession.update({
      where: {id: sessionId},
      data: {executionRevision: 1n},
    });
    await db.db.serviceRun.update({
      where: {id: runId},
      data: {
        leaseOwner: lease,
        leaseUntil: new Date(Date.now() + 60000),
        events: {
          create: {
            seq: 1n,
            eventType: 'run.input.opened',
            payload: {attempt, can_withdraw: true},
          },
        },
      },
    });
    const inbox = new SessionStore(db.db).inputs;
    const receiver = new SessionStore(db.db).inputs;
    for (let i = 0; i < 8; i++) {
      const target = {attempt, request_id: randomUUID()};
      const seq = (
        await receiver.submit(
          scope,
          {...target, mode: 'follow_up', content: '同一句话'},
          false,
        )
      ).sequence;
      const buffered = await inbox.read(runId, lease, attempt, seq - 1);
      expect(buffered[0]?.requestId).toBe(target.request_id);
      await expect(
        receiver.withdraw({...scope, actorId: randomUUID()}, target, false),
      ).rejects.toMatchObject({code: 'run_not_found'});
      await expect(
        receiver.withdraw(scope, {...target, attempt: randomUUID()}, false),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      await expect(
        receiver.withdraw(scope, target, true),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      await expect(
        inbox.claim(runId, randomUUID(), target),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      const claim = () => inbox.claim(runId, lease, target);
      const remove = () =>
        receiver.withdraw(scope, target, false).catch((error: unknown) => {
          expect(error).toMatchObject({code: 'revision_conflict'});
          return undefined;
        });
      // Exercise each serialized order once before racing both clients.
      let adopted: Awaited<ReturnType<typeof claim>>;
      let withdrawn: Awaited<ReturnType<typeof remove>>;
      if (i === 0) {
        adopted = await claim();
        withdrawn = await remove();
        expect(adopted).toBeTruthy();
      } else if (i === 1) {
        withdrawn = await remove();
        adopted = await claim();
        expect(withdrawn).toBeTruthy();
      } else {
        [adopted, withdrawn] = await Promise.all([claim(), remove()]);
      }
      expect(Boolean(adopted)).toBe(!withdrawn);
      if (withdrawn)
        expect(await receiver.withdraw(scope, target, true)).toEqual({
          sequence: withdrawn.sequence,
        });
      expect(await inbox.claim(runId, lease, target)).toBeUndefined();
      expect(await inbox.read(runId, lease, attempt, seq - 1)).toEqual([]);
    }
    const closed = await inbox.readOrClose(runId, lease, attempt, 0);
    expect(closed.closed?.event).toBe('run.input.closed');
    const outcomes = await db.db.serviceRunEvent.count({
      where: {
        runId,
        eventType: {in: ['run.input.withdrawn', 'run.input.claimed']},
      },
    });
    expect(outcomes).toBe(8);
  });

  it('queues live input once for the run owner without opening a second session partition', async () => {
    const receiver = createService();
    const owner = identity();
    const {id: sessionId} = await draft(owner);
    const {id: runId} = await seedRun(sessionId, 1, 'running');
    const scope = {...owner, sessionId, runId};
    const leaseOwner = randomUUID();
    const attempt = randomUUID();
    await db.db.serviceSession.update({
      where: {id: sessionId},
      data: {executionRevision: 1n},
    });
    await db.db.serviceRun.update({
      where: {id: runId},
      data: {
        leaseOwner,
        leaseUntil: new Date(Date.now() + 60000),
        events: {
          create: {seq: 1n, eventType: 'run.input.opened', payload: {attempt}},
        },
      },
    });
    const pool = new PiHarnessPoolService();
    const partitions: string[] = [];
    pool.configure({
      models: createModels(),
      storageFactory: async key => {
        partitions.push(key);
        throw new Error('The receiver is not the running Pi owner');
      },
    });
    receiver.attachPiHarnessPool(pool);
    const received: number[] = [];
    const unsubscribe = receiver.subscribeRunEvents(runId, event =>
      received.push(event.seq),
    );
    try {
      for (const mode of ['follow_up', 'steer'] as const) {
        const input = {
          attempt,
          request_id: randomUUID(),
          mode,
          content: '保留近景',
        };
        const sequence = await receiver.submitRunInput(scope, input, false);
        expect(await receiver.submitRunInput(scope, input, false)).toBe(
          sequence,
        );
        expect(await receiver.submitRunInput(scope, input, true)).toBe(
          sequence,
        );
      }
      const inbox = new SessionStore(db.db).inputs;
      const pending = await inbox.read(runId, leaseOwner, attempt, 0);
      expect(pending.map(item => item.mode)).toEqual(['follow_up', 'steer']);
      expect(received).toEqual(pending.map(item => item.seq));
      expect(partitions).toEqual([]);
      // A last-second arrival takes precedence over sealing the inbox.
      const after = pending.at(-1)!.seq;
      const late = {
        attempt,
        request_id: randomUUID(),
        mode: 'follow_up' as const,
        content: '压成一句话',
      };
      const seq = await receiver.submitRunInput(scope, late, false);
      const arrived = await inbox.readOrClose(
        runId,
        leaseOwner,
        attempt,
        after,
      );
      expect(arrived.items?.map(item => item.requestId)).toEqual([
        late.request_id,
      ]);
      await expect(
        inbox.readOrClose(runId, randomUUID(), attempt, seq),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      await expect(
        inbox.readOrClose(runId, leaseOwner, randomUUID(), seq),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      const closed = await inbox.readOrClose(runId, leaseOwner, attempt, seq);
      expect(closed.closed?.event).toBe('run.input.closed');
      expect(await receiver.submitRunInput(scope, late, false)).toBe(seq);
      await expect(
        receiver.submitRunInput(
          scope,
          {...late, request_id: randomUUID()},
          false,
        ),
      ).rejects.toMatchObject({code: 'revision_conflict'});
    } finally {
      unsubscribe();
      await pool.onModuleDestroy();
      await receiver.stopRecovery();
    }
  });
});
