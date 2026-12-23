import type {AgentTool} from '@earendil-works/pi-agent-core';
import type {SkillSummary} from '../skill/skill-definition.loader.js';
import type {ToolDelivery} from '../tool-calling/tool-delivery.helper.js';
import type {PiAgentRole} from './pi-runtime.types.js';
import type {RunLoopBudget} from './run-loop-budget.service.js';

export interface PiSharedCounters {
  writeUnknown: boolean;
  totalTurns: number;
  totalToolCalls: number;
}

export interface PiGuardHooksInput {
  role: PiAgentRole;
  signal: AbortSignal;
  skillList: readonly SkillSummary[];
  delivery: ToolDelivery<SkillSummary>;
  readNames: ReadonlySet<string>;
  maxTotalTurns: number;
  localMaxSteps: number;
  maxToolSteps: number;
  runBudget?: RunLoopBudget;
  counters: PiSharedCounters;
  applySkill: (skill: SkillSummary) => AgentTool[] | undefined;
  onSkillActivated?: (name: string) => Promise<void>;
}
