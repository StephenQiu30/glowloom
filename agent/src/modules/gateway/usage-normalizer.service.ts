import { Injectable } from '@nestjs/common';
import type { GatewayNormalizedUsage } from './gateway.types.js';

function nonNegativeInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  return 0;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/**
 * Normalizes Vercel AI SDK v7 usage payloads across OpenAI, Anthropic, Google,
 * and OpenAI-Compatible providers into canonical billing-safe token counters.
 * Missing terminal usage is explicitly flagged (`source: 'missing'`) and never
 * silently settled as zero.
 */
@Injectable()
export class UsageNormalizerService {
  normalizeLanguageUsage(
    rawUsage: unknown,
    providerMetadata?: unknown,
  ): {
    normalized: GatewayNormalizedUsage;
    rawRecord: Record<string, unknown>;
  } {
    const raw = asRecord(rawUsage);
    const meta = asRecord(providerMetadata);
    const inputDetails = asRecord(raw.inputTokenDetails);
    const outputDetails = asRecord(raw.outputTokenDetails);

    const hasInput =
      typeof raw.inputTokens === 'number' ||
      typeof raw.promptTokens === 'number';
    const hasOutput =
      typeof raw.outputTokens === 'number' ||
      typeof raw.completionTokens === 'number';

    if (!hasInput && !hasOutput) {
      return {
        normalized: {
          inputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          source: 'missing',
        },
        rawRecord: raw,
      };
    }

    const inputTokens = nonNegativeInt(raw.inputTokens ?? raw.promptTokens);
    const outputTokens = nonNegativeInt(
      raw.outputTokens ?? raw.completionTokens,
    );

    const anthropicMeta = asRecord(meta.anthropic);
    const cachedInputTokens = nonNegativeInt(
      inputDetails.cacheReadTokens ??
        raw.cachedInputTokens ??
        anthropicMeta.cacheReadInputTokens,
    );
    const cacheWriteTokens = nonNegativeInt(
      inputDetails.cacheWriteTokens ?? anthropicMeta.cacheCreationInputTokens,
    );
    const reasoningTokens = nonNegativeInt(
      outputDetails.reasoningTokens ?? raw.reasoningTokens,
    );

    const totalTokens =
      typeof raw.totalTokens === 'number' &&
      Number.isFinite(raw.totalTokens) &&
      raw.totalTokens >= 0
        ? Math.trunc(raw.totalTokens)
        : inputTokens + outputTokens;

    return {
      normalized: {
        inputTokens,
        cachedInputTokens,
        cacheWriteTokens,
        outputTokens,
        reasoningTokens,
        totalTokens,
        source: 'provider_usage',
      },
      rawRecord: raw,
    };
  }

  normalizeEmbeddingUsage(rawUsage: unknown): {
    normalized: GatewayNormalizedUsage;
    rawRecord: Record<string, unknown>;
  } {
    const raw = asRecord(rawUsage);
    const tokens = nonNegativeInt(raw.tokens ?? raw.inputTokens);
    if (typeof raw.tokens !== 'number' && typeof raw.inputTokens !== 'number') {
      return {
        normalized: {
          inputTokens: 0,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          source: 'missing',
        },
        rawRecord: raw,
      };
    }
    return {
      normalized: {
        inputTokens: tokens,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: tokens,
        source: 'provider_usage',
      },
      rawRecord: raw,
    };
  }

  missingUsage(): GatewayNormalizedUsage {
    return {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      source: 'missing',
    };
  }
}
