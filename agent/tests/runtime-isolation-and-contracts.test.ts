import {describe, expect, it, jest} from '@jest/globals';
import {normalizeContext, type Model, type Api} from '@earendil-works/pi-ai';
import {createModels} from '@earendil-works/pi-ai/models';
import {PiHarnessService} from '@/modules/harness/pi-harness.service.js';
import {PiHarnessPoolService} from '@/modules/harness/pi-harness-pool.service.js';
import {runPiHarnessTurn} from '@/modules/harness/pi-harness-turn.adapter.js';
import {
  createGlowloomModelsProvider,
  GLOWLOOM_PROVIDER_ID,
} from '@/modules/harness/gateway-models.adapter.js';
import type {GatewayOrchestratorLike} from '@/modules/gateway/gateway.types.js';
import {
  deterministicOperationId,
  wrapMcpToolsetWithHarness,
} from '@/modules/tool-calling/canvas-tool-guard.adapter.js';
import {observeStepToolExecution} from '@/modules/tool-calling/step-execution.service.js';
import {selectedDraftKinds} from '@/modules/delivery/canvas-drafts.helper.js';
import {DeliveryRegistryService} from '@/modules/delivery/delivery-registry.service.js';
import {validateDomainValue} from '@/modules/skill/skill-domains.loader.js';
import {resolveBuiltinProviders} from '@/modules/gateway/pi-ai-model.adapter.js';
import {
  getTextDriverProfile,
  parseTextDriver,
} from '@/modules/gateway/text-driver-profile.helper.js';
import {
  isMcpToolError,
  parseMcpCompletedReceipt,
  readMcpFirstText,
  readMcpStructuredContent,
  unwrapMcpToolPayload,
} from '@/common/mcp-envelope.helper.js';
import {
  getAudioProtocolProfile,
  getImageProtocolProfile,
  getNativeMediaProfile,
  getVideoProtocolProfile,
} from '@/modules/gateway/media-protocol-profile.helper.js';
import {positiveNumber} from '@/modules/tool-calling/positive-quantity.helper.js';
import {
  parseExplicitTurnMode,
  resolveTurnLimit,
} from '@/modules/tool-calling/media-turn.policy.js';
import {
  canAnswerFromTurn,
  canOmitDefaultSkills,
} from '@/modules/session/run-input.helper.js';
import {
  canonicalToolName,
  findToolByCanonicalName,
  isBillableTool,
  isConfirmationTool,
  isIdempotentCanvasWrite,
  isRebasableCanvasWrite,
  prefixedToolName,
} from '@/modules/tool-calling/tool-capability.policy.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';

describe('Legacy hardening & zero-hardcoding regressions', () => {
  it('never leaks another session context when sessionKey is missing or mismatched', () => {
    const harness = new PiHarnessService();
    const ctxA = {
      identity: {
        actorId: 'actor-a',
        orgId: 'org-a',
        scopeId: 'scope-a',
        projectId: 'proj-a',
        runId: 'run-a',
      },
      runId: 'run-a',
    };
    harness.bindSessionContext('session-a', ctxA);

    expect(harness.resolveSessionContext('session-a')).toBe(ctxA);
    expect(harness.resolveSessionContext('session-b')).toBeUndefined();
    expect(harness.resolveSessionContext(undefined)).toBeUndefined();

    const pool = new PiHarnessPoolService();
    expect(pool.resolveSessionContext('session-a')).toBeUndefined();
    expect(pool.resolveSessionContext(undefined)).toBeUndefined();
  });

  it('isolates concurrent multi-tenant identities across PiHarnessPoolService partitions via ProviderDoc sessionId', async () => {
    const seen = new Map<string, string>();
    const orchestrator = {
      generateText: jest.fn(),
      async *streamText(input: {
        identity: {actorId: string; runId?: string};
        onAssistantMessage?: (msg: unknown) => void;
      }) {
        const text = `reply:${input.identity.actorId}`;
        seen.set(input.identity.runId ?? '', input.identity.actorId);
        input.onAssistantMessage?.({
          role: 'assistant',
          api: 'glowloom-gateway',
          provider: GLOWLOOM_PROVIDER_ID,
          model: 'test-model',
          content: [{type: 'text', text}],
          stopReason: 'stop',
          timestamp: Date.now(),
          usage: {
            input: 2,
            output: 2,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 4,
            cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
          },
        });
        yield {
          dispatchId: 'd',
          attemptId: 'a',
          frameType: 'finish',
          finishReason: 'stop',
        };
      },
    } as unknown as GatewayOrchestratorLike;

    const pool = new PiHarnessPoolService();
    const provider = createGlowloomModelsProvider(
      orchestrator,
      (_modelId, sessionId) => {
        const bound = pool.resolveSessionContext(sessionId);
        if (!bound) throw new Error(`missing_context:${sessionId ?? ''}`);
        return bound;
      },
      {initialModelKeys: ['test-model']},
    );
    const models = createModels();
    models.setProvider(provider);
    pool.configure({
      models,
      registerModel: key => {
        provider.registerModel(key);
      },
    });

    try {
      const [resA, resB] = await Promise.all([
        pool.withSession('tenant-a', h =>
          runPiHarnessTurn(h, {
            sessionKey: 'tenant-a',
            runId: 'run-a',
            goal: 'hello A',
            modelKey: 'test-model',
            dispatchContext: {
              identity: {
                actorId: 'actor-a',
                orgId: 'org-a',
                scopeId: 'scope-a',
                projectId: 'proj-a',
                runId: 'run-a',
              },
              runId: 'run-a',
            },
          }),
        ),
        pool.withSession('tenant-b', h =>
          runPiHarnessTurn(h, {
            sessionKey: 'tenant-b',
            runId: 'run-b',
            goal: 'hello B',
            modelKey: 'test-model',
            dispatchContext: {
              identity: {
                actorId: 'actor-b',
                orgId: 'org-b',
                scopeId: 'scope-b',
                projectId: 'proj-b',
                runId: 'run-b',
              },
              runId: 'run-b',
            },
          }),
        ),
      ]);

      expect(resA.status).toBe('done');
      expect(resB.status).toBe('done');
      expect(resA.text).toBe('reply:actor-a');
      expect(resB.text).toBe('reply:actor-b');
      expect(seen.get('run-a')).toBe('actor-a');
      expect(seen.get('run-b')).toBe('actor-b');
    } finally {
      await pool.closeAll();
    }
  });

  it('emits a stream error event instead of unhandled rejection when upstream stream fails', async () => {
    const orchestrator = {
      generateText: jest.fn(),
      async *streamText() {
        throw new Error('upstream_gateway_503');
      },
    } as unknown as GatewayOrchestratorLike;

    const provider = createGlowloomModelsProvider(
      orchestrator,
      () => ({
        identity: {
          actorId: 'a',
          orgId: 'o',
          scopeId: 's',
          projectId: 'p',
          runId: 'r',
        },
        runId: 'r',
      }),
      ['test-model'],
    );
    const model: Model<Api> = provider.registerModel('test-model');
    const stream = provider.streamSimple(
      model,
      normalizeContext({messages: []}),
    );
    const events = [];
    for await (const event of stream) {
      events.push(event);
    }
    const errEvent = events.find(e => e.type === 'error');
    expect(errEvent).toBeDefined();
    if (errEvent && errEvent.type === 'error') {
      expect(errEvent.error.stopReason).toBe('error');
      expect(errEvent.error.errorMessage).toContain('upstream_gateway_503');
    }
  });

  it('produces identical deterministicOperationId regardless of nested object key order', () => {
    const id1 = deterministicOperationId('run-1', 'canvas_create_scene', {
      canvas_id: 'c-1',
      nodes: [{title: 'A', meta: {x: 1, y: 2}}],
    });
    const id2 = deterministicOperationId('run-1', 'canvas_create_scene', {
      nodes: [{meta: {y: 2, x: 1}, title: 'A'}],
      canvas_id: 'c-1',
    });
    expect(id1).toBe(id2);
  });

  it('allows recoverable validation_error self-repair without triggering onToolFailure or failing write verification', async () => {
    const onToolFailure = jest.fn(async () => undefined);
    let callCount = 0;
    const rawTools = {
      canvas_create_scene: {
        mcp: {_meta: {effect: 'write'}},
        execute: async () => {
          callCount += 1;
          if (callCount === 1) {
            return {
              isError: true,
              status: 'validation_error',
              retryable: true,
              tool: 'canvas_create_scene',
              error: 'nodes: invalid_type',
            };
          }
          return {
            structuredContent: {
              canvas_id: '00000000-0000-4000-8000-000000000001',
              revision: 2,
              commit_seq: '2',
            },
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  status: 'completed',
                  result: {
                    canvas_id: '00000000-0000-4000-8000-000000000001',
                    content_revision: '2',
                    commit_seq: '2',
                    nodes: [{node_id: '00000000-0000-4000-8000-000000000002'}],
                  },
                }),
              },
            ],
          };
        },
      },
    };

    const bridged = wrapMcpToolsetWithHarness(rawTools, {
      runId: 'run-self-repair',
      onToolFailure,
    });
    const observed = observeStepToolExecution(bridged);

    const first = await (
      observed.tools.canvas_create_scene as {
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }
    ).execute({});
    expect(first).toMatchObject({isError: true, status: 'validation_error'});
    expect(onToolFailure).not.toHaveBeenCalled();

    await (
      observed.tools.canvas_create_scene as {
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }
    ).execute({nodes: [{title: 'ok'}]});
    expect(() => observed.requireConfirmedWrites(true)).not.toThrow();
  });

  it('derives canvas draft kinds solely from skill runtime metadata, not hardcoded names', () => {
    const digest = 'a'.repeat(64);
    const customSkill = {
      name: 'custom-user-storyboard-skill',
      digest,
      runtime: {
        deliveryKinds: ['shot', 'invalid-kind'],
        tools: [],
        mcpServers: [],
        studioPhrases: [],
      },
    } as unknown as PinnedSkill;

    const kinds = selectedDraftKinds(
      {builtin_skills: [{name: customSkill.name, digest}]},
      [customSkill],
    );
    expect([...kinds]).toEqual(['shot']);
  });

  it('validates evidence-review consistently across validateDomainValue and DeliveryRegistryService', () => {
    const validPayload = JSON.stringify({
      findings: [
        {judgment: 'supported', statement: '事实吻合', citations: ['E1']},
      ],
    });
    const registry = new DeliveryRegistryService();
    expect(
      registry.validate(validPayload, {
        deliveryKind: 'evidence-review',
        deliveryKinds: [],
      }).valid,
    ).toBe(true);
    expect(() =>
      validateDomainValue(validPayload, {
        type: 'evidence-review',
        description: 'review',
      }),
    ).not.toThrow();
    expect(() =>
      validateDomainValue('{"findings":[]}', {
        type: 'evidence-review',
        description: 'review',
      }),
    ).toThrow();
  });

  it('resolves unified built-in provider aliases consistently', () => {
    expect(resolveBuiltinProviders('claude')).toContain('anthropic');
    expect(resolveBuiltinProviders('gemini')).toContain('google');
    expect(resolveBuiltinProviders('qwen')).toContain('qwen-token-plan-cn');
  });

  it('derives tool capabilities from MCP _meta first without hardcoding new tool names', () => {
    const customBillable = {mcp: {_meta: {effect: 'billable'}}};
    const customConfirm = {mcp: {_meta: {confirmationOnly: true}}};
    const customCanvasWrite = {
      mcp: {_meta: {effect: 'write', rebasable: true, idempotent: true}},
    };

    expect(isBillableTool('custom_paid_renderer', customBillable)).toBe(true);
    expect(isBillableTool('custom_paid_renderer')).toBe(false);
    expect(isConfirmationTool('custom_confirm_op', customConfirm)).toBe(true);
    expect(isRebasableCanvasWrite('canvas_custom_op', customCanvasWrite)).toBe(
      true,
    );
    expect(isIdempotentCanvasWrite('canvas_custom_op', customCanvasWrite)).toBe(
      true,
    );
    expect(canonicalToolName('glowloom_canvas_inspect')).toBe('canvas_inspect');
    expect(
      findToolByCanonicalName({glowloom_canvas_inspect: 'ok'}, 'canvas_inspect')
        ?.tool,
    ).toBe('ok');
  });

  it('resolves declarative gateway text driver profiles from a single registry', () => {
    expect(parseTextDriver('deepseek_chat_text_v1')).toBe(
      'deepseek_chat_text_v1',
    );
    expect(parseTextDriver('unknown_driver')).toBeUndefined();
    expect(getTextDriverProfile('deepseek_chat_text_v1')).toMatchObject({
      isDeepSeekChatReceipt: true,
      isArkDeepSeekReceipt: false,
      thinkingFormat: 'zai',
      payloadDefaults: {thinking: {type: 'disabled'}},
    });
    expect(getTextDriverProfile('openai_chat_text_v1')).toMatchObject({
      isDeepSeekChatReceipt: false,
      payloadDefaults: {service_tier: 'default', store: false},
    });
  });

  it('resolves declarative media protocol profiles without adapter branching', () => {
    expect(getImageProtocolProfile('openrouter')?.path).toBe('/images');
    expect(getImageProtocolProfile('volcengine_ark')?.omitCountField).toBe(
      true,
    );
    expect(getVideoProtocolProfile('volcengine_avatar')?.queryPath).toBe(
      '/api/common/v3/get_result',
    );
    expect(getNativeMediaProfile('volcengine_music')?.signedQueryAction).toBe(
      true,
    );
    expect(getAudioProtocolProfile('volcengine_speech')?.sseStreamPath).toBe(
      '/tts/unidirectional/sse',
    );
    expect(getNativeMediaProfile('unknown_vendor')).toBeUndefined();
  });

  it('unifies MCP envelope parsing and glowloom_ tool-name canonicalization', () => {
    expect(isMcpToolError({isError: true})).toBe(true);
    expect(isMcpToolError({isError: false})).toBe(false);
    expect(readMcpStructuredContent({structuredContent: {rev: 3}})).toEqual({
      rev: 3,
    });
    expect(
      readMcpFirstText({
        content: [
          {type: 'text', text: '{"status":"completed","result":{"ok":1}}'},
        ],
      }),
    ).toBe('{"status":"completed","result":{"ok":1}}');
    expect(
      unwrapMcpToolPayload({
        content: [{type: 'text', text: '{"skill_id":"abc"}'}],
      }),
    ).toEqual({skill_id: 'abc'});
    expect(
      parseMcpCompletedReceipt({
        content: [
          {type: 'text', text: '{"status":"completed","result":{"ok":1}}'},
        ],
      }),
    ).toEqual({ok: 1});
    expect(canonicalToolName('glowloom_canvas_inspect')).toBe('canvas_inspect');
    expect(prefixedToolName('canvas_inspect')).toBe('glowloom_canvas_inspect');
    const found = findToolByCanonicalName(
      {glowloom_studio_status: {ok: true}},
      'studio_status',
    );
    expect(found).toEqual({key: 'glowloom_studio_status', tool: {ok: true}});
  });

  it('parses Arabic, English, and Chinese numerals up to 999 without inline 100-hacks', () => {
    expect(positiveNumber('100')).toBe(100);
    expect(positiveNumber('一百')).toBe(100);
    expect(positiveNumber('两百零五')).toBe(205);
    expect(positiveNumber('十二')).toBe(12);
    expect(positiveNumber('three')).toBe(3);
    expect(positiveNumber('twenty')).toBe(20);
    expect(positiveNumber('0')).toBe(-1);
    expect(positiveNumber('无效')).toBe(-1);
  });

  it('honors explicit manifest.turn_mode ahead of Chinese regex heuristics', () => {
    expect(parseExplicitTurnMode('media-only')).toBe('media-only');
    expect(parseExplicitTurnMode('invalid-mode')).toBeUndefined();
    // Explicit unrestricted mode bypasses regex restrictions even for a pause-like goal
    expect(resolveTurnLimit('unrestricted', '暂停所有生成')).toBeUndefined();
    // Explicit draft mode works for English goals without matching Chinese phrases
    expect(resolveTurnLimit('draft', 'Brainstorm three shot ideas')).toBe(
      'draft',
    );
    // Explicit direct-text mode answers directly without relying on Chinese phrasing
    const directTurn = {
      goal: 'Explain three-act structure briefly',
      manifest: {turn_mode: 'direct-text'},
    };
    expect(canAnswerFromTurn(directTurn.goal, directTurn)).toBe(true);
    expect(canOmitDefaultSkills(directTurn)).toBe(true);
  });
});
