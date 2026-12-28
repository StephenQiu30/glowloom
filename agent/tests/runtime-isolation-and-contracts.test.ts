import {describe, expect, it, jest} from '@jest/globals';
import {normalizeContext, type Model, type Api} from '@earendil-works/pi-ai';
import {createModels} from '@earendil-works/pi-ai/models';
import {PiHarnessService} from '../src/modules/harness/pi-harness.service.js';
import {PiHarnessPoolService} from '../src/modules/harness/pi-harness-pool.service.js';
import {runPiHarnessTurn} from '../src/modules/harness/pi-harness-turn.adapter.js';
import {
  createGlowloomModelsProvider,
  GLOWLOOM_PROVIDER_ID,
} from '../src/modules/harness/gateway-models.adapter.js';
import type {GatewayOrchestratorLike} from '../src/modules/gateway/gateway.types.js';
import {
  deterministicOperationId,
  wrapMcpToolsetWithHarness,
} from '../src/modules/tool-calling/canvas-tool-harness.adapter.js';
import {observeStepToolExecution} from '../src/modules/tool-calling/step-execution.service.js';
import {selectedDraftKinds} from '../src/modules/delivery/canvas-drafts.helper.js';
import {DeliveryRegistryService} from '../src/modules/delivery/delivery-registry.service.js';
import {validateDomainValue} from '../src/modules/skill/skill-domains.loader.js';
import {resolveBuiltinProviders} from '../src/modules/gateway/pi-ai-model.adapter.js';
import type {PinnedSkill} from '../src/modules/skill/skill-definition.loader.js';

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
});
