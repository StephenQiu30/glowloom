import { Injectable } from '@nestjs/common';
import { HitlPolicyEngineService } from './hitl-policy.service.js';
import { HitlRepository } from './hitl.repository.js';
import {
  respondInterruptSchema,
  type AgentInterruptRecord,
  type CreateInterruptInput,
  type HitlMetricsSummary,
  type InterruptKind,
  type InterruptStatus,
  type RespondInterruptInput,
  type RespondInterruptResult,
} from './hitl.types.js';

export interface InterruptLifecycleHooks {
  onInterrupted?: (record: AgentInterruptRecord) => Promise<void> | void;
  onResumed?: (result: RespondInterruptResult) => Promise<void> | void;
}

/**
 * Unified HITL Interrupt / Checkpoint / Resume coordinator (Design 58 §4.2).
 *
 * Persists durable interrupts & checkpoints to Agent PostgreSQL (`agent_interrupts`)
 * and provides idempotent resolution + structured resume directives for both
 * Temporal durable workflows and in-process awaiters.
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
    const payload: Record<string, unknown> = {
      ...(input.data ?? {}),
      ...(input.feedback ? { feedback: input.feedback } : {}),
    };
    const { record, deduplicated } = await this.repository.resolveInterrupt(
      interruptId,
      {
        decisionId: input.decisionId,
        action: input.action,
        ...(Object.keys(payload).length > 0 ? { payload } : {}),
        ...(input.actorId ? { resolvedBy: input.actorId } : {}),
      },
    );

    const editedStepsRaw = Array.isArray(payload.steps)
      ? payload.steps
      : undefined;
    const editedSteps = editedStepsRaw
      ?.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object',
      )
      .filter((item) => typeof item.stepId === 'string')
      .map((item) => ({
        stepId: String(item.stepId),
        enabled: item.enabled !== false,
        ...(typeof item.goal === 'string' ? { goal: item.goal } : {}),
      }));

    const result: RespondInterruptResult = {
      interrupt: record,
      deduplicated,
      resumeDirective: {
        action: record.resolutionAction ?? input.action,
        ...(input.action === 'edit' && input.data
          ? { editedArgs: input.data }
          : {}),
        ...(editedSteps && editedSteps.length > 0 ? { editedSteps } : {}),
        ...(input.action === 'provide_input' && input.data
          ? { providedSlots: input.data }
          : {}),
        ...(input.feedback ? { feedback: input.feedback } : {}),
      },
    };

    if (!deduplicated) {
      await hooks?.onResumed?.(result);
      const pendingWaiters = this.waiters.get(interruptId);
      if (pendingWaiters) {
        this.waiters.delete(interruptId);
        for (const resolve of pendingWaiters) {
          resolve(result);
        }
      }
    }
    return result;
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
      const onAbort = () => {
        const current = this.waiters.get(interruptId);
        if (current) {
          const next = current.filter((fn) => fn !== wrappedResolve);
          if (next.length > 0) this.waiters.set(interruptId, next);
          else this.waiters.delete(interruptId);
        }
        reject(new Error('Interrupt wait aborted'));
      };
      const wrappedResolve = (res: RespondInterruptResult) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      list.push(wrappedResolve);
      this.waiters.set(interruptId, list);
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
