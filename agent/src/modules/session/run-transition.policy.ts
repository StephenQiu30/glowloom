import { AgentError } from '../../common/errors/agent.errors.js';
import type { RunStatus } from './run-status.types.js';

const next: Record<RunStatus, readonly RunStatus[]> = {
  queued: ['waiting_approval', 'failed', 'cancelled'],
  running: ['waiting_approval', 'completed', 'failed', 'cancelled'],
  waiting_approval: ['running', 'completed', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
};

export function isTerminalStatus(status: RunStatus): boolean {
  return next[status].length === 0;
}

export function asRunStatus(value: string): RunStatus {
  if (!Object.hasOwn(next, value))
    throw new AgentError('internal_error', `Unexpected run status: ${value}`);
  return value as RunStatus;
}

export function assertRunTransition(
  from: readonly RunStatus[],
  to: RunStatus,
  options: {
    temporal?: boolean;
    expectedErrorCode?: string;
    appliedDecisionId?: string;
  },
): void {
  for (const status of from) {
    // Late confirmations are conditional on the same error in the SQL UPDATE.
    if (
      status === 'failed' &&
      (to === 'completed' || to === 'failed') &&
      options.temporal &&
      options.appliedDecisionId &&
      options.expectedErrorCode === 'execution_outcome_unknown'
    )
      continue;
    if (!next[status].includes(to))
      throw new AgentError(
        'revision_conflict',
        `Invalid run transition: ${status} -> ${to}`,
        409,
      );
  }
}
