import {createRunProgress} from '@/modules/session/run-progress.helper.js';
import type {GatewayTextInput} from '@/modules/gateway/gateway.types.js';
import {createDelegationRecorder} from '@/modules/session/delegation-recorder.helper.js';
import type {RunEvent} from '@/modules/session/session.types.js';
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
import type {StreamFn} from '@/modules/pi/pi-runtime.types.js';
import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import type {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {ContextCompactorService} from '@/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '@/modules/context/token-budget.service.js';
import type {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {
  isInsufficientFunds,
  isModelPreSendFailure,
} from '@/modules/gateway/gateway-failure.helper.js';
import {
  assistantMessage,
  createOrchestratorStreamFn,
  piModelFromKey,
} from '@/modules/pi/pi-gateway.adapter.js';
import {
  createScopedPiProducer,
  type PiDelegationEvent,
  type ScopedPiStreamFactoryInput,
} from '@/modules/pi/pi-producer.service.js';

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

function publicEvents() {
  const frames: Array<{event: string; data: Record<string, unknown>}> = [];
  const progress = createRunProgress('run', {
    publish: async frame => {
      frames.push(frame);
    },
  });
  return {frames, ...progress};
}

describe('Pi runtime completeness, gateway adapter, and context compaction', () => {
  it('replays an ongoing source check without arguments and stops replaying it after completion', () => {
    const {publish, replay, frames} = publicEvents();
    const tool = {tool_name: 'studio_status', tool_call_id: 'lookup'};
    publish('tool.started', {...tool, args: 'never replay'});
    frames.length = 0;
    replay();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      event: 'tool.started',
      data: {...tool, replay: true},
    });
    expect(JSON.stringify(frames)).not.toContain('never replay');
    publish('tool.completed', {...tool, is_error: false});
    frames.length = 0;
    replay();
    expect(frames).toEqual([]);
  });

  it('streams only the public reply for a storyboard, including a split preface and escaped text', () => {
    const {onStoryboardEvent, frames} = publicEvents();
    const message = assistantMessage(piModelFromKey('test-model'));
    const emit = (delta: string, messageId = 's', visible = true) =>
      onStoryboardEvent(
        {
          type: 'message_update',
          message,
          assistantMessageEvent: {
            type: 'text_delta',
            contentIndex: 0,
            delta,
            partial: message,
          },
        },
        {role: 'producer', attempt: 'draft', messageId, visible},
      );
    emit('{"reply":"private"}', 'hidden', false);
    const raw =
      '额外前言。\n\n' +
      JSON.stringify({
        reply: '先看见 "0713"，再接听。',
        cards: [{description: '草稿内容'}],
      });
    for (const char of raw.slice(0, raw.indexOf('cards'))) emit(char);
    expect(frames.map(f => f.data.delta).join('')).toBe(
      '先看见 "0713"，再接听。',
    );
    emit(raw.slice(raw.indexOf('cards')));
    emit('{"cards":[{"reply":"nested"}]}', 'other');
    emit('{"reply":"不完整', 'truncated');
    emit('```json\n{"reply":"另一镜。","cards":[]}\n```', 'new');
    expect(frames.map(f => f.data.delta).join('')).toBe(
      '先看见 "0713"，再接听。另一镜。',
    );
    expect(JSON.stringify(frames)).not.toMatch(
      /private|草稿内容|额外前言|nested|cards|不完整/u,
    );
  });

  it('repairs delayed subscriptions with bounded, filtered prefixes scoped to a single public message block', () => {
    const {onEvent, frames, replay} = publicEvents();
    const message = assistantMessage(piModelFromKey('test-model'));
    const push = (
      delta: string,
      contentIndex = 0,
      messageId = 'a',
      visible = true,
    ) =>
      onEvent(
        {
          type: 'message_update',
          message,
          assistantMessageEvent: {
            type: 'text_delta',
            contentIndex,
            delta,
            partial: message,
          },
        },
        {role: 'producer', attempt: 'same', messageId, visible},
      );
    push('private draft', 0, 'private', false);
    push('🌫️<think>do not');
    push(' show</think>雾');
    for (let i = 0; i < 2200; i++) push('海');
    expect(JSON.stringify(frames)).not.toMatch(
      /private draft|do not|show|think>/u,
    );
    const copy = frames.filter(frame => typeof frame.data.prefix === 'string');
    expect(copy.length).toBeGreaterThan(2);
    let size = 0;
    for (const {data} of copy) {
      const prefix = String(data.prefix);
      expect(prefix.length).toBe(data.offset);
      expect(prefix.length).toBeLessThanOrEqual(1024);
      expect(('🌫️雾' + '海'.repeat(2200)).startsWith(prefix)).toBe(true);
      size += prefix.length;
    }
    expect(size).toBeLessThan(6500);
    push('新块', 1);
    expect(frames.at(-1)?.data).toMatchObject({
      content_index: 1,
      offset: 0,
      delta: '新块',
    });
    expect(frames.at(-1)?.data).not.toHaveProperty('prefix');
    push('新消息', 0, 'b');
    expect(frames.at(-1)?.data).toMatchObject({
      message_id: 'b',
      message_order: 1,
      content_index: 0,
      offset: 0,
      delta: '新消息',
    });
    frames.length = 0;
    replay();
    expect(
      frames.map(({data}) => [data.message_id, data.message_order]),
    ).toEqual([
      ['a', 0],
      ['a', 0],
      ['b', 1],
    ]);
    expect(JSON.stringify(frames)).not.toMatch(
      /private draft|do not|show|think>/u,
    );
  });
  it('keeps the public thinking interval open until the next real boundary and isolates parallel attempts', () => {
    const {onEvent, frames} = publicEvents();
    const message = assistantMessage(piModelFromKey('test-model'));
    const root = {
      role: 'producer',
      attempt: 'a',
      messageId: 'm',
      visible: true,
    } as const;
    const peer = {
      ...root,
      attempt: 'b',
      delegationId: 'worker',
      visible: false,
    };
    const think = {
      type: 'message_update',
      message,
      assistantMessageEvent: {
        type: 'thinking_delta',
        contentIndex: 0,
        delta: 'private reasoning',
        partial: message,
      },
    } as const;
    onEvent(think, root);
    onEvent(think, root);
    expect(frames.map(frame => frame.event)).toEqual([
      'assistant.reasoning.start',
      'assistant.reasoning.delta',
    ]);
    onEvent(think, peer);
    onEvent({type: 'message_end', message}, peer);
    expect(frames.at(-1)?.data.attempt).toBe('b');
    const end = {
      type: 'message_update',
      message,
      assistantMessageEvent: {
        type: 'thinking_end',
        contentIndex: 0,
        content: 'private reasoning',
        partial: message,
      },
    } as const;
    onEvent(end, root);
    onEvent({type: 'message_end', message}, root);
    const again = {...root, messageId: 'm2'};
    onEvent(think, again);
    onEvent(
      {
        ...think,
        assistantMessageEvent: {
          ...think.assistantMessageEvent,
          type: 'text_delta',
          delta: 'public',
        },
      },
      again,
    );
    expect(
      frames
        .filter(frame => frame.data.attempt === 'a')
        .map(frame => frame.event),
    ).toEqual([
      'assistant.reasoning.start',
      'assistant.reasoning.delta',
      'assistant.reasoning.end',
      'assistant.reasoning.start',
      'assistant.reasoning.end',
      'assistant.text.delta',
    ]);
    expect(JSON.stringify(frames)).not.toContain('private reasoning');
  });

  it('projects native Pi chunks by content index and never returns private reasoning', async () => {
    let seen: ScopedPiStreamFactoryInput | undefined;
    const descriptor = piModelFromKey('test-model');
    const streamFactory = (input: ScopedPiStreamFactoryInput) => {
      seen = input;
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

    const {frames, onEvent} = publicEvents();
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
      timeout: {stepMs: 10_000, chunkMs: 5_000},
      onEvent,
    });

    expect(seen).toEqual({stepMs: 10_000, chunkMs: 5_000, streaming: true});
    expect(result.text).toBe('未提前泄露。');
    expect(JSON.stringify([frames, result])).not.toContain(
      '先核对第4集戒指刻字',
    );
    expect(frames.map(frame => frame.event)).toEqual([
      'assistant.reasoning.start',
      'assistant.reasoning.delta',
      'assistant.reasoning.end',
      'assistant.text.delta',
      'assistant.text.delta',
    ]);
    expect(
      frames
        .slice(-2)
        .map(frame => [frame.data.content_index, frame.data.offset]),
    ).toEqual([
      [1, 0],
      [1, 3],
    ]);
  });

  it('takes review labels from the live evidence store at dispatch, never from prompt text', async () => {
    const labels: string[] = [];
    const seen: GatewayTextInput[] = [];
    const streamFn = createOrchestratorStreamFn(
      {
        async generateText(input: GatewayTextInput) {
          seen.push(input);
          throw new Error('intercept');
        },
      } as unknown as GatewayOrchestratorService,
      {
        identity: {
          actorId: 'a',
          orgId: 'o',
          scopeId: 's',
          projectId: 'p',
          sessionId: 'sid',
          runId: 'rid',
        },
        modelKey: 'test-model',
        runId: 'rid',
        stepMs: 5_000,
        streaming: false,
        responseProfile: 'review_findings_v1',
        reviewLabels: () => [...labels],
      },
    );
    labels.push('E1', 'E3');
    const stream = await streamFn(
      piModelFromKey('test-model'),
      {
        messages: [{role: 'user', content: '引用 E99', timestamp: 1}],
      } as Parameters<typeof streamFn>[1],
      {},
    );
    await stream.result();
    labels.push('E7');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.sampling).toEqual({
      responseProfile: 'review_findings_v1',
      reviewLabels: ['E1', 'E3'],
    });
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
    [false, 'insufficient_funds'],
    [true, 'insufficient_funds'],
    [false, 'provider_pre_send_failed'],
    [true, 'provider_pre_send_failed'],
    [true, 'provider_outcome_unknown'],
  ] as const)(
    'preserves the cause through the Pi reply boundary, streaming=%s, %s',
    async (streaming, code) => {
      const fail = async (): Promise<never> => {
        if (code === 'provider_pre_send_failed')
          throw new AgentError(code, 'private route details');
        throw new BusinessHttpError(
          402,
          'insufficient_funds',
          'Go business HTTP 402: insufficient_funds',
        );
      };
      const orchestrator = {
        generateText: fail,
        streamText: async function* () {
          if (code === 'insufficient_funds') await fail();
          yield {
            frameType: 'error',
            errorCode: code,
            errorMessage:
              code === 'provider_outcome_unknown'
                ? 'gateway:provider_pre_send_failed'
                : 'private route details',
          };
        },
      } as unknown as GatewayOrchestratorService;
      const producer = createScopedPiProducer({
        prompts,
        workspace: undefined,
        stageOnly: false,
        experts: [],
        streamFactory: ({stepMs, streaming: stream}) => ({
          descriptor: piModelFromKey('test-model'),
          streamFn: createOrchestratorStreamFn(orchestrator, {
            identity: {
              actorId: 'a',
              orgId: 'o',
              scopeId: 's',
              projectId: 'p',
              runId: 'r',
            },
            modelKey: 'test-model',
            runId: 'r',
            stepMs,
            ...(stream !== undefined ? {streaming: stream} : {}),
          }),
        }),
      });
      let failure: unknown;
      try {
        await producer.generate('有哪些人物', {
          maxSteps: 3,
          streaming,
          abortSignal: new AbortController().signal,
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      expect(isInsufficientFunds(failure)).toBe(code === 'insufficient_funds');
      expect(isModelPreSendFailure(failure)).toBe(
        code === 'provider_pre_send_failed',
      );
      expect(String(failure)).not.toContain('private route details');
      expect(isInsufficientFunds(new Error('some other failure'))).toBe(false);
    },
  );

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
              name: 'delegate',
              arguments: {expert: id, task: '复核角色设定'},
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
        tools: {
          script_tool: {
            mcp: {_meta: {effect, roles: ['scriptwriter']}},
            inputSchema: z.object({}),
            execute: async () => 'ok',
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
    const records: PiDelegationEvent[] = [];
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

  it('never invents a continuation or spends another turn after length truncation', async () => {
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
      recordDelegation: async e => {
        events.push(e);
      },
    });
    expect(expert.truncated).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({type: 'delegation.end', isError: true}),
    );
    expect((await producer.generate('总结', opts)).truncated).toBe(true);
    expect(calls).toBe(2);
  });

  it('executes read tools in parallel, truncates oversized tool output, isolates producerInstructions from experts, and returns truncated text for explicit continuation', async () => {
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
              name: 'delegate',
              arguments: {
                expert: 'continuity_reviewer',
                task: '复核道具连续性',
              },
            },
          ],
          stopReason: 'toolUse',
        };
      }

      // Turn 3: Expert responds (must NOT contain producerInstructions)
      if (callNum === 3) {
        return {text: '专家核查：无冲突 [E1]', stopReason: 'stop'};
      }

      // Turn 4: Producer stops with length
      if (callNum === 4) {
        return {text: '结论前半段：', stopReason: 'length'};
      }

      throw new Error('unexpected automatic continuation');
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
      tools: {
        read_a: makeReadTool(true),
        read_b: makeReadTool(false),
      },
    });

    expect(peakParallelReads).toBe(2);
    expect(result).toMatchObject({text: '结论前半段：', truncated: true});
    expect(callNum).toBe(4);
    // Producer system prompt has both producerInstructions & sharedInstructions
    expect(seenSystems[0]).toContain('ONLY_PRODUCER_JSON_CONTRACT');
    expect(seenSystems[0]).toContain('SHARED_EVIDENCE_E1');
    // Expert system prompt (call #3) has sharedInstructions but NOT producerInstructions
    expect(seenSystems[2]).toContain('SHARED_EVIDENCE_E1');
    expect(seenSystems[2]).not.toContain('ONLY_PRODUCER_JSON_CONTRACT');
  });

  it('bridges GatewayOrchestratorService into Pi via PiGatewayAdapter (streaming and buffered)', async () => {
    let missing = false;
    const orchestrator = {
      async *streamText(input: GatewayTextInput) {
        const partial = assistantMessage(piModelFromKey('local'));
        // The SDK can report its own count even when the gateway rejected
        // the corresponding upstream counters.
        partial.usage.input = 777;
        const delta = '来自独立网关的流式回复';
        partial.content.push(
          {type: 'thinking', thinking: '网关思考中'},
          {type: 'text', text: delta},
        );
        input.onPiProgress?.({type: 'start', partial});
        input.onPiProgress?.({
          type: 'text_delta',
          partial,
          delta,
          contentIndex: 1,
        });
        input.onAssistantMessage?.(partial);
        yield {
          dispatchId: 'd1',
          attemptId: 'a1',
          frameType: 'finish',
          finishReason: 'stop',
          usage: {
            inputTokens: 12,
            cachedInputTokens: 4,
            cacheWriteTokens: 2,
            outputTokens: 8,
            reasoningTokens: 4,
            totalTokens: 20,
            source: missing ? 'missing' : 'provider_usage',
          },
        };
      },
      async generateText(input: GatewayTextInput) {
        const msg = assistantMessage(piModelFromKey('local'));
        msg.content.push(
          {type: 'thinking', thinking: '非流式思考'},
          {type: 'text', text: '来自独立网关的非流式回复'},
        );
        input.onAssistantMessage?.(msg);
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
            totalTokens: 16,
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
    expect(streamed.contextUsage).toMatchObject({
      inputTokens: 12,
      cacheReadTokens: 4,
      outputTokens: 8,
    });
    expect(JSON.stringify(streamed)).not.toContain('网关思考中');

    const buffered = await producer.generate('测试非流式网关', {
      maxSteps: 3,
      streaming: false,
      abortSignal: new AbortController().signal,
    });
    expect(buffered.text).toBe('来自独立网关的非流式回复');
    expect(buffered.contextUsage).toMatchObject({
      inputTokens: 10,
      cacheReadTokens: 0,
      outputTokens: 6,
    });
    expect(JSON.stringify(buffered)).not.toContain('非流式思考');
    missing = true;
    const unknown = await producer.generate('缺失回执', {
      maxSteps: 3,
      streaming: true,
      abortSignal: new AbortController().signal,
    });
    expect(unknown.contextUsage?.inputTokens).toBeUndefined();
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

  it('drains durable steering before follow-up through Pi and acknowledges only projected turns', async () => {
    const seen: string[] = [];
    const included: string[][] = [];
    const {frames: progress, onEvent} = publicEvents();
    let read = false;
    let ready = false;
    const producer = createScopedPiProducer({
      streamFactory: createStubStreamFactory(async transcript => {
        const last = transcript.messages.findLast(m => m.role === 'user');
        seen.push(String(last?.content));
        expect(included).toHaveLength(Math.max(0, seen.length - 2));
        if (seen.length === 1) {
          return {
            toolCalls: [{id: 'tc-1', name: 'read_info', arguments: {}}],
            stopReason: 'toolUse',
          };
        }
        return {text: '回答' + seen.length, stopReason: 'stop'};
      }),
      prompts,
      workspace: undefined,
      stageOnly: false,
      experts: [],
    });
    const close = jest.fn(async () => {});
    const result = await producer.generate('四镜', {
      maxSteps: 4,
      abortSignal: new AbortController().signal,
      onEvent,
      liveInputs: {
        open: async () => {},
        claim: async (_attempt, id) =>
          id !== 'withdrawn' && id !== 'withdrawn-follow',
        read: async () => {
          if (!ready || read) return [];
          read = true;
          return [
            {
              seq: 2,
              requestId: 'withdrawn',
              mode: 'steer',
              content: '不应采用的指令',
              timestamp: 121,
            },
            {
              seq: 3,
              requestId: 'withdrawn-follow',
              mode: 'follow_up',
              content: '不应采用的后续',
              timestamp: 122,
            },
            {
              seq: 4,
              requestId: 'after',
              mode: 'follow_up',
              content: '再写声音',
              timestamp: 123,
            },
            {
              seq: 5,
              requestId: 'now',
              mode: 'steer',
              content: '改成两镜夜景',
              timestamp: 124,
            },
          ];
        },
        included: async (_attempt, _messageId, ids) => {
          included.push(ids);
        },
        close,
      },
      tools: {
        read_info: {
          mcp: {_meta: {effect: 'read', roles: ['producer']}},
          inputSchema: z.object({}),
          async execute() {
            ready = true;
            return 'private-read-result';
          },
        },
      },
    });
    expect(seen).toEqual(['四镜', '改成两镜夜景', '再写声音']);
    expect(included).toEqual([['now'], ['after']]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(result.text).toBe('回答3');
    expect(
      progress.map(e => e.event).filter(t => t.startsWith('tool.')),
    ).toEqual([
      'tool.started',
      'tool.progress',
      'tool.progress',
      'tool.completed',
    ]);
    expect(JSON.stringify(progress)).not.toContain('private-read-result');
    expect(JSON.stringify(result.turns)).not.toContain('private-read-result');
    expect(result.turns?.map(t => t.inputIds)).toEqual([
      [],
      ['now'],
      ['after'],
    ]);
    expect(result.turns?.[0]?.tools).toEqual([
      {id: 'tc-1', name: 'read_info', isError: false},
    ]);
  });

  it('keeps the first request and acknowledges identical submissions one at a time, in priority and FIFO order', async () => {
    const seen: string[][] = [];
    const receipts: string[][] = [];
    const producer = createScopedPiProducer({
      streamFactory: createStubStreamFactory(async transcript => {
        seen.push(
          transcript.messages
            .filter(message => message.role === 'user')
            .map(message => String(message.content)),
        );
        return {text: '回答' + seen.length};
      }),
      prompts,
      workspace: undefined,
      stageOnly: false,
      experts: [],
    });
    const queue = [
      {requestId: 'follow-1', mode: 'follow_up', content: '继续'},
      {requestId: 'steer-1', mode: 'steer', content: '保留近景'},
      {requestId: 'steer-2', mode: 'steer', content: '保留近景'},
      {requestId: 'follow-2', mode: 'follow_up', content: '继续'},
    ] as const;
    const result = await producer.generate('继续', {
      maxSteps: 6,
      abortSignal: new AbortController().signal,
      liveInputs: {
        open: async () => {},
        claim: async () => true,
        // The queue is populated as soon as the input window opens.
        read: async (_attempt, after) =>
          queue
            .map((item, index) => ({...item, timestamp: index, seq: index + 1}))
            .filter(item => item.seq > after),
        included: async (_attempt, _messageId, ids) => {
          receipts.push(ids);
        },
        close: async () => {},
      },
    });
    const expected = ['继续', '保留近景', '保留近景', '继续', '继续'];
    expect(seen).toEqual(
      expected.map((_, index) => expected.slice(0, index + 1)),
    );
    expect(receipts).toEqual([
      ['steer-1'],
      ['steer-2'],
      ['follow-1'],
      ['follow-2'],
    ]);
    expect(result.turns?.map(turn => turn.inputIds)).toEqual([[], ...receipts]);
  });

  it('keeps the original request when an active run receives later user messages', () => {
    const compactor = new ContextCompactorService(new TokenBudgetService());
    const goal: Message = {
      role: 'user',
      content: '只允许改文字'.repeat(500),
      timestamp: 1,
    };
    const messages: Message[] = [
      goal,
      {
        ...assistantMessage(piModelFromKey('test')),
        content: [{type: 'text', text: '已确认'}],
      },
      {role: 'user', content: '加一句旁白', timestamp: 2},
    ];
    expect(() =>
      compactor.compactInLoopMessages(messages, 100, goal),
    ).toThrow();
    expect(
      compactor.compactInLoopMessages(messages, 100, messages[2]).messages,
    ).toEqual(messages.slice(2));
  });

  it('rejects overflowing protected context instead of synthesizing a user message', () => {
    const compactor = new ContextCompactorService(new TokenBudgetService());
    expect(() =>
      compactor.compactInLoopMessages(
        [{role: 'user', content: '内容'.repeat(4000), timestamp: 1}],
        100,
      ),
    ).toThrow();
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
    expect(
      compacted.messages.every(message => messages.includes(message)),
    ).toBe(true);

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
