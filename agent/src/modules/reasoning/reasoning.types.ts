import type {AgentConfig} from '../../config/agent.config.js';
import {z} from 'zod';

export const reasoningEffortSchema = z.enum(['none', 'low', 'medium', 'high']);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

export interface ReasoningPolicyInput {
  protocol: AgentConfig['gatewayProtocol'];
  effort: ReasoningEffort;
  budgetTokens?: number;
  exposeSummary?: boolean;
}

export interface ProviderReasoningOptions {
  effort: ReasoningEffort;
  budgetTokens: number;
  exposeSummary: boolean;
  providerOptions: Record<string, Record<string, unknown>>;
}

export interface ReasoningBlock {
  text: string;
  providerMetadata?: Record<string, unknown>;
}

export interface ReasoningStreamDelta {
  type:
    | 'assistant.reasoning.start'
    | 'assistant.reasoning.delta'
    | 'assistant.reasoning.end';
  turnIndex: number;
  text?: string;
  reasoningTokens?: number;
}
