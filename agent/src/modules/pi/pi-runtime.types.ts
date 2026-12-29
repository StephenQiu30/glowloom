import type {AgentEvent} from '@/common/pi-contract.types.js';
import type {promptByRole} from '@/config/agent-prompts.config.js';
import type {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';

export type {
  AgentEvent,
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
  StreamFn,
} from '@/common/pi-contract.types.js';

export type PromptRole = keyof typeof promptByRole;
export type PiAgentRole = PromptRole | 'tool_operator' | 'workflow_worker';

export interface PiSubAgentAssignment {
  id: string;
  delegationId: string;
  role: Exclude<PiAgentRole, 'producer'>;
  /** Only the host can opt a direct local reader into recent public dialogue. */
  historyPolicy?: 'conversation';
  stepId?: string;
  instructions?: string;
}

export type PiDelegationEvent = {
  expertId: string;
  role: PiSubAgentAssignment['role'];
  delegationId: string;
  stepId?: string;
  remainingBudget?: ReturnType<RunLoopBudget['remaining']>;
  configurationDigest: string;
  toolNames: readonly string[];
} & (
  | {type: 'delegation.start'}
  | {
      type: 'delegation.end';
      durationMs: number;
      isError: boolean;
      status:
        'completed' | 'failed' | 'truncated' | 'cancelled' | 'waiting_input';
    }
);

// The session projects native events exactly once. No event payload, raw
// reasoning or tool body is recorded by this observer.
export interface PiEventSource {
  attempt: string;
  messageId: string;
  role: PiAgentRole;
  delegationId?: string;
  visible: boolean;
}
export type ObserveAgent = (event: AgentEvent, source: PiEventSource) => void;
