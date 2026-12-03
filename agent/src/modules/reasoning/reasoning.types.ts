import type { GatewayProtocol } from '../gateway/business-gateway.provider.js';
import type { SkillReasoningEffort } from '../skill/skill.types.js';

export type ReasoningEffort = SkillReasoningEffort;

export interface ReasoningPolicyInput {
  protocol: GatewayProtocol;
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
