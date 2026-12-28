import {Injectable} from '@nestjs/common';
import type {
  ReasoningEffort,
  ReasoningPolicyInput,
} from '@/modules/reasoning/reasoning.types.js';

const DEFAULT_BUDGET_BY_EFFORT: Record<ReasoningEffort, number> = {
  none: 0,
  low: 1024,
  medium: 4096,
  high: 10240,
};

// Pi maps effort and thinkingBudgets to the protocol of the channel actually
// selected at dispatch. The product only owns the token ceiling.
@Injectable()
export class ReasoningPolicyService {
  resolve({effort, budgetTokens}: ReasoningPolicyInput) {
    return {
      effort,
      budgetTokens:
        effort === 'none'
          ? 0
          : Math.max(256, budgetTokens ?? DEFAULT_BUDGET_BY_EFFORT[effort]),
    };
  }
}
