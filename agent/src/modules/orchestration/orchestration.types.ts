import type {BudgetReservation} from './run-budget.types.js';
import type {GatewayDispatchIdentity} from '../gateway/gateway.types.js';

export type OrchestratorMode = 'auto' | 'rule_only' | 'off';

export type IntentDomain =
  | 'qa_chat'
  | 'knowledge_research'
  | 'canvas_design'
  | 'script_creation'
  | 'media_generation'
  | 'memory_preference'
  | 'composite_workflow';

export type ExecutionComplexity = 'direct' | 'tool_loop' | 'planned_dag';

export interface IntentClassification {
  primaryDomain: IntentDomain;
  secondaryDomains: IntentDomain[];
  complexity: ExecutionComplexity;
  confidence: number;
  source: 'explicit' | 'rule' | 'llm';
  recommendedSkills: string[];
  needsClarification: boolean;
  clarificationQuestion?: string;
  missingSlots: string[];
  rationale: string;
}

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

export interface OrchestrationAuditSummary {
  intent: {
    primaryDomain: IntentDomain;
    secondaryDomains: IntentDomain[];
    complexity: ExecutionComplexity;
    confidence: number;
    source: IntentClassification['source'];
    recommendedSkills: string[];
    needsClarification: boolean;
  };
  taskPlanId?: string;
  planStepCount?: number;
  replanCount?: number;
  prunedToolCount?: number;
  exposedToolCount?: number;
  criticAdjusted?: boolean;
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
  }): Promise<{text: string; finishReason?: string}>;
}

export function resolveOrchestratorMode(
  env: NodeJS.ProcessEnv = process.env,
): OrchestratorMode {
  const raw = env.GLOWLOOM_AGENT_ORCHESTRATOR_MODE?.trim().toLowerCase();
  if (raw === 'off' || raw === 'false') return 'off';
  if (raw === 'rule_only' || raw === 'rule') return 'rule_only';
  return 'auto';
}
