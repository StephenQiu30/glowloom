import {isBillableTool} from './billable-tool.policy.js';
import {Injectable} from '@nestjs/common';
import {z} from 'zod';
import type {promptByRole} from '../../config/agent-prompts.config.js';

type ToolRole = keyof typeof promptByRole;
interface ToolScope {
  role?: ToolRole | undefined;
  tools: readonly string[];
  readOnly: boolean;
}

export type ToolEffect = 'read' | 'write' | 'billable';

// Go publishes both department roles and the named short-drama roles in MCP tool metadata.
const goRoles: Record<ToolRole, readonly string[]> = {
  producer: ['producer'],
  scriptwriter: ['scriptwriter', 'script'],
  asset_director: ['asset_director', 'art'],
  production: ['production', 'storyboard', 'shot', 'voice', 'edit'],
  continuity_reviewer: ['continuity_reviewer', 'qa'],
};

const toolPolicySchema = z.object({
  mcp: z.object({
    _meta: z.object({
      roles: z.array(z.string()).optional(),
      effect: z.enum(['read', 'write', 'billable']),
    }),
  }),
});

const mediaConfirmationTools = new Set([
  'operation_confirm',
  'operation_batch_confirm',
  // Shot delivery approval is not yet wired into Temporal HITL; block until integrated.
  'shot_delivery_propose',
  'shot_delivery_create',
]);

export function isConfirmationTool(name: string) {
  return mediaConfirmationTools.has(name.replace(/^glowloom_/, ''));
}

export function resolveToolEffect(resource: unknown): ToolEffect | undefined {
  const parsed = toolPolicySchema.safeParse(resource);
  return parsed.success ? parsed.data.mcp._meta.effect : undefined;
}

const replay = z.enum(['safe', 'idempotent', 'unsafe']);
const readPolicy = z.object({
  mcp: z.object({
    _meta: z.object({
      effect: z.literal('read'),
      replay: replay.optional(),
      'glowloom.dev/capability': z
        .object({effect: z.literal('read'), replay})
        .optional(),
    }),
  }),
});

// Only the local registry can opt an external read into automatic retries.
// A legacy internal read may omit replay. An explicit veto always wins.
export function canReplayRead(name: string, resource: unknown): boolean {
  if (
    isConfirmationTool(name) ||
    isBillableTool(name.replace(/^glowloom_/, ''))
  )
    return false;
  const parsed = readPolicy.safeParse(resource);
  if (!parsed.success) return false;
  const meta = parsed.data.mcp._meta;
  if (
    meta.replay === 'unsafe' ||
    meta['glowloom.dev/capability']?.replay === 'unsafe'
  )
    return false;
  return !name.startsWith('mcp__') || meta.replay !== undefined;
}

export function allowsRole(
  name: string,
  resource: unknown,
  role: ToolRole,
): boolean {
  const parsed = toolPolicySchema.safeParse(resource);
  if (!parsed.success) return false;
  const {roles, effect} = parsed.data.mcp._meta;
  // Temporal owns paid submission. Preparation skills scope their own tools.
  if (effect === 'billable' || isConfirmationTool(name)) {
    return false;
  }
  // Go also exposes role-less read-only harness helpers to the supervising producer.
  if (!roles?.length) return role === 'producer' && effect === 'read';
  if (role === 'continuity_reviewer' && effect !== 'read') return false;
  return roles.some(declared => goRoles[role].includes(declared));
}

export interface ToolAccessContext {
  role: ToolRole;
  declaredTools?: readonly string[];
  stageAllowedTools?: readonly string[];
  allowUnlistedReadTools?: boolean;
}

/**
 * Enforces the 4-way tool intersection policy:
 * Role permission ∩ Skill declaration ∩ Stage allowlist ∩ MCP discovery ∩ Non-billable HITL guard.
 */
@Injectable()
export class ToolPolicyService {
  restrictSkill<T>(
    tools: Record<string, T>,
    scope: ToolScope | undefined,
    role: ToolRole,
  ) {
    if (!scope) return tools;
    const selected = this.filterTools(tools, {
      role: scope.role ?? role,
      declaredTools: scope.tools,
    });
    return scope.readOnly
      ? Object.fromEntries(
          Object.entries(selected).filter(
            ([, resource]) => resolveToolEffect(resource) === 'read',
          ),
        )
      : selected;
  }

  filterStepTools<T>(
    tools: Record<string, T>,
    step: {role: ToolRole; kind: string; allowedTools: readonly string[]},
    declaredTools?: readonly string[],
  ) {
    const scoped = this.filterTools(tools, {
      role: step.role,
      stageAllowedTools: step.allowedTools,
      ...(declaredTools !== undefined ? {declaredTools} : {}),
    });
    if (
      step.kind !== 'retrieve' &&
      step.kind !== 'review' &&
      step.kind !== 'reason'
    )
      return scoped;
    return Object.fromEntries(
      Object.entries(scoped).filter(
        ([, tool]) => resolveToolEffect(tool) === 'read',
      ),
    );
  }

  filterTools<T>(
    discoveredTools: Record<string, T>,
    ctx: ToolAccessContext,
  ): Record<string, T> {
    const declared =
      ctx.declaredTools !== undefined ? new Set(ctx.declaredTools) : undefined;
    const stageAllowed =
      ctx.stageAllowedTools !== undefined
        ? new Set(ctx.stageAllowedTools)
        : undefined;

    return Object.fromEntries(
      Object.entries(discoveredTools).filter(([name, resource]) => {
        if (!allowsRole(name, resource, ctx.role)) {
          return false;
        }
        const canonical = name.replace(/^glowloom_/, '');
        const bareCanvas = name.replace(/^canvas_/, '');
        if (
          stageAllowed &&
          !stageAllowed.has(name) &&
          !stageAllowed.has(canonical) &&
          !stageAllowed.has(bareCanvas)
        ) {
          return false;
        }
        if (!declared) {
          return ctx.allowUnlistedReadTools ?? true;
        }
        return (
          declared.has(name) ||
          declared.has(canonical) ||
          declared.has(bareCanvas)
        );
      }),
    );
  }
}
