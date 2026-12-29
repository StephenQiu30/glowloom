import {fixtureProvider} from '@tests/pi-provider-fixture.js';
import {McpSessionManagerService} from '@/modules/mcp/mcp-session.service.js';
import {ContextAssemblerService} from '@/modules/context/context-assembler.service.js';
import {ReasoningSanitizerService} from '@/modules/reasoning/reasoning-sanitizer.service.js';
import {TokenBudgetService} from '@/modules/context/token-budget.service.js';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '@/config/agent.config.js';
import {createHash, randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createPrismaDatabaseBundle} from '@/infrastructure/prisma/prisma.service.js';
import {createAgentTeam} from '@/modules/pi/pi-team.service.js';
import {PipelineRegistry} from '@/modules/orchestration/pipelines/pipeline-engine.service.js';
import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {InMemoryEventBus} from '@/modules/session/session-event-bus.service.js';
import {SessionService} from '@/modules/session/session.service.js';
import {SessionStore} from '@/modules/session/session.repository.js';
import {
  SkillRegistry,
  skillWorkspace,
} from '@/modules/skill/skill-definition.loader.js';

import {
  jest,
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';

import {retryAssertion} from '@tests/test-mocks.js';

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map(close => close()));
});

(!dsn ? describe.skip : describe)('PostgreSQL canvas workflows', () => {
  let db: ReturnType<typeof createPrismaDatabaseBundle>;
  let store: SessionStore;
  let service: SessionService;
  const contextAssembler = new ContextAssemblerService(
    new TokenBudgetService(),
    new ReasoningSanitizerService(),
  );
  const assemble = jest.spyOn(contextAssembler, 'assemble');
  let replaceSession: (
    manager?: McpSessionManagerService,
    registry?: SkillRegistry,
  ) => SessionService;
  const firstOutput = `已完成审查并读取固定版本的阶段契约。审查编号 ${randomUUID()}`;
  const secondOutput = '复核了上游审查意见。';
  const emptyTask = '空白输出样例';
  const extractionGoal = '提取第二集的章节资产';
  const extractionSkill = 'chapter-asset-extraction';
  const extractionOutput = '道具候选：钥匙，归属变化待确认。';
  const requests: Array<{
    model: string;
    messages: unknown[];
    tools?: Array<{function: {name: string}}>;
  }> = [];

  beforeEach(() => {
    requests.length = 0;
    assemble.mockClear();
  });

  beforeAll(async () => {
    if (!dsn) throw new Error('Missing isolated database');
    const parsed = new URL(dsn);
    if (
      parsed.username !== 'glowloom_agent' ||
      parsed.hostname !== '127.0.0.1' ||
      !parsed.pathname.endsWith('_test')
    ) {
      throw new Error('Expected a restricted, isolated test database');
    }
    db = createPrismaDatabaseBundle(dsn, 5);
    closers.push(() => db.close());
    const mock = createServer(async (request, response) => {
      if (request.url !== '/api/ai/chat/completions') {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(
        Buffer.concat(chunks).toString(),
      ) as (typeof requests)[number];
      requests.push(body);
      const tool = body.tools?.find(
        candidate => candidate.function.name === 'skill_read',
      );
      const text = JSON.stringify(body.messages);
      const hasUpstreamResult = text.includes(firstOutput);
      const extracting = text.includes(extractionGoal);
      const resource = extracting
        ? {skillName: extractionSkill, path: 'references/candidate-review.md'}
        : !hasUpstreamResult && text.includes('审查第一集')
          ? {
              skillName: 'fixture-review',
              path: 'references/check.md',
            }
          : undefined;
      const hasToolOutput = body.messages.some(
        message =>
          typeof message === 'object' &&
          message !== null &&
          'role' in message &&
          message.role === 'tool',
      );
      const invoke = tool && resource && !hasToolOutput;
      const output = extracting
        ? JSON.stringify({reply: extractionOutput, cards: []})
        : hasUpstreamResult
          ? secondOutput
          : firstOutput;
      const message = invoke
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: randomUUID(),
                type: 'function',
                function: {
                  name: tool.function.name,
                  arguments: JSON.stringify(resource),
                },
              },
            ],
          }
        : {
            role: 'assistant',
            content: text.includes(emptyTask) ? '   ' : output,
          };
      response.writeHead(200, {'Content-Type': 'text/event-stream'}).end(
        `data: ${JSON.stringify({
          id: randomUUID(),
          model: body.model,
          choices: [
            {
              index: 0,
              delta: message,
              finish_reason: invoke ? 'tool_calls' : 'stop',
            },
          ],
          usage: {
            prompt_tokens: 30,
            completion_tokens: 20,
            total_tokens: 50,
          },
        })}\n\ndata: [DONE]\n\n`,
      );
    }).listen(0, '127.0.0.1');
    closers.push(async () => {
      await new Promise<void>((resolve, reject) =>
        mock.close(error => (error ? reject(error) : resolve())),
      );
    });
    await once(mock, 'listening');
    const local = mock.address();
    if (!local || typeof local === 'string')
      throw new Error('Missing mock origin');
    const logger = createAgentLogger('error');
    const gateway = {
      businessOrigin: `http://127.0.0.1:${local.port}`,
      businessToken: 'test-token'.repeat(4),
      defaultModel: 'test-model',
    };
    const skills = new SkillRegistry([
      resourceDirectory('tests/fixtures/skills'),
    ]);
    store = new SessionStore(db.db);
    const eventBus = new InMemoryEventBus();
    const pipelines = new PipelineRegistry();
    pipelines.register({
      id: 'requires-quote',
      version: '1.0.0',
      description: 'test only',
      defaultAspectRatio: '9:16',
      stages: [
        {
          id: 'review',
          name: '核对输入',
          role: 'continuity_reviewer',
          skill: 'fixture-review',
          maxReviewRounds: 1,
        },
        {
          id: 'quote',
          name: '确认报价',
          role: 'production',
          skill: 'fixture-review',
          maxReviewRounds: 1,
          approvalGate: {
            required: true,
            stageKey: 'quote',
            quoteTool: 'missing_quote',
          },
        },
      ],
    });
    pipelines.register({
      id: 'pinned-review',
      version: '1.0.0',
      description: 'fixture',
      defaultAspectRatio: '9:16',
      stages: ['核对', '复核'].map((name, index) => ({
        name,
        id: 'check-' + index,
        role: 'continuity_reviewer' as const,
        skill: 'fixture-review',
        maxReviewRounds: 1,
      })),
    });
    const team = createAgentTeam({
      defaultModel: gateway.defaultModel,
      defaultStreamFactory: fixtureProvider(gateway),
      prompts: new PromptRegistry(undefined, logger),
      skills,
      pipelines,
    });
    replaceSession = (mcpSessionManager, registry = skills) =>
      new SessionService({
        ...(mcpSessionManager ? {mcpSessionManager} : {}),
        store,
        eventBus,
        agentTeam: team,
        contextAssembler,
        pipelines,
        mcpConfig: gateway,
        skills: registry,
        logger,
        leaseMs: 30_000,
        recoveryPollMs: 5_000,
      });
    service = replaceSession();
  }, 30000);

  async function createSession() {
    const identity = {actorId: randomUUID(), projectId: randomUUID()};
    const canvasId = randomUUID();
    const session = await service.createSession({
      identity,
      canvasId,
      requestId: randomUUID(),
      title: 'Skill workflow integration',
    });
    return {identity, session};
  }

  it('continues an authorized episode without transferring other selections', async () => {
    const {identity, session} = await createSession();
    const episode = randomUUID();
    const original = await db.db.serviceRun.create({
      data: {
        id: randomUUID(),
        sessionId: session.id,
        requestId: randomUUID(),
        submissionId: randomUUID(),
        contentHash: 'a'.repeat(64),
        goal: '解析本集',
        acceptedRevision: 1n,
        status: 'completed',
        promptRevisions: {},
        manifest: {studio_context: {episode_id: episode}},
      },
    });
    const followup = {
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 1,
      goal: '有哪些人物，关系是什么',
      manifest: {supports_pi_tools: false},
    };
    expect((await store.studioContinuation(followup)).manifest).toEqual({
      supports_pi_tools: false,
      studio_context: {episode_id: episode},
    });
    const foreign = {
      ...followup,
      identity: {...identity, projectId: randomUUID()},
    };
    expect((await store.studioContinuation(foreign)).manifest).toEqual(
      followup.manifest,
    );
    const selected = {
      ...followup,
      manifest: {script_excerpt: {id: randomUUID()}},
    };
    expect(await store.studioContinuation(selected)).toBe(selected);
    const changed = {
      ...followup,
      manifest: {studio_context: {episode_id: randomUUID()}},
    };
    expect(await store.studioContinuation(changed)).toBe(changed);
    const stale = {...followup, expectedExecutionRevision: 0};
    expect((await store.studioContinuation(stale)).manifest).toEqual(
      followup.manifest,
    );
    const failed = await db.db.serviceRun.create({
      data: {
        id: randomUUID(),
        sessionId: session.id,
        requestId: randomUUID(),
        submissionId: randomUUID(),
        contentHash: 'b'.repeat(64),
        goal: followup.goal,
        acceptedRevision: 2n,
        status: 'failed',
        promptRevisions: {},
        manifest: followup.manifest,
      },
    });
    await db.db.serviceRunEvent.create({
      data: {
        runId: failed.id,
        seq: 1n,
        eventType: 'run.accepted',
        payload: {parent_run_id: original.id},
      },
    });
    const retry = {
      ...followup,
      expectedExecutionRevision: 2,
      retryOfRunId: failed.id,
    };
    expect((await store.studioContinuation(retry)).manifest).toEqual({
      ...followup.manifest,
      studio_context: {episode_id: episode},
    });
    const nextEpisode = {...followup, goal: '解析第 61 集'};
    expect(
      (await store.studioContinuation(nextEpisode)).manifest.studio_context,
    ).toEqual({});
  });

  it('omits tool declarations for a text-only model on a conversation follow-up', async () => {
    const {identity, session} = await createSession();
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '有哪些人物，关系是什么',
      manifest: {model_key: 'test-model', supports_pi_tools: false},
    });
    const runId = String(accepted.root_run_id);
    await retryAssertion(
      async () =>
        expect((await service.getRun(identity, runId)).state.status).toBe(
          'completed',
        ),
      {timeout: 6000},
    );
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every(request => !request.tools?.length)).toBe(true);
  });

  it.each([1, 2])(
    'sends the frozen media version and quoted message on the first model request for variant %i',
    async revision => {
      const {identity, session} = await createSession();
      const goal = '让[图片1]动起来，镜头慢慢推近';
      const sourceId = randomUUID();
      const marker = '镜头备注' + randomUUID();
      const accepted = await service.startRun({
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal,
        manifest: {model_key: 'test-model', media_preferences: {}},
        input: {
          plain_text: '让它动起来，镜头慢慢推近',
          media_pins: [
            {sourceId, sourceVersion: String(revision), mediaKind: 'image'},
          ],
          quote: {
            run_id: randomUUID(),
            message_id: 'shot',
            text: marker,
            content_hash: 'a'.repeat(64),
          },
        },
      });
      const id = String(accepted.root_run_id);
      await retryAssertion(
        async () =>
          expect((await service.getRun(identity, id)).state.status).toBe(
            'completed',
          ),
        {timeout: 6000},
      );
      const messages = JSON.stringify(requests[0]?.messages);
      expect(messages).toContain(goal);
      expect(messages).toContain(sourceId);
      expect(messages).toContain(marker);
      expect(messages).toContain('不声称已看过素材');
      expect(messages).not.toContain('data:image/');
    },
    10000,
  );

  it('binds a historical shot by board and row without changing the author text or selecting a live canvas node', async () => {
    const {identity, session} = await createSession();
    const text =
      '| 镜号 | 时长 | 画面 |\n|---|---|---|\n|01|2s|天亮|\n|02|3s|灯塔|';
    const version = createHash('sha256').update(text).digest('hex');
    const goal = '只说明这一镜的光线。';
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal,
      manifest: {model_key: 'test-model', media_preferences: {}},
      input: {
        plain_text: goal,
        quote: {
          run_id: randomUUID(),
          message_id: 'old',
          text,
          content_hash: version,
          shot: {board: 1, position: 2, version},
        },
      },
    });
    const id = String(accepted.root_run_id);
    await retryAssertion(
      async () =>
        expect((await service.getRun(identity, id)).state.status).toBe(
          'completed',
        ),
      {timeout: 6000},
    );
    const messages = JSON.stringify(requests[0]?.messages);
    expect(messages).toContain('第 1 组分镜中的第 2 个镜头');
    expect(messages).toContain('灯塔');
    expect(messages).toContain(goal);
    expect(messages).not.toContain('<storyboard_targets>');
  }, 10000);

  it.each(['matched', 'ambiguous'])(
    'uses only verified ordered output context on a %s follow-up',
    async state => {
      const manager = new McpSessionManagerService();
      const source = randomUUID(),
        media = randomUUID();
      const reference = {
        source_run_id: source,
        position: 2,
        operation_id: randomUUID(),
        output_id: randomUUID(),
        sequence: 1,
        media_asset_id: media,
        revision: 7,
      };
      const request = jest
        .fn<(args: unknown, context?: unknown) => Promise<unknown>>()
        .mockResolvedValue({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                status: 'completed',
                result: state === 'matched' ? {state, reference} : {state},
              }),
            },
          ],
        });
      const open = jest.spyOn(manager, 'openGoSession').mockResolvedValue({
        close: async () => {},
        tools: {
          glowloom_operation_result_reference: {
            inputSchema: {type: 'object', properties: {}},
            mcp: {_meta: {roles: ['producer'], effect: 'read'}},
            execute: request,
          },
        },
      });
      const coordinator = replaceSession(manager);
      try {
        const {identity, session} = await createSession();
        const accepted = await coordinator.startRun({
          identity,
          sessionId: session.id,
          requestId: randomUUID(),
          expectedExecutionRevision: 0,
          goal: '用第二张做五秒视频',
          input: {
            plain_text: '用第二张做五秒视频',
            quote: {
              run_id: source,
              message_id: 'shot',
              text: '换成第一张',
              content_hash: 'a'.repeat(64),
            },
          },
          manifest: {model_key: 'test-model', media_preferences: {}},
        });
        const id = String(accepted.root_run_id);
        await retryAssertion(
          async () => {
            const view = await coordinator.getRun(identity, id);
            expect(view.state.status).toBe('completed');
            if (state === 'ambiguous')
              expect(
                view.messages_page.items.map(item => item.content).join(' '),
              ).toContain('请选择');
          },
          {timeout: 6000},
        );
        expect(request).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledWith(
          {source_run_id: source, position: 2},
          expect.anything(),
        );
        if (state === 'ambiguous') expect(requests).toHaveLength(0);
        else {
          const messages = JSON.stringify(requests[0]?.messages);
          expect(messages).toContain(media);
          expect(messages).toContain('first_frame');
          expect(messages).not.toContain(reference.operation_id);
        }
      } finally {
        await coordinator.stopRecovery();
        open.mockRestore();
      }
    },
    10000,
  );

  it('respects a creator pause before a pinned workflow or model runs', async () => {
    const {identity, session} = await createSession();
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '把素材生成两张图，并按工作流交付',
      input: {plain_text: '先停一下'},
      manifest: {
        model_key: 'test-model',
        workflow: {
          id: randomUUID(),
          nodes: [
            {
              id: randomUUID(),
              skill: 'fixture-review',
              title: '复核',
              task: '检查并交付',
              after: [],
            },
          ],
        },
      },
    });
    const id = String(accepted.root_run_id);
    await retryAssertion(
      async () => {
        const view = await service.getRun(identity, id);
        expect(view.state.status).toBe('completed');
        expect(
          view.messages_page.items.map(item => item.content).join(' '),
        ).toContain('本轮已停止');
        expect(
          view.events.some(
            event => event.event_type === 'workflow.node.completed',
          ),
        ).toBe(false);
      },
      {timeout: 6000},
    );
    expect(requests).toHaveLength(0);
  }, 10000);

  it.each([
    ['视频反解', '请从素材中分析镜头和拍摄角度', 'media_reference_inspect'],
    ['剧本资产一站成片', '根据下面的分镜生成一段五秒视频', 'operation_quote'],
    ['电影广告全能导演', '为这款产品生成一段五秒视频', 'operation_propose'],
    ['角色四视图', '为蓝色吉祥物生成图片', 'catalog_models'],
    ['微表情导演', '把表演节拍以文字卡写入画布', 'canvas_create_scene'],
  ])(
    'loads the published %s skill at the producer boundary without approval rights',
    async (title, goal, required) => {
      const manager = new McpSessionManagerService();
      const execute = jest.fn(async () => ({content: []}));
      const effects = {
        media_reference_inspect: 'read',
        canvas_read_guide: 'read',
        canvas_inspect: 'read',
        canvas_create_scene: 'write',
        catalog_models: 'read',
        operation_quote: 'write',
        operation_propose: 'write',
        operation_confirm: 'write',
        media_submit_image: 'billable',
      };
      const open = jest.spyOn(manager, 'openGoSession').mockResolvedValue({
        close: async () => {},
        tools: Object.fromEntries(
          Object.entries(effects).map(([name, effect]) => [
            name,
            {
              inputSchema: {type: 'object', properties: {}},
              mcp: {_meta: {roles: ['producer'], effect}},
              execute,
            },
          ]),
        ),
      });
      const coordinator = replaceSession(
        manager,
        new SkillRegistry([resourceDirectory(BUILTIN_SKILL_DIRECTORY)]),
      );
      try {
        const {identity, session} = await createSession();
        const selected = (
          await coordinator.listBuiltinSkills(identity.projectId)
        ).find(s => s.title === title)!;
        const {name, digest} = selected;
        const accepted = await coordinator.startRun({
          identity,
          sessionId: session.id,
          requestId: randomUUID(),
          expectedExecutionRevision: 0,
          goal,
          input: {plain_text: goal},
          manifest: {model_key: 'test-model', builtin_skills: [{name, digest}]},
        });
        const id = String(accepted.root_run_id);
        await retryAssertion(
          async () => {
            const view = await coordinator.getRun(identity, id);
            expect(view.state).toMatchObject({status: 'completed'});
          },
          {timeout: 6000},
        );
        const request = requests.find(r =>
          JSON.stringify(r.messages).includes('# ' + title),
        );
        const names = request?.tools?.map(tool =>
          tool.function.name.replace(/^glowloom_/u, ''),
        );
        expect(names).toContain(required);
        expect(names).not.toContain('operation_confirm');
        expect(names).not.toContain('media_submit_image');
        expect(execute).not.toHaveBeenCalled();
        const pinned = await store.runtime.snapshot(id, 'replay');
        expect(pinned.packages).toMatchObject([{name, digest}]);
      } finally {
        await coordinator.stopRecovery();
        open.mockRestore();
      }
    },
    10000,
  );

  it('verifies a reference-only turn and asks for intent without submitting the label to a model', async () => {
    const {identity, session} = await createSession();
    const selection = {
      canvas_id: session.canvas_id,
      revision: '2',
      commit_seq: '1',
      node_ids: [randomUUID()],
    };
    const title = '请制作一段视频并写到画布';
    const read = jest.fn(async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {
              selection,
              nodes: [
                {
                  node_id: selection.node_ids[0],
                  title,
                  kind: 'image',
                  content_version: '1',
                  text: '',
                },
              ],
            },
          }),
        },
      ],
    }));
    const manager = new McpSessionManagerService();
    const open = jest.spyOn(manager, 'openGoSession').mockResolvedValue({
      close: async () => {},
      tools: {
        canvas_selection_read: {
          inputSchema: {type: 'object', properties: {}},
          mcp: {_meta: {roles: ['producer'], effect: 'read'}},
          execute: read,
        },
      },
    });
    const coordinator = replaceSession(manager);
    try {
      const accepted = await coordinator.startRun({
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal: '@' + title,
        input: {plain_text: '@' + title},
        manifest: {
          model_key: 'test-model',
          planning_mode: 'auto',
          canvas_references: selection,
          canvas_reference_only: true,
        },
      });
      await retryAssertion(
        async () => {
          const run = await coordinator.getRun(
            identity,
            String(accepted.root_run_id),
          );
          expect(run.state.status).toBe('completed');
          expect(run.manifest).toMatchObject({
            planning_mode: 'auto',
            model_key: 'test-model',
          });
          expect(
            run.messages_page.items.map(item => item.content).join(' '),
          ).toContain('你希望我怎么使用引用的画布节点');
        },
        {timeout: 5000},
      );
      expect(read).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(0);
    } finally {
      await coordinator.stopRecovery();
      open.mockRestore();
    }
  }, 10000);

  it('closes an acquired MCP session exactly once when Run input assembly fails', async () => {
    const manager = new McpSessionManagerService();
    const close = jest.fn(async () => {});
    const open = jest
      .spyOn(manager, 'openGoSession')
      .mockResolvedValue({tools: {}, close});
    const coordinator = replaceSession(manager);
    try {
      const {identity, session} = await createSession();
      const accepted = await coordinator.startRun({
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal: '检查引用',
        manifest: {model_key: 'test-model', canvas_references: {}},
      });
      await retryAssertion(
        async () => {
          const view = await coordinator.getRun(
            identity,
            String(accepted.root_run_id),
          );
          expect(view.state).toMatchObject({
            status: 'failed',
            error_code: 'domain_dependency_unavailable',
          });
          expect(close).toHaveBeenCalledTimes(1);
        },
        {timeout: 4000},
      );
      expect(open).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(0);
    } finally {
      await coordinator.stopRecovery();
      open.mockRestore();
    }
  });

  it('asks for the missing original once without calling the model when no input or history is present', async () => {
    const {identity, session} = await createSession();
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '帮我改写',
      manifest: {model_key: 'test-model'},
    });
    await retryAssertion(
      async () => {
        const snapshot = await service.getRun(
          identity,
          String(accepted.root_run_id),
        );
        expect(
          snapshot.events.filter(
            event => event.event_type === 'interaction.requested',
          ),
        ).toHaveLength(1);
      },
      {timeout: 6000},
    );
    expect(requests).toHaveLength(0);
  });

  it.each(['帮我改写这段文字：灯塔亮了。', '你好'])(
    'routes %s through Pi without a redundant planning turn',
    async goal => {
      const {identity, session} = await createSession();
      const accepted = await service.startRun({
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal,
        manifest: {model_key: 'test-model'},
      });
      const id = String(accepted.root_run_id);
      await retryAssertion(
        async () =>
          expect((await service.getRun(identity, id)).state.status).toBe(
            'completed',
          ),
        {timeout: 6000},
      );
      expect(requests).toHaveLength(1);
      expect(assemble).toHaveBeenCalledTimes(1);
      const snapshot = await service.getRun(identity, id);
      expect(
        snapshot.events.filter(event =>
          ['plan.created', 'delegation.started'].includes(event.event_type),
        ),
      ).toEqual([]);
    },
    16000,
  );

  it('dispatches a pinned Session plan, persists outputs, and replays public steps', async () => {
    const {identity, session} = await createSession();
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '核对并复核',
      manifest: {model_key: 'test-model', pipeline_id: 'pinned-review'},
    });
    const runId = String(accepted.root_run_id);
    await retryAssertion(
      async () =>
        expect((await service.getRun(identity, runId)).state.status).toBe(
          'completed',
        ),
      {timeout: 15000},
    );
    const rows = await db.db.planStep.findMany({
      where: {runId},
      orderBy: {ordinal: 'asc'},
    });
    expect(rows.map(row => [row.state, row.outputText])).toEqual([
      ['completed', firstOutput],
      ['completed', secondOutput],
    ]);
    const snapshot = await service.getRun(identity, runId);
    expect(
      snapshot.events
        .filter(e => e.event_type === 'plan.step.updated')
        .map(e => e.payload.status),
    ).toEqual(['running', 'completed', 'running', 'completed']);
    expect(requests).toHaveLength(2);
  }, 20000);

  it('resumes a persisted plan on a replacement Session without repeating the first Pi task', async () => {
    const {identity, session} = await createSession();
    const stopped = replaceSession();
    const accepted = await stopped.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '接续核对',
      manifest: {model_key: 'test-model', pipeline_id: 'pinned-review'},
    });
    const runId = String(accepted.root_run_id);
    let shutdown: Promise<void> | undefined;
    const off = stopped.subscribeRunEvents(runId, event => {
      if (
        event.event === 'plan.step.updated' &&
        event.data.status === 'completed' &&
        event.data.step_id === 'S1'
      )
        shutdown = stopped.stopRecovery();
    });
    await retryAssertion(() => expect(shutdown).toBeDefined(), {
      timeout: 10000,
    });
    await shutdown;
    off();
    await db.db.serviceRun.update({
      where: {id: runId},
      // Simulate a prior worker that already reserved requests and tool calls.
      data: {
        leaseUntil: new Date(0),
        maxModelRequests: 7,
        usedModelRequests: 2,
        maxToolSteps: 9,
        usedToolSteps: 3,
      },
    });
    const replacement = replaceSession();
    replacement.startRecovery();
    try {
      await retryAssertion(
        async () =>
          expect((await replacement.getRun(identity, runId)).state.status).toBe(
            'completed',
          ),
        {timeout: 15000},
      );
      const snapshot = await replacement.getRun(identity, runId);
      expect(
        snapshot.events.filter(e => e.event_type === 'plan.created'),
      ).toHaveLength(1);
      expect(
        snapshot.events
          .filter(e => e.event_type === 'plan.step.updated')
          .map(e => [e.payload.step_id, e.payload.status]),
      ).toEqual([
        ['S1', 'running'],
        ['S1', 'completed'],
        ['S2', 'running'],
        ['S2', 'completed'],
      ]);
      expect(requests).toHaveLength(2);
      expect(JSON.stringify(requests[1])).toContain(firstOutput);
      const resumed = snapshot.events.find(
        e =>
          e.event_type === 'delegation.started' && e.payload.step_id === 'S2',
      );
      expect(resumed?.payload).toMatchObject({
        remaining_turns: 5,
        remaining_tool_calls: 6,
      });
    } finally {
      await replacement.stopRecovery();
    }
  }, 30000);

  it('reopens the same reviewed plan at its delivery checkpoint without authorizing a missing quote or repeating the completed step', async () => {
    const {identity, session} = await createSession();
    await db.db.hitlPolicy.create({
      data: {
        id: randomUUID(),
        scopeType: 'session',
        scopeId: session.id,
        mode: 'strict',
        requirePlanReviewMinSteps: 2,
      },
    });
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '核对输入并确认报价',
      manifest: {model_key: 'test-model', pipeline_id: 'requires-quote'},
    });
    const runId = String(accepted.root_run_id);
    const scope = {
      ...identity,
      scopeId: identity.projectId,
      orgId: identity.actorId,
      sessionId: session.id,
      runId,
    };
    for (const kind of ['plan_review', 'checkpoint_handoff']) {
      const coordinator = replaceSession();
      await retryAssertion(
        async () =>
          expect((await coordinator.runInteraction(scope)).kind).toBe(kind),
        {timeout: 4500},
      );
      const waiting = await coordinator.runInteraction(scope);
      expect(waiting.status).toBe('pending');
      expect(waiting.allowed_actions).not.toContain('edit');
      expect(requests).toHaveLength(kind === 'plan_review' ? 0 : 1);
      expect(JSON.stringify(waiting)).not.toContain(firstOutput);
      await coordinator.runInteraction(scope, {
        interactionId: waiting.id,
        decisionId: randomUUID(),
        action: 'approve',
        answer: '',
        omitStepIds: [],
      });
      const restarted = replaceSession();
      restarted.startRecovery();
      try {
        await retryAssertion(
          async () => {
            if (kind === 'plan_review')
              expect((await restarted.runInteraction(scope)).kind).toBe(
                'checkpoint_handoff',
              );
            else
              expect(
                (await restarted.getRun(identity, runId)).state.status,
              ).toBe('failed');
          },
          {timeout: 10000},
        );
      } finally {
        await restarted.stopRecovery();
      }
    }
    const snapshot = await service.getRun(identity, runId);
    expect(snapshot.state.error_code).toBe('plan_incomplete');
    expect(
      snapshot.events.filter(row => row.event_type === 'plan.created'),
    ).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(
      await db.db.serviceControlInbox.count({where: {rootRunId: runId}}),
    ).toBe(0);
  }, 35000);

  it('replays the plan and fails a required approval without an available quote tool', async () => {
    const {identity, session} = await createSession();
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '核对输入并确认报价',
      manifest: {model_key: 'test-model', pipeline_id: 'requires-quote'},
    });
    const runId = String(accepted.root_run_id);
    await retryAssertion(
      async () => {
        const view = await service.getRun(identity, runId);
        expect(view.state.status).toBe('failed');
      },
      {timeout: 6000},
    );
    const snapshot = await service.getRun(identity, runId);
    expect(snapshot.state.error_code).toBe('plan_incomplete');
    for (const event of snapshot.events.filter(e =>
      e.event_type.startsWith('plan.'),
    ))
      expect(event.payload.root_run_id).toBe(runId);
    expect(JSON.stringify(requests[0]?.messages)).toContain('核实原有回执');
    expect(
      snapshot.events
        .filter(e => e.event_type === 'skill.applied')
        .map(e => e.payload.step_id),
    ).toEqual(['S1']);
    expect(snapshot.events.map(e => e.event_type)).toContain('plan.created');
    expect(
      snapshot.events
        .filter(e => e.event_type === 'plan.step.updated')
        .map(e => e.payload.status),
    ).toEqual(['running', 'completed', 'running', 'failed']);
    expect(
      snapshot.events.find(e => e.event_type === 'run.failed')?.payload
        .task_plan,
    ).toMatchObject({steps: [{status: 'completed'}, {status: 'failed'}]});
    expect(snapshot.events.map(e => e.event_type)).not.toContain(
      'run.completed',
    );
  });

  it('pins a selected Glowloom Skill and reads its bundled reference in a conversation', async () => {
    const {identity, session} = await createSession();
    const skill = (
      await new SkillRegistry([
        resourceDirectory('tests/fixtures/skills'),
      ]).discover()
    ).find(({name}) => name === extractionSkill)!;
    await expect(
      service.startRun({
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal: extractionGoal,
        manifest: {
          builtin_skills: [{name: extractionSkill, digest: '0'.repeat(64)}],
        },
      }),
    ).rejects.toMatchObject({code: 'invalid_request'});
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: extractionGoal,
      manifest: {
        model_key: 'test-model',
        builtin_skills: [{name: extractionSkill, digest: skill.digest}],
      },
    });
    const runId = String(accepted.root_run_id);
    await retryAssertion(
      async () => {
        const snapshot = await service.getRun(identity, runId);
        expect(snapshot.state.status).toBe('completed');
        expect(snapshot.messages_page.items).toContainEqual(
          expect.objectContaining({content: extractionOutput}),
        );
      },
      {timeout: 16_000},
    );
    const receipt = (await service.getRun(identity, runId)).events.filter(e =>
      e.event_type.startsWith('skill.'),
    );
    expect(receipt.map(e => e.event_type)).toEqual([
      'skill.applied',
      'skill.reference_read',
    ]);
    expect(receipt[1]?.payload).toMatchObject({
      skill_digest: skill.digest,
      resource_path: 'references/candidate-review.md',
    });
    const {packages: pinned} = await new SessionStore(db.db).runtime.snapshot(
      runId,
      'replay',
    );
    expect(pinned.map(({name}) => name)).toEqual([extractionSkill]);
    expect(pinned[0]?.tree.entries).toHaveProperty([
      'references/candidate-review.md',
    ]);
    expect(pinned[0]?.digest).toBe(skill.digest);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        content: expect.stringContaining('FIXTURE-DRAFT'),
      }),
    );
  });

  it('reuses the same canvas-bound session when the original creation is submitted concurrently', async () => {
    const input = {
      identity: {actorId: randomUUID(), projectId: randomUUID()},
      canvasId: randomUUID(),
      requestId: randomUUID(),
      title: '同一创作请求',
    };
    const sessions = await Promise.all([
      service.createSession(input),
      service.createSession(input),
    ]);
    expect(sessions[0].id).toBe(sessions[1].id);
    expect(sessions[0].canvas_id).toBe(input.canvasId);
    await expect(
      service.createSession({...input, canvasId: randomUUID()}),
    ).rejects.toMatchObject({
      code: 'idempotency_conflict',
    });
  });

  it('persists each pinned canvas step and passes its output to the dependent reviewer', async () => {
    const {identity, session} = await createSession();
    const nodeId = randomUUID();
    const followupNodeId = randomUUID();
    const start = {
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '审查第一集',
      manifest: {
        model_key: 'test-model',
        workflow: {
          id: randomUUID(),
          nodes: [
            {
              id: nodeId,
              skill: 'fixture-review',
              title: '交付审查',
              task: '读取阶段契约，返回审查结果',
              after: [],
            },
            {
              id: followupNodeId,
              skill: 'fixture-review',
              title: '复核意见',
              task: '只读复核上游问题单，保留原稿',
              after: [nodeId],
            },
          ],
        },
      },
    };
    const accepted = await service.startRun(start);
    const runId = String(accepted.root_run_id);
    await retryAssertion(
      async () => {
        const run = await service.getRun(identity, runId);
        expect(run.state.status).toBe('completed');
        const content = run.messages_page.items
          .map(item => item.content)
          .join(' ');
        expect(content).toContain(firstOutput);
        expect(content).toContain(secondOutput);
        const events = await service.listRunEventsAfter(identity, runId);
        expect(
          events.events
            .filter(event => event.event === 'workflow.node.completed')
            .map(event => event.data.node_id),
        ).toEqual([nodeId, followupNodeId]);
      },
      {timeout: 16_000, interval: 100},
    );
    expect(requests).toHaveLength(3);
    expect(requests[1]?.messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        content: expect.stringContaining('FIXTURE-CHECK'),
      }),
    );
    expect(requests[2]?.messages).toContainEqual(
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining(firstOutput),
      }),
    );
    const messages = await service.listMessages(identity, runId);
    expect(messages.items.some(m => m.content.includes(firstOutput))).toBe(
      true,
    );
    expect(messages.items.some(m => m.content.includes(secondOutput))).toBe(
      true,
    );
    const beforeReplay = await service.getRun(identity, runId);
    expect((await service.startRun(start)).root_run_id).toBe(runId);
    const {packages: persisted, prompts} = await new SessionStore(
      db.db,
    ).runtime.snapshot(runId, 'replay');
    expect(prompts.producer.text).toContain('Glowloom');
    expect(prompts.producer.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(persisted.map(skill => skill.name)).toEqual(['fixture-review']);
    const workspace = await skillWorkspace(persisted);
    expect(
      (
        await workspace.skills?.getAsset(
          'fixture-review',
          'references/check.md',
        )
      )?.length,
    ).toBeGreaterThan(0);
    const latest = await service.getRun(identity, runId);
    expect(latest.snapshot_cursor).toBe(beforeReplay.snapshot_cursor);
    expect(requests).toHaveLength(3);
    expect(latest.snapshot_cursor).toMatch(/^\d+:0$/);
    expect(latest.messages_page.items[0]?.sequence).toMatch(/^\d+:0$/);
    const [message] = latest.messages_page.items;
    const history = await service.listMessages(
      identity,
      runId,
      20,
      undefined,
      latest.messages_page.through,
    );
    expect(history.items[0]?.message_id).toBe(message?.message_id);
    expect(
      (
        await service.listRunEventsAfter(
          identity,
          runId,
          latest.snapshot_cursor,
        )
      ).events,
    ).toEqual([]);
  }, 25_000);

  it('identifies the failed canvas node and stops before the dependent node', async () => {
    const {identity, session} = await createSession();
    const draft = randomUUID();
    const review = randomUUID();
    const nextTask = '下游写回步骤';
    const accepted = await service.startRun({
      identity,
      sessionId: session.id,
      requestId: randomUUID(),
      expectedExecutionRevision: 0,
      goal: '检验本次流程的错误反馈',
      manifest: {
        model_key: 'test-model',
        workflow: {
          id: randomUUID(),
          nodes: [
            {
              id: draft,
              skill: 'fixture-review',
              title: '初审',
              task: emptyTask,
              after: [],
            },
            {
              id: review,
              skill: 'fixture-review',
              title: '复核',
              task: nextTask,
              after: [draft],
            },
          ],
        },
      },
    });
    const runId = String(accepted.root_run_id);
    await retryAssertion(
      async () => {
        const run = await service.getRun(identity, runId);
        expect(run.state.status).toBe('failed');
        const {events} = await service.listRunEventsAfter(identity, runId);
        expect(events.find(e => e.event === 'run.failed')?.data).toEqual({
          root_run_id: runId,
          code: 'execution_failed',
          node_id: draft,
        });
        expect(events.some(e => e.event === 'workflow.node.completed')).toBe(
          false,
        );
      },
      {timeout: 16_000, interval: 100},
    );
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0]?.messages)).not.toContain(nextTask);
  }, 25_000);
});
