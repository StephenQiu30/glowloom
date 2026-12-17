import {
  ApprovalConfirmationDeclined,
  ApprovalProposalError,
  type ApprovalConfirmation,
  type BusinessApproval,
  type ApprovalTarget,
} from '../../infrastructure/go-business/approval.client.js';
import {
  temporalWorkflowId,
  type DeclinedAction,
  type TemporalDecision,
  type TemporalRunGateway,
  type TemporalRunActivities,
} from '../orchestration/temporal/session-workflow.contracts.js';
import type {Logger} from 'pino';
import type {SessionStore, TemporalDispatch} from './session.repository.js';
import type {
  ApplyDecisionInput,
  Identity,
  RunEvent,
  RunView,
} from './session.types.js';

export type ApprovalClient = Pick<
  BusinessApproval,
  'prepare' | 'confirm' | 'lookupConfirmation'
>;
interface ApprovalOptions {
  store: Pick<
    SessionStore,
    | 'views'
    | 'temporalApproval'
    | 'recordDecision'
    | 'decisionReceipt'
    | 'acknowledgeStoppedRun'
    | 'claimTemporalDispatch'
    | 'recordTemporalDispatch'
    | 'pendingTemporalDispatches'
    | 'handOffApproval'
    | 'transitionRun'
    | 'temporalDecision'
    | 'finishDeclinedRun'
    | 'transitionCurrentApproval'
  >;
  temporal: TemporalRunGateway | undefined;
  approval: ApprovalClient | undefined;
  logger: Logger;
  publish: (events: RunEvent[]) => Promise<void>;
  abort: (runId: string) => void;
}

// Go owns the quote and confirmation. Only the recorded decision can advance the Run.
export class SessionApprovalService implements TemporalRunActivities {
  constructor(private readonly options: ApprovalOptions) {}

  get enabled() {
    return Boolean(this.options.approval && this.options.temporal);
  }

  start(runId: string) {
    return this.dispatchTemporal({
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
      view.state.workflow_run_id !== temporalWorkflowId(runId)
    )
      return view;
    const run = await this.options.store.temporalApproval(runId);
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
    run: Awaited<ReturnType<SessionStore['temporalApproval']>>,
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
        await this.confirmationDeclined(runId, decisionId, late);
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
    if (recorded.workflowRunId === temporalWorkflowId(input.runId)) {
      await this.dispatchTemporal({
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
    if (recorded.resumedEvents)
      await this.options.publish(recorded.resumedEvents);
    return this.options.store.decisionReceipt(input);
  }

  async retryPending(signal: AbortSignal) {
    if (!this.options.temporal) return;
    const tasks = await this.options.store.pendingTemporalDispatches(32);
    if (signal.aborted) return;
    await Promise.all(
      tasks.map(async task => {
        try {
          await this.dispatchTemporal(task, signal);
        } catch (err) {
          this.options.logger.warn(
            {err, runId: task.root_run_id, kind: task.kind},
            'Temporal dispatch storage failure',
          );
        }
      }),
    );
  }

  private async dispatchTemporal(
    task: TemporalDispatch,
    signal?: AbortSignal,
  ): Promise<void> {
    const gateway = this.options.temporal;
    if (!gateway) return;
    const attempt = await this.options.store.claimTemporalDispatch(task);
    if (attempt === undefined) return;
    if (signal?.aborted) {
      await this.options.store.recordTemporalDispatch(task, attempt, false);
      return;
    }
    try {
      if (task.kind === 'run') await gateway.start(task.root_run_id);
      else await gateway.signalDecision(task.root_run_id, task.subject_id);
    } catch (error: unknown) {
      this.options.logger.warn(
        {err: error, runId: task.root_run_id, kind: task.kind},
        'Temporal dispatch pending retry',
      );
      await this.options.store.recordTemporalDispatch(task, attempt, false);
      return;
    }
    await this.options.store.recordTemporalDispatch(task, attempt, true);
  }

  async markWaiting(runId: string): Promise<'ready' | 'closed'> {
    const run = await this.options.store.temporalApproval(runId);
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
          {workflow_run_id: temporalWorkflowId(runId), ...proposal},
          {temporal: true},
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
          {code: 'approval_proposal_declined', ...run.target},
          {temporal: true, errorCode: 'approval_proposal_declined'},
        ),
      );
      return 'closed';
    }
  }

  async resolveDecision(
    runId: string,
    decisionId: string,
  ): Promise<TemporalDecision> {
    const decision = await this.options.store.temporalDecision(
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
      await this.options.store.temporalApproval(runId);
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
      await this.confirmationDeclined(runId, decisionId);
      return;
    }
    await this.publishConfirmation(runId, decisionId, confirmation);
  }

  private async confirmationDeclined(
    runId: string,
    decisionId: string,
    late = false,
  ): Promise<void> {
    await this.options.publish(
      await this.options.store.transitionRun(
        runId,
        late ? ['failed'] : ['waiting_approval', 'running'],
        'failed',
        'run.failed',
        {decision_id: decisionId, code: 'approval_confirmation_declined'},
        {
          temporal: true,
          appliedDecisionId: decisionId,
          errorCode: 'approval_confirmation_declined',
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
          temporal: true,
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
              : `已按确认的报价提交操作 ${confirmation.operation_id}，业务预留编号 ${confirmation.reservation_id}。可在任务中查看处理结果。`,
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
    const run = await this.options.store.temporalApproval(runId);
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
          temporal: true,
          errorCode: 'execution_outcome_unknown',
          appliedDecisionId: decisionId,
        },
      ),
    );
  }
}
