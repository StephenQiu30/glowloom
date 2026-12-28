import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import type {Provider} from '@earendil-works/pi-ai/models';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import type {
  GatewayDispatchIdentity,
  GatewayOrchestratorLike,
} from '@/modules/gateway/gateway.types.js';
import {
  createOrchestratorStreamFn,
  piModelFromKey,
} from '@/modules/pi/pi-gateway.adapter.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';

export const GLOWLOOM_PROVIDER_ID = 'glowloom';

export interface GlowloomModelBindingContext {
  identity: GatewayDispatchIdentity;
  runId: string;
  stepMs?: number;
  chunkMs?: number;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
}

function mapPiReasoning(
  reasoning: SimpleStreamOptions['reasoning'],
): ReasoningEffort | undefined {
  if (!reasoning) return undefined;
  if (reasoning === 'minimal' || reasoning === 'low') return 'low';
  if (reasoning === 'medium') return 'medium';
  return 'high';
}

/**
 * Registers Glowloom's `GatewayOrchestratorService` as a first-class `pi-ai`
 * `Provider` inside `Models` so every `GenerationTask` and `CompactionTask`
 * executed by the official `@earendil-works/pi-durable` `Harness` flows through
 * Go route selection, Prisma dispatch idempotency, controlled outbound HTTP,
 * and exact `SettleDispatch` billing.
 */
export interface GlowloomModelsProviderOptions {
  initialModelKeys?: readonly string[];
  defaultStepMs?: number;
  defaultContextWindow?: number;
  defaultMaxTokens?: number;
}

export function createGlowloomModelsProvider(
  orchestrator: Pick<GatewayOrchestratorLike, 'generateText' | 'streamText'>,
  resolveContext: (
    modelId: string,
    sessionId?: string,
  ) => GlowloomModelBindingContext,
  optionsOrInitialModels?: readonly string[] | GlowloomModelsProviderOptions,
): Provider<Api> & {registerModel(modelKey: string): Model<Api>} {
  const opts: GlowloomModelsProviderOptions = Array.isArray(
    optionsOrInitialModels,
  )
    ? {initialModelKeys: optionsOrInitialModels}
    : ((optionsOrInitialModels as GlowloomModelsProviderOptions | undefined) ??
      {});
  const defaultStepMs =
    opts.defaultStepMs ?? AGENT_RUNTIME_DEFAULTS.stepTimeoutMs;
  const defaultContextWindow =
    opts.defaultContextWindow ?? AGENT_RUNTIME_DEFAULTS.modelContextWindow;
  const defaultMaxTokens =
    opts.defaultMaxTokens ?? AGENT_RUNTIME_DEFAULTS.modelMaxTokens;
  const catalog = new Map<string, Model<Api>>();

  const registerModel = (modelKey: string): Model<Api> => {
    const existing = catalog.get(modelKey);
    if (existing) return existing;
    const base = piModelFromKey(modelKey);
    const model: Model<Api> = {
      ...base,
      provider: GLOWLOOM_PROVIDER_ID,
      contextWindow: base.contextWindow || defaultContextWindow,
      maxTokens: base.maxTokens || defaultMaxTokens,
    };
    catalog.set(modelKey, model);
    return model;
  };

  for (const key of opts.initialModelKeys ?? []) {
    registerModel(key);
  }

  const dispatch = (
    model: Model<Api>,
    transcript: TranscriptContext,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream => {
    const bindingCtx = resolveContext(model.id, options?.sessionId);
    const reasoningEffort =
      mapPiReasoning(options?.reasoning) ?? bindingCtx.reasoningEffort;
    const streamFn = createOrchestratorStreamFn(orchestrator, {
      identity: bindingCtx.identity,
      modelKey: model.id,
      runId: bindingCtx.runId,
      stepMs: bindingCtx.stepMs ?? defaultStepMs,
      ...(bindingCtx.chunkMs !== undefined
        ? {chunkMs: bindingCtx.chunkMs}
        : {}),
      streaming: true,
      ...(reasoningEffort ? {reasoningEffort} : {}),
      ...(bindingCtx.reasoningBudgetTokens !== undefined
        ? {reasoningBudgetTokens: bindingCtx.reasoningBudgetTokens}
        : {}),
    });
    const out = createAssistantMessageEventStream();
    void (async () => {
      try {
        const inner = await streamFn(model, transcript, options);
        for await (const event of inner) {
          out.push(event);
        }
      } catch (err: unknown) {
        out.push({
          type: 'error',
          reason: 'error',
          error: {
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
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
          },
        });
      } finally {
        out.end();
      }
    })();
    return out;
  };

  return {
    id: GLOWLOOM_PROVIDER_ID,
    name: 'Glowloom Gateway',
    auth: {
      apiKey: {
        name: 'Glowloom Gateway',
        resolve: async () => ({
          auth: {apiKey: 'glowloom-gateway-internal'},
          source: 'env',
        }),
      },
    },
    registerModel,
    getModels: () => [...catalog.values()],
    stream: (model, transcript, options) =>
      dispatch(model, transcript, options as SimpleStreamOptions | undefined),
    streamSimple: (model, transcript, options) =>
      dispatch(model, transcript, options),
  };
}
