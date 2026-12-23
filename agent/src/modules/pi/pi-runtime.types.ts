import type {promptByRole} from '../../config/agent-prompts.config.js';
import type {RunLoopBudget} from './run-loop-budget.service.js';

export type PromptRole = keyof typeof promptByRole;
export type PiAgentRole = PromptRole | 'tool_operator' | 'workflow_worker';

export interface PiSubAgentAssignment {
  id: string;
  delegationId: string;
  role: Exclude<PiAgentRole, 'producer'>;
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

export type PiRuntimeEvent =
  | {
      type: 'reasoning.start';
      role: PiAgentRole;
      delegationId?: string;
    }
  | {
      type: 'reasoning.delta';
      role: PiAgentRole;
      delta: string;
      delegationId?: string;
    }
  | {
      type: 'reasoning.end';
      role: PiAgentRole;
      delegationId?: string;
    }
  | {
      type: 'text.delta';
      role: PiAgentRole;
      delta: string;
      delegationId?: string;
    }
  | {
      type: 'tool.start';
      role: PiAgentRole;
      toolCallId: string;
      toolName: string;
      delegationId?: string;
    }
  | {
      type: 'tool.end';
      role: PiAgentRole;
      toolCallId: string;
      toolName: string;
      isError: boolean;
      durationMs?: number;
      delegationId?: string;
    }
  | PiDelegationEvent;
