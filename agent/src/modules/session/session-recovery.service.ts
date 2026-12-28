import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';
import type {InteractionResume} from '@/modules/hitl/hitl-interaction.helper.js';
import type {Logger} from 'pino';
import {
  createCanvasMcpClient,
  type BusinessMcpConfig,
} from '@/infrastructure/go-business/business-mcp.client.js';
import {
  lookupOperation,
  type OperationCheckpoint,
} from '@/infrastructure/go-business/operation-receipt.client.js';
import type {TaskPlanSnapshot} from '@/modules/orchestration/orchestration.types.js';
import type {SessionStore} from '@/modules/session/session.repository.js';
import type {RunEvent, StartRunInput} from '@/modules/session/session.types.js';

interface RecoveryOptions {
  store: Pick<
    SessionStore,
    'runtime' | 'transitionRun' | 'checkpoints' | 'interactions'
  >;
  recoverRemote?: boolean;
  owner: string;
  leaseMs: number;
  pollMs: number;
  mcpConfig: BusinessMcpConfig;
  logger: Logger;
  retryPending: (signal: AbortSignal) => Promise<void>;
  isActive: (runId: string) => boolean;
  resumeInteraction: (
    runId: string,
    input: StartRunInput,
    resume: InteractionResume,
  ) => void;
  resume:
    | ((runId: string, input: StartRunInput, plan: TaskPlanSnapshot) => void)
    | undefined;
  publish: (events: RunEvent[]) => Promise<void>;
}

// This is a read of the original Go receipt. No tool execution or model replay.
export async function reconcileInterrupted(
  checkpoints: RecoveryOptions['store']['checkpoints'],
  runId: string,
  lookup: (operation: OperationCheckpoint) => Promise<string>,
) {
  const steps = await checkpoints.interruptedSteps(runId);
  if (!steps.length) return 'lease_expired_recovered';
  let unconfirmed = false;
  for (const step of steps) {
    // Bound simultaneous reads and preserve progress when another lookup fails.
    const pending = step.pending;
    for (let i = 0; i < pending.length; i += 4) {
      const batch = pending.slice(i, i + 4);
      const results = await Promise.allSettled(
        batch.map(async op => ({op, receiptId: await lookup(op)})),
      );
      const receipts = results.flatMap(result =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
      if (receipts.length !== batch.length) unconfirmed = true;
      if (receipts.length)
        await checkpoints.recoverReceipts(runId, step, receipts);
    }
  }
  return unconfirmed
    ? 'plan_step_write_receipt_unconfirmed'
    : 'plan_step_interrupted';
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
      // Approval dispatch and normal run leases have disjoint owners.
      this.dispatch ??= this.options
        .retryPending(this.shutdown.signal)
        .catch((err: unknown) =>
          this.options.logger.warn({err}, 'Approval dispatch scan failed'),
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
      const expired = await store.runtime.claimExpiredRuns(10);
      for (const run of expired) {
        if (this.stopped) return;
        try {
          if (run.lease_owner && store.interactions.owns(run.lease_owner)) {
            if (this.options.isActive(run.id)) continue;
            const ready = await store.interactions.claim(
              run.id,
              run.lease_owner,
              this.options.owner,
              this.options.leaseMs,
            );
            if (!ready || this.stopped) continue;
            if ('events' in ready) await this.options.publish(ready.events);
            else
              this.options.resumeInteraction(run.id, ready.input, ready.resume);
            continue;
          }
          if (
            this.options.recoverRemote &&
            run.lease_owner &&
            !this.options.isActive(run.id)
          ) {
            const ready = await store.interactions.claim(
              run.id,
              run.lease_owner,
              this.options.owner,
              this.options.leaseMs,
              true,
            );
            if (this.stopped) return;
            if (ready) {
              if ('events' in ready) await this.options.publish(ready.events);
              else
                this.options.resumeInteraction(
                  run.id,
                  ready.input,
                  ready.resume,
                );
              continue;
            }
          }
          await this.recover(run.id);
        } catch (err) {
          logger.warn({err, runId: run.id}, 'Run recovery failed');
        }
      }
    } catch (err) {
      logger.warn({err}, 'Expired lease scan failed');
    }
  }

  private async recover(runId: string) {
    const {store, owner, leaseMs, isActive, resume, mcpConfig, publish} =
      this.options;

    if (!isActive(runId)) {
      const recovered =
        resume && (await store.checkpoints.reclaim(runId, owner, leaseMs));
      if (this.stopped) return;
      if (resume && recovered) {
        resume(runId, recovered.input, recovered.plan);
        return;
      }
    }
    const signal = AbortSignal.any([
      this.shutdown.signal,
      AbortSignal.timeout(AGENT_RUNTIME_DEFAULTS.recoveryReconcileTimeoutMs),
    ]);
    const canvas =
      mcpConfig.canvasMcpOrigin && mcpConfig.enableCanvasMcp !== false
        ? createCanvasMcpClient(mcpConfig, {runId})
        : undefined;
    const code = await reconcileInterrupted(
      store.checkpoints,
      runId,
      async op => {
        if (op.owner === 'canvas') {
          if (!canvas) throw new Error('canvas_receipt_unavailable');
          return (await canvas.readCanvasReceipt(op, signal)).receipt_id;
        }
        return (await lookupOperation(mcpConfig, runId, op, signal)).receipt_id;
      },
    ).finally(() => canvas?.disconnect());
    if (this.stopped) return;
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
