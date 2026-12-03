import { Injectable } from '@nestjs/common';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { wrapLanguageModel, type EmbeddingModel, type LanguageModel } from 'ai';
import { createHarnessModelMiddleware } from '../../business/model-middleware.js';
import { HttpClientService } from '../../infrastructure/http/http-client.service.js';
import type {
  GatewayCandidateChannel,
  GatewayDispatchIdentity,
} from './gateway.types.js';

export interface CreateProviderModelOptions {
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
    const { candidate, identity, timeoutMs, reserveModelRequest } = options;
    const controlledFetch = this.httpClient.createControlledFetch({
      allowPrivateNetwork: candidate.allowPrivateNetwork ?? false,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });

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
          fetch: controlledFetch,
        }).chat(candidate.upstreamModelId);
        break;
      case 'openai-responses':
        baseModel = createOpenAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        }).responses(candidate.upstreamModelId);
        break;
      case 'anthropic':
        baseModel = createAnthropic({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        })(candidate.upstreamModelId);
        break;
      case 'google':
        baseModel = createGoogleGenerativeAI({
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        })(candidate.upstreamModelId);
        break;
      case 'openai-compatible':
      default:
        baseModel = createOpenAICompatible({
          name: candidate.providerId || 'glowloom-compatible',
          baseURL: candidate.baseUrl,
          apiKey: candidate.apiKey,
          headers,
          fetch: controlledFetch,
        }).chatModel(candidate.upstreamModelId);
        break;
    }

    return wrapLanguageModel({
      model: baseModel,
      middleware: createHarnessModelMiddleware({
        ...(identity.sessionId ? { sessionId: identity.sessionId } : {}),
        ...(reserveModelRequest ? { reserveModelRequest } : {}),
      }),
    });
  }

  createEmbeddingModel(options: {
    candidate: GatewayCandidateChannel;
    timeoutMs?: number;
  }): EmbeddingModel {
    const { candidate, timeoutMs } = options;
    const controlledFetch = this.httpClient.createControlledFetch({
      allowPrivateNetwork: candidate.allowPrivateNetwork ?? false,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });

    const headers: Record<string, string> = {
      ...candidate.extraHeaders,
    };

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
}
