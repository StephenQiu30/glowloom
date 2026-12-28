import {
  ApprovalConfirmationDeclined,
  ApprovalProposalError,
  type ApprovalConfirmation,
  type BusinessApproval,
  type ApprovalTarget,
} from '@/infrastructure/go-business/approval.client.js';
import {
  approvalWorkflowId,
  type ApprovalDecision,
  type DeclinedAction,
} from '@/modules/session/run-transition.policy.js';
import type {Logger} from 'pino';
import type {
  ApprovalDispatch,
  SessionStore,
} from '@/modules/session/session.repository.js';
import type {
  ApplyDecisionInput,
  Identity,
  RunEvent,
  RunView,
} from '@/modules/session/session.types.js';

export type ApprovalClient = Pick<
  BusinessApproval,
  'prepare' | 'confirm' | 'lookupConfirmation'
>;

interface ApprovalOptions {
  store: Pick<
    SessionStore,
    | 'views'
    | 'approvalRun'
    | 'recordDecision'
    | 'decisionReceipt'
    | 'acknowledgeStoppedRun'
    | 'claimApprovalDispatch'
    | 'recordApprovalDispatch'
    | 'pendingApprovalDispatches'
    | 'handOffApproval'
    | 'transitionRun'
    | 'approvalDecision'
    | 'finishDeclinedRun'
    | 'transitionCurrentApproval'
  >;
  approval: ApprovalClient | undefined;
  logger: Logger;
  publish: (events: RunEvent[]) => Promise<void>;
  abort: (runId: string) => void;
}

// Go owns the quote and confirmation. Only the recorded decision can advance the Run.
export class SessionApprovalService {
  constructor(private readonly options: ApprovalOptions) {}

  get enabled() {
    return Boolean(this.options.approval);
  }

  start(runId: string) {
    return this.dispatchApproval({
      kind: 'run',
      root_run_id: runId,
      subject_id: runId,
    });
  }

  async handOff(
    runId: string,
    owner: string,
    target: ApprovalTarget,
    revision: number | undefined,
    onCommitted: () => void,
  ) {
    const events = await this.options.store.handOffApproval(
      runId,
      owner,
      target,
      revision,
    );
    onCommitted();
    await this.options.publish(events);
    await this.start(runId);
  }

  // The caller's scoped read succeeded before any business receipt is looked up.
  async reconcileRunView(identity: Identity, view: RunView): Promise<RunView> {
    const runId = view.root_run_id;
    if (
      !this.options.approval ||
      view.state.status !== 'failed' ||
      view.state.error_code !== 'execution_outcome_unknown' ||
      view.state.workflow_run_id !== approvalWorkflowId(runId)
    )
      return view;
    const run = await this.options.store.approvalRun(runId);
    if (run.status !== 'failed')
      return this.options.store.views.getRun(identity, runId);
    const decisionId = run.uncertainDecisionId;
    if (
      !decisionId ||
      (run.acceptedDecisionId && run.acceptedDecisionId !== decisionId)
    )
      return view;
    if (
      !run.acceptedDecisionId &&
      (await this.resolveDecision(runId, decisionId)) !== 'approve'
    )
      return view;
    if (await this.reconcileConfirmation(runId, decisionId, run, true))
      return this.options.store.views.getRun(identity, runId);
    return view;
  }

  // Recovery may only read the original receipt. Never re-submit an uncertain operation.
  private async reconcileConfirmation(
    runId: string,
    decisionId: string,
    run: Awaited<ReturnType<SessionStore['approvalRun']>>,
    late = false,
  ): Promise<boolean> {
    const {approval, logger} = this.options;
    if (!approval) throw new Error('Missing business approval service');
    let confirmation: ApprovalConfirmation | undefined;
    try {
      confirmation = await approval.lookupConfirmation(
        runId,
        run.target,
        decisionId,
        run.canvasRevision,
      );
    } catch (error) {
      if (error instanceof ApprovalConfirmationDeclined) {
        await this.confirmationDeclined(runId, decisionId, error.code, late);
        return true;
      }
      logger.warn(
        {runId, decisionId},
        'Original confirmation receipt is unavailable or invalid',
      );
      return false;
    }
    if (!confirmation) return false;
    await this.publishConfirmation(runId, decisionId, confirmation, late);
    return true;
  }

  async applyDecision(
    input: ApplyDecisionInput,
  ): Promise<Record<string, unknown>> {
    const recorded = await this.options.store.recordDecision(input);
    if (recorded.superseded) return this.options.store.decisionReceipt(input);
    if (recorded.stopEvents) {
      this.options.abort(input.runId);
      await this.options.publish(recorded.stopEvents);
      return this.options.store.decisionReceipt(input);
    }
    if (recorded.workflowRunId === approvalWorkflowId(input.runId)) {
      await this.dispatchApproval({
        kind: 'control',
        root_run_id: input.runId,
        subject_id: input.decisionId,
      });
      if (input.action === 'stop' || input.action === 'cancel')
        await this.options.store.acknowledgeStoppedRun(
          input.runId,
          input.decisionId,
        );
      return this.options.store.decisionReceipt(input);
    }
    return this.options.store.decisionReceipt(input);
  }

  async retryPending(signal: AbortSignal) {
    if (!this.options.approval) return;
    const tasks = await this.options.store.pendingApprovalDispatches(32);
    if (signal.aborted) return;
    await Promise.all(
      tasks.map(async task => {
        try {
          await this.dispatchApproval(task, 'recovery', signal);
        } catch (err) {
          this.options.logger.warn(
            {err, runId: task.root_run_id, kind: task.kind},
            'Approval dispatch storage failure',
          );
        }
      }),
    );
  }

  private async dispatchApproval(
    task: ApprovalDispatch,
    source: 'initiator' | 'recovery' = 'initiator',
    signal?: AbortSignal,
  ): Promise<void> {
    if (!this.options.approval) return;
    const attempt = await this.options.store.claimApprovalDispatch(
      task,
      source,
    );
    if (attempt === undefined) return;
    if (signal?.aborted) {
      await this.options.store.recordApprovalDispatch(task, attempt, false);
      return;
    }
    try {
      if (task.kind === 'run') {
        await this.markWaiting(task.root_run_id);
      } else {
        const action = await this.resolveDecision(
          task.root_run_id,
          task.subject_id,
        );
        if (action === 'approve') {
          try {
            await this.executeApprovedRun(
              task.root_run_id,
              task.subject_id,
              signal,
            );
          } catch (error: unknown) {
            if (signal?.aborted) throw error;
            await this.markExecutionUncertain(
              task.root_run_id,
              task.subject_id,
              true,
            );
          }
        } else if (action !== 'ignore') {
          await this.finishDeclinedRun(
            task.root_run_id,
            task.subject_id,
            action,
          );
        }
      }
    } catch (error: unknown) {
      this.options.logger.warn(
        {err: error, runId: task.root_run_id, kind: task.kind},
        'Approval dispatch pending retry',
      );
      await this.options.store.recordApprovalDispatch(task, attempt, false);
      return;
    }
    await this.options.store.recordApprovalDispatch(task, attempt, true);
  }

  async markWaiting(runId: string): Promise<'ready' | 'closed'> {
    const run = await this.options.store.approvalRun(runId);
    if (run.status !== 'queued')
      return run.status === 'waiting_approval' ? 'ready' : 'closed';
    if (!this.options.approval)
      throw new Error('Missing business approval service');
    try {
      const proposal = await this.options.approval.prepare(
        runId,
        run.target,
        run.canvasRevision,
      );
      await this.options.publish(
        await this.options.store.transitionRun(
          runId,
          ['queued'],
          'waiting_approval',
          'approval.required',
          {workflow_run_id: approvalWorkflowId(runId), ...proposal},
          {approval: true},
        ),
      );
      return 'ready';
    } catch (error) {
      if (!(error instanceof ApprovalProposalError)) throw error;
      await this.options.publish(
        await this.options.store.transitionRun(
          runId,
          ['queued'],
          'failed',
          'run.failed',
          {code: error.proposalCode, ...run.target},
          {approval: true, errorCode: error.proposalCode},
        ),
      );
      return 'closed';
    }
  }

  async resolveDecision(
    runId: string,
    decisionId: string,
  ): Promise<ApprovalDecision> {
    const decision = await this.options.store.approvalDecision(
      runId,
      decisionId,
    );
    const action = decision?.action;
    return action === 'approve' ||
      action === 'reject' ||
      action === 'stop' ||
      action === 'cancel'
      ? action
      : 'ignore';
  }

  async finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<boolean> {
    const events = await this.options.store.finishDeclinedRun(
      runId,
      decisionId,
      action,
    );
    if (!events) return false;
    await this.options.publish(events);
    return true;
  }

  async executeApprovedRun(
    runId: string,
    decisionId: string,
    signal?: AbortSignal,
  ): Promise<'superseded' | void> {
    if (!this.options.approval)
      throw new Error('Missing business approval service');
    signal?.throwIfAborted();
    const {target, canvasRevision} =
      await this.options.store.approvalRun(runId);
    const started = await this.options.store.transitionCurrentApproval(
      runId,
      decisionId,
      'running',
      'approval.accepted',
      {decision_id: decisionId, ...target},
    );
    if (!started) return 'superseded';
    if (!started.length) return;
    await this.options.publish(started);
    signal?.throwIfAborted();
    let confirmation: ApprovalConfirmation;
    try {
      confirmation = await this.options.approval.confirm(
        runId,
        target,
        decisionId,
        canvasRevision,
      );
    } catch (error) {
      if (!(error instanceof ApprovalConfirmationDeclined)) throw error;
      await this.confirmationDeclined(runId, decisionId, error.code);
      return;
    }
    await this.publishConfirmation(runId, decisionId, confirmation);
  }

  private async confirmationDeclined(
    runId: string,
    decisionId: string,
    code: ApprovalConfirmationDeclined['code'],
    late = false,
  ): Promise<void> {
    await this.options.publish(
      await this.options.store.transitionRun(
        runId,
        late ? ['failed'] : ['waiting_approval', 'running'],
        'failed',
        'run.failed',
        {decision_id: decisionId, code},
        {
          approval: true,
          appliedDecisionId: decisionId,
          errorCode: code,
          ...(late ? {expectedErrorCode: 'execution_outcome_unknown'} : {}),
        },
      ),
    );
  }

  private async publishConfirmation(
    runId: string,
    decisionId: string,
    confirmation: ApprovalConfirmation,
    late = false,
  ): Promise<void> {
    await this.options.publish(
      await this.options.store.transitionRun(
        runId,
        late ? ['failed'] : ['waiting_approval', 'running'],
        'completed',
        'run.completed',
        {decision_id: decisionId, ...confirmation},
        {
          approval: true,
          ...(late
            ? {
                expectedErrorCode: 'execution_outcome_unknown',
                errorCode: null,
              }
            : {}),
          appliedDecisionId: decisionId,
          assistantText:
            'batch_id' in confirmation
              ? `已按确认的报价提交 ${confirmation.confirmed_count} 项任务。可在任务中查看处理结果。`
              : '已按确认的报价提交任务，可在任务卡查看进度。',
        },
      ),
    );
  }

  async markExecutionUncertain(
    runId: string,
    decisionId: string,
    finalAttempt = true,
  ): Promise<'pending' | 'superseded' | void> {
    if (!this.options.approval)
      throw new Error('Missing business approval service');
    const run = await this.options.store.approvalRun(runId);
    if (run.status === 'waiting_approval') {
      if ((await this.resolveDecision(runId, decisionId)) !== 'approve')
        return 'superseded';
      if (!finalAttempt) return 'pending';
      // Only a persisted approval.accepted event can precede a Go dispatch.
      const events = await this.options.store.transitionCurrentApproval(
        runId,
        decisionId,
        'failed',
        'run.failed',
        {
          decision_id: decisionId,
          ...run.target,
          code: 'approval_execution_not_started',
        },
        {
          appliedDecisionId: decisionId,
          errorCode: 'approval_execution_not_started',
        },
      );
      if (!events) return 'superseded';
      await this.options.publish(events);
      return;
    }
    if (run.status !== 'running' || run.acceptedDecisionId !== decisionId)
      return;
    if (await this.reconcileConfirmation(runId, decisionId, run)) return;
    if (!finalAttempt) return 'pending';

    await this.options.publish(
      await this.options.store.transitionRun(
        runId,
        ['running'],
        'failed',
        'run.failed',
        {
          decision_id: decisionId,
          ...run.target,
          code: 'execution_outcome_unknown',
        },
        {
          approval: true,
          errorCode: 'execution_outcome_unknown',
          appliedDecisionId: decisionId,
        },
      ),
    );
  }
}
