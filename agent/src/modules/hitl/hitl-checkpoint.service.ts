import {Injectable} from '@nestjs/common';
import {HitlPolicyEngineService} from '@/modules/hitl/hitl-policy.service.js';
import {HitlRepository} from '@/modules/hitl/hitl.repository.js';
import {
  respondInterruptSchema,
  type AgentInterruptRecord,
  type CreateInterruptInput,
  type HitlMetricsSummary,
  type InterruptKind,
  type InterruptStatus,
  type RespondInterruptInput,
  type RespondInterruptResult,
} from '@/modules/hitl/hitl.types.js';

export interface InterruptLifecycleHooks {
  onInterrupted?: (record: AgentInterruptRecord) => Promise<void> | void;
  onResumed?: (result: RespondInterruptResult) => Promise<void> | void;
}

/**
 * Unified HITL Interrupt / Checkpoint / Resume coordinator (Design 58 §4.2).
 *
 * Persists durable interrupts & checkpoints to Agent PostgreSQL (`agent_interrupts`)
 * and provides idempotent resolution + structured resume directives for durable
 * approval workflows and in-process awaiters.
 */
@Injectable()
export class HitlCheckpointService {
  private readonly waiters = new Map<
    string,
    Array<(result: RespondInterruptResult) => void>
  >();

  constructor(
    private readonly repository: HitlRepository,
    private readonly policyEngine: HitlPolicyEngineService,
  ) {}

  async openInterrupt(
    input: CreateInterruptInput,
    hooks?: InterruptLifecycleHooks,
  ): Promise<AgentInterruptRecord> {
    let timeoutSec = input.timeoutSec;
    if (timeoutSec === undefined) {
      const policy = await this.policyEngine.resolvePolicy({
        sessionId: input.sessionId,
        projectId: input.projectId,
      });
      timeoutSec = policy.interruptTimeoutSec;
    }
    const record = await this.repository.createInterrupt({
      ...input,
      timeoutSec,
    });
    await hooks?.onInterrupted?.(record);
    return record;
  }

  async respondInterrupt(
    interruptId: string,
    rawInput: RespondInterruptInput,
    hooks?: InterruptLifecycleHooks,
  ): Promise<RespondInterruptResult> {
    const input = respondInterruptSchema.parse(rawInput);
    const requested: Record<string, unknown> = {
      ...(input.data ?? {}),
      ...(input.feedback ? {feedback: input.feedback} : {}),
    };
    const {record, deduplicated} = await this.repository.resolveInterrupt(
      interruptId,
      {
        decisionId: input.decisionId,
        action: input.action,
        ...(input.data !== undefined || input.feedback !== undefined
          ? {payload: requested}
          : {}),
        resolvedBy: input.actorId,
      },
    );

    const result = this.resolution(record, deduplicated);
    if (!deduplicated) {
      const pendingWaiters = this.waiters.get(interruptId);
      if (pendingWaiters) {
        this.waiters.delete(interruptId);
        for (const resolve of pendingWaiters) {
          resolve(result);
        }
      }
      await hooks?.onResumed?.(result);
    }
    return result;
  }

  private resolution(
    record: AgentInterruptRecord,
    deduplicated: boolean,
  ): RespondInterruptResult {
    const action = record.resolutionAction;
    if (!action) throw new Error('Missing interrupt resolution action');
    const {feedback, ...payload} = record.resolutionPayload ?? {};
    const editedStepsRaw = Array.isArray(payload.steps)
      ? payload.steps
      : undefined;
    const editedSteps = editedStepsRaw
      ?.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object',
      )
      .filter(item => typeof item.stepId === 'string')
      .map(item => ({
        stepId: String(item.stepId),
        enabled: item.enabled !== false,
        ...(typeof item.goal === 'string' ? {goal: item.goal} : {}),
      }));

    return {
      interrupt: record,
      deduplicated,
      resumeDirective: {
        action,
        ...(action === 'edit' && record.resolutionPayload
          ? {editedArgs: payload}
          : {}),
        ...(editedSteps && editedSteps.length > 0 ? {editedSteps} : {}),
        ...(action === 'provide_input' && record.resolutionPayload
          ? {providedSlots: payload}
          : {}),
        ...(typeof feedback === 'string' ? {feedback} : {}),
      },
    };
  }

  waitForResolution(
    interruptId: string,
    signal?: AbortSignal,
  ): Promise<RespondInterruptResult> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Interrupt wait aborted'));
        return;
      }
      const list = this.waiters.get(interruptId) ?? [];
      const remove = () => {
        signal?.removeEventListener('abort', onAbort);
        const current = this.waiters.get(interruptId);
        if (!current) return;
        const next = current.filter(fn => fn !== wrappedResolve);
        if (next.length) this.waiters.set(interruptId, next);
        else this.waiters.delete(interruptId);
      };
      const onAbort = () => {
        remove();
        reject(new Error('Interrupt wait aborted'));
      };
      const wrappedResolve = (res: RespondInterruptResult) => {
        remove();
        resolve(res);
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      list.push(wrappedResolve);
      this.waiters.set(interruptId, list);
      // Register first so a concurrent resolution cannot fall between read and subscribe.
      void this.repository
        .findInterruptById(interruptId)
        .then(record => {
          if (!record || record.status === 'expired')
            throw new Error('Interrupt unavailable');
          if (record.status !== 'pending')
            wrappedResolve(this.resolution(record, true));
        })
        .catch((error: unknown) => {
          remove();
          reject(error);
        });
    });
  }

  findInterrupt(
    interruptId: string,
  ): Promise<AgentInterruptRecord | undefined> {
    return this.repository.findInterruptById(interruptId);
  }

  listInterrupts(filter?: {
    projectId?: string;
    runId?: string;
    status?: InterruptStatus;
    kind?: InterruptKind;
    limit?: number;
  }): Promise<AgentInterruptRecord[]> {
    return this.repository.listInterrupts(filter);
  }

  getMetrics(filter?: {
    projectId?: string;
    limit?: number;
  }): Promise<HitlMetricsSummary> {
    return this.repository.getMetricsSummary(filter);
  }

  expireStale(): Promise<number> {
    return this.repository.expireStaleInterrupts();
  }
}
