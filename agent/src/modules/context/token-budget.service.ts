import { Injectable } from '@nestjs/common';

export interface TokenBudgetConfig {
  contextWindow: number;
  reservedOutputTokens: number;
  reasoningBudgetTokens: number;
  safetyMarginTokens?: number;
  compactionThresholdRatio?: number;
}

export interface TokenBudgetPlan {
  contextWindow: number;
  availableInputTokens: number;
  reservedOutputTokens: number;
  reasoningBudgetTokens: number;
  safetyMarginTokens: number;
  compactionThresholdTokens: number;
}

const DEFAULT_CONTEXT_WINDOW = 128_000;

@Injectable()
export class TokenBudgetService {
  /**
   * Resolves a conservative context window size from a logical `modelKey`
   * instead of hardcoding a single global window across all models.
   */
  resolveContextWindow(modelKey?: string): number {
    const normalized = modelKey?.trim().toLowerCase() ?? '';
    if (!normalized) return DEFAULT_CONTEXT_WINDOW;
    if (normalized.includes('gemini')) return 1_000_000;
    if (normalized.includes('claude')) return 200_000;
    if (normalized.includes('gpt-5') || normalized.includes('gpt-6')) {
      return 256_000;
    }
    if (normalized.includes('o1') || normalized.includes('o3')) {
      return 200_000;
    }
    if (normalized.includes('doubao') || normalized.includes('seed')) {
      return 128_000;
    }
    if (normalized.includes('deepseek') || normalized.includes('qwen')) {
      return 128_000;
    }
    return DEFAULT_CONTEXT_WINDOW;
  }

  /**
   * Conservative token estimator suitable for mixed CJK + English + JSON payloads.
   * CJK characters are counted conservatively (~1 token per 1.5 chars); ASCII ~1 token per 4 chars.
   */
  estimateTokens(text: string): number {
    if (!text) return 0;
    let cjk = 0;
    let ascii = 0;
    for (const ch of text) {
      if (ch.codePointAt(0)! > 0x2e7f) cjk += 1;
      else ascii += 1;
    }
    return Math.ceil(cjk / 1.5 + ascii / 4);
  }

  /**
   * Truncates text at Unicode code-point boundaries to fit within `maxTokens`.
   */
  truncateToTokens(text: string, maxTokens: number): string {
    if (!text || maxTokens <= 0) return '';
    if (this.estimateTokens(text) <= maxTokens) return text;
    let cjk = 0;
    let ascii = 0;
    let out = '';
    for (const ch of text) {
      const nextCjk = ch.codePointAt(0)! > 0x2e7f ? cjk + 1 : cjk;
      const nextAscii = ch.codePointAt(0)! > 0x2e7f ? ascii : ascii + 1;
      if (Math.ceil(nextCjk / 1.5 + nextAscii / 4) > maxTokens) {
        break;
      }
      cjk = nextCjk;
      ascii = nextAscii;
      out += ch;
    }
    return out.trimEnd();
  }

  plan(config: TokenBudgetConfig): TokenBudgetPlan {
    const safetyMarginTokens = config.safetyMarginTokens ?? 1024;
    const availableInputTokens = Math.max(
      1024,
      config.contextWindow -
        config.reservedOutputTokens -
        config.reasoningBudgetTokens -
        safetyMarginTokens,
    );
    const ratio = config.compactionThresholdRatio ?? 0.78;
    const compactionThresholdTokens = Math.floor(availableInputTokens * ratio);

    return {
      contextWindow: config.contextWindow,
      availableInputTokens,
      reservedOutputTokens: config.reservedOutputTokens,
      reasoningBudgetTokens: config.reasoningBudgetTokens,
      safetyMarginTokens,
      compactionThresholdTokens,
    };
  }
}
