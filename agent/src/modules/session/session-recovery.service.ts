import type {Logger} from 'pino';
import type {BusinessMcpConfig} from '../../infrastructure/go-business/business-mcp.client.js';
import {lookupOperation} from '../../infrastructure/go-business/operation-receipt.client.js';
import type {TaskPlanSnapshot} from '../orchestration/orchestration.types.js';
import type {SessionStore} from './session.repository.js';
import type {RunEvent, StartRunInput} from './session.types.js';

interface RecoveryOptions {
  store: Pick<
    SessionStore,
    'claimExpiredRuns' | 'transitionRun' | 'checkpoints'
  >;
  owner: string;
  leaseMs: number;
  pollMs: number;
  mcpConfig: BusinessMcpConfig;
  logger: Logger;
  retryPending: (signal: AbortSignal) => Promise<void>;
  isActive: (runId: string) => boolean;
  resume:
    | ((runId: string, input: StartRunInput, plan: TaskPlanSnapshot) => void)
    | undefined;
  publish: (events: RunEvent[]) => Promise<void>;
}

export class SessionRecoveryService {
  private timer: NodeJS.Timeout | undefined;
  private dispatch: Promise<void> | undefined;
  private leases: Promise<void> | undefined;
  private readonly shutdown = new AbortController();

  constructor(private readonly options: RecoveryOptions) {}

  get stopped() {
    return this.shutdown.signal.aborted;
  }

  start() {
    if (this.timer || this.stopped) return;
    const tick = () => {
      if (this.stopped) return;
      // Temporal dispatch and non-Temporal leases have disjoint owners.
      this.dispatch ??= this.options
        .retryPending(this.shutdown.signal)
        .catch((err: unknown) =>
          this.options.logger.warn({err}, 'Temporal dispatch scan failed'),
        )
        .finally(() => {
          this.dispatch = undefined;
        });
      this.leases ??= this.scanLeases().finally(() => {
        this.leases = undefined;
      });
    };
    this.timer = setInterval(tick, this.options.pollMs);
    this.timer.unref();
    tick();
  }

  async stop() {
    this.shutdown.abort();
    clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([this.dispatch, this.leases]);
  }

  private async scanLeases() {
    const {store, logger} = this.options;
    try {
      const expired = await store.claimExpiredRuns(10);
      for (const run of expired) {
        if (this.stopped) return;
        try {
          await this.recover(run.id, run.workflow_run_id);
        } catch (err) {
          logger.warn({err, runId: run.id}, 'Run recovery failed');
        }
      }
    } catch (err) {
      logger.warn({err}, 'Expired lease scan failed');
    }
  }

  private async recover(runId: string, workflowId: string | null) {
    const {store, owner, leaseMs, isActive, resume, mcpConfig, publish} =
      this.options;
    if (workflowId) {
      await publish(
        await store.transitionRun(
          runId,
          ['queued', 'running'],
          'waiting_approval',
          'run.recovered_waiting',
          {workflow_run_id: workflowId},
          {expired: true},
        ),
      );
      return;
    }

    let code = 'lease_expired_recovered';
    if (!isActive(runId)) {
      const recovered =
        resume && (await store.checkpoints.reclaim(runId, owner, leaseMs));
      if (this.stopped) return;
      if (resume && recovered) {
        resume(runId, recovered.input, recovered.plan);
        return;
      }
      // A write without a resumable checkpoint can only be reconciled by its original receipt.
      const signal = AbortSignal.any([
        this.shutdown.signal,
        AbortSignal.timeout(5000),
      ]);
      code = await store.checkpoints.reconcileInterrupted(
        runId,
        async op =>
          (await lookupOperation(mcpConfig, runId, op, signal)).receipt_id,
      );
      if (this.stopped) return;
    }
    await publish(
      await store.transitionRun(
        runId,
        ['queued', 'running'],
        'failed',
        'run.failed',
        {code},
        {expired: true, errorCode: code},
      ),
    );
  }
}
