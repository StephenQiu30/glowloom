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

@Injectable()
export class TokenBudgetService {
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
