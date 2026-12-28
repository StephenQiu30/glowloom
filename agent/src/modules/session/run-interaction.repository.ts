import {
  reviewCheckpoint,
  remoteCheckpoint,
} from '@/modules/delegation/review-agent.client.js';
import {
  terminalReview,
  reviewWaitSchema,
  type ReviewReply,
} from '@/modules/delegation/review-state.helper.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {Prisma, type PrismaClient} from '@/generated/prisma/client.js';
import {HitlRepository} from '@/modules/hitl/hitl.repository.js';
import {HitlCheckpointService} from '@/modules/hitl/hitl-checkpoint.service.js';
import {HitlPolicyEngineService} from '@/modules/hitl/hitl-policy.service.js';
import {
  interactionActions,
  interactionScope,
  interactionView,
  reducedPlan,
  responseSchema,
  resumeInteraction,
  type InteractionRequest,
  type InteractionResponse,
  type InteractionResume,
  type InteractionScope,
} from '@/modules/hitl/hitl-interaction.helper.js';
import {activeLease} from '@/modules/session/run-runtime.repository.js';
import type {RunEvent, StartRunInput} from '@/modules/session/session.types.js';

type Append = (
  tx: Prisma.TransactionClient,
  runId: string,
  event: string,
  data: Record<string, unknown>,
) => Promise<RunEvent>;
type Close = (
  tx: Prisma.TransactionClient,
  runId: string,
  reason: 'cancelled' | 'expired',
) => Promise<RunEvent[]>;

const unavailable = () =>
  new AgentError('not_found', '交互不存在或已失效', 404);
const stale = () =>
  new AgentError('revision_conflict', '此交互已过期或已处理', 409);
const marker = (id: string) => 'review:' + id;
const anyMarker = (owner: string | null) =>
  owner?.startsWith('review:') === true;

function scoped(tx: Prisma.TransactionClient) {
  const repository = new HitlRepository({client: tx});
  return new HitlCheckpointService(
    repository,
    new HitlPolicyEngineService(repository),
  );
}

export type ClaimInteraction =
  {events: RunEvent[]} | {input: StartRunInput; resume: InteractionResume};

export class RunInteractionRepository {
  constructor(
    private readonly db: PrismaClient,
    private readonly append: Append,
    private readonly close: Close,
  ) {}

  async policy(sessionId: string, projectId: string) {
    const repository = new HitlRepository({client: this.db});
    return repository.resolveEffectivePolicy({sessionId, projectId});
  }

  async pause(
    runId: string,
    owner: string,
    request: InteractionRequest,
    timeoutSec: number,
  ) {
    const id = randomUUID();
    return this.db.$transaction(async tx => {
      const rows = await tx.$queryRaw<unknown>(Prisma.sql`
        SELECT id FROM agent.service_runs WHERE id=${runId}::uuid AND ${activeLease(owner)}
          AND workflow_run_id IS NULL AND NOT EXISTS (SELECT 1 FROM agent.service_control_inbox WHERE root_run_id=${runId}::uuid)
        FOR UPDATE`);
      if (!z.array(z.object({id: z.uuid()})).parse(rows).length) throw stale();
      const run = await tx.serviceRun.findUniqueOrThrow({
        where: {id: runId},
        include: {session: true},
      });
      const {actorId, orgId, projectId, executionRevision, archivedAt} =
        run.session;
      if (archivedAt || executionRevision !== run.acceptedRevision)
        throw stale();
      const plan = request.plan
        ? {
            ...request.plan,
            steps: request.plan.steps.map(step => {
              const saved = {...step};
              delete saved.outputSummary;
              return saved;
            }),
          }
        : undefined;
      if (request.remote) {
        const {deadline, stepId, delegationId, taskId} = reviewWaitSchema.parse(
          request.remote,
        );
        if (deadline <= Date.now()) throw stale();
        if (!plan) {
          const where = {runId_delegationId: {runId, delegationId}};
          const row = await tx.remoteTask.findUniqueOrThrow({where});
          const receipt = remoteCheckpoint.parse(row.checkpoint);
          if (
            !receipt.assignment ||
            receipt.assignment.expertId !== stepId ||
            receipt.delegationId !== delegationId ||
            receipt.taskId !== taskId ||
            receipt.deadline !== deadline ||
            (request.remote.reason === 'input' &&
              receipt.state !== 'TASK_STATE_INPUT_REQUIRED')
          )
            throw stale();
          await tx.remoteTask.update({
            where,
            data: {
              checkpoint: {
                ...receipt,
                interactionId: id,
                ...(request.remote.reason === 'input'
                  ? {pendingAnswerId: id}
                  : {}),
              },
            },
          });
        } else {
          const where = {
            runId_planId_version_stepId: {
              runId,
              planId: plan.planId,
              version: plan.version,
              stepId,
            },
          };
          const step = await tx.planStep.findUniqueOrThrow({where});
          const operations = step.operations as Prisma.JsonObject;
          const review = reviewCheckpoint.parse(operations.review);
          if (
            step.state !== 'running' ||
            review.deadline !== deadline ||
            review.taskId !== taskId ||
            review.delegationId !== delegationId
          )
            throw stale();
          // Park the same released read. Only the holder of a fresh lease may
          // take it after the creator has replied. Store just the reply pointer.
          await tx.planStep.update({
            where,
            data: {
              state: 'ready',
              operations: {
                ...operations,
                review: {...review, interactionId: id},
              },
              updatedAt: new Date(),
            },
          });
        }
        timeoutSec = Math.min(
          timeoutSec,
          Math.max(1, Math.floor((deadline - Date.now()) / 1000)),
        );
      }
      const record = await scoped(tx).openInterrupt({
        id,
        runId,
        actorId,
        orgId,
        projectId,
        sessionId: run.sessionId,
        title: request.title.slice(0, 300),
        kind: request.kind,
        allowedActions: interactionActions(request),
        timeoutSec,
        checkpoint: {
          ...(plan ? {plan} : {}),
          metadata: {
            version: 1,
            ...(request.remote ? {remote: request.remote} : {}),
            ...(request.fingerprints
              ? {fingerprints: request.fingerprints}
              : {}),
            ...(request.ready ? {ready: request.ready} : {}),
          },
        },
      });
      // Nothing can execute under this lease. The original worker stops renewing,
      // and any worker can reclaim only after a durable response or expiration.
      await tx.serviceRun.update({
        where: {id: runId},
        data: {leaseOwner: marker(id), leaseUntil: new Date(record.expiresAt)},
      });
      return this.append(tx, runId, 'interaction.requested', {
        interaction_id: id,
        kind: record.kind,
      });
    });
  }

  async reviewReply(runId: string, id: string): Promise<ReviewReply> {
    const record = await scoped(this.db).findInterrupt(id);
    if (
      !record ||
      record.runId !== runId ||
      record.status !== 'resolved' ||
      record.resolvedBy !== record.actorId ||
      !record.decisionId
    )
      throw stale();
    const {reason} = reviewWaitSchema.parse(record.checkpoint.metadata?.remote);
    if (
      record.resolutionAction !==
      (reason === 'input' ? 'provide_input' : 'approve')
    )
      throw stale();
    return {
      interactionId: id,
      decisionId: record.decisionId,
      ...(reason === 'input'
        ? {
            answer: z
              .string()
              .trim()
              .min(1)
              .max(2000)
              .parse(record.resolutionPayload?.answer),
          }
        : {}),
    };
  }

  async read(scope: InteractionScope) {
    const {runId, sessionId, ...identity} = interactionScope.parse(scope);
    const row = await this.db.agentInterrupt.findFirst({
      where: {
        runId,
        sessionId,
        actorId: identity.actorId,
        orgId: identity.orgId,
        projectId: identity.projectId,
        run: {sessionId, session: {...identity, archivedAt: null}},
      },
      orderBy: {createdAt: 'desc'},
      select: {id: true},
    });
    const record = row && (await scoped(this.db).findInterrupt(row.id));
    if (!record || record.checkpoint.metadata?.version !== 1)
      throw unavailable();
    return interactionView(record);
  }

  async respond(scope: InteractionScope, decision: InteractionResponse) {
    const {runId, sessionId, ...identity} = interactionScope.parse(scope);
    const {
      interactionId: id,
      action,
      decisionId,
      answer,
      omitStepIds,
    } = responseSchema.parse(decision);
    return this.db.$transaction(async tx => {
      const rows = await tx.$queryRaw<unknown>(
        Prisma.sql`SELECT id FROM agent.service_runs WHERE id=${runId}::uuid AND session_id=${sessionId}::uuid FOR UPDATE`,
      );
      if (!z.array(z.object({id: z.uuid()})).parse(rows).length)
        throw unavailable();
      const run = await tx.serviceRun.findFirst({
        where: {id: runId, sessionId, session: {...identity, archivedAt: null}},
        include: {session: true},
      });
      const manager = scoped(tx);
      const previous = await manager.findInterrupt(id);
      if (
        !run ||
        !previous ||
        previous.runId !== runId ||
        previous.sessionId !== sessionId ||
        previous.actorId !== identity.actorId ||
        previous.orgId !== identity.orgId ||
        previous.projectId !== identity.projectId ||
        previous.checkpoint.metadata?.version !== 1
      )
        throw unavailable();
      if (
        previous.checkpoint.metadata?.remote &&
        answer &&
        /bearer\s+|sk-[\w-]{8,}|私钥|密码[：:]|密钥[：:]/iu.test(answer)
      )
        throw new AgentError('invalid_request', '请勿向专业服务发送凭证。');
      const payload = {answer, omitStepIds};
      if (previous.status === 'pending') {
        if (
          run.status !== 'running' ||
          run.leaseOwner !== marker(id) ||
          run.session.executionRevision !== run.acceptedRevision ||
          run.workflowRunId ||
          (await tx.serviceControlInbox.count({where: {rootRunId: runId}}))
        )
          throw stale();
        if (action === 'edit') {
          const plan = previous.checkpoint.plan;
          if (previous.kind !== 'plan_review' || !plan) throw stale();
          reducedPlan(plan, omitStepIds);
        }
      }
      const {interrupt, deduplicated} = await manager.respondInterrupt(id, {
        actorId: identity.actorId,
        decisionId,
        action,
        data: payload,
      });
      const events: RunEvent[] = [];
      if (!deduplicated) {
        events.push(
          await this.append(tx, runId, 'interaction.resolved', {
            interaction_id: id,
            decision_id: decisionId,
            action,
          }),
        );
        if (action === 'cancel')
          events.push(...(await this.close(tx, runId, 'cancelled')));
        else
          await tx.serviceRun.update({
            where: {id: runId},
            data: {leaseUntil: new Date(0)},
          });
      }
      return {view: interactionView(interrupt), events};
    });
  }

  owns(owner: string | null) {
    return anyMarker(owner);
  }

  async claim(
    runId: string,
    lease: string,
    owner: string,
    leaseMs: number,
    recoverRemote = false,
  ): Promise<ClaimInteraction | undefined> {
    if (anyMarker(lease) === recoverRemote) return;
    return this.db.$transaction(async tx => {
      const rows =
        await tx.$queryRaw<unknown>(Prisma.sql`SELECT id FROM agent.service_runs
        WHERE id=${runId}::uuid AND status='running' AND workflow_run_id IS NULL
          AND lease_owner=${lease} AND lease_until<clock_timestamp()
          AND NOT EXISTS(SELECT 1 FROM agent.service_control_inbox WHERE root_run_id=${runId}::uuid) FOR UPDATE`);
      if (!z.array(z.object({id: z.uuid()})).parse(rows).length) return;
      const run = await tx.serviceRun.findUniqueOrThrow({
        where: {id: runId},
        include: {session: true},
      });
      const {
        actorId,
        orgId,
        scopeId,
        projectId,
        executionRevision,
        archivedAt,
      } = run.session;
      let resume: InteractionResume;
      if (recoverRemote) {
        if (
          archivedAt ||
          executionRevision !== run.acceptedRevision ||
          (await tx.planStep.count({where: {runId}}))
        )
          return;
        const rows = await tx.remoteTask.findMany({where: {runId}});
        const live = rows
          .map(r => remoteCheckpoint.parse(r.checkpoint))
          .filter(r => r.assignment && !terminalReview(r.state));
        if (live.length !== 1) return;
        const task = live[0]!;
        if (task.deadline <= Date.now())
          return {events: await this.close(tx, runId, 'expired')};
        resume = {
          remote: {
            reason: 'uncertain',
            stepId: task.assignment!.expertId,
            delegationId: task.delegationId,
            deadline: task.deadline,
            ...(task.interactionId ? {interactionId: task.interactionId} : {}),
            ...(task.taskId ? {taskId: task.taskId} : {}),
          },
        };
      } else {
        const record = await scoped(tx).findInterrupt(
          lease.slice('review:'.length),
        );
        if (
          !record ||
          record.runId !== runId ||
          record.status !== 'resolved' ||
          record.actorId !== actorId ||
          record.sessionId !== run.sessionId ||
          record.projectId !== projectId ||
          record.orgId !== orgId ||
          archivedAt ||
          executionRevision !== run.acceptedRevision
        ) {
          return {events: await this.close(tx, runId, 'expired')};
        }
        resume = resumeInteraction(record);
      }
      await tx.$executeRaw`UPDATE agent.service_runs SET lease_owner=${owner}, lease_until=clock_timestamp()+(${leaseMs}||' milliseconds')::interval WHERE id=${runId}::uuid`;
      return {
        resume,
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
