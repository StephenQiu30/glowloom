import { Injectable } from '@nestjs/common';
import type {
  ProviderReasoningOptions,
  ReasoningEffort,
  ReasoningPolicyInput,
} from './reasoning.types.js';

const DEFAULT_BUDGET_BY_EFFORT: Record<ReasoningEffort, number> = {
  none: 0,
  low: 1024,
  medium: 4096,
  high: 10240,
};

/**
 * Translates unified Glowloom reasoning policy (`effort`, `budgetTokens`)
 * into official Vercel AI SDK `providerOptions` across Anthropic, OpenAI,
 * Google Gemini, and OpenAI-compatible reasoning models.
 */
@Injectable()
export class ReasoningPolicyService {
  resolve(input: ReasoningPolicyInput): ProviderReasoningOptions {
    const budgetTokens =
      input.effort === 'none'
        ? 0
        : Math.max(
            256,
            input.budgetTokens ?? DEFAULT_BUDGET_BY_EFFORT[input.effort],
          );
    const exposeSummary = input.exposeSummary ?? input.effort !== 'none';

    if (input.effort === 'none') {
      return {
        effort: 'none',
        budgetTokens: 0,
        exposeSummary: false,
        providerOptions: {},
      };
    }

    switch (input.protocol) {
      case 'anthropic':
        return {
          effort: input.effort,
          budgetTokens,
          exposeSummary,
          providerOptions: {
            anthropic: {
              thinking: { type: 'enabled', budgetTokens },
            },
          },
        };
      case 'openai-responses':
      case 'openai':
        return {
          effort: input.effort,
          budgetTokens,
          exposeSummary,
          providerOptions: {
            openai: {
              reasoningEffort: input.effort,
              ...(exposeSummary ? { reasoningSummary: 'auto' } : {}),
            },
          },
        };
      case 'google':
        return {
          effort: input.effort,
          budgetTokens,
          exposeSummary,
          providerOptions: {
            google: {
              thinkingConfig: {
                thinkingBudget: budgetTokens,
                includeThoughts: exposeSummary,
              },
            },
          },
        };
      case 'openai-compatible':
      default:
        return {
          effort: input.effort,
          budgetTokens,
          exposeSummary,
          providerOptions: {
            openaiCompatible: {
              reasoningEffort: input.effort,
            },
          },
        };
    }
  }
}
