import type {AgentTool, PiAgentRole} from './pi-runtime.types.js';
import type {SkillSummary} from '../skill/skill-definition.loader.js';
import type {ToolDelivery} from '../tool-calling/tool-delivery.helper.js';
import type {RunLoopBudget} from './run-loop-budget.service.js';

export interface PiSharedCounters {
  writeUnknown: boolean;
  externalAdvice?: boolean;
  totalTurns: number;
  totalToolCalls: number;
}

export interface PiGuardHooksInput {
  role: PiAgentRole;
  signal: AbortSignal;
  skillList: readonly SkillSummary[];
  delivery: ToolDelivery<SkillSummary>;
  safeAfterAdvice?: ReadonlySet<string>;
  readNames: ReadonlySet<string>;
  maxTotalTurns: number;
  localMaxSteps: number;
  maxToolSteps: number;
  runBudget?: RunLoopBudget;
  counters: PiSharedCounters;
  applySkill: (skill: SkillSummary) => AgentTool[] | undefined;
  onSkillActivated?: (name: string) => Promise<void>;
}
