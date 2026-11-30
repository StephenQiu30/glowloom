export type DeclinedAction = 'reject' | 'cancel' | 'stop';
export type TemporalDecision = 'approve' | DeclinedAction | 'ignore';

export interface TemporalRunGateway {
  start(runId: string): Promise<void>;
  signalDecision(runId: string, decisionId: string): Promise<void>;
}

export interface TemporalRunActivities {
  markWaiting(runId: string): Promise<'ready' | 'closed'>;
  resolveDecision(runId: string, decisionId: string): Promise<TemporalDecision>;
  finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<void>;
  executeApprovedRun(
    runId: string,
    decisionId: string,
    signal?: AbortSignal,
  ): Promise<void>;
  markExecutionUncertain(
    runId: string,
    decisionId: string,
    finalAttempt: boolean,
  ): Promise<'pending' | void>;
}

export function temporalWorkflowId(runId: string): string {
  return `temporal:${runId}`;
}

export const approvalWorkflowType = 'creativeApprovalWorkflow';
export const decisionSignalName = 'decisionRecorded';
