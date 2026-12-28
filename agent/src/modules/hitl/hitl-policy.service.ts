import {Injectable} from '@nestjs/common';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import {HitlRepository} from '@/modules/hitl/hitl.repository.js';
import {
  canonicalHitlToolName,
  isTier2ProtectedTool,
  type HitlGateDecision,
  type HitlGateEvaluationInput,
  type HitlPolicyRecord,
  type UpsertHitlPolicyInput,
} from '@/modules/hitl/hitl.types.js';

interface PolicyCacheEntry {
  policy: HitlPolicyRecord;
  expiresAt: number;
}

const POLICY_CACHE_TTL_MS = AGENT_RUNTIME_DEFAULTS.hitlPolicyCacheTtlMs;
const POLICY_CACHE_MAX_ENTRIES =
  AGENT_RUNTIME_DEFAULTS.hitlPolicyCacheMaxEntries;

/**
 * Data-driven HITL 3-Tier Policy Engine (Design 58 §4.2):
 *
 * - Tier 0: Read-only tools and memory queries -> always auto-allowed.
 * - Tier 1: Clarification, multi-step plan review, bulk writes, milestones ->
 *   governed by persisted `hitl_policies` (`strict` | `balanced` | `autonomous`).
 * - Tier 2: Billable actions & irreversible deletions -> hard guardrail, NEVER bypassed.
 */
@Injectable()
export class HitlPolicyEngineService {
  private readonly cache = new Map<string, PolicyCacheEntry>();

  constructor(private readonly repository: HitlRepository) {}

  async resolvePolicy(input: {
    sessionId?: string;
    projectId?: string;
  }): Promise<HitlPolicyRecord> {
    const key = `${input.sessionId ?? ''}|${input.projectId ?? ''}`;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.policy;
    }
    if (cached) this.cache.delete(key);
    const policy = await this.repository.resolveEffectivePolicy(input);
    if (this.cache.size >= POLICY_CACHE_MAX_ENTRIES) {
      for (const [entryKey, entry] of this.cache) {
        if (entry.expiresAt <= now) this.cache.delete(entryKey);
      }
      if (this.cache.size >= POLICY_CACHE_MAX_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
    }
    this.cache.set(key, {policy, expiresAt: now + POLICY_CACHE_TTL_MS});
    return policy;
  }

  async savePolicy(input: UpsertHitlPolicyInput): Promise<HitlPolicyRecord> {
    const saved = await this.repository.upsertPolicy(input);
    this.cache.clear();
    return saved;
  }

  readPolicy(projectId?: string) {
    return this.repository.resolveEffectivePolicy(projectId ? {projectId} : {});
  }
  listPolicies(limit?: number): Promise<HitlPolicyRecord[]> {
    return this.repository.listPolicies(limit);
  }

  evaluateGate(input: HitlGateEvaluationInput): HitlGateDecision {
    return evaluateHitlGate(input);
  }
}
export function evaluateHitlGate(
  input: HitlGateEvaluationInput,
): HitlGateDecision {
  const {policy} = input;
  const canonicalTool = input.toolName
    ? canonicalHitlToolName(input.toolName)
    : undefined;

  // 1. Tier 2 Hard Guardrail (NEVER bypassed even in `autonomous` mode).
  if (
    isTier2ProtectedTool(canonicalTool ?? '', input.effect, input.reversible)
  ) {
    return {
      decision: 'interrupt',
      tier: 2,
      kind: 'action_approval',
      reason: `tier2_protected_action:${canonicalTool}`,
      allowedActions: ['approve', 'edit', 'reject_with_feedback', 'cancel'],
    };
  }

  // 2. Explicit administrator force-interrupt tool list.
  if (
    canonicalTool &&
    policy.forceInterruptToolNames.some(
      name => canonicalHitlToolName(name) === canonicalTool,
    )
  ) {
    return {
      decision: 'interrupt',
      tier: 1,
      kind: 'action_approval',
      reason: `policy_force_interrupt:${canonicalTool}`,
      allowedActions: ['approve', 'edit', 'reject_with_feedback', 'cancel'],
    };
  }

  // 3. Missing required slots -> clarification interrupt (balanced & strict).
  if (input.missingSlots && input.missingSlots.length > 0) {
    if (policy.mode !== 'autonomous') {
      return {
        decision: 'interrupt',
        tier: 1,
        kind: 'clarification',
        reason: `missing_slots:${input.missingSlots.join(',')}`,
        allowedActions: ['provide_input', 'cancel'],
      };
    }
  }

  // 4. Multi-step DAG plan review when write steps exist.
  if (
    input.planStepCount !== undefined &&
    input.planStepCount >= policy.requirePlanReviewMinSteps &&
    input.hasWriteStepsInPlan
  ) {
    if (policy.mode === 'strict') {
      return {
        decision: 'interrupt',
        tier: 1,
        kind: 'plan_review',
        reason: `strict_plan_review:${input.planStepCount}_steps`,
        allowedActions: ['approve', 'edit', 'reject_with_feedback', 'cancel'],
      };
    }
  }

  // 5. Milestone checkpoint handoff.
  if (input.isMilestoneCheckpoint && policy.mode === 'strict') {
    return {
      decision: 'interrupt',
      tier: 1,
      kind: 'checkpoint_handoff',
      reason: 'strict_milestone_checkpoint',
      allowedActions: ['approve', 'reject_with_feedback', 'cancel'],
    };
  }

  // 6. Tier 0 read-only tools always pass automatically.
  if (
    (input.effect === 'write' && !canonicalTool) ||
    (canonicalTool && !input.effect)
  )
    return {
      decision: 'interrupt',
      tier: 1,
      kind: 'action_approval',
      reason: 'missing_tool_metadata',
      allowedActions: ['cancel'],
    };
  if (input.effect === 'read' || !canonicalTool) {
    return {
      decision: 'allow',
      tier: 0,
      reason: 'tier0_read_or_non_tool',
    };
  }

  // 7. Tier 1 write tools: honor autoApproveToolNames or policy mode.
  const isAutoApproved = policy.autoApproveToolNames.some(
    name => canonicalHitlToolName(name) === canonicalTool,
  );
  if (isAutoApproved || policy.mode === 'autonomous') {
    return {
      decision: 'allow',
      tier: 1,
      reason: isAutoApproved
        ? `policy_auto_approved:${canonicalTool}`
        : `autonomous_tier1_write:${canonicalTool}`,
    };
  }

  if (policy.mode === 'strict' && input.effect === 'write') {
    return {
      decision: 'interrupt',
      tier: 1,
      kind: 'action_approval',
      reason: `strict_write_gate:${canonicalTool}`,
      allowedActions: ['approve', 'edit', 'reject_with_feedback', 'cancel'],
    };
  }

  return {
    decision: 'allow',
    tier: 1,
    reason: `balanced_reversible_write:${canonicalTool}`,
  };
}
