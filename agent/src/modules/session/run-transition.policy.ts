import {AgentError} from '../../common/errors/agent.errors.js';
import type {RunStatus} from './run-status.types.js';

export type DeclinedAction = 'reject' | 'cancel' | 'stop';
export type ApprovalDecision = 'approve' | DeclinedAction | 'ignore';

/**
 * Marker stored in `service_runs.workflow_run_id` for approval-managed runs.
 * Preserves the historical `temporal:<runId>` prefix checked by Go's public
 * conversation adapter (`backend/internal/agent/adapter/http/public.go`).
 */
export function approvalWorkflowId(runId: string): string {
  return `temporal:${runId}`;
}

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
    approval?: boolean;
    expectedErrorCode?: string;
    appliedDecisionId?: string;
  },
): void {
  for (const status of from) {
    // Late confirmations are conditional on the same error in the SQL UPDATE.
    if (
      status === 'failed' &&
      (to === 'completed' || to === 'failed') &&
      options.approval &&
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

// A control can be accepted before the runtime confirms its effect.
export function classifyControl(action: string): 'stop' | 'approval' {
  switch (action) {
    case 'stop':
    case 'cancel':
      return 'stop';
    case 'approve':
    case 'reject':
      return 'approval';
    case 'pause':
    case 'resume':
      throw new AgentError(
        'invalid_request',
        'Unsupported control for this approval workflow',
      );
    default:
      throw new AgentError('invalid_request', 'Unknown control action');
  }
}
