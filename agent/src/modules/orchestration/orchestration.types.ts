import type {IntentDomain} from '../../common/intent.types.js';
export type {
  IntentDomain,
  IntentClassification,
  ExecutionComplexity,
  OrchestrationAuditSummary,
} from '../../common/intent.types.js';
import type {BudgetReservation} from '../../common/run-budget.types.js';
import type {GatewayDispatchIdentity} from '../gateway/gateway.types.js';

export type OrchestratorMode = 'auto' | 'rule_only' | 'off';

export type PlanStepKind =
  'retrieve' | 'reason' | 'tool' | 'delegate' | 'review' | 'approval';

export type PlanStepRole =
  | 'producer'
  | 'scriptwriter'
  | 'asset_director'
  | 'production'
  | 'continuity_reviewer';

export type PlanStepStatus =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface TaskPlanStep {
  /** Only trusted pipeline definitions can bind an exact Run Skill. */
  skillName?: string;
  /** Preserve explicit intent even if discovery removes every requested tool. */
  requiresCapability?: boolean;
  requiresWrite?: boolean;
  remoteReview?: true;
  stepId: string;
  title: string;
  kind: PlanStepKind;
  role: PlanStepRole;
  domain: IntentDomain;
  dependsOn: string[];
  allowedTools: string[];
  optional: boolean;
  goal: string;
  status: PlanStepStatus;
  /** A fallback or a conclusion derived from incomplete evidence. */
  degraded?: boolean;
  outputSummary?: string;
  errorCode?: string;
  durationMs?: number;
}

export interface TaskPlanSnapshot {
  planId: string;
  version: number;
  replanCount: number;
  steps: TaskPlanStep[];
}

export interface GatewayTextGenerator {
  generateText(input: {
    identity: GatewayDispatchIdentity;
    requestId: string;
    idempotencyKey: string;
    modelKey: string;
    systemPrompt?: string;
    messages: Array<{role: 'user' | 'assistant'; content: string}>;
    maxOutputTokens?: number;
    temperature?: number;
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
    purpose?: 'intent';
    reserveModelRequest?: () => Promise<BudgetReservation>;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    text: string;
    finishReason?: string;
    usage?: {source: 'provider_usage' | 'missing'; totalTokens: number};
  }>;
}

export function resolveOrchestratorMode(
  env: NodeJS.ProcessEnv = process.env,
): OrchestratorMode {
  const raw = env.GLOWLOOM_AGENT_ORCHESTRATOR_MODE?.trim().toLowerCase();
  if (raw === 'off' || raw === 'false') return 'off';
  if (raw === 'rule_only' || raw === 'rule') return 'rule_only';
  return 'auto';
}
