import {createDelegationRecorder} from '../src/modules/session/delegation-recorder.helper.js';
import type {RunEvent} from '../src/modules/session/session.types.js';
import {describe, expect, it, jest} from '@jest/globals';
import {z} from 'zod';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  type AssistantMessage,
  type JsonObject,
  type Message,
  type ToolCall,
} from '@earendil-works/pi-ai';
import type {StreamFn} from '@earendil-works/pi-agent-core';
import {PromptRegistry} from '../src/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import type {ContextMemoryRepository} from '../src/modules/context/context-memory.repository.js';
import {ContextCompactorService} from '../src/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '../src/modules/context/token-budget.service.js';
import type {GatewayOrchestratorService} from '../src/modules/gateway/gateway-orchestrator.service.js';
import {
  assistantMessage,
  createOrchestratorStreamFn,
  piModelFromKey,
} from '../src/modules/pi/pi-gateway.adapter.js';
import {
  createScopedPiProducer,
  type PiRuntimeEvent,
  type ScopedPiStreamFactoryInput,
} from '../src/modules/pi/pi-producer.service.js';

const prompts = await new PromptRegistry(
  undefined,
  createAgentLogger('error'),
).snapshot();

interface StubTurnResult {
  text?: string;
  thinking?: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    arguments: JsonObject;
  }>;
  stopReason?: 'stop' | 'length' | 'toolUse' | 'error';
  errorMessage?: string;
}

function createStubStreamFactory(
  handler: (
    transcript: Parameters<StreamFn>[1],
    input: ScopedPiStreamFactoryInput,
  ) => Promise<StubTurnResult> | StubTurnResult,
  modelId = 'test-model',
) {
  const descriptor = piModelFromKey(modelId);
  return (input: ScopedPiStreamFactoryInput) => ({
    descriptor,
    streamFn: ((model, transcript) => {
      const eventStream = createAssistantMessageEventStream();
      void (async () => {
        try {
          const turn = await handler(transcript, input);
          const msg: AssistantMessage = assistantMessage(model);
          msg.stopReason =
            turn.stopReason ?? (turn.toolCalls?.length ? 'toolUse' : 'stop');
          eventStream.push({type: 'start', partial: msg});
          if (turn.thinking) {
            const idx = msg.content.length;
            msg.content.push({type: 'thinking', thinking: turn.thinking});
            eventStream.push({
              type: 'thinking_start',
              contentIndex: idx,
              partial: msg,
            });
            eventStream.push({
              type: 'thinking_delta',
              contentIndex: idx,
              delta: turn.thinking,
              partial: msg,
            });
            eventStream.push({
              type: 'thinking_end',
              contentIndex: idx,
              content: turn.thinking,
              partial: msg,
            });
          }
          if (turn.text !== undefined) {
            const idx = msg.content.length;
            msg.content.push({type: 'text', text: turn.text});
            eventStream.push({
              type: 'text_start',
              contentIndex: idx,
              partial: msg,
            });
            eventStream.push({
              type: 'text_delta',
              contentIndex: idx,
              delta: turn.text,
              partial: msg,
            });
            eventStream.push({
              type: 'text_end',
              contentIndex: idx,
              content: turn.text,
              partial: msg,
            });
          }
          for (const tc of turn.toolCalls ?? []) {
            const idx = msg.content.length;
            const call: ToolCall = {
              type: 'toolCall',
              id: tc.id,
              name: tc.name,
              arguments: tc.arguments,
            };
            msg.content.push(call);
            eventStream.push({
              type: 'toolcall_start',
              contentIndex: idx,
              partial: msg,
            });
            eventStream.push({
              type: 'toolcall_end',
              contentIndex: idx,
              toolCall: call,
              partial: msg,
            });
          }
          if (msg.stopReason === 'error') {
            msg.errorMessage = turn.errorMessage ?? 'stub error';
            eventStream.push({type: 'error', reason: 'error', error: msg});
          } else {
            eventStream.push({
              type: 'done',
              reason: msg.stopReason as 'stop' | 'length' | 'toolUse',
              message: msg,
            });
          }
        } catch (err) {
          const msg = assistantMessage(model);
          msg.stopReason = 'error';
          msg.errorMessage = err instanceof Error ? err.message : String(err);
          eventStream.push({type: 'error', reason: 'error', error: msg});
        } finally {
          eventStream.end();
        }
      })();
      return eventStream;
    }) as StreamFn,
  });
}

describe('Pi runtime completeness, gateway adapter, and context compaction', () => {
  it('forwards providerOptions, streams CoT & text deltas via onEvent, and returns collected reasoning', async () => {
    let seenProviderOptions: unknown;
    const descriptor = piModelFromKey('test-model');
    const streamFactory = (input: ScopedPiStreamFactoryInput) => {
      seenProviderOptions = input.providerOptions;
      return {
        descriptor,
        streamFn: (model => {
          const eventStream = createAssistantMessageEventStream();
          void (async () => {
            const msg = assistantMessage(model);
            eventStream.push({type: 'start', partial: msg});
            msg.content.push({
              type: 'thinking',
              thinking: '先核对第4集戒指刻字',
            });
            eventStream.push({
              type: 'thinking_start',
              contentIndex: 0,
              partial: msg,
            });
            eventStream.push({
              type: 'thinking_delta',
              contentIndex: 0,
              delta: '先核对第4集戒指刻字',
              partial: msg,
            });
            eventStream.push({
              type: 'thinking_end',
              contentIndex: 0,
              content: '先核对第4集戒指刻字',
              partial: msg,
            });
            msg.content.push({type: 'text', text: '未提前泄露。'});
            eventStream.push({
              type: 'text_start',
              contentIndex: 1,
              partial: msg,
            });
            eventStream.push({
              type: 'text_delta',
              contentIndex: 1,
              delta: '未提前',
              partial: msg,
            });
            eventStream.push({
              type: 'text_delta',
              contentIndex: 1,
              delta: '泄露。',
              partial: msg,
            });
            eventStream.push({
              type: 'text_end',
              contentIndex: 1,
              content: '未提前泄露。',
              partial: msg,
            });
            eventStream.push({type: 'done', reason: 'stop', message: msg});
            eventStream.end();
          })();
          return eventStream;
        }) as StreamFn,
      };
    };

    const events: PiRuntimeEvent[] = [];
    const producer = createScopedPiProducer({
      streamFactory,
      prompts,
      workspace: undefined,
      stageOnly: false,
      experts: [],
    });

    const result = await producer.generate('核查第4集', {
      maxSteps: 4,
      streaming: true,
      abortSignal: new AbortController().signal,
      modelSettings: {
        timeout: {stepMs: 10_000, chunkMs: 5_000},
        anthropic: {thinking: {type: 'enabled', budgetTokens: 4096}},
      },
      onEvent: event => events.push(event),
    });

    expect(seenProviderOptions).toEqual({
      anthropic: {thinking: {type: 'enabled', budgetTokens: 4096}},
    });
    expect(result.text).toBe('未提前泄露。');
    expect(result.reasoning).toContain('先核对第4集戒指刻字');
    expect(events.map(e => e.type)).toEqual([
      'reasoning.start',
      'reasoning.delta',
      'reasoning.end',
      'text.delta',
      'text.delta',
    ]);
  });

  it('encodes orchestrator generateText failures into StreamFn error events instead of rejecting', async () => {
    const failingOrchestrator = {
      async generateText() {
        throw new Error('upstream gateway 502');
      },
    } as unknown as GatewayOrchestratorService;
    const streamFn = createOrchestratorStreamFn(failingOrchestrator, {
      identity: {
        actorId: 'actor-1',
        orgId: 'org-1',
        scopeId: 'scope-1',
        projectId: 'proj-1',
        runId: 'run-1',
      },
      modelKey: 'test-model',
      runId: 'run-1',
      stepMs: 5_000,
      streaming: false,
    });
    const stream = await streamFn(
      piModelFromKey('test-model'),
      {
        messages: [{role: 'user', content: 'hi', timestamp: 1}],
      } as Parameters<typeof streamFn>[1],
      {},
    );
    const final = await stream.result();
    expect(final.stopReason).toBe('error');
    expect(final.errorMessage).toContain('upstream gateway 502');
  });

  it.each([
    ['read', 2],
    ['write', 1],
  ] as const)(
    'schedules delegated experts by %s capability',
    async (effect, expected) => {
      let calls = 0,
        active = 0,
        peak = 0;
      const streamFactory = createStubStreamFactory(async () => {
        const call = ++calls;
        if (call === 2 || call === 3) {
          active++;
          peak = Math.max(peak, active);
          await new Promise(resolve => setTimeout(resolve, 20));
          active--;
        }
        if (call === 1) {
          return {
            toolCalls: ['writer', 'reviewer'].map(id => ({
              id,
              name: 'delegate_' + id,
              arguments: {task: '复核角色设定'},
            })),
            stopReason: 'toolUse',
          };
        }
        return {text: '完成', stopReason: 'stop'};
      });
      const producer = createScopedPiProducer({
        streamFactory,
        prompts,
        workspace: undefined,
        stageOnly: false,
        experts: [
          {id: 'writer', role: 'scriptwriter', instructions: '核对剧本'},
          {
            id: 'reviewer',
            role: 'continuity_reviewer',
            instructions: '核对角色',
          },
        ],
      });
      const stored: RunEvent[] = [];
      const recordDelegation = createDelegationRecorder(
        'root',
        {
          async appendEvent(runId, event, data) {
            const entry = {
              runId,
              event,
              data,
              id: String(stored.length + 1),
              seq: stored.length + 1,
            };
            stored.push(entry);
            return entry;
          },
        },
        {
          async publish() {
            throw new Error('offline');
          },
        },
        () => false,
      );
      await producer.generate('核查', {
        recordDelegation,
        maxSteps: 6,
        abortSignal: new AbortController().signal,
        toolsets: {
          glowloom: {
            script_tool: {
              mcp: {_meta: {effect, roles: ['scriptwriter']}},
              inputSchema: z.object({}),
              execute: async () => 'ok',
            },
          },
        },
      });
      expect(calls).toBe(4);
      expect(peak).toBe(expected);
      expect(stored).toHaveLength(4);
      for (const id of ['writer', 'reviewer']) {
        const pair = stored.filter(e => e.data.expert_id === id);
        expect(pair.map(e => e.event)).toEqual([
          'delegation.started',
          'delegation.completed',
        ]);
        expect(pair[0]?.data).toMatchObject({
          root_run_id: 'root',
          tool_names: id === 'writer' ? ['script_tool'] : [],
          configuration_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        expect(pair[1]?.data).toMatchObject({
          ...pair[0]!.data,
          status: 'completed',
          is_error: false,
        });
      }
      expect(JSON.stringify(stored)).not.toContain('核对剧本');
    },
  );

  it('does not invoke the expert if recording fails or cancellation arrives during dispatch', async () => {
    const turnFn = jest.fn(async () => ({text: 'never'}));
    const producer = createScopedPiProducer({
      streamFactory: createStubStreamFactory(turnFn),
      prompts,
      workspace: undefined,
      stageOnly: false,
    });
    const controller = new AbortController();
    const opts = {
      maxSteps: 4,
      abortSignal: controller.signal,
      delegation: {
        id: 'review',
        role: 'continuity_reviewer' as const,
        delegationId: 'call',
      },
    };
    await expect(
      producer.generate('复核', {
        ...opts,
        recordDelegation: async () => {
          throw new Error('offline');
        },
      }),
    ).rejects.toThrow('offline');
    const records: PiRuntimeEvent[] = [];
    await expect(
      producer.generate('复核', {
        ...opts,
        recordDelegation: async e => {
          records.push(e);
          controller.abort(new Error('cancelled'));
        },
      }),
    ).rejects.toThrow('cancelled');
    expect(records.at(-1)).toMatchObject({
      type: 'delegation.end',
      status: 'cancelled',
      isError: true,
    });
    expect(turnFn).not.toHaveBeenCalled();
  });

  it('reports truncated expert work and an empty producer continuation as incomplete', async () => {
    let calls = 0;
    const producer = createScopedPiProducer({
      streamFactory: createStubStreamFactory(async () => {
        const empty = ++calls === 3;
        return {
          text: empty ? ' ' : '部分结论',
          stopReason: empty ? 'stop' : 'length',
        };
      }),
      prompts,
      workspace: undefined,
      stageOnly: false,
    });
    const opts = {maxSteps: 4, abortSignal: new AbortController().signal};
    const events: unknown[] = [];
    const expert = await producer.generate('核查', {
      ...opts,
      delegation: {
        id: 'reviewer',
        role: 'continuity_reviewer',
        delegationId: 'review',
      },
      onEvent: e => {
        events.push(e);
      },
    });
    expect(expert.truncated).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({type: 'delegation.end', isError: true}),
    );
    expect((await producer.generate('总结', opts)).truncated).toBe(true);
    expect(calls).toBe(3);
  });

  it('executes read tools in parallel, truncates oversized tool output, isolates producerInstructions from experts, and recovers from length truncation', async () => {
    let callNum = 0;
    const seenSystems: string[] = [];
    const streamFactory = createStubStreamFactory(async transcript => {
      callNum += 1;
      seenSystems.push(getCurrentSystemPrompt(transcript.messages) ?? '');

      // Turn 1: Producer triggers 2 read tools in parallel
      if (callNum === 1) {
        return {
          toolCalls: [
            {id: 'tc-r1', name: 'read_a', arguments: {}},
            {id: 'tc-r2', name: 'read_b', arguments: {}},
          ],
          stopReason: 'toolUse',
        };
      }

      // Turn 2: Producer delegates to continuity_reviewer
      if (callNum === 2) {
        const toolMsgs = transcript.messages.filter(
          m => m.role === 'toolResult',
        );
        const serialized = JSON.stringify(toolMsgs);
        expect(serialized).toContain('已安全截断中间部分');

        return {
          toolCalls: [
            {
              id: 'tc-del',
              name: 'delegate_continuity_reviewer',
              arguments: {task: '复核道具连续性'},
            },
          ],
          stopReason: 'toolUse',
        };
      }

      // Turn 3: Expert responds (must NOT contain producerInstructions)
      if (callNum === 3) {
        return {text: '专家核查：无冲突 [E1]', stopReason: 'stop'};
      }

      // Turn 4: Producer stops with length (triggers automatic continuation)
      if (callNum === 4) {
        return {text: '结论前半段：', stopReason: 'length'};
      }

      // Turn 5: Continuation completes cleanly
      return {text: '无冲突 [E1]。', stopReason: 'stop'};
    });

    let activeReads = 0;
    let peakParallelReads = 0;
    const makeReadTool = (big: boolean) => ({
      mcp: {_meta: {effect: 'read' as const, roles: ['producer']}},
      inputSchema: z.object({}),
      async execute() {
        activeReads += 1;
        peakParallelReads = Math.max(peakParallelReads, activeReads);
        await new Promise(resolve => setTimeout(resolve, 25));
        activeReads -= 1;
        return big ? 'A'.repeat(30_000) : 'short-evidence';
      },
    });

    const producer = createScopedPiProducer({
      streamFactory,
      prompts,
      producerInstructions: 'ONLY_PRODUCER_JSON_CONTRACT',
      sharedInstructions: 'SHARED_EVIDENCE_E1',
      workspace: undefined,
      stageOnly: false,
      experts: [
        {
          id: 'continuity_reviewer',
          role: 'continuity_reviewer',
          instructions: '只读核查',
        },
      ],
    });

    const result = await producer.generate('执行跨集核查', {
      maxSteps: 6,
      maxTotalTurns: 12,
      maxExpertSteps: 4,
      abortSignal: new AbortController().signal,
      toolsets: {
        glowloom: {
          read_a: makeReadTool(true),
          read_b: makeReadTool(false),
        },
      },
    });

    expect(peakParallelReads).toBe(2);
    expect(result.text).toBe('结论前半段：无冲突 [E1]。');
    // Producer system prompt has both producerInstructions & sharedInstructions
    expect(seenSystems[0]).toContain('ONLY_PRODUCER_JSON_CONTRACT');
    expect(seenSystems[0]).toContain('SHARED_EVIDENCE_E1');
    // Expert system prompt (call #3) has sharedInstructions but NOT producerInstructions
    expect(seenSystems[2]).toContain('SHARED_EVIDENCE_E1');
    expect(seenSystems[2]).not.toContain('ONLY_PRODUCER_JSON_CONTRACT');
  });

  it('bridges GatewayOrchestratorService into Pi via PiGatewayAdapter (streaming and buffered)', async () => {
    const orchestrator = {
      async *streamText() {
        yield {
          dispatchId: 'd1',
          attemptId: 'a1',
          frameType: 'reasoning_delta',
          reasoningDelta: '网关思考中',
        };
        yield {
          dispatchId: 'd1',
          attemptId: 'a1',
          frameType: 'text_delta',
          textDelta: '来自独立网关的流式回复',
        };
        yield {
          dispatchId: 'd1',
          attemptId: 'a1',
          frameType: 'finish',
          finishReason: 'stop',
          usage: {
            inputTokens: 12,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 8,
            reasoningTokens: 4,
            totalTokens: 24,
            source: 'provider_usage',
          },
        };
      },
      async generateText() {
        return {
          dispatchId: 'd2',
          attemptId: 'a2',
          text: '来自独立网关的非流式回复',
          reasoning: '非流式思考',
          toolCalls: [],
          finishReason: 'stop',
          usage: {
            inputTokens: 10,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 6,
            reasoningTokens: 3,
            totalTokens: 19,
            source: 'provider_usage' as const,
          },
          rawUsage: {},
          settlementStatus: 'settled' as const,
        };
      },
    } as unknown as GatewayOrchestratorService;

    const producer = createScopedPiProducer({
      prompts,
      workspace: undefined,
      stageOnly: false,
      experts: [],
      streamFactory: ({stepMs, streaming}) => ({
        descriptor: piModelFromKey('claude-sonnet-4'),
        streamFn: createOrchestratorStreamFn(orchestrator, {
          identity: {
            actorId: 'actor-1',
            orgId: 'org-1',
            scopeId: 'scope-1',
            projectId: 'proj-1',
            runId: 'run-1',
          },
          modelKey: 'claude-sonnet-4',
          runId: 'run-1',
          stepMs,
          ...(streaming !== undefined ? {streaming} : {}),
          reasoningEffort: 'medium',
        }),
      }),
    });

    const streamed = await producer.generate('测试流式网关', {
      maxSteps: 3,
      streaming: true,
      abortSignal: new AbortController().signal,
    });
    expect(streamed.text).toBe('来自独立网关的流式回复');
    expect(streamed.reasoning).toBe('网关思考中');

    const buffered = await producer.generate('测试非流式网关', {
      maxSteps: 3,
      streaming: false,
      abortSignal: new AbortController().signal,
    });
    expect(buffered.text).toBe('来自独立网关的非流式回复');
    expect(buffered.reasoning).toBe('非流式思考');
  });

  it('folds oversized historical tool results in-loop and persists idempotent session summaries', async () => {
    const compactor = new ContextCompactorService(new TokenBudgetService());
    const messages: Message[] = [
      {role: 'user', content: '最初目标', timestamp: 1},
      {
        role: 'toolResult',
        toolCallId: 'tc-old',
        toolName: 'read_project_evidence',
        content: [{type: 'text', text: '旧剧本长原文。'.repeat(600)}],
        isError: false,
        timestamp: 2,
      },
      {role: 'user', content: '追问1', timestamp: 3},
      {role: 'user', content: '追问2', timestamp: 4},
      {role: 'user', content: '追问3', timestamp: 5},
      {role: 'user', content: '追问4', timestamp: 6},
      {role: 'user', content: '追问5', timestamp: 7},
      {role: 'user', content: '当前最新问题', timestamp: 8},
    ];

    const compacted = compactor.compactInLoopMessages(messages, 500);
    expect(compacted.foldedToolResults).toBe(1);
    const foldedMsg = compacted.messages[1];
    expect(foldedMsg?.role).toBe('toolResult');
    if (foldedMsg?.role === 'toolResult') {
      const firstPart = foldedMsg.content[0];
      expect(firstPart?.type === 'text' ? firstPart.text : '').toContain(
        '已折叠早期工具结果',
      );
    }

    const saveContextSummary = jest.fn(async () => 'sum-uuid-1');
    const repository = {
      saveContextSummary,
    } as unknown as ContextMemoryRepository;

    const sessionResult = await compactor.compactSessionIfNeeded({
      sessionId: 'sess-1',
      actorId: 'actor-1',
      projectId: 'proj-1',
      modelKey: 'claude-sonnet-4',
      promptDigest: 'a'.repeat(64),
      history: [
        {role: 'user', content: '第1轮需求：确定主角穿黑衣'},
        {role: 'assistant', content: '已确认主角造型为黑衣。'},
        {role: 'user', content: '第2轮需求：场景偏冷色调'},
        {role: 'assistant', content: '已确认冷色调电影感。'},
        {role: 'user', content: '第3轮需求：检查第4集戒指'},
        {role: 'assistant', content: '第4集戒指尚未交出。'},
      ],
      evidenceRefs: ['E1'],
      repository,
    });

    expect(sessionResult).toMatchObject({
      compacted: true,
      summaryId: 'sum-uuid-1',
      invalidatedSummaryIds: [],
    });
    expect(saveContextSummary).toHaveBeenCalledTimes(1);
  });

  it('exposes the stateful Pi Agent via onAgentReady and supports live steer() mid-run', async () => {
    let turns = 0;
    const seenUserTexts: string[] = [];
    let liveAgent: import('@earendil-works/pi-agent-core').Agent | undefined;
    const producer = createScopedPiProducer({
      streamFactory: createStubStreamFactory(async transcript => {
        turns += 1;
        const users = transcript.messages
          .filter(m => m.role === 'user')
          .map(m => (typeof m.content === 'string' ? m.content : ''));
        seenUserTexts.push(users.at(-1) ?? '');
        if (turns === 1) {
          return {
            toolCalls: [{id: 'tc-1', name: 'read_info', arguments: {}}],
            stopReason: 'toolUse',
          };
        }
        return {
          text: `已按纠偏完成：${users.at(-1) ?? ''}`,
          stopReason: 'stop',
        };
      }),
      prompts,
      workspace: undefined,
      stageOnly: false,
      experts: [],
    });

    const result = await producer.generate('初始任务：生成四镜', {
      maxSteps: 4,
      abortSignal: new AbortController().signal,
      onAgentReady: agent => {
        liveAgent = agent;
      },
      toolsets: {
        glowloom: {
          read_info: {
            mcp: {_meta: {effect: 'read', roles: ['producer']}},
            inputSchema: z.object({}),
            async execute() {
              liveAgent?.steer({
                role: 'user',
                content: '改令：改成两镜夜景',
                timestamp: Date.now(),
              });
              return 'read-ok';
            },
          },
        },
      },
    });

    expect(liveAgent).toBeDefined();
    expect(turns).toBe(2);
    expect(seenUserTexts).toEqual(['初始任务：生成四镜', '改令：改成两镜夜景']);
    expect(result.text).toBe('已按纠偏完成：改令：改成两镜夜景');
  });

  it('compacts long histories atomically without splitting assistant(toolCall) and toolResult pairs', () => {
    const compactor = new ContextCompactorService(new TokenBudgetService());
    const descriptor = piModelFromKey('test-model');
    const makeAssistantCall = (id: string): Message => {
      const msg = assistantMessage(descriptor);
      msg.content.push({
        type: 'toolCall',
        id,
        name: 'read_evidence',
        arguments: {q: '长查询内容'.repeat(20)},
      });
      return msg;
    };
    const makeToolResult = (id: string): Message => ({
      role: 'toolResult',
      toolCallId: id,
      toolName: 'read_evidence',
      content: [{type: 'text', text: '证据正文片段。'.repeat(60)}],
      isError: false,
      timestamp: 1,
    });

    const messages: Message[] = [
      {role: 'user', content: '第1轮：核对角色设定。'.repeat(30), timestamp: 1},
      makeAssistantCall('tc-1'),
      makeToolResult('tc-1'),
      {role: 'user', content: '第2轮：核对场景道具。'.repeat(30), timestamp: 2},
      makeAssistantCall('tc-2'),
      makeToolResult('tc-2'),
      {role: 'user', content: '第3轮：核对时间线。'.repeat(30), timestamp: 3},
      makeAssistantCall('tc-3'),
      makeToolResult('tc-3'),
      {role: 'user', content: '最新追问1', timestamp: 4},
      {role: 'user', content: '最新追问2', timestamp: 5},
      {role: 'user', content: '最新追问3', timestamp: 6},
    ];

    const compacted = compactor.compactInLoopMessages(messages, 400);
    expect(compacted.trimmedMessages).toBeGreaterThan(0);

    // Every toolResult in compacted messages MUST have its matching toolCall in an earlier assistant message.
    const seenCalls = new Set<string>();
    for (const msg of compacted.messages) {
      if (msg.role === 'assistant') {
        for (const part of msg.content) {
          if (part.type === 'toolCall') seenCalls.add(part.id);
        }
      } else if (msg.role === 'toolResult') {
        expect(seenCalls.has(msg.toolCallId)).toBe(true);
      }
    }
  });
});
