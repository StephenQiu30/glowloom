import { createDelegationRecorder } from '../src/modules/session/delegation-recorder.helper.js';
import type { RunEvent } from '../src/modules/session/session.types.js';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, jest } from '@jest/globals';
import { z } from 'zod';
import type { Message } from '@earendil-works/pi-ai';
import { PromptRegistry } from '../src/infrastructure/observability/prompt-registry.service.js';
import { createAgentLogger } from '../src/infrastructure/observability/agent-logger.factory.js';
import type { ContextMemoryRepository } from '../src/modules/context/context-memory.repository.js';
import { ContextCompactorService } from '../src/modules/context/context-compactor.service.js';
import { TokenBudgetService } from '../src/modules/context/token-budget.service.js';
import type { GatewayOrchestratorService } from '../src/modules/gateway/gateway-orchestrator.service.js';
import {
  createOrchestratorStreamFn,
  piModelFromKey,
} from '../src/modules/pi/pi-gateway.adapter.js';
import {
  createScopedPiProducer,
  type PiRuntimeEvent,
} from '../src/modules/pi/pi-producer.service.js';
import {
  gatewayStream,
  piModel,
  type GatewayModel,
} from '../src/modules/pi/pi-stream.adapter.js';
import { runRagEvalFile } from '../src/modules/rag/rag-eval.cli.js';

const prompts = await new PromptRegistry(
  undefined,
  createAgentLogger('error'),
).snapshot();

function createStubModel(
  handlers: {
    doGenerate?: GatewayModel['doGenerate'];
    doStream?: GatewayModel['doStream'];
  },
  modelId = 'test-model',
): GatewayModel {
  return {
    specificationVersion: 'v3',
    provider: 'test-provider',
    modelId,
    supportedUrls: {},
    doGenerate:
      handlers.doGenerate ??
      (async () => {
        throw new Error('doGenerate not stubbed');
      }),
    doStream:
      handlers.doStream ??
      (async () => {
        throw new Error('doStream not stubbed');
      }),
  } as unknown as GatewayModel;
}

describe('Pi runtime completeness, gateway adapter, and context compaction', () => {
  it('forwards providerOptions, streams CoT & text deltas via onEvent, and returns collected reasoning', async () => {
    let seenProviderOptions: unknown;
    const model = createStubModel({
      async doStream(req) {
        seenProviderOptions = req.providerOptions;
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue({
              type: 'reasoning-delta',
              id: 'r1',
              delta: '先核对第4集戒指刻字',
            });
            controller.enqueue({
              type: 'text-delta',
              id: 't1',
              delta: '未提前',
            });
            controller.enqueue({
              type: 'text-delta',
              id: 't1',
              delta: '泄露。',
            });
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: {
                  total: 20,
                  noCache: 20,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 10, text: 6, reasoning: 4 },
              },
            });
            controller.close();
          },
        });
        return { stream } as Awaited<ReturnType<GatewayModel['doStream']>>;
      },
    });

    const events: PiRuntimeEvent[] = [];
    const producer = createScopedPiProducer({
      model,
      prompts,
      extraInstructions: undefined,
      workspace: undefined,
      stageOnly: false,
      experts: [],
    });

    const result = await producer.generate('核查第4集', {
      maxSteps: 4,
      streaming: true,
      abortSignal: new AbortController().signal,
      modelSettings: {
        timeout: { stepMs: 10_000, chunkMs: 5_000 },
        anthropic: { thinking: { type: 'enabled', budgetTokens: 4096 } },
      },
      onEvent: (event) => events.push(event),
    });

    expect(seenProviderOptions).toEqual({
      anthropic: { thinking: { type: 'enabled', budgetTokens: 4096 } },
    });
    expect(result.text).toBe('未提前泄露。');
    expect(result.reasoning).toContain('先核对第4集戒指刻字');
    expect(events.map((e) => e.type)).toEqual([
      'reasoning.start',
      'reasoning.delta',
      'reasoning.end',
      'text.delta',
      'text.delta',
    ]);
  });

  it('encodes non-streaming doGenerate failures into StreamFn error events instead of rejecting', async () => {
    const model = createStubModel({
      async doGenerate() {
        throw new Error('upstream gateway 502');
      },
    });
    const streamFn = gatewayStream(model, 5_000, { streaming: false });
    const stream = await streamFn(
      piModel(model),
      {
        messages: [{ role: 'user', content: 'hi', timestamp: 1 }],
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
      const model = createStubModel({
        async doGenerate() {
          const call = ++calls;
          if (call === 2 || call === 3) {
            active++;
            peak = Math.max(peak, active);
            await new Promise((resolve) => setTimeout(resolve, 20));
            active--;
          }
          return {
            content:
              call === 1
                ? ['writer', 'reviewer'].map((id) => ({
                    type: 'tool-call',
                    toolCallId: id,
                    toolName: 'delegate_' + id,
                    input: JSON.stringify({ task: '复核角色设定' }),
                  }))
                : [{ type: 'text', text: '完成' }],
            finishReason:
              call === 1
                ? { unified: 'tool-calls', raw: 'tool_calls' }
                : { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 10, noCache: 10 },
              outputTokens: { total: 5 },
            },
            warnings: [],
          } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
        },
      });
      const producer = createScopedPiProducer({
        model,
        prompts,
        extraInstructions: undefined,
        workspace: undefined,
        stageOnly: false,
        experts: [
          { id: 'writer', role: 'scriptwriter', instructions: '核对剧本' },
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
              mcp: { _meta: { effect, roles: ['scriptwriter'] } },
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
        const pair = stored.filter((e) => e.data.expert_id === id);
        expect(pair.map((e) => e.event)).toEqual([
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
    const generate = jest.fn<GatewayModel['doGenerate']>();
    const producer = createScopedPiProducer({
      model: createStubModel({ doGenerate: generate }),
      prompts,
      extraInstructions: undefined,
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
        recordDelegation: async (e) => {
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
    expect(generate).not.toHaveBeenCalled();
  });

  it('reports truncated expert work and an empty producer continuation as incomplete', async () => {
    let calls = 0;
    const model = createStubModel({
      async doGenerate() {
        const empty = ++calls === 3;
        const reason = empty ? 'stop' : 'length';
        return {
          content: [{ type: 'text', text: empty ? ' ' : '部分结论' }],
          finishReason: { unified: reason, raw: reason },
          usage: {
            inputTokens: { total: 10, noCache: 10 },
            outputTokens: { total: 5 },
          },
          warnings: [],
        } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
      },
    });
    const producer = createScopedPiProducer({
      model,
      prompts,
      extraInstructions: undefined,
      workspace: undefined,
      stageOnly: false,
    });
    const opts = { maxSteps: 4, abortSignal: new AbortController().signal };
    const events: unknown[] = [];
    const expert = await producer.generate('核查', {
      ...opts,
      delegation: {
        id: 'reviewer',
        role: 'continuity_reviewer',
        delegationId: 'review',
      },
      onEvent: (e) => {
        events.push(e);
      },
    });
    expect(expert.truncated).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'delegation.end', isError: true }),
    );
    expect((await producer.generate('总结', opts)).truncated).toBe(true);
    expect(calls).toBe(3);
  });

  it('executes read tools in parallel, truncates oversized tool output, isolates producerInstructions from experts, and recovers from length truncation', async () => {
    let callNum = 0;
    const seenSystems: string[] = [];
    const model = createStubModel({
      async doGenerate(req) {
        callNum += 1;
        const sys = req.prompt.find((m) => m.role === 'system');
        seenSystems.push(typeof sys?.content === 'string' ? sys.content : '');

        // Turn 1: Producer triggers 2 read tools in parallel
        if (callNum === 1) {
          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'tc-r1',
                toolName: 'read_a',
                input: '{}',
              },
              {
                type: 'tool-call',
                toolCallId: 'tc-r2',
                toolName: 'read_b',
                input: '{}',
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
            usage: {
              inputTokens: { total: 10, noCache: 10 },
              outputTokens: { total: 5 },
            },
            warnings: [],
          } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
        }

        // Turn 2: Producer delegates to continuity_reviewer
        if (callNum === 2) {
          // Verify oversized tool output from read_a was truncated safely.
          const toolMsgs = req.prompt.filter((m) => m.role === 'tool');
          const serialized = JSON.stringify(toolMsgs);
          expect(serialized).toContain('已安全截断中间部分');

          return {
            content: [
              {
                type: 'tool-call',
                toolCallId: 'tc-del',
                toolName: 'delegate_continuity_reviewer',
                input: JSON.stringify({ task: '复核道具连续性' }),
              },
            ],
            finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
            usage: {
              inputTokens: { total: 15, noCache: 15 },
              outputTokens: { total: 5 },
            },
            warnings: [],
          } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
        }

        // Turn 3: Expert responds (must NOT contain producerInstructions)
        if (callNum === 3) {
          return {
            content: [{ type: 'text', text: '专家核查：无冲突 [E1]' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 15, noCache: 15 },
              outputTokens: { total: 8 },
            },
            warnings: [],
          } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
        }

        // Turn 4: Producer stops with length (triggers automatic continuation)
        if (callNum === 4) {
          return {
            content: [{ type: 'text', text: '结论前半段：' }],
            finishReason: { unified: 'length', raw: 'length' },
            usage: {
              inputTokens: { total: 20, noCache: 20 },
              outputTokens: { total: 10 },
            },
            warnings: [],
          } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
        }

        // Turn 5: Continuation completes cleanly
        return {
          content: [{ type: 'text', text: '无冲突 [E1]。' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 22, noCache: 22 },
            outputTokens: { total: 6 },
          },
          warnings: [],
        } as unknown as Awaited<ReturnType<GatewayModel['doGenerate']>>;
      },
    });

    let activeReads = 0;
    let peakParallelReads = 0;
    const makeReadTool = (big: boolean) => ({
      mcp: { _meta: { effect: 'read' as const, roles: ['producer'] } },
      inputSchema: z.object({}),
      async execute() {
        activeReads += 1;
        peakParallelReads = Math.max(peakParallelReads, activeReads);
        await new Promise((resolve) => setTimeout(resolve, 25));
        activeReads -= 1;
        return big ? 'A'.repeat(30_000) : 'short-evidence';
      },
    });

    const producer = createScopedPiProducer({
      model,
      prompts,
      extraInstructions: undefined,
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
      model: createStubModel({}),
      prompts,
      extraInstructions: undefined,
      workspace: undefined,
      stageOnly: false,
      experts: [],
      customStreamFactory: ({ stepMs, streaming }) => ({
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
          ...(streaming !== undefined ? { streaming } : {}),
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
      { role: 'user', content: '最初目标', timestamp: 1 },
      {
        role: 'toolResult',
        toolCallId: 'tc-old',
        toolName: 'read_project_evidence',
        content: [{ type: 'text', text: '旧剧本长原文。'.repeat(600) }],
        isError: false,
        timestamp: 2,
      },
      { role: 'user', content: '追问1', timestamp: 3 },
      { role: 'user', content: '追问2', timestamp: 4 },
      { role: 'user', content: '追问3', timestamp: 5 },
      { role: 'user', content: '追问4', timestamp: 6 },
      { role: 'user', content: '追问5', timestamp: 7 },
      { role: 'user', content: '当前最新问题', timestamp: 8 },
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
        { role: 'user', content: '第1轮需求：确定主角穿黑衣' },
        { role: 'assistant', content: '已确认主角造型为黑衣。' },
        { role: 'user', content: '第2轮需求：场景偏冷色调' },
        { role: 'assistant', content: '已确认冷色调电影感。' },
        { role: 'user', content: '第3轮需求：检查第4集戒指' },
        { role: 'assistant', content: '第4集戒指尚未交出。' },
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

  it('evaluates offline RAG case suites through rag-eval.cli.ts', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'glowloom-rag-eval-'));
    try {
      const suiteFile = path.join(dir, 'cases.json');
      await writeFile(
        suiteFile,
        JSON.stringify({
          k: 6,
          cases: [
            {
              caseId: 'case-1',
              question: '第4集谁持有银戒？',
              answerable: true,
              expectedRefs: ['e1'],
              retrievedRefs: ['e1', 'e2'],
              citedRefs: ['e1'],
              openedRefs: ['e1', 'e2'],
            },
          ],
        }),
        'utf8',
      );
      const report = await runRagEvalFile(suiteFile);
      expect(report.recallAtK).toBe(1);
      expect(report.mrr).toBe(1);
      expect(report.fabricatedCitationCount).toBe(0);
      expect(report.aclLeakCount).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
