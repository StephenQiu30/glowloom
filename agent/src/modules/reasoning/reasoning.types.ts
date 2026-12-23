import {z} from 'zod';

export const reasoningEffortSchema = z.enum(['none', 'low', 'medium', 'high']);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export interface ReasoningPolicyInput {
  effort: ReasoningEffort;
  budgetTokens?: number;
}
