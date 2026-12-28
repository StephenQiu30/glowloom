import {terminalReview} from '@/modules/delegation/review-state.helper.js';
import {
  reviewCheckpoint,
  remoteCheckpoint,
  type ReviewCheckpoint,
} from '@/modules/delegation/review-agent.client.js';
import type {OperationCheckpoint} from '@/infrastructure/go-business/operation-receipt.client.js';
import type {Prisma, PrismaClient} from '@/generated/prisma/client.js';
import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '@/modules/orchestration/orchestration.types.js';
import {asRecord} from '@/modules/session/session-identity.helper.js';
import {
  planProgress,
  planStepProgress,
  partialDelivery,
} from '@/modules/session/plan-progress.helper.js';
import type {RunEvent, StartRunInput} from '@/modules/session/session.types.js';

type Append = (
  tx: Prisma.TransactionClient,
  runId: string,
  event: string,
  payload: Record<string, unknown>,
) => Promise<RunEvent>;

function sameOperation(
  current: Record<string, unknown>,
  op: OperationCheckpoint,
) {
  return (
    current.owner === op.owner &&
    current.sceneDigest === op.sceneDigest &&
    current.key === op.key &&
    current.callId === op.callId &&
    current.name === op.name &&
    current.inputHash === op.inputHash &&
    current.contractVersion === op.contractVersion
  );
}

function sceneOperation(operations: unknown) {
  const entries = Object.entries(asRecord(operations));
  if (entries.length !== 1 || !entries[0]) return;
  const [key, value] = entries[0];
  const op = asRecord(value);
  if (
    op.owner === 'canvas' &&
    op.name === 'create_scene' &&
    op.key === key &&
    op.contractVersion === 'v1' &&
    typeof op.sceneDigest === 'string' &&
    /^[0-9a-f]{64}$/.test(op.sceneDigest)
  )
    return value as OperationCheckpoint & {receiptId?: string};
}
export class PlanCheckpointRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly append: Append,
  ) {}

  private async lock(
    tx: Prisma.TransactionClient,
    runId: string,
    owner: string,
  ) {
    const rows = await tx.$queryRaw<unknown[]>`SELECT id FROM agent.service_runs
      WHERE id=${runId}::uuid AND status='running' AND lease_owner=${owner} AND lease_until>clock_timestamp() FOR UPDATE`;
    if (!rows.length) throw new Error('plan_lease_lost');
  }

  async remoteTask(
    runId: string,
    owner: string,
    delegationId: string,
    next?: ReviewCheckpoint,
  ) {
    return this.db.$transaction(async tx => {
      await this.lock(tx, runId, owner);
      const where = {runId_delegationId: {runId, delegationId}};
      const row = await tx.remoteTask.findUnique({where});
      const prior = remoteCheckpoint.optional().parse(row?.checkpoint);
      if (!next) return prior;
      const value = remoteCheckpoint.parse(next);
      if (
        value.delegationId !== delegationId ||
        (prior &&
          (prior.digest !== value.digest ||
            prior.interactionId !== value.interactionId ||
            JSON.stringify(prior.assignment) !==
              JSON.stringify(value.assignment) ||
            JSON.stringify(prior.sources) !== JSON.stringify(value.sources) ||
            prior.registryHash !== value.registryHash ||
            prior.deadline !== value.deadline ||
            (prior.taskId &&
              (prior.taskId !== value.taskId ||
                prior.contextId !== value.contextId)) ||
            (terminalReview(prior.state) && prior.state !== value.state) ||
            (prior.artifactId && prior.artifactId !== value.artifactId) ||
            (prior.artifactDigest &&
              prior.artifactDigest !== value.artifactDigest)))
      )
        throw new Error('remote_checkpoint_conflict');
      await tx.remoteTask.upsert({
        where,
        create: {runId, delegationId, checkpoint: value},
        update: {checkpoint: value},
      });
      return value;
    });
  }

  async closeRemoteTasks(
    runId: string,
    close: (
      projectId: string,
      checkpoint: ReviewCheckpoint,
    ) => Promise<ReviewCheckpoint>,
  ) {
    const rows = await this.db.remoteTask.findMany({
      where: {runId, run: {status: {in: ['cancelled', 'failed', 'completed']}}},
      select: {
        delegationId: true,
        checkpoint: true,
        run: {select: {session: {select: {projectId: true}}}},
      },
    });
    await Promise.all(
      rows.map(async row => {
        const prior = remoteCheckpoint.parse(row.checkpoint);
        if (!prior.taskId || terminalReview(prior.state)) return;
        const next = await close(row.run.session.projectId, prior);
        await this.db.remoteTask.updateMany({
          where: {
            runId,
            delegationId: row.delegationId,
            checkpoint: {equals: prior},
          },
          data: {checkpoint: next},
        });
      }),
    );
  }

  async freeze(
    owner: string,
    plan: TaskPlanSnapshot,
    dispatch: {
      runId: string;
      planId: string;
      version: number;
      nodes: Array<{id: string; digest: string}>;
    },
  ) {
    const {runId, planId, version, nodes} = dispatch;
    return this.db.$transaction(async tx => {
      await this.lock(tx, runId, owner);
      const existing = await tx.planStep.findMany({
        where: {runId, version},
        orderBy: {ordinal: 'asc'},
      });
      if (existing.length) {
        if (
          existing.length !== nodes.length ||
          existing.some(
            (row, i) =>
              row.planId !== planId ||
              row.stepId !== nodes[i]?.id ||
              row.capabilityDigest !== nodes[i]?.digest,
          )
        )
          throw new Error('plan_capability_changed');
        return [];
      }
      for (const [ordinal, step] of plan.steps.entries()) {
        const prior =
          step.status === 'completed'
            ? await tx.planStep.findFirstOrThrow({
                where: {
                  runId,
                  planId,
                  stepId: step.stepId,
                  version: version - 1,
                  state: 'completed',
                },
              })
            : undefined;
        await tx.planStep.create({
          data: {
            runId,
            planId,
            version,
            stepId: step.stepId,
            ordinal,
            definition: step as unknown as Prisma.InputJsonValue,
            capabilityDigest: nodes[ordinal]!.digest,
            state: step.status,
            outputText: prior?.outputText ?? null,
            ...(prior
              ? {operations: prior.operations as Prisma.InputJsonObject}
              : {}),
          },
        });
      }
      return [
        await this.append(tx, runId, 'plan.created', {
          root_run_id: runId,
          ...planProgress(plan),
        }),
      ];
    });
  }

  // No result text or authority crosses this read. The conditional transition
  // claims each released step under the current Run lease and database clock.
  async released(
    runId: string,
    owner: string,
    planId: string,
    version: number,
  ) {
    const rows = await this.db.planStep.findMany({
      where: {
        runId,
        planId,
        version,
        run: {
          status: 'running',
          leaseOwner: owner,
          steps: {none: {version: {gt: version}}},
        },
      },
      select: {state: true, stepId: true},
      orderBy: {ordinal: 'asc'},
    });
    if (!rows.length) throw new Error('plan_dispatch_stopped');
    return rows.filter(row => row.state === 'ready').map(row => row.stepId);
  }

  async state(runId: string, planId: string, version: number, stepId: string) {
    return this.db.planStep.findUniqueOrThrow({
      where: {runId_planId_version_stepId: {runId, planId, version, stepId}},
      select: {state: true, outputText: true},
    });
  }

  async scene(runId: string, plan: TaskPlanSnapshot, stepId: string) {
    const {planId, version} = plan;
    const [step, event] = await Promise.all([
      this.db.planStep.findUniqueOrThrow({
        where: {runId_planId_version_stepId: {runId, planId, version, stepId}},
        select: {state: true, operations: true},
      }),
      this.db.serviceRunEvent.findFirst({
        where: {runId, eventType: 'canvas.scene.applied'},
        select: {seq: true},
      }),
    ]);
    const op = sceneOperation(step.operations);
    if (!op || !['completed', 'running'].includes(step.state))
      throw new Error('canvas_scene_unconfirmed');
    return {op, announced: !!event};
  }

  async review(
    runId: string,
    owner: string,
    planId: string,
    version: number,
    stepId: string,
    next?: ReviewCheckpoint,
  ) {
    return this.db.$transaction(async tx => {
      await this.lock(tx, runId, owner);
      const where = {
        runId_planId_version_stepId: {runId, planId, version, stepId},
      };
      const row = await tx.planStep.findUniqueOrThrow({
        where,
        select: {operations: true, state: true},
      });
      if (row.state !== 'running') throw new Error('plan_step_not_active');
      const operations = row.operations as Prisma.JsonObject;
      const prior = reviewCheckpoint.optional().parse(operations.review);
      if (!next) return prior;
      next = reviewCheckpoint.parse(next);
      if (
        prior &&
        (prior.digest !== next.digest ||
          prior.delegationId !== next.delegationId ||
          prior.deadline !== next.deadline ||
          prior.registryHash !== next.registryHash ||
          JSON.stringify(prior.sources) !== JSON.stringify(next.sources) ||
          prior.interactionId !== next.interactionId ||
          (prior.artifactId && prior.artifactId !== next.artifactId) ||
          (prior.artifactDigest &&
            prior.artifactDigest !== next.artifactDigest) ||
          (terminalReview(prior.state) && prior.state !== next.state) ||
          (prior.answeredId !== next.answeredId &&
            (!next.answeredId || next.answeredId !== prior.interactionId)) ||
          (prior.taskId && prior.taskId !== next.taskId) ||
          (prior.contextId && prior.contextId !== next.contextId))
      )
        throw new Error('plan_step_delegation_conflict');
      await tx.planStep.update({
        where,
        data: {
          operations: {...operations, review: next},
          updatedAt: new Date(),
        },
      });
      return next;
    });
  }

  // The private row remains the source of the task ID. Network I/O is
  // outside the transaction. A late callback cannot replace another receipt.
  async closePausedReviews(
    runId: string,
    close: (
      projectId: string,
      checkpoint: ReviewCheckpoint,
    ) => Promise<ReviewCheckpoint>,
  ) {
    const rows = await this.db.planStep.findMany({
      where: {
        runId,
        state: {in: ['ready', 'running']},
        run: {status: {in: ['failed', 'cancelled']}},
      },
      select: {
        planId: true,
        version: true,
        stepId: true,
        operations: true,
        run: {select: {session: {select: {projectId: true}}}},
      },
    });
    for (const row of rows) {
      const operations = asRecord(row.operations);
      const current = reviewCheckpoint.optional().parse(operations.review);
      if (
        !current?.interactionId ||
        !current.taskId ||
        terminalReview(current.state)
      )
        continue;
      const receipt = await close(row.run.session.projectId, current);
      if (
        receipt.taskId !== current.taskId ||
        receipt.contextId !== current.contextId ||
        !terminalReview(receipt.state)
      )
        throw new Error('plan_step_remote_cancel_pending');
      await this.db.planStep.updateMany({
        where: {
          runId,
          planId: row.planId,
          version: row.version,
          stepId: row.stepId,
          operations: {equals: operations as Prisma.InputJsonObject},
        },
        data: {
          state: 'failed',
          operations: {
            ...(operations as Prisma.InputJsonObject),
            review: receipt,
          },
          updatedAt: new Date(),
        },
      });
    }
  }

  // A non-DAG run has a single execution boundary. It is never a resumable plan.
  async recordRunOperation(
    runId: string,
    owner: string,
    operation: OperationCheckpoint,
    receiptId?: string,
  ) {
    return this.recordOperation(
      runId,
      owner,
      'pi:run',
      1,
      'run',
      operation,
      receiptId,
    );
  }

  async recordOperation(
    runId: string,
    owner: string,
    planId: string,
    version: number,
    stepId: string,
    operation: OperationCheckpoint,
    receiptId?: string,
  ) {
    await this.db.$transaction(async tx => {
      await this.lock(tx, runId, owner);
      const where = {
        runId_planId_version_stepId: {runId, planId, version, stepId},
      };
      if (planId === 'pi:run' && !receiptId) {
        await tx.planStep.createMany({
          data: [
            {
              runId,
              planId,
              stepId,
              version,
              ordinal: 0,
              state: 'running',
              definition: {requiresWrite: true},
              capabilityDigest: 'pi:run:v1',
            },
          ],
          skipDuplicates: true,
        });
      }
      const row = await tx.planStep.findUniqueOrThrow({
        where,
        select: {operations: true, state: true},
      });
      if (row.state !== 'running') throw new Error('plan_step_not_active');
      const operations = row.operations as Prisma.JsonObject;
      const current = asRecord(operations[operation.key]);
      if (receiptId) {
        if (
          !sameOperation(current, operation) ||
          (current.receiptId && current.receiptId !== receiptId)
        )
          throw new Error('plan_step_receipt_conflict');
        if (current.receiptId === receiptId) return;
      } else if (operations[operation.key])
        throw new Error('plan_step_operation_conflict');
      await tx.planStep.update({
        where,
        data: {
          operations: {
            ...operations,
            [operation.key]: {...operation, ...(receiptId ? {receiptId} : {})},
          },
          updatedAt: new Date(),
        },
      });
    });
  }

  async transition(
    runId: string,
    owner: string,
    plan: TaskPlanSnapshot,
    step: TaskPlanStep,
    output?: string,
  ) {
    const {planId, version} = plan;
    return this.db.$transaction(async tx => {
      await this.lock(tx, runId, owner);
      const states =
        step.status === 'running'
          ? ['pending', 'ready']
          : step.status === 'skipped'
            ? ['pending', 'ready', 'running']
            : ['running'];
      const changed = await tx.planStep.updateMany({
        where: {
          runId,
          planId,
          version,
          stepId: step.stepId,
          state: {in: states},
          run: {steps: {none: {version: {gt: version}}}},
        },
        data: {
          state: step.status,
          outputText: output ?? null,
          updatedAt: new Date(),
        },
      });
      if (changed.count !== 1) throw new Error('plan_step_transition_conflict');
      return [
        await this.append(tx, runId, 'plan.step.updated', {
          root_run_id: runId,
          plan_id: planId,
          version,
          ...planStepProgress(step),
        }),
      ];
    });
  }

  // The original plan worker has relinquished its lease. Only the approval
  // workflow can finish this step, in the same transaction as its Run receipt.
  async advanceApproval(
    tx: Prisma.TransactionClient,
    runId: string,
    status: 'running' | 'completed' | 'failed' | 'skipped',
    late: boolean,
  ) {
    const handoff = await tx.serviceRunEvent.findFirst({
      where: {
        runId,
        eventType: 'plan.step.updated',
        payload: {path: ['status'], equals: 'waiting_approval'},
      },
      orderBy: {seq: 'desc'},
      select: {payload: true},
    });
    const {
      plan_id: planId,
      version,
      step_id: stepId,
    } = asRecord(handoff?.payload);
    // Direct approvals can start without a plan.
    if (
      typeof planId !== 'string' ||
      typeof version !== 'number' ||
      typeof stepId !== 'string'
    )
      return [];
    const key = {runId, planId, version, stepId};
    const current = await tx.planStep.findUnique({
      where: {runId_planId_version_stepId: key},
      select: {definition: true},
    });
    if (!current) return [];
    // A delayed, authoritative confirmation may repair an uncertain attempt
    // but must never complete another failed step in the same plan.
    const prior = late
      ? ['failed']
      : status === 'running'
        ? ['waiting_approval']
        : ['waiting_approval', 'running'];
    const result = await tx.planStep.updateMany({
      where: {...key, state: {in: prior}},
      data: {
        state: status,
        outputText: status === 'completed' ? '已按确认的报价提交任务。' : null,
        updatedAt: new Date(),
      },
    });
    if (!result.count || planId === 'pi:run') return [];
    return [
      await this.append(tx, runId, 'plan.step.updated', {
        root_run_id: runId,
        plan_id: planId,
        version,
        ...planStepProgress({
          ...(current.definition as unknown as TaskPlanStep),
          status,
        }),
      }),
    ];
  }

  // The terminal transition holds the Run lock. Project only progress, never private outputs.
  async delivery(
    tx: Prisma.TransactionClient,
    runId: string,
    livePlan: unknown,
    rejectedImageCall?: string,
  ) {
    const rows = await tx.planStep.findMany({
      where: {runId},
      orderBy: [{version: 'desc'}, {ordinal: 'asc'}],
      select: {
        planId: true,
        version: true,
        stepId: true,
        state: true,
        definition: true,
        operations: true,
      },
    });
    const latest = rows[0];
    if (
      !livePlan &&
      latest &&
      latest.planId !== 'pi:run' &&
      rows.some(row => row.state === 'completed')
    ) {
      // Restore only previously published summaries, never the private step output.
      const events = await tx.serviceRunEvent.findMany({
        where: {runId, eventType: 'plan.step.updated'},
        select: {payload: true},
        orderBy: {seq: 'desc'},
      });
      const steps = events
        .map(e => asRecord(e.payload))
        .filter(
          e =>
            e.plan_id === latest.planId &&
            e.version === latest.version &&
            e.status === 'completed',
        );
      return partialDelivery(rows, {steps});
    }
    return partialDelivery(rows, livePlan, rejectedImageCall);
  }

  async hasWrites(tx: Prisma.TransactionClient, runId: string) {
    const rows = await tx.$queryRaw<unknown[]>`SELECT 1 FROM agent.plan_steps
      WHERE run_id=${runId}::uuid AND operations - 'review' <> '{}'::jsonb LIMIT 1`;
    return rows.length > 0;
  }

  async interruptedSteps(runId: string) {
    const rows = await this.db.planStep.findMany({
      where: {runId, state: {in: ['running', 'failed']}},
      select: {planId: true, version: true, stepId: true, operations: true},
    });
    return rows.map(({operations, ...step}) => ({
      ...step,
      pending: Object.entries(asRecord(operations)).flatMap(([key, value]) => {
        const op = asRecord(value);
        return key !== 'review' && op.key === key && !op.receiptId
          ? [value as OperationCheckpoint]
          : [];
      }),
    }));
  }

  async recoverReceipts(
    runId: string,
    step: {planId: string; version: number; stepId: string},
    receipts: Array<{op: OperationCheckpoint; receiptId: string}>,
  ) {
    const {planId, version, stepId} = step;
    return this.db.$transaction(async tx => {
      const locked = await tx.$queryRaw<
        unknown[]
      >`SELECT id FROM agent.service_runs WHERE id=${runId}::uuid
        AND status='running' AND workflow_run_id IS NULL AND lease_until<clock_timestamp() FOR UPDATE`;
      if (!locked.length) return;
      const where = {
        runId_planId_version_stepId: {runId, planId, version, stepId},
      };
      const row = await tx.planStep.findUniqueOrThrow({where});
      if (row.state !== 'running' && row.state !== 'failed') return;
      const entries = {...(row.operations as Prisma.JsonObject)};
      let changed = false;
      for (const {op, receiptId} of receipts) {
        const current = asRecord(entries[op.key]);
        if (current.receiptId || !sameOperation(current, op)) continue;
        entries[op.key] = {...op, receiptId};
        changed = true;
      }
      if (changed)
        await tx.planStep.update({
          where,
          data: {operations: entries, updatedAt: new Date()},
        });
    });
  }

  async reclaim(
    runId: string,
    owner: string,
    leaseMs: number,
  ): Promise<{plan: TaskPlanSnapshot; input: StartRunInput} | undefined> {
    return this.db.$transaction(async tx => {
      const locked = await tx.$queryRaw<
        unknown[]
      >`SELECT id FROM agent.service_runs WHERE id=${runId}::uuid AND status='running'
        AND workflow_run_id IS NULL AND lease_until<clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM agent.service_control_inbox WHERE root_run_id=${runId}::uuid) FOR UPDATE`;
      if (!locked.length) return;
      const latest = await tx.planStep.findFirst({
        where: {runId},
        orderBy: {version: 'desc'},
      });
      if (!latest || latest.planId === 'pi:run') return;
      const {version, planId} = latest;
      const rows = await tx.planStep.findMany({
        where: {runId, planId, version},
        orderBy: {ordinal: 'asc'},
      });
      const run = await tx.serviceRun.findUniqueOrThrow({
        where: {id: runId},
        include: {session: true},
      });
      let sceneStep: string | undefined;
      // A paused remote read continues from its pinned task. A terminal Canvas
      // write stays running until its owner receipt and original projection agree.
      for (const row of rows) {
        if (['completed', 'ready', 'pending'].includes(row.state)) continue;
        const step = row.definition as unknown as TaskPlanStep;
        const operations = row.operations as Prisma.JsonObject;
        if (
          row.state === 'running' &&
          step.kind === 'tool' &&
          step.requiresWrite &&
          asRecord(run.manifest).creation_flow &&
          sceneOperation(operations) &&
          rows.every(other => other === row || other.state === 'completed')
        ) {
          sceneStep = row.stepId;
          continue;
        }
        if (
          row.state !== 'running' ||
          !step.remoteReview ||
          step.requiresWrite ||
          Object.keys(operations).length !== 1 ||
          !reviewCheckpoint.safeParse(operations.review).success
        )
          return;
      }
      const {
        actorId,
        orgId,
        scopeId,
        projectId,
        archivedAt,
        executionRevision,
      } = run.session;
      if (archivedAt || executionRevision !== run.acceptedRevision) return;
      if (!sceneStep)
        await tx.planStep.updateMany({
          where: {runId, planId, version, state: 'running'},
          data: {state: 'ready', updatedAt: new Date()},
        });
      const steps = rows.map(row => {
        const step = row.definition as unknown as TaskPlanStep;
        if (row.stepId === sceneStep)
          return {...step, status: 'running' as const};
        if (row.state === 'completed')
          return {
            ...step,
            status: 'completed' as const,
            outputSummary: row.outputText!.slice(0, 240),
          };
        return step;
      });
      await tx.$executeRaw`UPDATE agent.service_runs SET lease_owner=${owner},lease_until=clock_timestamp()+(${leaseMs}||' milliseconds')::interval WHERE id=${runId}::uuid`;
      return {
        plan: {planId, version, replanCount: version - 1, steps},
        input: {
          identity: {actorId, orgId, scopeId, projectId},
          sessionId: run.sessionId,
          requestId: run.requestId,
          goal: run.goal,
          manifest: run.manifest as Record<string, unknown>,
          expectedExecutionRevision: Number(run.acceptedRevision) - 1,
          ...(run.input ? {input: run.input as Record<string, unknown>} : {}),
        },
      };
    });
  }
}
