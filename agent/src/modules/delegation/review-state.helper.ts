import {PauseRequested} from '../../common/errors/agent.errors.js';
import {z} from 'zod';

export const reviewWaitSchema = z.strictObject({
  question: z.string().max(160).optional(),
  reason: z.enum(['input', 'access', 'uncertain']),
  stepId: z.string().min(1).max(128),
  deadline: z.number().int(),
  delegationId: z.uuid(),
  taskId: z.string().min(1).max(128).optional(),
});
export type ReviewWait = z.infer<typeof reviewWaitSchema>;
export type ReviewReply = {
  interactionId: string;
  decisionId: string;
  answer?: string;
};

// A remote status is never a local grant or a billing decision.
export class ReviewPaused extends PauseRequested {
  constructor(readonly wait: ReviewWait) {
    super('plan_step_remote_' + wait.reason);
  }
}

export function terminalReview(state?: string) {
  return [
    'TASK_STATE_COMPLETED',
    'TASK_STATE_FAILED',
    'TASK_STATE_REJECTED',
    'TASK_STATE_CANCELED',
  ].includes(state ?? '');
}
