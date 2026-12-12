export const interruptibleRunWorkflowType = 'interruptibleRunWorkflow';
export const humanResponseSignalName = 'humanResponseRecorded';

export interface HumanResponseSignalPayload {
  interruptId: string;
  decisionId: string;
  action:
    'approve' | 'edit' | 'provide_input' | 'reject_with_feedback' | 'cancel';
}

export type RunSegmentOutcome =
  | { status: 'completed' }
  | { status: 'cancelled' }
  | { status: 'failed'; errorCode: string }
  | {
      status: 'interrupted';
      interruptId: string;
      timeoutMs: number;
    };

export interface InterruptibleRunActivities {
  executeRunSegment(input: {
    runId: string;
    resumeFromInterruptId?: string;
    resumeDecisionId?: string;
  }): Promise<RunSegmentOutcome>;
  markInterruptExpired(interruptId: string): Promise<void>;
  finalizeInterruptedCancellation(
    runId: string,
    interruptId: string,
    decisionId?: string,
  ): Promise<void>;
}

export function interruptibleWorkflowId(runId: string): string {
  return `temporal:hitl:${runId}`;
}
