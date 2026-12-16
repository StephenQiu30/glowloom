import {
  reviewCheckpoint,
  type ReviewCheckpoint,
} from '../delegation/review-agent.client.js';
import type {OperationCheckpoint} from '../../infrastructure/go-business/operation-receipt.client.js';
import type {Prisma, PrismaClient} from '../../generated/prisma/client.js';
import type {
  TaskPlanSnapshot,
  TaskPlanStep,
} from '../orchestration/orchestration.types.js';
import type {
  DispatchState,
  SessionPlanDispatch,
  StepDispatch,
} from '../orchestration/temporal/temporal.contracts.js';
import {planProgress, planStepProgress} from './plan-progress.helper.js';
import type {RunEvent, StartRunInput} from './session.types.js';

type Append = (
  tx: Prisma.TransactionClient,
  runId: string,
  event: string,
  payload: Record<string, unknown>,
) => Promise<RunEvent>;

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

  async freeze(
    owner: string,
    plan: TaskPlanSnapshot,
    dispatch: SessionPlanDispatch,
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

  // Temporal only releases a frozen slot. It never reissues a model or owner command.
  async poll({
    runId,
    projectId,
    planId,
    version,
    node,
  }: StepDispatch): Promise<DispatchState | undefined> {
    const row = await this.db.planStep.findFirst({
      where: {
        runId,
        planId,
        version,
        stepId: node.id,
        capabilityDigest: node.digest,
        run: {session: {projectId}},
      },
      select: {state: true, run: {select: {status: true, workflowRunId: true}}},
    });
    if (!row) return 'failed';
    if (
      row.state === 'completed' ||
      row.state === 'skipped' ||
      row.state === 'failed' ||
      row.state === 'waiting_approval'
    )
      return row.state;
    if (
      row.run.status !== 'running' ||
      row.run.workflowRunId?.startsWith('temporal:')
    )
      return 'failed';
    if (row.state === 'pending')
      await this.db.planStep.updateMany({
        where: {runId, planId, version, stepId: node.id, state: 'pending'},
        data: {state: 'ready', updatedAt: new Date()},
      });
    return undefined;
  }

  async state(runId: string, planId: string, version: number, stepId: string) {
    return this.db.planStep.findUniqueOrThrow({
      where: {runId_planId_version_stepId: {runId, planId, version, stepId}},
      select: {state: true, outputText: true},
    });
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
      if (
        prior &&
        (prior.digest !== next.digest ||
          prior.delegationId !== next.delegationId ||
          prior.deadline !== next.deadline ||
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
      const current = operations[operation.key];
      if (receiptId) {
        if (
          !current ||
          typeof current !== 'object' ||
          Array.isArray(current) ||
          current.inputHash !== operation.inputHash ||
          current.callId !== operation.callId ||
          current.name !== operation.name ||
          current.receiptId
        )
          throw new Error('plan_step_receipt_conflict');
      } else if (current) throw new Error('plan_step_operation_conflict');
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
          ? ['ready']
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

  // Only a checkpoint boundary may change owners. An in-flight action is uncertain.
  // Never retry a Pi step from a tool receipt. Only reconcile the original call.
  async reconcileInterrupted(
    runId: string,
    lookup: (operation: OperationCheckpoint) => Promise<string>,
  ) {
    const rows = await this.db.planStep.findMany({
      where: {runId, state: 'running'},
      select: {planId: true, version: true, stepId: true, operations: true},
    });
    if (!rows.length) return 'lease_expired_recovered';
    for (const {planId, version, stepId, operations} of rows) {
      for (const [key, value] of Object.entries(
        operations as Prisma.JsonObject,
      )) {
        if (key === 'review') continue;
        const op = value as unknown as OperationCheckpoint & {
          receiptId?: string;
        };
        if (op.receiptId) continue;
        const receipt = await lookup(op).catch(() => undefined);
        if (!receipt) return 'plan_step_write_receipt_unconfirmed';
        await this.db.$transaction(async tx => {
          const locked = await tx.$queryRaw<
            unknown[]
          >`SELECT id FROM agent.service_runs WHERE id=${runId}::uuid
            AND status='running' AND workflow_run_id IS NULL AND lease_until<clock_timestamp() FOR UPDATE`;
          if (!locked.length) return;
          const where = {
            runId_planId_version_stepId: {runId, planId, version, stepId},
          };
          const row = await tx.planStep.findUniqueOrThrow({where});
          const entries = row.operations as Prisma.JsonObject;
          const current = entries[key] as unknown as OperationCheckpoint & {
            receiptId?: string;
          };
          if (
            row.state !== 'running' ||
            current?.receiptId ||
            current?.callId !== op.callId ||
            current.inputHash !== op.inputHash
          )
            return;
          await tx.planStep.update({
            where,
            data: {
              operations: {...entries, [key]: {...op, receiptId: receipt}},
              updatedAt: new Date(),
            },
          });
        });
      }
    }
    return 'plan_step_interrupted';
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
      // Only a pinned, idempotent read delegation can resume mid-step.
      for (const row of rows) {
        if (['completed', 'ready', 'pending'].includes(row.state)) continue;
        const step = row.definition as unknown as TaskPlanStep;
        const operations = row.operations as Prisma.JsonObject;
        if (
          row.state !== 'running' ||
          !step.remoteReview ||
          step.requiresWrite ||
          Object.keys(operations).length !== 1 ||
          !reviewCheckpoint.safeParse(operations.review).success
        )
          return;
      }
      const run = await tx.serviceRun.findUniqueOrThrow({
        where: {id: runId},
        include: {session: true},
      });
      const {
        actorId,
        orgId,
        scopeId,
        projectId,
        archivedAt,
        executionRevision,
      } = run.session;
      if (archivedAt || executionRevision !== run.acceptedRevision) return;
      await tx.planStep.updateMany({
        where: {runId, planId, version, state: 'running'},
        data: {state: 'ready', updatedAt: new Date()},
      });
      const steps = rows.map(row => {
        const step = row.definition as unknown as TaskPlanStep;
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
