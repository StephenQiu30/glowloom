import {describe, expect, it} from '@jest/globals';
import {BACKGROUND_CONTEXT} from '@earendil-works/chord/context';
import {MemoryStorage, type Storage} from '@earendil-works/pi-durable';
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import {createModels, type Provider} from '@earendil-works/pi-ai/models';
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import {z} from 'zod';
import type {GatewayOrchestratorService} from '../src/modules/gateway/gateway-orchestrator.service.js';
import {
  createGlowloomModelsProvider,
  GLOWLOOM_PROVIDER_ID,
} from '../src/modules/harness/gateway-models.adapter.js';
import {
  createApprovalGateExtension,
  createGlowloomToolsExtension,
  createSubagentExtension,
  type PendingApprovalNotice,
} from '../src/modules/harness/glowloom-extensions.factory.js';
import {
  PiHarnessEventProjector,
  type HarnessProjectedEvent,
} from '../src/modules/harness/harness-event-projector.helper.js';
import {runPiHarnessTurn} from '../src/modules/harness/pi-harness-turn.adapter.js';
import {PiHarnessService} from '../src/modules/harness/pi-harness.service.js';

/**
 * Deterministic in-realm `pi-ai` provider for Jest (`--experimental-vm-modules`).
 * Avoids `structuredClone` cross-realm prototype mismatches in Jest's VM context
 * while exercising the exact same `Provider<Api>` & `AssistantMessageEventStream`
 * contract as production providers.
 */
function createScriptedModels(
  responses: readonly AssistantMessage[],
  hooks?: {onCall?: (callIndex: number) => Promise<void> | void},
) {
  const queue = responses.map(
    msg => JSON.parse(JSON.stringify(msg)) as AssistantMessage,
  );
  let callIndex = 0;
  const model: Model<Api> = {
    id: 'faux-1',
    name: 'Scripted Test Model',
    api: 'faux',
    provider: 'faux',
    baseUrl: 'http://localhost:0',
    reasoning: false,
    input: ['text'],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 128_000,
    maxTokens: 4096,
  };

  const runStream = () => {
    const out = createAssistantMessageEventStream();
    const idx = callIndex++;
    const next = queue.shift();
    void (async () => {
      try {
        await hooks?.onCall?.(idx);
        if (!next) {
          throw new Error(`No scripted response left at call #${idx}`);
        }
        const message = JSON.parse(JSON.stringify(next)) as AssistantMessage;
        out.push({type: 'start', partial: message});
        const reason =
          message.stopReason === 'toolUse' || message.stopReason === 'length'
            ? message.stopReason
            : 'stop';
        out.push({type: 'done', reason, message});
      } catch (err) {
        const errMsg: AssistantMessage = {
          role: 'assistant',
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [],
          stopReason: 'error',
          errorMessage: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
          },
        };
        out.push({type: 'error', reason: 'error', error: errMsg});
      } finally {
        out.end();
      }
    })();
    return out;
  };

  const provider: Provider<Api> = {
    id: 'faux',
    name: 'Scripted Faux Provider',
    auth: {
      apiKey: {
        name: 'Scripted',
        resolve: async () => ({auth: {apiKey: 'test-key'}, source: 'env'}),
      },
    },
    getModels: () => [model],
    stream: () => runStream(),
    streamSimple: () => runStream(),
  };

  const models = createModels();
  models.setProvider(provider);
  return models;
}

describe('Official Pi Durable Harness (@earendil-works/pi-durable)', () => {
  it('bridges GatewayOrchestratorService into Pi Models and streams through Conversation.watch()', async () => {
    const orchestrator = {
      async *streamText(input: {onAssistantMessage?: (msg: unknown) => void}) {
        input.onAssistantMessage?.({
          role: 'assistant',
          api: 'glowloom-gateway',
          provider: GLOWLOOM_PROVIDER_ID,
          model: 'claude-sonnet-4',
          content: [{type: 'text', text: '来自官方 Pi Harness 的流式答复'}],
          stopReason: 'stop',
          timestamp: Date.now(),
          usage: {
            input: 15,
            output: 9,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 24,
            cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
          },
        });
        yield {
          dispatchId: 'd1',
          attemptId: 'a1',
          frameType: 'text_delta',
          textDelta: '来自官方 Pi Harness 的流式答复',
        };
        yield {
          dispatchId: 'd1',
          attemptId: 'a1',
          frameType: 'finish',
          finishReason: 'stop',
          usage: {
            inputTokens: 15,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 9,
            reasoningTokens: 0,
            totalTokens: 24,
            source: 'provider_usage',
          },
        };
      },
    } as unknown as GatewayOrchestratorService;

    const provider = createGlowloomModelsProvider(
      orchestrator,
      () => ({
        identity: {
          actorId: 'actor-1',
          orgId: 'org-1',
          scopeId: 'scope-1',
          projectId: 'proj-1',
          runId: 'run-1',
        },
        runId: 'run-1',
      }),
      ['claude-sonnet-4'],
    );
    const models = createModels();
    models.setProvider(provider);

    const service = new PiHarnessService();
    await service.open({models});
    try {
      const seenUpdates: number[] = [];
      const watch = await service.watchConversation('sess-gateway', call => {
        if (call.kind === 'value') {
          seenUpdates.push(call.value.entries.length);
        }
      });

      const sub = await service.submitInput(
        'sess-gateway',
        {content: '测试网关桥接', requestId: 'req-gw-1'},
        {model: {provider: GLOWLOOM_PROVIDER_ID, modelId: 'claude-sonnet-4'}},
      );
      const settled = await sub.wait(BACKGROUND_CONTEXT);
      expect(settled.status).toBe('done');
      if (settled.status === 'done' && settled.type === 'input') {
        const answer = await service.readAssistantText(
          'sess-gateway',
          settled.answer,
        );
        expect(answer).toBe('来自官方 Pi Harness 的流式答复');
      }
      await watch.stop();
      expect(seenUpdates.length).toBeGreaterThan(0);

      // Idempotent retry with same requestId returns the exact same submission.
      const dup = await service.submitInput('sess-gateway', {
        content: '测试网关桥接',
        requestId: 'req-gw-1',
      });
      expect(dup.id).toBe(sub.id);
    } finally {
      await service.close();
    }
  });

  it('parks a billable tool on ApprovalDecisionSignal, survives storage close & reopen, and resumes on signal', async () => {
    const backing = new MemoryStorage();
    const openReopenableStorage = (): Storage => {
      let closed = false;
      const guard = () => {
        if (closed) throw new Error('Storage is closed');
      };
      return {
        commit: (batches, receive, ctx) => {
          guard();
          return backing.commit(batches, receive, ctx);
        },
        mintId: () => {
          guard();
          return backing.mintId();
        },
        conversation: (id, ctx) => {
          guard();
          return backing.conversation(id, ctx);
        },
        scanConversations: (q, l, c, ctx) => {
          guard();
          return backing.scanConversations(q, l, c, ctx);
        },
        entry: ((a: never, b: never, c?: never) => {
          guard();
          return c === undefined ? backing.entry(a, b) : backing.entry(a, b, c);
        }) as Storage['entry'],
        findLatestHeadMarker: (cid, at, ctx) => {
          guard();
          return backing.findLatestHeadMarker(cid, at, ctx);
        },
        scanEntries: (q, l, c, ctx) => {
          guard();
          return backing.scanEntries(q, l, c, ctx);
        },
        task: (id, ctx) => {
          guard();
          return backing.task(id, ctx);
        },
        scanTasks: (q, l, c, ctx) => {
          guard();
          return backing.scanTasks(q, l, c, ctx);
        },
        submission: (id, ctx) => {
          guard();
          return backing.submission(id, ctx);
        },
        scanSubmissions: (q, l, c, ctx) => {
          guard();
          return backing.scanSubmissions(q, l, c, ctx);
        },
        submissionByRequest: (cid, req, ctx) => {
          guard();
          return backing.submissionByRequest(cid, req, ctx);
        },
        findDocument: (addr, at, ctx) => {
          guard();
          return backing.findDocument(addr, at, ctx);
        },
        document: (id, at, ctx) => {
          guard();
          return backing.document(id, at, ctx);
        },
        scanDocuments: (q, l, c, ctx) => {
          guard();
          return backing.scanDocuments(q, l, c, ctx);
        },
        close: async () => {
          closed = true;
        },
      };
    };
    let executedCount = 0;

    const makeRuntime = (
      responses: AssistantMessage[],
      pending: PendingApprovalNotice[],
    ) => {
      const models = createScriptedModels(responses);

      const toolsExt = createGlowloomToolsExtension({
        name: 'glowloom-media',
        toolset: {
          generate_video: {
            description: '生成付费视频',
            inputSchema: z.object({prompt: z.string()}),
            mcp: {_meta: {effect: 'billable', roles: ['producer']}},
            execute: async (args: {prompt: string}) => {
              executedCount += 1;
              return `video_job_ok:${args.prompt}`;
            },
          },
        },
      });

      const approvalExt = createApprovalGateExtension({
        requiresApproval: toolName => toolName === 'generate_video',
        onApprovalRequested: notice => pending.push(notice),
      });

      return {models, extensions: [toolsExt, approvalExt]};
    };

    try {
      // Phase 1: Start Harness #1, trigger billable tool, wait until parked on ApprovalDecisionSignal.
      const pending1: PendingApprovalNotice[] = [];
      const rt1 = makeRuntime(
        [
          fauxAssistantMessage(
            fauxToolCall('generate_video', {prompt: '雨夜站台告别'}),
            {stopReason: 'toolUse'},
          ),
        ],
        pending1,
      );
      const harness1 = new PiHarnessService();
      await harness1.open({
        models: rt1.models,
        storage: openReopenableStorage(),
        extensions: rt1.extensions,
      });

      const sub1 = await harness1.submitInput(
        'sess-approval',
        {content: '帮我生成雨夜站台告别视频', requestId: 'req-video-1'},
        {model: {provider: 'faux', modelId: 'faux-1'}},
      );

      // Wait for the approval gate to park the ToolTask.
      const deadline = Date.now() + 5_000;
      while (pending1.length === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(pending1).toHaveLength(1);
      expect(executedCount).toBe(0);
      const parked = pending1[0]!;

      // Completely shut down Harness #1 (simulating process restart while waiting for creator approval).
      await harness1.close();

      // Phase 2: Reopen Harness #2 from the same SQLite file and deliver Go's approval signal.
      const pending2: PendingApprovalNotice[] = [];
      const rt2 = makeRuntime(
        [fauxAssistantMessage('视频已按批准的报价提交完成。')],
        pending2,
      );
      const harness2 = new PiHarnessService();
      await harness2.open({
        models: rt2.models,
        storage: openReopenableStorage(),
        extensions: rt2.extensions,
      });

      try {
        const sigResult = await harness2.deliverApprovalSignal(
          parked.taskId,
          parked.key,
          {approved: true, decisionId: 'dec-approve-1'},
        );
        expect(sigResult).toBe('delivered');

        // Reacquire the original submission by requestId and wait for completion.
        const resumedSub = await harness2.submitInput('sess-approval', {
          content: '帮我生成雨夜站台告别视频',
          requestId: 'req-video-1',
        });
        expect(resumedSub.id).toBe(sub1.id);

        const settled = await resumedSub.wait(BACKGROUND_CONTEXT);
        expect(settled.status).toBe('done');
        expect(executedCount).toBe(1);
        if (settled.status === 'done' && settled.type === 'input') {
          const text = await harness2.readAssistantText(
            'sess-approval',
            settled.answer,
          );
          expect(text).toBe('视频已按批准的报价提交完成。');
        }
      } finally {
        await harness2.close();
      }
    } finally {
      await backing.close(BACKGROUND_CONTEXT);
    }
  });

  it('runs a foreground task-owned Subagent conversation and returns its answer to the parent', async () => {
    const models = createScriptedModels([
      fauxAssistantMessage(
        fauxToolCall('delegate_subagent', {task: '核对第4集戒指是否提前出现'}),
        {stopReason: 'toolUse'},
      ),
      fauxAssistantMessage('子代理核对完成：第4集戒指未提前泄露。'),
      fauxAssistantMessage('主代理汇总：核查通过，第4集无穿帮。'),
    ]);

    const service = new PiHarnessService();
    await service.open({
      models,
      extensions: [createSubagentExtension()],
    });
    try {
      const sub = await service.submitInput(
        'sess-subagent',
        {content: '请委派专家核对第4集', requestId: 'req-sub-1'},
        {model: {provider: 'faux', modelId: 'faux-1'}},
      );
      const settled = await sub.wait(BACKGROUND_CONTEXT);
      expect(settled.status).toBe('done');
      if (settled.status === 'done' && settled.type === 'input') {
        const text = await service.readAssistantText(
          'sess-subagent',
          settled.answer,
        );
        expect(text).toBe('主代理汇总：核查通过，第4集无穿帮。');
      }
    } finally {
      await service.close();
    }
  });

  it('supports live steer(), followUp(), and conversation fork() on the official Harness', async () => {
    let releaseFirstCall!: () => void;
    const firstCallGate = new Promise<void>(resolve => {
      releaseFirstCall = resolve;
    });
    let firstCallEntered!: () => void;
    const enteredPromise = new Promise<void>(resolve => {
      firstCallEntered = resolve;
    });

    const models = createScriptedModels(
      [
        fauxAssistantMessage('第一轮回复'),
        fauxAssistantMessage('收到追问后的第二轮回复'),
        fauxAssistantMessage('分支会话的独立回复'),
      ],
      {
        onCall: async idx => {
          if (idx === 0) {
            firstCallEntered();
            await firstCallGate;
          }
        },
      },
    );

    const service = new PiHarnessService();
    await service.open({models});
    try {
      const sub1 = await service.submitInput(
        'sess-live',
        {content: '开始分析第一幕', requestId: 'req-live-1'},
        {model: {provider: 'faux', modelId: 'faux-1'}},
      );
      await enteredPromise;

      // Enqueue a follow-up while the first run is actively streaming.
      const subFollowUp = await service.followUp(
        'sess-live',
        '顺便把第二幕节奏也检查一下',
        'req-live-2',
      );
      releaseFirstCall();

      const settled1 = await sub1.wait(BACKGROUND_CONTEXT);
      const settled2 = await subFollowUp.wait(BACKGROUND_CONTEXT);
      expect(settled1.status).toBe('done');
      expect(settled2.status).toBe('done');

      if (settled1.status === 'done' && settled1.type === 'input') {
        expect(
          await service.readAssistantText('sess-live', settled1.answer),
        ).toBe('第一轮回复');

        // Fork the conversation from the first answer into a parallel branch session.
        await service.fork('sess-live', 'sess-forked', settled1.answer);
        const forkedSub = await service.submitInput('sess-forked', {
          content: '走另一条剧情分支',
          requestId: 'req-fork-1',
        });
        const forkedSettled = await forkedSub.wait(BACKGROUND_CONTEXT);
        expect(forkedSettled.status).toBe('done');
        if (forkedSettled.status === 'done' && forkedSettled.type === 'input') {
          expect(
            await service.readAssistantText(
              'sess-forked',
              forkedSettled.answer,
            ),
          ).toBe('分支会话的独立回复');
        }
      }

      if (settled2.status === 'done' && settled2.type === 'input') {
        expect(
          await service.readAssistantText('sess-live', settled2.answer),
        ).toBe('收到追问后的第二轮回复');
      }
    } finally {
      await service.close();
    }
  });

  it('projects Conversation.watch() live snapshots into incremental Glowloom SSE events', async () => {
    const models = createScriptedModels([
      fauxAssistantMessage(
        fauxToolCall('generate_video', {prompt: '夕阳海边镜头'}),
        {stopReason: 'toolUse'},
      ),
      fauxAssistantMessage('视频生成任务已入队。'),
    ]);

    const pending: PendingApprovalNotice[] = [];
    const toolsExt = createGlowloomToolsExtension({
      name: 'glowloom-media-proj',
      toolset: {
        generate_video: {
          description: '生成视频',
          inputSchema: z.object({prompt: z.string()}),
          execute: async () => 'ok',
        },
      },
    });
    const approvalExt = createApprovalGateExtension({
      name: 'glowloom-approval-proj',
      requiresApproval: name => name === 'generate_video',
      onApprovalRequested: notice => pending.push(notice),
    });

    const service = new PiHarnessService();
    await service.open({models, extensions: [toolsExt, approvalExt]});
    try {
      const projector = new PiHarnessEventProjector();
      const projected: HarnessProjectedEvent[] = [];
      const watch = await service.watchConversation('sess-proj', call => {
        if (call.kind === 'value') {
          projected.push(...projector.project(call.value));
        }
      });

      const sub = await service.submitInput(
        'sess-proj',
        {content: '生成一段夕阳海边镜头', requestId: 'req-proj-1'},
        {model: {provider: 'faux', modelId: 'faux-1'}},
      );

      const deadline = Date.now() + 5_000;
      while (pending.length === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(pending).toHaveLength(1);
      await service.deliverApprovalSignal(pending[0]!.taskId, pending[0]!.key, {
        approved: true,
        decisionId: 'dec-proj-1',
      });

      const settled = await sub.wait(BACKGROUND_CONTEXT);
      expect(settled.status).toBe('done');
      await watch.stop();

      expect(projected.some(e => e.type === 'entry.committed')).toBe(true);
      expect(
        projected.some(
          e => e.type === 'tool.status' && e.toolName === 'generate_video',
        ),
      ).toBe(true);
    } finally {
      await service.close();
    }
  });

  it('executes a scoped per-run turn via runPiHarnessTurn with MCP tools, approval park/resume, and cleanup', async () => {
    const models = createScriptedModels([
      fauxAssistantMessage(fauxToolCall('render_shot', {shotId: 'shot-04'}), {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('镜头 shot-04 渲染完成。'),
    ]);

    let renderedShot = '';
    const service = new PiHarnessService();
    await service.open({models});
    try {
      const seenEvents: HarnessProjectedEvent[] = [];
      const turnPromise = runPiHarnessTurn(service, {
        sessionKey: 'sess-turn-adapter',
        runId: 'run-turn-1',
        goal: '渲染镜头 shot-04',
        modelKey: 'faux-1',
        providerId: 'faux',
        instructions: '严格按镜头编号执行渲染。',
        toolset: {
          render_shot: {
            description: '渲染单个分镜镜头',
            inputSchema: z.object({shotId: z.string()}),
            execute: async (args: {shotId: string}) => {
              renderedShot = args.shotId;
              return `rendered:${args.shotId}`;
            },
          },
        },
        requiresApproval: name => name === 'render_shot',
        onApprovalRequested: notice => {
          void service.deliverApprovalSignal(notice.taskId, notice.key, {
            approved: true,
            decisionId: 'dec-turn-1',
          });
        },
        onProjectedEvent: event => {
          seenEvents.push(event);
        },
      });

      const result = await turnPromise;
      expect(result.status).toBe('done');
      expect(result.text).toBe('镜头 shot-04 渲染完成。');
      expect(renderedShot).toBe('shot-04');
      expect(result.parkedApprovals).toHaveLength(1);
      expect(seenEvents.some(e => e.type === 'tool.status')).toBe(true);
    } finally {
      await service.close();
    }
  });

  it('isolates concurrent multi-session tool extensions via storage factory', async () => {
    const models = createScriptedModels([
      fauxAssistantMessage(fauxToolCall('tool_a', {}), {stopReason: 'toolUse'}),
      fauxAssistantMessage(fauxToolCall('tool_b', {}), {stopReason: 'toolUse'}),
      fauxAssistantMessage('A done'),
      fauxAssistantMessage('B done'),
    ]);

    const service = new PiHarnessService();
    await service.open({
      models,
      storageConfig: {kind: 'factory', open: async () => new MemoryStorage()},
    });
    try {
      let aCalls = 0;
      let bCalls = 0;
      const [resA, resB] = await Promise.all([
        runPiHarnessTurn(service, {
          sessionKey: 'sess-iso-a',
          runId: 'run-iso-a',
          goal: 'Run A',
          modelKey: 'faux-1',
          providerId: 'faux',
          toolset: {
            tool_a: {
              description: 'Only for session A',
              inputSchema: z.object({}),
              execute: async () => {
                aCalls += 1;
                return 'ok-a';
              },
            },
          },
        }),
        runPiHarnessTurn(service, {
          sessionKey: 'sess-iso-b',
          runId: 'run-iso-b',
          goal: 'Run B',
          modelKey: 'faux-1',
          providerId: 'faux',
          toolset: {
            tool_b: {
              description: 'Only for session B',
              inputSchema: z.object({}),
              execute: async () => {
                bCalls += 1;
                return 'ok-b';
              },
            },
          },
        }),
      ]);

      expect(resA.status).toBe('done');
      expect(resB.status).toBe('done');
      expect(aCalls).toBe(1);
      expect(bCalls).toBe(1);
    } finally {
      await service.close();
    }
  });

  it('registers arbitrary models dynamically and forwards bound tenant identity without hardcoded defaults', async () => {
    const observedIdentities: unknown[] = [];
    const orchestrator = {
      async *streamText(input: {
        identity: unknown;
        modelKey: string;
        onAssistantMessage?: (msg: unknown) => void;
      }) {
        observedIdentities.push({
          identity: input.identity,
          modelKey: input.modelKey,
        });
        input.onAssistantMessage?.({
          role: 'assistant',
          api: 'glowloom-gateway',
          provider: GLOWLOOM_PROVIDER_ID,
          model: input.modelKey,
          content: [{type: 'text', text: `dynamic:${input.modelKey}`}],
          stopReason: 'stop',
          timestamp: Date.now(),
          usage: {
            input: 5,
            output: 3,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 8,
            cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
          },
        });
        yield {
          dispatchId: 'd-dyn',
          attemptId: 'a-dyn',
          frameType: 'finish',
          finishReason: 'stop',
        };
      },
    } as unknown as GatewayOrchestratorService;

    const service = new PiHarnessService();
    const provider = createGlowloomModelsProvider(
      orchestrator,
      (_modelId, sessionId) => {
        const ctx = service.resolveSessionContext(sessionId);
        if (!ctx) throw new Error('missing_bound_identity');
        return ctx;
      },
      {initialModelKeys: []},
    );
    const models = createModels();
    models.setProvider(provider);

    await service.open({
      models,
      registerModel: key => {
        provider.registerModel(key);
      },
    });
    try {
      const result = await runPiHarnessTurn(service, {
        sessionKey: 'sess-tenant-42',
        runId: 'run-tenant-42',
        goal: '动态模型测试',
        modelKey: 'gemini-2.5-pro',
        dispatchContext: {
          identity: {
            actorId: 'user-42',
            orgId: 'org-acme',
            scopeId: 'scope-9',
            projectId: 'proj-9',
            runId: 'run-tenant-42',
          },
          runId: 'run-tenant-42',
        },
      });

      expect(result.status).toBe('done');
      expect(result.text).toBe('dynamic:gemini-2.5-pro');
      expect(observedIdentities).toEqual([
        {
          modelKey: 'gemini-2.5-pro',
          identity: {
            actorId: 'user-42',
            orgId: 'org-acme',
            scopeId: 'scope-9',
            projectId: 'proj-9',
            runId: 'run-tenant-42',
          },
        },
      ]);
    } finally {
      await service.close();
    }
  });
});
