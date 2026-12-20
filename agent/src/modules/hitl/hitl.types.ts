import {z} from 'zod';
import {isBillableTool} from '../tool-calling/billable-tool.policy.js';
import type {TaskPlanSnapshot} from '../orchestration/orchestration.types.js';

export const interruptKindSchema = z.enum([
  'clarification',
  'plan_review',
  'action_approval',
  'checkpoint_handoff',
]);
export type InterruptKind = z.infer<typeof interruptKindSchema>;

export const interruptStatusSchema = z.enum([
  'pending',
  'resolved',
  'expired',
  'cancelled',
]);
export type InterruptStatus = z.infer<typeof interruptStatusSchema>;

export const interruptActionSchema = z.enum([
  'approve',
  'edit',
  'provide_input',
  'reject_with_feedback',
  'cancel',
]);
export type InterruptAction = z.infer<typeof interruptActionSchema>;

export const hitlModeSchema = z.enum(['strict', 'balanced', 'autonomous']);
export type HitlMode = z.infer<typeof hitlModeSchema>;

export const hitlScopeTypeSchema = z.enum(['global', 'project', 'session']);
export type HitlScopeType = z.infer<typeof hitlScopeTypeSchema>;

/**
 * Tier 2 hard-guardrail tools that can NEVER be placed in `autoApproveToolNames`
 * or bypassed under any HitlMode (including `autonomous`), per Design 58 §1.3 & BR-AGOV-01.
 */
export const TIER2_PROTECTED_TOOLS: ReadonlySet<string> = new Set([
  'operation_propose',
  'operation_batch_propose',
  'operation_confirm',
  'operation_batch_confirm',
  'shot_delivery_propose',
  'shot_delivery_create',
  'project_delete',
  'canvas_delete',
  'media_delete',
  'media_purge',
]);

export function canonicalHitlToolName(name: string): string {
  return name.trim().replace(/^glowloom_/, '');
}

export function isTier2ProtectedTool(
  toolName: string,
  effect?: 'read' | 'write' | 'billable',
  reversible?: boolean,
): boolean {
  const canonical = canonicalHitlToolName(toolName);
  if (TIER2_PROTECTED_TOOLS.has(canonical) || isBillableTool(canonical))
    return true;
  if (effect === 'billable') return true;
  return (
    (effect === 'write' && reversible === false) ||
    /(^|_)(delete|remove|purge|destroy|publish|overwrite)(_|$)/i.test(canonical)
  );
}

export interface InterruptFieldOption {
  value: string;
  label: string;
  description?: string;
}

export interface InterruptFieldSpec {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'number' | 'boolean' | 'steps';
  required?: boolean;
  defaultValue?: unknown;
  options?: InterruptFieldOption[];
  placeholder?: string;
}

export interface InterruptSchemaSpec {
  fields?: InterruptFieldSpec[];
  editableSteps?: boolean;
  allowFeedback?: boolean;
}

export interface InterruptCheckpoint {
  plan?: TaskPlanSnapshot;
  completedStepIds?: string[];
  stepOutputs?: Array<{stepId: string; title: string; text: string}>;
  evidenceRefs?: string[];
  resumeStepId?: string;
  pendingToolName?: string;
  pendingToolArgs?: Record<string, unknown>;
  messagesCursor?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentInterruptRecord {
  id: string;
  runId: string;
  sessionId: string;
  orgId: string;
  projectId: string;
  actorId: string;
  stepId?: string;
  toolCallId?: string;
  kind: InterruptKind;
  status: InterruptStatus;
  title: string;
  summary: string;
  schema: InterruptSchemaSpec;
  payload: Record<string, unknown>;
  allowedActions: InterruptAction[];
  checkpoint: InterruptCheckpoint;
  decisionId?: string;
  resolutionAction?: InterruptAction;
  resolutionPayload?: Record<string, unknown>;
  resolvedBy?: string;
  resolvedAt?: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateInterruptInput {
  id?: string;
  runId: string;
  sessionId: string;
  orgId: string;
  projectId: string;
  actorId: string;
  stepId?: string;
  toolCallId?: string;
  kind: InterruptKind;
  title: string;
  summary?: string;
  schema?: InterruptSchemaSpec;
  payload?: Record<string, unknown>;
  allowedActions?: InterruptAction[];
  checkpoint?: InterruptCheckpoint;
  timeoutSec?: number;
}

export const respondInterruptSchema = z.object({
  decisionId: z.uuid(),
  action: interruptActionSchema,
  data: z.record(z.string(), z.unknown()).optional(),
  feedback: z.string().trim().max(4000).optional(),
  actorId: z.uuid(),
});
export type RespondInterruptInput = z.infer<typeof respondInterruptSchema>;

export interface RespondInterruptResult {
  interrupt: AgentInterruptRecord;
  deduplicated: boolean;
  resumeDirective: {
    action: InterruptAction;
    editedArgs?: Record<string, unknown>;
    editedSteps?: Array<{stepId: string; enabled: boolean; goal?: string}>;
    providedSlots?: Record<string, unknown>;
    feedback?: string;
  };
}

export interface HitlPolicyRecord {
  id: string;
  scopeType: HitlScopeType;
  scopeId: string;
  mode: HitlMode;
  requirePlanReviewMinSteps: number;
  autoApproveToolNames: string[];
  forceInterruptToolNames: string[];
  interruptTimeoutSec: number;
  updatedBy?: string;
  updatedAt: string;
}

export const upsertHitlPolicySchema = z.object({
  expectedUpdatedAt: z.iso.datetime().nullable().optional(),
  scopeType: hitlScopeTypeSchema,
  scopeId: z.string().trim().min(1).max(128),
  mode: hitlModeSchema.default('balanced'),
  requirePlanReviewMinSteps: z.number().int().min(1).max(20).default(3),
  autoApproveToolNames: z.array(z.string().trim().min(1).max(128)).default([]),
  forceInterruptToolNames: z
    .array(z.string().trim().min(1).max(128))
    .default([]),
  interruptTimeoutSec: z.number().int().min(60).max(86_400).default(1800),
  updatedBy: z.uuid().optional(),
});
export type UpsertHitlPolicyInput = z.infer<typeof upsertHitlPolicySchema>;

export interface HitlGateEvaluationInput {
  toolName?: string;
  effect?: 'read' | 'write' | 'billable';
  reversible?: boolean;
  planStepCount?: number;
  hasWriteStepsInPlan?: boolean;
  missingSlots?: readonly string[];
  isMilestoneCheckpoint?: boolean;
  policy: HitlPolicyRecord;
}

export type HitlGateDecision =
  | {decision: 'allow'; tier: 0 | 1; reason: string}
  | {
      decision: 'interrupt';
      tier: 1 | 2;
      kind: InterruptKind;
      reason: string;
      allowedActions: InterruptAction[];
    };

export interface HitlMetricsSummary {
  total: number;
  pending: number;
  resolved: number;
  expired: number;
  cancelled: number;
  byKind: Record<InterruptKind, number>;
  byResolutionAction: Record<InterruptAction, number>;
  approvalRate: number;
  editRate: number;
  feedbackRate: number;
  avgWaitMs: number;
}
