import {Injectable} from '@nestjs/common';
import {createAnthropic} from '@ai-sdk/anthropic';
import {createGoogleGenerativeAI} from '@ai-sdk/google';
import {createOpenAI} from '@ai-sdk/openai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {wrapLanguageModel, type EmbeddingModel, type LanguageModel} from 'ai';
import {z} from 'zod';
import {createHarnessModelMiddleware} from './gateway.middleware.js';
import {HttpClientService} from '../../infrastructure/http/http-client.service.js';
import type {
  GatewayCandidateChannel,
  GatewayDispatchIdentity,
} from './gateway.types.js';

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

class ProviderHttpError extends Error {
  constructor(readonly statusCode: number) {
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

export interface CreateProviderModelOptions {
  parallelToolCalls?: boolean;
  candidate: GatewayCandidateChannel;
  identity: GatewayDispatchIdentity;
  timeoutMs?: number;
  reserveModelRequest?: () => Promise<{
    allowed: boolean;
    used: number;
    max: number;
  }>;
}

/**
 * Multi-provider Vercel AI SDK factory (Design 54 §4.4).
 *
 * Security & reliability invariants:
 * - Every outbound request routes through `HttpClientService.createControlledFetch`
 *   (HTTPS enforcement, SSRF/private IP blocking, `redirect: 'error'`, `traceparent`).
 * - API keys live strictly in per-call stack scope and are never cached or logged.
 * - SDK retries are disabled at orchestration call sites (`maxRetries: 0`).
 */
@Injectable()
export class ProviderFactoryService {
  constructor(private readonly httpClient: HttpClientService) {}

  createLanguageModel(options: CreateProviderModelOptions): LanguageModel {
    const {candidate, identity, timeoutMs, reserveModelRequest} = options;
    const controlledFetch = this.httpClient.createControlledFetch({
      allowPrivateNetwork: candidate.allowPrivateNetwork ?? false,
      ...(timeoutMs !== undefined ? {timeoutMs} : {}),
    });

    const fetchText: typeof controlledFetch = async (url, init) => {
      if (
        options.parallelToolCalls === undefined &&
        !candidate.upstreamProvider
      )
        return controlledFetch(url, init);
      if (typeof init?.body !== 'string')
        throw new PreSendProviderConfigurationError(
          'Expected a JSON tool request',
        );
      const payload = JSON.parse(init.body) as Record<string, unknown>;
      if (candidate.upstreamProvider) {
        if (
          candidate.baseUrl.replace(/\/$/, '') !==
            'https://ai-gateway.vercel.sh/v1' ||
          candidate.protocol !== 'openai-compatible'
        )
          throw new PreSendProviderConfigurationError(
            'Invalid pinned endpoint',
          );
        payload.providerOptions = {
          gateway: {only: [candidate.upstreamProvider]},
        };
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
          const existingChoice = payload.tool_choice;
          if (existingChoice !== 'none') {
            payload.parallel_tool_calls = options.parallelToolCalls;
          }
        }
      }
      return controlledFetch(url, {...init, body: JSON.stringify(payload)});
    };
    const headers: Record<string, string> = {
      ...candidate.extraHeaders,
    };

    let baseModel;
    switch (candidate.protocol) {
      case 'openai-chat':
        baseModel = createOpenAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: fetchText,
        }).chat(candidate.upstreamModelId);
        break;
      case 'openai-responses':
        baseModel = createOpenAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: fetchText,
        }).responses(candidate.upstreamModelId);
        break;
      case 'anthropic':
        baseModel = createAnthropic({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: fetchText,
        })(candidate.upstreamModelId);
        break;
      case 'google':
        baseModel = createGoogleGenerativeAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: fetchText,
        })(candidate.upstreamModelId);
        break;
      case 'openai-compatible':
      default:
        baseModel = createOpenAICompatible({
          name: candidate.providerId || 'glowloom-compatible',
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: fetchText,
          includeUsage: true,
          ...(candidate.textDriver === 'deepseek_chat_text_v1'
            ? {
                transformRequestBody: body => ({
                  ...body,
                  thinking: {type: 'disabled'},
                }),
              }
            : {}),
        }).chatModel(candidate.upstreamModelId);
        break;
    }

    return wrapLanguageModel({
      model: baseModel,
      middleware: createHarnessModelMiddleware({
        ...(identity.sessionId ? {sessionId: identity.sessionId} : {}),
        ...(reserveModelRequest ? {reserveModelRequest} : {}),
      }),
    });
  }

  createEmbeddingModel(options: {
    candidate: GatewayCandidateChannel;
    timeoutMs?: number;
    embeddingDimensions?: number;
    maxInputTokens?: number;
    embeddingInstruction?: string;
  }): EmbeddingModel {
    const {
      candidate,
      timeoutMs,
      embeddingDimensions,
      maxInputTokens,
      embeddingInstruction,
    } = options;
    const controlledFetch = this.httpClient.createControlledFetch({
      allowPrivateNetwork: candidate.allowPrivateNetwork ?? false,
      ...(timeoutMs !== undefined ? {timeoutMs} : {}),
    });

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
      return this.createArkEmbeddingModel({
        candidate,
        controlledFetch,
        dimensions: embeddingDimensions,
        maxInputTokens,
        instruction: embeddingInstruction,
        headers,
      });
    }

    switch (candidate.protocol) {
      case 'openai-chat':
      case 'openai-responses':
        return createOpenAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        }).textEmbeddingModel(candidate.upstreamModelId);
      case 'google':
        return createGoogleGenerativeAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        }).textEmbeddingModel(candidate.upstreamModelId);
      case 'openai-compatible':
      default:
        return createOpenAICompatible({
          name: candidate.providerId || 'glowloom-compatible',
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        }).textEmbeddingModel(candidate.upstreamModelId);
    }
  }

  private createArkEmbeddingModel(input: {
    candidate: GatewayCandidateChannel;
    controlledFetch: typeof globalThis.fetch;
    dimensions: number;
    maxInputTokens: number;
    instruction: string;
    headers: Record<string, string>;
  }): EmbeddingModel {
    const {
      candidate,
      controlledFetch,
      dimensions,
      maxInputTokens,
      instruction,
      headers,
    } = input;
    return {
      specificationVersion: 'v3',
      provider: candidate.providerId || 'ark',
      modelId: candidate.upstreamModelId,
      maxEmbeddingsPerCall: 1,
      supportsParallelCalls: false,
      async doEmbed({values, abortSignal}) {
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
        if (response.status !== 200)
          throw new ProviderHttpError(response.status);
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
        if (
          vector.length !== dimensions ||
          !Number.isFinite(norm) ||
          norm <= 0
        ) {
          throw new Error(
            'Ark embedding vector did not match the published dimensions',
          );
        }
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((value, name) => {
          responseHeaders[name] = value;
        });
        return {
          embeddings: [vector],
          usage: {tokens: parsed.data.usage.prompt_tokens},
          warnings: [],
          response: {
            headers: responseHeaders,
            body: {
              id: parsed.data.id,
              model: parsed.data.model,
              usage: parsed.data.usage,
            },
          },
        };
      },
    };
  }
}
