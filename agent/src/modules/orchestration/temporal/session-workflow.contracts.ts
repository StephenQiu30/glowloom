import type {StepDispatch, DispatchState} from './temporal.contracts.js';
export type DeclinedAction = 'reject' | 'cancel' | 'stop';
export type TemporalDecision = 'approve' | DeclinedAction | 'ignore';

export interface TemporalRunGateway {
  start(runId: string): Promise<void>;
  signalDecision(runId: string, decisionId: string): Promise<void>;
}

export interface TemporalRunActivities {
  pollSessionStep?(input: StepDispatch): Promise<DispatchState | undefined>;
  markWaiting(runId: string): Promise<'ready' | 'closed'>;
  resolveDecision(runId: string, decisionId: string): Promise<TemporalDecision>;
  // False means the decision is no longer current and the workflow should keep waiting.
  finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<boolean>;
  executeApprovedRun(
    runId: string,
    decisionId: string,
    signal?: AbortSignal,
  ): Promise<'superseded' | void>;
  markExecutionUncertain(
    runId: string,
    decisionId: string,
    finalAttempt: boolean,
  ): Promise<'pending' | 'superseded' | void>;
}

export function temporalWorkflowId(runId: string): string {
  return `temporal:${runId}`;
}

export const approvalWorkflowType = 'creativeApprovalWorkflow';
export const decisionSignalName = 'decisionRecorded';
