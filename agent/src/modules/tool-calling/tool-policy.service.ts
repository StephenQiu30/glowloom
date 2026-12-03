import { Injectable } from '@nestjs/common';
import { allowsRole } from '../pi/pi-producer.service.js';
import type { SkillRole } from '../skill/skill.types.js';

export interface ToolAccessContext {
  role: SkillRole;
  declaredTools?: readonly string[];
  allowUnlistedReadTools?: boolean;
}

/**
 * Enforces the 4-way tool intersection policy:
 * Role permission ∩ Skill declaration ∩ MCP discovery ∩ Non-billable HITL guard.
 */
@Injectable()
export class ToolPolicyService {
  filterTools<T>(
    discoveredTools: Record<string, T>,
    ctx: ToolAccessContext,
  ): Record<string, T> {
    const declared = ctx.declaredTools?.length
      ? new Set(ctx.declaredTools)
      : undefined;

    return Object.fromEntries(
      Object.entries(discoveredTools).filter(([name, resource]) => {
        if (!allowsRole(name, resource, ctx.role)) {
          return false;
        }
        if (!declared) {
          return ctx.allowUnlistedReadTools ?? true;
        }
        const canonical = name.replace(/^glowloom_/, '');
        return declared.has(name) || declared.has(canonical);
      }),
    );
  }
}
