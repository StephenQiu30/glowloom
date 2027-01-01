import type {Logger} from 'pino';
import {Inject, Injectable, Optional} from '@nestjs/common';
import {GatewayCircuitService} from '@/modules/gateway/gateway-circuit.service.js';
import type {
  AssistantMessageEventStream,
  SimpleStreamOptions,
} from '@earendil-works/pi-ai';
import {z} from 'zod';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';
import {
  getTextDriverProfile,
  scriptResponseFormat,
} from '@/modules/gateway/text-driver-profile.helper.js';
import {
  extractRetryAfterFromHeaders,
  type UpstreamHttpFailure,
} from '@/modules/gateway/gateway-failure.adapter.js';
import type {
  GatewayCandidateChannel,
  GatewayDispatchIdentity,
  GatewayMessage,
  GatewayTextInput,
  GatewayToolSpec,
} from '@/modules/gateway/gateway.types.js';
import {
  buildPiModelForCandidate,
  mapReasoningEffortToPi,
  streamPiProvider,
  toPiTranscriptContext,
} from '@/modules/gateway/pi-ai-model.adapter.js';

const arkEmbeddingResponseSchema = z.object({
  id: z.string().min(1).max(256),
  model: z.string().min(1),
  data: z.object({embedding: z.array(z.number().finite()).min(1)}),
  usage: z.object({
    prompt_tokens: z.number().int().positive(),
    total_tokens: z.number().int().positive(),
    prompt_tokens_details: z.unknown().optional(),
  }),
});

const openaiEmbeddingResponseSchema = z.object({
  data: z.array(
    z.object({
      embedding: z.array(z.number().finite()).min(1),
      index: z.number().int().nonnegative().optional(),
    }),
  ),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      total_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

const googleBatchEmbeddingResponseSchema = z.object({
  embeddings: z.array(
    z.object({
      values: z.array(z.number().finite()).min(1),
    }),
  ),
});

export interface DirectEmbeddingResult {
  embeddings: number[][];
  usage: {tokens: number};
  responses?: Array<{body?: unknown}>;
}

class ProviderHttpError extends Error {
  readonly preFirstByte = true;
  constructor(
    readonly statusCode: number,
    readonly retryAfterMs?: number,
  ) {
    super(`Embedding provider returned HTTP ${statusCode}`);
  }
}

class PreSendProviderConfigurationError extends Error {
  readonly code = 'provider_connect_failed';

  constructor(message: string) {
    super(message);
  }
}

function readUsageBucket(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function validateArkTextUsage(details: unknown, promptTokens: number): void {
  if (details === undefined) return;
  if (
    typeof details !== 'object' ||
    details === null ||
    Array.isArray(details)
  ) {
    throw new Error('Ark embedding returned invalid token details');
  }
  const buckets = details as Record<string, unknown>;
  const textTokens = readUsageBucket(buckets.text_tokens);
  if (textTokens === undefined || textTokens !== promptTokens) {
    throw new Error('Ark embedding returned inconsistent text token usage');
  }
  for (const [name, rawCount] of Object.entries(buckets)) {
    if (name === 'text_tokens') continue;
    const count = readUsageBucket(rawCount);
    if (count !== 0) {
      throw new Error('Ark text embedding included non-text token usage');
    }
  }
}

export const GATEWAY_LOGGER = Symbol('GATEWAY_LOGGER');
export interface StreamPiTextOptions {
  candidate: GatewayCandidateChannel;
  identity: GatewayDispatchIdentity;
  systemPrompt?: string;
  messages: readonly GatewayMessage[];
  tools?: readonly GatewayToolSpec[];
  maxOutputTokens?: number;
  temperature?: number;
  sampling?: GatewayTextInput['sampling'];
  parallelToolCalls?: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onResponse?: SimpleStreamOptions['onResponse'];
  onProviderStreamEvent?: SimpleStreamOptions['onProviderStreamEvent'];
  onTransportError?: (error: unknown) => void;
  onHttpFailure?: (failure: UpstreamHttpFailure) => void;
  reserveModelRequest?: () => Promise<{
    allowed: boolean;
    used: number;
    max: number;
  }>;
}

/**
 * Multi-provider `@earendil-works/pi-ai` + controlled-HTTP factory (Design 54 §4.4).
 *
 * Security & reliability invariants:
 * - Every outbound request routes through `HttpClientService.createControlledFetch`
 *   (HTTPS enforcement, SSRF/private IP blocking, `redirect: 'error'`, `traceparent`).
 * - API keys live strictly in per-call stack scope and are never cached or logged.
 * - Client-side retries are disabled (`maxRetries: 0`); single retry authority lives
 *   in `GatewayOrchestratorService`.
 */
@Injectable()
export class ProviderFactoryService {
  constructor(
    private readonly httpClient: HttpClientService,
    @Optional() private readonly circuits?: GatewayCircuitService,
    @Optional()
    @Inject(GATEWAY_LOGGER)
    private readonly logger?: Pick<Logger, 'info'>,
  ) {}

  async streamText(
    options: StreamPiTextOptions,
  ): Promise<AssistantMessageEventStream> {
    const {candidate, identity, timeoutMs, reserveModelRequest} = options;
    if (reserveModelRequest) {
      const budget = await reserveModelRequest();
      if (!budget.allowed) {
        throw new Error(
          `model_request_budget_exhausted (${budget.used}/${budget.max})`,
        );
      }
    }

    const send = this.httpClient.createControlledFetch({
      allowPrivateNetwork: candidate.allowPrivateNetwork ?? false,
      ...(timeoutMs !== undefined ? {timeoutMs} : {}),
    });
    const baseControlledFetch =
      this.circuits?.protect(
        candidate.baseUrl,
        'text:' + candidate.protocol,
        send,
      ) ?? send;
    const controlledFetch: typeof baseControlledFetch = async (url, init) => {
      try {
        const resp = await baseControlledFetch(url, init);
        if (resp.status >= 400) {
          const retryAfterMs = extractRetryAfterFromHeaders(resp.headers);
          options.onHttpFailure?.({
            statusCode: resp.status,
            ...(retryAfterMs !== undefined ? {retryAfterMs} : {}),
            preFirstByte: true,
          });
        }
        return resp;
      } catch (error: unknown) {
        options.onTransportError?.(error);
        throw error;
      }
    };

    const model = buildPiModelForCandidate(candidate);
    const context = toPiTranscriptContext({
      model,
      ...(options.systemPrompt ? {systemPrompt: options.systemPrompt} : {}),
      messages: options.messages,
      ...(options.tools ? {tools: options.tools} : {}),
    });

    const piReasoning = mapReasoningEffortToPi(options.reasoningEffort);
    const thinkingBudgets =
      piReasoning &&
      options.reasoningBudgetTokens !== undefined &&
      options.reasoningBudgetTokens > 0
        ? {[piReasoning]: options.reasoningBudgetTokens}
        : undefined;

    const streamOptions: SimpleStreamOptions = {
      apiKey: candidate.apiKey,
      fetch: controlledFetch,
      maxRetries: 0,
      ...(candidate.extraHeaders ? {headers: candidate.extraHeaders} : {}),
      ...(identity.sessionId ? {sessionId: identity.sessionId} : {}),
      ...(options.temperature !== undefined
        ? {temperature: options.temperature}
        : {}),
      ...(options.maxOutputTokens !== undefined
        ? {maxTokens: options.maxOutputTokens}
        : {}),
      ...(piReasoning ? {reasoning: piReasoning} : {}),
      ...(thinkingBudgets ? {thinkingBudgets} : {}),
      ...(timeoutMs !== undefined ? {timeoutMs} : {}),
      ...(options.signal ? {signal: options.signal} : {}),
      ...(options.onResponse ? {onResponse: options.onResponse} : {}),
      ...(options.onProviderStreamEvent
        ? {onProviderStreamEvent: options.onProviderStreamEvent}
        : {}),
      onPayload: rawPayload => {
        if (!rawPayload || typeof rawPayload !== 'object') return rawPayload;
        const payload = {...(rawPayload as Record<string, unknown>)};
        const driverProfile = getTextDriverProfile(candidate.textDriver);
        if (driverProfile) {
          Object.assign(payload, driverProfile.payloadDefaults);
        }
        if (options.sampling) {
          const s = options.sampling;
          if (
            s.responseProfile &&
            !options.tools?.length &&
            !s.toolChoice &&
            (candidate.protocol === 'openai-compatible' ||
              candidate.protocol === 'openai-chat')
          ) {
            const format = scriptResponseFormat(
              driverProfile,
              candidate.upstreamModelId,
              s.responseProfile,
              s.reviewLabels,
            );
            if (format) {
              payload.response_format = format;
              // Correlate the prepared format with the attempt ledger. Only
              // log protocol metadata, never the prompt, schema or answer.
              this.logger?.info(
                {
                  attemptId: candidate.authorizedAttemptId,
                  profile: format.json_schema.name,
                  format: format.type,
                  strict: format.json_schema.strict,
                  ...(s.reviewLabels
                    ? {reviewLabelCount: s.reviewLabels.length}
                    : {}),
                },
                'script_response_format_prepared',
              );
            }
          }
          if (candidate.protocol === 'google') {
            const genCfg = {
              ...((payload.generationConfig as Record<string, unknown>) ?? {}),
            };
            if (s.topP !== undefined) genCfg.topP = s.topP;
            if (s.stopSequences?.length) genCfg.stopSequences = s.stopSequences;
            if (Object.keys(genCfg).length > 0) {
              payload.generationConfig = genCfg;
            }
          } else if (candidate.protocol === 'anthropic') {
            if (s.topP !== undefined) payload.top_p = s.topP;
            if (s.stopSequences?.length)
              payload.stop_sequences = s.stopSequences;
          } else {
            if (s.topP !== undefined) payload.top_p = s.topP;
            if (s.seed !== undefined) payload.seed = s.seed;
            if (s.frequencyPenalty !== undefined)
              payload.frequency_penalty = s.frequencyPenalty;
            if (s.presencePenalty !== undefined)
              payload.presence_penalty = s.presencePenalty;
            if (s.stopSequences?.length) payload.stop = s.stopSequences;
          }
          if (s.toolChoice) {
            if (typeof s.toolChoice === 'string') {
              payload.tool_choice =
                candidate.protocol === 'anthropic'
                  ? s.toolChoice === 'required'
                    ? {type: 'any'}
                    : {type: s.toolChoice}
                  : s.toolChoice;
            } else {
              payload.tool_choice =
                candidate.protocol === 'anthropic'
                  ? {type: 'tool', name: s.toolChoice.toolName}
                  : {
                      type: 'function',
                      function: {name: s.toolChoice.toolName},
                    };
            }
          }
        }
        if (options.parallelToolCalls !== undefined) {
          const hasTools =
            Array.isArray(payload.tools) && payload.tools.length > 0;
          if (hasTools && candidate.protocol === 'anthropic') {
            const existingChoice = payload.tool_choice as
              {type?: string} | undefined;
            if (existingChoice?.type !== 'none') {
              payload.tool_choice = {
                ...(existingChoice ?? {type: 'auto'}),
                disable_parallel_tool_use: !options.parallelToolCalls,
              };
            }
          } else if (hasTools && candidate.protocol !== 'google') {
            if (payload.tool_choice !== 'none') {
              payload.parallel_tool_calls = options.parallelToolCalls;
            }
          }
        }
        return payload;
      },
    };

    return streamPiProvider(model, context, streamOptions);
  }

  async embedValues(options: {
    candidate: GatewayCandidateChannel;
    values: readonly string[];
    timeoutMs?: number;
    embeddingDimensions?: number;
    maxInputTokens?: number;
    embeddingInstruction?: string;
    abortSignal?: AbortSignal;
  }): Promise<DirectEmbeddingResult> {
    const {
      candidate,
      values,
      timeoutMs,
      embeddingDimensions,
      maxInputTokens,
      embeddingInstruction,
      abortSignal,
    } = options;
    const send = this.httpClient.createControlledFetch({
      allowPrivateNetwork: candidate.allowPrivateNetwork ?? false,
      ...(timeoutMs !== undefined ? {timeoutMs} : {}),
    });
    const controlledFetch =
      this.circuits?.protect(
        candidate.baseUrl,
        'embedding:' + candidate.protocol,
        send,
      ) ?? send;

    const headers: Record<string, string> = {
      ...candidate.extraHeaders,
    };

    if (candidate.protocol === 'ark-embedding') {
      if (
        embeddingDimensions === undefined ||
        embeddingDimensions < 1 ||
        maxInputTokens === undefined ||
        maxInputTokens < 1 ||
        !embeddingInstruction?.trim()
      ) {
        throw new PreSendProviderConfigurationError(
          'Go embedding plan omitted the Ark model contract',
        );
      }
      return this.runArkEmbedding({
        candidate,
        controlledFetch,
        values,
        dimensions: embeddingDimensions,
        maxInputTokens,
        instruction: embeddingInstruction,
        headers,
        ...(abortSignal ? {abortSignal} : {}),
      });
    }

    if (candidate.protocol === 'google') {
      const baseUrl = candidate.baseUrl.replace(/\/+$/, '');
      const modelPath = candidate.upstreamModelId.startsWith('models/')
        ? candidate.upstreamModelId
        : `models/${candidate.upstreamModelId}`;
      const response = await controlledFetch(
        `${baseUrl}/${modelPath}:batchEmbedContents`,
        {
          method: 'POST',
          headers: {
            ...headers,
            'x-goog-api-key': candidate.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requests: values.map(text => ({
              model: modelPath,
              content: {parts: [{text}]},
            })),
          }),
          ...(abortSignal ? {signal: abortSignal} : {}),
        },
      );
      const body = await response.text();
      if (!response.ok) {
        throw new ProviderHttpError(
          response.status,
          extractRetryAfterFromHeaders(response.headers),
        );
      }
      const parsed = googleBatchEmbeddingResponseSchema.parse(JSON.parse(body));
      const estimatedTokens = Math.max(
        1,
        Math.ceil(values.reduce((sum, v) => sum + v.length, 0) / 4),
      );
      return {
        embeddings: parsed.embeddings.map(item => item.values),
        usage: {tokens: estimatedTokens},
      };
    }

    const response = await controlledFetch(
      `${candidate.baseUrl.replace(/\/+$/, '')}/embeddings`,
      {
        method: 'POST',
        headers: {
          ...headers,
          Authorization: `Bearer ${candidate.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: candidate.upstreamModelId,
          input: [...values],
        }),
        ...(abortSignal ? {signal: abortSignal} : {}),
      },
    );
    const body = await response.text();
    if (!response.ok) {
      throw new ProviderHttpError(
        response.status,
        extractRetryAfterFromHeaders(response.headers),
      );
    }
    const parsed = openaiEmbeddingResponseSchema.parse(JSON.parse(body));
    const ordered = [...parsed.data].sort(
      (a, b) => (a.index ?? 0) - (b.index ?? 0),
    );
    const tokens =
      parsed.usage?.prompt_tokens ?? parsed.usage?.total_tokens ?? 0;
    return {
      embeddings: ordered.map(item => item.embedding),
      usage: {tokens},
    };
  }

  private async runArkEmbedding(input: {
    candidate: GatewayCandidateChannel;
    controlledFetch: typeof globalThis.fetch;
    values: readonly string[];
    dimensions: number;
    maxInputTokens: number;
    instruction: string;
    headers: Record<string, string>;
    abortSignal?: AbortSignal;
  }): Promise<DirectEmbeddingResult> {
    const {
      candidate,
      controlledFetch,
      values,
      dimensions,
      maxInputTokens,
      instruction,
      headers,
      abortSignal,
    } = input;
    if (values.length !== 1 || !values[0]?.trim()) {
      throw new PreSendProviderConfigurationError(
        'Ark embedding accepts exactly one non-empty text value',
      );
    }
    const response = await controlledFetch(
      `${candidate.baseUrl.replace(/\/+$/, '')}/embeddings/multimodal`,
      {
        method: 'POST',
        headers: {
          ...headers,
          Authorization: `Bearer ${candidate.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: candidate.upstreamModelId,
          instructions: instruction,
          dimensions,
          encoding_format: 'float',
          input: [{type: 'text', text: values[0]}],
        }),
        ...(abortSignal ? {signal: abortSignal} : {}),
      },
    );
    const body = await response.text();
    if (response.status !== 200) {
      throw new ProviderHttpError(
        response.status,
        extractRetryAfterFromHeaders(response.headers),
      );
    }
    if (body.length > 128 * 1024) {
      throw new Error('Ark embedding response exceeded the size limit');
    }
    const parsed = arkEmbeddingResponseSchema.safeParse(JSON.parse(body));
    if (
      !parsed.success ||
      parsed.data.model !== candidate.upstreamModelId ||
      parsed.data.usage.prompt_tokens !== parsed.data.usage.total_tokens ||
      parsed.data.usage.prompt_tokens > maxInputTokens
    ) {
      throw new Error(
        'Ark embedding response did not match the published model contract',
      );
    }
    validateArkTextUsage(
      parsed.data.usage.prompt_tokens_details,
      parsed.data.usage.prompt_tokens,
    );
    const vector = parsed.data.data.embedding;
    const norm = vector.reduce((sum, value) => sum + value * value, 0);
    if (vector.length !== dimensions || !Number.isFinite(norm) || norm <= 0) {
      throw new Error(
        'Ark embedding vector did not match the published dimensions',
      );
    }
    return {
      embeddings: [vector],
      usage: {tokens: parsed.data.usage.prompt_tokens},
      responses: [
        {
          body: {
            id: parsed.data.id,
            model: parsed.data.model,
            usage: parsed.data.usage,
          },
        },
      ],
    };
  }
}
