import {Injectable} from '@nestjs/common';
import type {Usage as PiUsage} from '@earendil-works/pi-ai';
import {z} from 'zod';
import type {GatewayNormalizedUsage} from '@/modules/gateway/gateway.types.js';

// Live Pi responses and legacy snapshots must use the same final counters.
// Cache buckets are portions of input, reasoning is part of output.
const tokenCount = z.int().nonnegative();
export const providerAnswerUsage = z
  .object({
    source: z.literal('provider_usage'),
    inputTokens: tokenCount.positive(),
    cachedInputTokens: tokenCount,
    cacheWriteTokens: tokenCount,
    outputTokens: tokenCount,
    reasoningTokens: tokenCount.default(0),
    totalTokens: tokenCount,
  })
  .refine(
    u =>
      u.inputTokens + u.outputTokens === u.totalTokens &&
      u.cachedInputTokens + u.cacheWriteTokens <= u.inputTokens &&
      u.reasoningTokens <= u.outputTokens,
  );

// Pi accounts for uncached input separately. A missing receipt has no
// measured input and must not inherit possibly conflicting SDK counters.
export function piAnswerUsage(
  receipt?: GatewayNormalizedUsage,
  cost?: PiUsage['cost'],
): PiUsage {
  const usage = providerAnswerUsage.safeParse(receipt).data;
  return {
    input: usage
      ? usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens
      : 0,
    output: usage?.outputTokens ?? 0,
    cacheRead: usage?.cachedInputTokens ?? 0,
    cacheWrite: usage?.cacheWriteTokens ?? 0,
    ...(usage?.reasoningTokens ? {reasoning: usage.reasoningTokens} : {}),
    totalTokens: usage?.totalTokens ?? 0,
    cost: cost ?? {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
  };
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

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

// Capture only metering fields, never messages, tool arguments or raw chunks.
// The SDK can synthesize zeros for absent counters. A published Standard
// contract requires an actual receipt with the tier that was used.
export class OpenAIChatReceipt {
  private providerId?: string;
  private model?: string;
  private tier?: string;
  private usage?: Record<string, unknown>;
  private conflict = false;

  constructor(
    readonly deepSeek = false,
    readonly ark = false,
  ) {}

  observe(value: unknown): void {
    const chunk = asRecord(value);
    if (
      typeof chunk.id !== 'string' ||
      !chunk.id ||
      typeof chunk.model !== 'string' ||
      !/^[a-zA-Z0-9._-]{1,128}$/.test(chunk.model) ||
      (this.model && chunk.model !== this.model) ||
      (this.providerId && chunk.id !== this.providerId)
    ) {
      this.conflict = true;
      return;
    }
    this.providerId = chunk.id;
    this.model = chunk.model;
    if (chunk.service_tier !== null && chunk.service_tier !== undefined) {
      if (chunk.service_tier !== 'default') this.conflict = true;
      else this.tier = 'default';
    }
    if (chunk.usage === null || chunk.usage === undefined) return;
    if (this.usage) this.conflict = true;
    this.usage = asRecord(chunk.usage);
  }

  read(id: string | undefined, normalizer: UsageNormalizerService) {
    const u = this.usage ?? {};
    const input = asRecord(u.prompt_tokens_details);
    const output = asRecord(u.completion_tokens_details);
    const count = (value: unknown) => (isTokenCount(value) ? value : null);
    // Direct DeepSeek reports hit and miss separately, both included in
    // prompt_tokens. Never infer a missing cache counter from SDK defaults.
    const cached = this.deepSeek
      ? u.prompt_cache_hit_tokens
      : input.cached_tokens;
    const missed = u.prompt_cache_miss_tokens;
    const write = input.cache_write_tokens ?? 0;
    const reasoning = output.reasoning_tokens ?? 0;
    const supportsTieredCounters = !this.deepSeek && !this.ark;
    const rawRecord: Record<string, unknown> = {
      model: this.model,
      service_tier: this.tier,
      prompt_tokens: count(u.prompt_tokens),
      cached_tokens: count(cached),
      ...(supportsTieredCounters && input.cache_write_tokens !== undefined
        ? {cache_write_tokens: count(write)}
        : {}),
      ...(this.deepSeek ? {cache_miss_tokens: count(missed)} : {}),
      completion_tokens: count(u.completion_tokens),
      total_tokens: count(u.total_tokens),
    };
    if (
      this.conflict ||
      !id ||
      this.providerId !== id ||
      (!this.deepSeek && !this.ark && this.tier !== 'default') ||
      !isTokenCount(u.prompt_tokens) ||
      u.prompt_tokens === 0 ||
      !isTokenCount(u.total_tokens) ||
      !isTokenCount(cached) ||
      !isTokenCount(u.completion_tokens) ||
      u.total_tokens !== u.prompt_tokens + u.completion_tokens ||
      (this.deepSeek &&
        (!isTokenCount(missed) ||
          cached + missed !== u.prompt_tokens ||
          (input.cached_tokens !== undefined &&
            input.cached_tokens !== cached))) ||
      !isTokenCount(write) ||
      !isTokenCount(reasoning) ||
      reasoning > u.completion_tokens ||
      cached + write > u.prompt_tokens ||
      (!supportsTieredCounters && (write !== 0 || reasoning !== 0))
    ) {
      return {normalized: normalizer.missingUsage(), rawRecord};
    }
    const {normalized} = normalizer.normalizeLanguageUsage({
      inputTokens: u.prompt_tokens,
      cachedInputTokens: cached,
      inputTokenDetails: {cacheReadTokens: cached, cacheWriteTokens: write},
      outputTokens: u.completion_tokens,
      outputTokenDetails: {reasoningTokens: reasoning},
      totalTokens: u.total_tokens,
    });
    return {normalized, rawRecord};
  }
}

/**
 * Normalizes LLM usage payloads across OpenAI, Anthropic, Google,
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

    const inputTokens = raw.inputTokens ?? raw.promptTokens;
    const outputTokens = raw.outputTokens ?? raw.completionTokens;
    const anthropicMeta = asRecord(meta.anthropic);
    const cachedInputTokens =
      inputDetails.cacheReadTokens ??
      raw.cachedInputTokens ??
      anthropicMeta.cacheReadInputTokens ??
      0;
    const cacheWriteTokens =
      inputDetails.cacheWriteTokens ??
      anthropicMeta.cacheCreationInputTokens ??
      0;
    const reasoningTokens =
      outputDetails.reasoningTokens ?? raw.reasoningTokens ?? 0;

    // Both totals are required, even if one is explicitly zero. Never
    // truncate fractional evidence or turn a missing bucket into a free one.
    if (
      !isTokenCount(inputTokens) ||
      !isTokenCount(outputTokens) ||
      !isTokenCount(cachedInputTokens) ||
      !isTokenCount(cacheWriteTokens) ||
      !isTokenCount(reasoningTokens) ||
      cachedInputTokens + cacheWriteTokens > inputTokens ||
      reasoningTokens > outputTokens ||
      !Number.isSafeInteger(inputTokens + outputTokens) ||
      (raw.totalTokens !== undefined &&
        raw.totalTokens !== inputTokens + outputTokens)
    ) {
      return {normalized: this.missingUsage(), rawRecord: raw};
    }
    const totalTokens = inputTokens + outputTokens;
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
