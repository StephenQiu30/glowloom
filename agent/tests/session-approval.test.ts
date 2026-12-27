import {fixtureProvider} from './pi-provider-fixture.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {SessionPlanService} from '../src/modules/session/session-plan.service.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';
import {PlanCapabilities} from '../src/modules/orchestration/plan-capabilities.service.js';
import type {TaskPlanSnapshot} from '../src/modules/orchestration/orchestration.types.js';

import {afterAll, beforeAll, describe, expect, it, jest} from '@jest/globals';

import {mockFn, retryAssertion} from './test-mocks.js';

const originalPropose = (() => mockFn())();

jest.unstable_mockModule(
  '../src/infrastructure/go-business/business-mcp.client.js',
  () => ({
    OfficialMcpClient: class {
      listTools = async () => ({});
      disconnect = async () => {};
    },
    createBusinessMcpClient: () => ({
      listTools: async () => ({
        glowloom_operation_propose: {
          inputSchema: z.object({operation_id: z.uuid()}),
          execute: originalPropose,
        },
        glowloom_operation_batch_propose: {
          inputSchema: z.object({batch_id: z.uuid()}),
          execute: originalPropose,
        },
        glowloom_operation_batch_confirm: {
          inputSchema: z.object({batch_id: z.uuid()}),
          execute: mockFn(),
        },
        glowloom_operation_confirm: {
          inputSchema: z.object({operation_id: z.uuid()}),
          execute: mockFn(),
        },
      }),
      disconnect: async () => {},
    }),
    createCanvasMcpClient: () => ({
      listTools: async () => ({}),
      disconnect: async () => {},
    }),
  }),
);

type SessionStore =
  import('../src/modules/session/session.repository.js').SessionStore;
type SessionService =
  import('../src/modules/session/session.service.js').SessionService;
type BusinessApproval =
  import('../src/infrastructure/go-business/approval.client.js').BusinessApproval;
const {
  ApprovalProposalError,
  approvalProposalSchema,
  BusinessApproval,
  ApprovalConfirmationDeclined,
  ApprovalReceiptError,
} = await import('../src/infrastructure/go-business/approval.client.js');
const {reconcileInterrupted} =
  await import('../src/modules/session/session-recovery.service.js');
const {HitlRepository} = await import('../src/modules/hitl/hitl.repository.js');
const {HitlCheckpointService} =
  await import('../src/modules/hitl/hitl-checkpoint.service.js');
const {HitlPolicyEngineService} =
  await import('../src/modules/hitl/hitl-policy.service.js');
const {PrismaService, createPrismaDatabaseBundle} =
  await import('../src/infrastructure/prisma/prisma.service.js');
const {PipelineRegistry} =
  await import('../src/modules/orchestration/pipelines/pipeline-engine.service.js');
const {createAgentTeam} = await import('../src/modules/pi/pi-team.service.js');
const {createAgentLogger} =
  await import('../src/infrastructure/observability/agent-logger.factory.js');
const {PromptRegistry} =
  await import('../src/infrastructure/observability/prompt-registry.service.js');
const {InMemoryEventBus} =
  await import('../src/modules/session/session-event-bus.service.js');
const {HttpClientService} =
  await import('../src/infrastructure/http/http-client.service.js');
const {SessionApprovalService} =
  await import('../src/modules/session/session-approval.service.js');
const {SessionService} =
  await import('../src/modules/session/session.service.js');
const {SessionStore, hashContent} =
  await import('../src/modules/session/session.repository.js');
const {SkillRegistry} =
  await import('../src/modules/skill/skill-definition.loader.js');
const {runIdentifier} =
  await import('../src/infrastructure/identity/run-identifier.helper.js');
const {approvalWorkflowId} =
  await import('../src/modules/session/run-transition.policy.js');

function batchCandidate(batchId: string) {
  return {
    kind: 'operation_batch' as const,
    batch_id: batchId,
    total_micros: 400,
    canvas_revision: 17,
    items: [100, 300].map(amount => ({
      operation_id: randomUUID(),
      model_key: 'image-test',
      mode: 'image',
      final_prompt: '镜头',
      quote_micros: amount,
      price_version: 'snapshot',
      canvas_revision: 17,
    })),
  };
}

it('preserves quoted batch rows and rejects inconsistent membership or money', () => {
  const candidate = batchCandidate(randomUUID());
  const quote = {
    root_run_id: randomUUID(),
    proposal_id: randomUUID(),
    candidate_hash: 'a'.repeat(64),
    authorization_revision: 2,
    canvas_revision: 17,
    quote_micros: 400,
    budget_micros: 400,
    candidate,
  };
  expect(approvalProposalSchema.parse(quote)).toEqual(quote);
  const metered = {
    ...quote,
    budget_micros: 450,
    candidate: {
      ...candidate,
      quote_unit: 'credits',
      authorized_micros: 450,
      items: [
        candidate.items[0],
        {...candidate.items[1], authorized_micros: 350},
      ],
    },
  };
  expect(approvalProposalSchema.parse(metered)).toEqual(metered);
  for (const inconsistent of [
    {...metered, budget_micros: 400},
    {...metered, candidate: {...metered.candidate, quote_unit: undefined}},
    {...metered, candidate: {...metered.candidate, authorized_micros: 500}},
    {...metered, candidate: {...metered.candidate, items: candidate.items}},
  ]) {
    expect(approvalProposalSchema.safeParse(inconsistent).success).toBe(false);
  }
  expect(
    approvalProposalSchema.safeParse({...quote, budget_micros: undefined})
      .success,
  ).toBe(false);
  expect(
    approvalProposalSchema.safeParse({
      ...quote,
      candidate: {
        ...candidate,
        items: candidate.items.map(row => ({...row, final_prompt: '  '})),
      },
    }).success,
  ).toBe(false);
  expect(
    approvalProposalSchema.safeParse({...quote, quote_micros: 399}).success,
  ).toBe(false);
  expect(
    approvalProposalSchema.safeParse({
      ...quote,
      candidate: {
        ...candidate,
        items: candidate.items.map(row => ({
          ...row,
          operation_id: candidate.items[0]!.operation_id,
        })),
      },
    }).success,
  ).toBe(false);
});

it('reads only the original approval receipts and rejects exchanged batch reservations', async () => {
  const run = randomUUID(),
    batchId = randomUUID(),
    decision = randomUUID(),
    proposal = randomUUID();
  const candidate = batchCandidate(batchId);
  const items = candidate.items
    .map(({operation_id}) => ({operation_id, reservation_id: operation_id}))
    .reverse();
  const result = {
    batch_id: batchId,
    items,
    confirmed_count: 2,
    quote_total_micros: candidate.total_micros,
    budget_revision: 3,
  };
  let status = 'completed',
    swap = true,
    wrongCall = false;
  const lookup = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      const u = new URL(String(input));
      expect(init?.method).toBe('GET');
      const segment = u.searchParams.get('submission_id');
      const confirming =
        segment === runIdentifier(run, 'continuation:' + decision);
      return Response.json({
        kind: 'tool',
        root_run_id: run,
        submission_id: segment,
        name: confirming
          ? 'operation_batch_confirm'
          : 'operation_batch_propose',
        call: {
          call_id: wrongCall ? randomUUID() : u.pathname.split('/').at(-1),
          input_hash: u.searchParams.get('input_hash'),
        },
        status: confirming ? status : 'completed',
        result: confirming
          ? {
              ...result,
              items: items.map((item, index) => ({
                ...item,
                reservation_id: swap
                  ? items[1 - index]!.reservation_id
                  : item.reservation_id,
              })),
            }
          : {
              proposal_id: proposal,
              root_run_id: run,
              candidate,
              candidate_hash: 'a'.repeat(64),
              budget_micros: 400,
              quote_micros: 400,
              canvas_revision: 17,
              authorization_revision: 2,
            },
      });
    });
  const business = new BusinessApproval(
    {
      businessOrigin: 'http://127.0.0.1:1',
      businessToken: 'test'.repeat(8),
    },
    new HttpClientService(globalThis.fetch as never),
  );
  const read = () =>
    business.lookupConfirmation(run, {batch_id: batchId}, decision, 17);
  try {
    await expect(read()).rejects.toThrow(ApprovalReceiptError);
    swap = false;
    const ordered = {...result, items: [...items].reverse()};
    await expect(read()).resolves.toEqual(ordered);
    await expect(read()).resolves.toEqual(ordered);
    status = 'failed';
    wrongCall = true;
    await expect(read()).rejects.toThrow(ApprovalReceiptError);
    wrongCall = false;
    await expect(read()).rejects.toThrow(ApprovalConfirmationDeclined);
  } finally {
    lookup.mockRestore();
  }
});

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
(!dsn ? describe.skip : describe)(
  'Session approval ownership and public projections',
  () => {
    let db: ReturnType<typeof createPrismaDatabaseBundle>;
    let service: SessionService;
    let store: SessionStore;
    let team: ReturnType<typeof createAgentTeam>;
    let createCoordinator: () => SessionService;
    const approval = {
      prepare: jest.fn<BusinessApproval['prepare']>(),
      confirm: jest.fn<BusinessApproval['confirm']>(),
      lookupConfirmation: jest.fn<BusinessApproval['lookupConfirmation']>(),
    };

    beforeAll(async () => {
      const url = new URL(dsn!);
      if (
        url.hostname !== '127.0.0.1' ||
        url.username !== 'glowloom_agent' ||
        !url.pathname.endsWith('_test')
      )
        throw new Error('Use a restricted, isolated Agent test database');
      db = createPrismaDatabaseBundle(url.toString(), 4);
      const skills = new SkillRegistry();
      const logger = createAgentLogger('error');
      const config = {
        businessOrigin: 'http://127.0.0.1:1',
        businessToken: 'test'.repeat(8),
        defaultModel: 'test-model',
      };
      team = createAgentTeam({
        defaultModel: config.defaultModel,
        defaultStreamFactory: fixtureProvider(config),
        skills,

        prompts: new PromptRegistry(undefined, logger),
        pipelines: new PipelineRegistry(),
      });
      store = new SessionStore(db.db);
      createCoordinator = () =>
        new SessionService({
          store,
          agentTeam: team,
          eventBus: new InMemoryEventBus(),
          approval,
          skills,
          logger,
          mcpConfig: config,
          leaseMs: 30_000,
          recoveryPollMs: 5_000,
        });
      service = createCoordinator();
    });
    afterAll(async () => {
      await service?.stopRecovery();
      await db?.close();
    });
    it('continues the same recovery sweep after an individual transition fails', async () => {
      const coordinator = createCoordinator();
      const expired = [randomUUID(), randomUUID()].map(id => ({
        id,
        session_id: randomUUID(),
        status: 'running' as const,
        workflow_run_id: 'legacy-' + id,
      }));
      const pending = jest
        .spyOn(store, 'pendingApprovalDispatches')
        .mockResolvedValue([]);
      const claim = jest
        .spyOn(store.runtime, 'claimExpiredRuns')
        .mockResolvedValue(expired);
      const transition = jest
        .spyOn(store, 'transitionRun')
        .mockRejectedValueOnce(new Error('storage failure'))
        .mockResolvedValue([]);
      try {
        coordinator.startRecovery();
        await retryAssertion(
          async () => expect(transition).toHaveBeenCalledTimes(2),
          {timeout: 600},
        );
        expect(transition.mock.calls[1]?.[0]).toBe(expired[1]!.id);
        expect(claim).toHaveBeenCalledTimes(1);
      } finally {
        await coordinator.stopRecovery();
        pending.mockRestore();
        claim.mockRestore();
        transition.mockRestore();
      }
    });
    it('scans expired leases while an approval retry is still pending', async () => {
      const coordinator = createCoordinator();
      const waiting = Promise.withResolvers<'ready' | 'closed'>();
      const runId = randomUUID();
      const pending = jest
        .spyOn(store, 'pendingApprovalDispatches')
        .mockResolvedValue([
          {kind: 'run', subject_id: runId, root_run_id: runId},
        ]);
      const acquire = jest
        .spyOn(store, 'claimApprovalDispatch')
        .mockResolvedValue(1);
      const settle = jest
        .spyOn(store, 'recordApprovalDispatch')
        .mockResolvedValue(undefined);
      const leases = jest
        .spyOn(store.runtime, 'claimExpiredRuns')
        .mockResolvedValue([]);
      const markWaiting = jest
        .spyOn(SessionApprovalService.prototype, 'markWaiting')
        .mockReturnValueOnce(waiting.promise);
      try {
        coordinator.startRecovery();
        coordinator.startRecovery();
        await retryAssertion(
          async () => expect(markWaiting).toHaveBeenCalledWith(runId),
          {timeout: 600},
        );
        expect(leases).toHaveBeenCalledTimes(1);
        expect(acquire).toHaveBeenCalledTimes(1);
        expect(settle).not.toHaveBeenCalled();
      } finally {
        waiting.resolve('ready');
        await coordinator.stopRecovery();
        pending.mockRestore();
        acquire.mockRestore();
        settle.mockRestore();
        leases.mockRestore();
        markWaiting.mockRestore();
      }
    });
    it('does not process a late lease scan after shutdown', async () => {
      const coordinator = createCoordinator();
      const pending = jest
        .spyOn(store, 'pendingApprovalDispatches')
        .mockResolvedValue([]);
      const scan =
        Promise.withResolvers<
          Awaited<ReturnType<SessionStore['runtime']['claimExpiredRuns']>>
        >();
      const claim = jest
        .spyOn(store.runtime, 'claimExpiredRuns')
        .mockReturnValue(scan.promise);
      const transition = jest
        .spyOn(store, 'transitionRun')
        .mockResolvedValue([]);
      try {
        coordinator.startRecovery();
        await retryAssertion(
          async () => expect(claim).toHaveBeenCalledTimes(1),
          {timeout: 600},
        );
        const stopped = coordinator.stopRecovery();
        scan.resolve([
          {
            id: 'late',
            session_id: randomUUID(),
            status: 'running',
            workflow_run_id: 'legacy',
          },
        ]);
        await stopped;
        await new Promise(resolve => setImmediate(resolve));
        expect(transition).not.toHaveBeenCalled();
      } finally {
        scan.resolve([]);
        await coordinator.stopRecovery();
        pending.mockRestore();
        claim.mockRestore();
        transition.mockRestore();
      }
    });
    async function draft(canvasId?: string) {
      const identity = {
        actorId: randomUUID(),
        orgId: randomUUID(),
        scopeId: randomUUID(),
        projectId: randomUUID(),
      };
      const session = await service.createSession({
        identity,
        requestId: randomUUID(),
        title: 'Approval scope',
        ...(canvasId && {canvasId}),
      });
      return {
        identity,
        sessionId: session.id,
        expectedExecutionRevision: 0,
        requestId: randomUUID(),
        goal: '生成一张分镜',
        manifest: {},
      };
    }

    it('rejects altered capabilities, stale leases and superseded plan versions', async () => {
      const input = await draft(),
        owner = randomUUID(),
        replacement = randomUUID(),
        planId = randomUUID();
      const {runId} = await store.admitRun(input, owner, 30000, async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      }));
      try {
        const repository = store.checkpoints;
        const steps: TaskPlanSnapshot['steps'] = ['S1', 'S2'].map(stepId => ({
          stepId,
          kind: 'review',
          role: 'producer',
          domain: 'knowledge_research',
          title: 'Read',
          dependsOn: [],
          allowedTools: [],
          goal: 'Read',
          optional: false,
          status: 'pending',
        }));
        const plan = {planId, version: 1, steps, replanCount: 0};
        const caps = new PlanCapabilities(new ToolPolicyService(), [], {});
        caps.prepare(plan);
        const progress = new SessionPlanService({
          repository,
          owner,
          runId,
          signal: new AbortController().signal,
          publish: async () => {},
        });
        await progress.activate(plan, caps);
        await expect(
          repository.freeze(owner, plan, {
            runId,
            planId,
            version: 1,
            nodes: steps.map(s => ({
              id: s.stepId,
              digest: 'digest-' + s.stepId,
            })),
          }),
        ).rejects.toThrow('plan_capability_changed');
        const row = await db.db.planStep.findFirstOrThrow({
          where: {runId, stepId: 'S2'},
        });
        await db.db.serviceRun.update({
          where: {id: runId},
          data: {leaseUntil: new Date(0)},
        });
        const taken = await repository.reclaim(runId, replacement, 30000);
        expect(taken?.plan.planId).toBe(planId);
        await expect(
          repository.transition(runId, owner, plan, {
            ...steps[1]!,
            status: 'running',
          }),
        ).rejects.toThrow('plan_lease_lost');
        await db.db.planStep.create({
          data: {
            runId,
            planId,
            version: 2,
            stepId: 'S1',
            state: 'pending',
            ordinal: 0,
            definition: {},
            capabilityDigest: row.capabilityDigest,
          },
        });
        await expect(
          repository.transition(runId, replacement, plan, {
            ...steps[1]!,
            status: 'running',
          }),
        ).rejects.toThrow('plan_step_transition_conflict');
      } finally {
        // A later worker scans the same isolated database for expired leases.
        await store.transitionRun(
          runId,
          ['running'],
          'failed',
          'run.failed',
          {code: 'plan_dispatch_stopped'},
          {errorCode: 'plan_dispatch_stopped'},
        );
      }
    });

    async function ordinaryRunDecision() {
      const input = await draft();
      const {runId} = await store.admitRun(
        input,
        randomUUID(),
        30_000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      return {
        identity: input.identity,
        runId,
        decisionId: randomUUID(),
        action: 'approve',
        authorizationRevision: 2,
        payload: {},
      };
    }

    it('rejects unknown and unsupported control actions without writing inbox rows', async () => {
      const decision = await ordinaryRunDecision();
      for (const action of ['unknown', 'pause', 'resume']) {
        await expect(
          service.applyDecision({...decision, action}),
        ).rejects.toMatchObject({code: 'invalid_request'});
      }
      const where = {decisionId: decision.decisionId};
      expect(await db.db.serviceControlInbox.count({where})).toBe(0);
    });

    it('keeps one durable edit across competing responses and a new coordinator', async () => {
      const input = await draft();
      const {runId} = await store.admitRun(
        input,
        randomUUID(),
        30_000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      const create = () => {
        const repo = new HitlRepository(new PrismaService(db));
        return new HitlCheckpointService(
          repo,
          new HitlPolicyEngineService(repo),
        );
      };
      const coordinator = create();
      const interrupt = await coordinator.openInterrupt({
        runId,
        sessionId: input.sessionId,
        ...input.identity,
        kind: 'plan_review',
        title: 'Review',
        allowedActions: ['edit'],
        checkpoint: {},
        timeoutSec: 100,
      });
      const decisionId = randomUUID();
      const resumed = jest.fn<() => void>();
      const results = await Promise.allSettled(
        ['A', 'B'].map(goal =>
          coordinator.respondInterrupt(
            interrupt.id,
            {
              decisionId,
              actorId: input.identity.actorId,
              action: 'edit',
              data: {goal},
              feedback: 'original',
            },
            {onResumed: resumed},
          ),
        ),
      );
      expect(
        results.filter(result => result.status === 'rejected'),
      ).toMatchObject([{reason: {code: 'conflict'}}]);
      expect(resumed).toHaveBeenCalledTimes(1);
      const saved = await create().waitForResolution(
        interrupt.id,
        AbortSignal.timeout(2000),
      );
      const replay = await create().respondInterrupt(interrupt.id, {
        actorId: input.identity.actorId,
        decisionId,
        action: 'edit',
      });
      expect(replay.resumeDirective).toEqual(saved.resumeDirective);
      expect(replay.resumeDirective.editedArgs).toEqual({
        goal: saved.interrupt.resolutionPayload?.goal,
      });
      expect(replay.resumeDirective.feedback).toBe('original');
    });

    it('reserves fresh approvals for the initiating service and recovers abandoned handoffs', async () => {
      const input = await draft();
      const owner = randomUUID();
      const {runId} = await store.admitRun(input, owner, 30_000, async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      }));
      await store.handOffApproval(
        runId,
        owner,
        {operation_id: randomUUID()},
        7,
      );
      const task = {
        kind: 'run' as const,
        subject_id: runId,
        root_run_id: runId,
      };
      expect(await store.pendingApprovalDispatches(100)).not.toContainEqual(
        task,
      );
      expect(await store.claimApprovalDispatch(task)).toBeUndefined();

      const where = {subjectId: runId, kind: task.kind};
      await db.db.recoveryBackoff.updateMany({
        where,
        data: {nextAttemptAt: new Date(0)},
      });
      expect(await store.pendingApprovalDispatches(100)).toContainEqual(task);
      expect(await store.claimApprovalDispatch(task)).toBe(1);
      expect(await store.claimApprovalDispatch(task)).toBeUndefined();
      await store.recordApprovalDispatch(task, 1, true);
    });

    it('admits one inline claim and never skips backoff for its retries', async () => {
      const input = await draft();
      const owner = randomUUID();
      const {runId} = await store.admitRun(input, owner, 30_000, async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      }));
      await store.handOffApproval(
        runId,
        owner,
        {operation_id: randomUUID()},
        7,
      );
      const task = {
        kind: 'run' as const,
        subject_id: runId,
        root_run_id: runId,
      };
      const claim = () => store.claimApprovalDispatch(task, 'initiator');
      expect((await Promise.all([claim(), claim()])).filter(Boolean)).toEqual([
        1,
      ]);
      await store.recordApprovalDispatch(task, 1, false);
      expect(await claim()).toBeUndefined();
    });

    it('fences concurrent dispatch and late writes after takeover', async () => {
      const {runId} = await ordinaryRunDecision();
      const task = {
        kind: 'control' as const,
        root_run_id: runId,
        subject_id: randomUUID(),
      };
      const where = {subjectId: task.subject_id};
      const expire = () =>
        db.db.recoveryBackoff.updateMany({
          where,
          data: {nextAttemptAt: new Date(0)},
        });
      await db.db.recoveryBackoff.create({
        data: {
          ...where,
          kind: task.kind,
          rootRunId: runId,
          code: 'approval_dispatch',
          nextAttemptAt: new Date(0),
        },
      });
      expect(
        await store.claimApprovalDispatch({...task, root_run_id: randomUUID()}),
      ).toBeUndefined();
      const claims = await Promise.all(
        Array.from({length: 8}, () => store.claimApprovalDispatch(task)),
      );
      expect(claims.filter(Boolean)).toEqual([1]);
      await expire();
      expect(await store.claimApprovalDispatch(task)).toBe(2);
      await store.recordApprovalDispatch(task, 1, true);
      await store.recordApprovalDispatch(task, 1, false);
      expect(
        await db.db.recoveryBackoff.findFirstOrThrow({where}),
      ).toMatchObject({attempts: 2, parkedAt: null});
      await store.recordApprovalDispatch(task, 2, false);
      expect(await store.claimApprovalDispatch(task)).toBeUndefined();
      await expire();
      expect(await store.claimApprovalDispatch(task)).toBe(3);
      await store.recordApprovalDispatch(task, 3, true);
      await expire();
      expect(await store.claimApprovalDispatch(task)).toBeUndefined();
    });

    it('acknowledges a delayed approval superseded by stop without reopening the run', async () => {
      const approval = await ordinaryRunDecision();
      await service.applyDecision({
        ...approval,
        action: 'stop',
        decisionId: randomUUID(),
        authorizationRevision: 3,
      });
      await expect(service.applyDecision(approval)).resolves.toMatchObject({
        status: 'superseded',
        decision_id: approval.decisionId,
      });
      const view = await service.getRun(approval.identity, approval.runId);
      expect(view.state.status).toBe('cancelled');
      expect(
        view.events.filter(e => e.event_type === 'workflow.resumed'),
      ).toHaveLength(0);
    });

    it('does not acknowledge an approval for an ordinary run', async () => {
      const decision = await ordinaryRunDecision();
      await db.db.serviceRun.update({
        where: {id: decision.runId},
        data: {workflowRunId: null, status: 'running'},
      });
      await expect(service.applyDecision(decision)).rejects.toMatchObject({
        code: 'revision_conflict',
      });
      expect(
        await db.db.serviceControlInbox.count({
          where: {decisionId: decision.decisionId},
        }),
      ).toBe(0);
    });

    it('rejects a stale approval without overwriting cancellation or persisting a receipt', async () => {
      const decision = await ordinaryRunDecision();
      await service.applyDecision({
        ...decision,
        action: 'cancel',
        decisionId: randomUUID(),
        authorizationRevision: 1,
      });
      await expect(service.applyDecision(decision)).rejects.toMatchObject({
        code: 'revision_conflict',
      });
      const view = await service.getRun(decision.identity, decision.runId);
      expect(view.state.status).toBe('cancelled');
      expect(
        view.events.filter(e => e.event_type === 'workflow.resumed'),
      ).toHaveLength(0);
      expect(
        await db.db.serviceControlInbox.count({
          where: {decisionId: decision.decisionId},
        }),
      ).toBe(0);
    });

    it('returns the accepted input for an original conversation retry', async () => {
      const input = await draft();
      const acceptedInput = {
        schema_version: 1,
        plain_text: '你好',
        media_pins: [],
      };
      const {runId} = await store.admitRun(
        {...input, input: acceptedInput},
        randomUUID(),
        30_000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      expect((await service.getRun(input.identity, runId)).input).toEqual(
        acceptedInput,
      );
      expect(
        (await service.getSession(input.identity, input.sessionId)).run?.input,
      ).toEqual(acceptedInput);
    });

    it('reads scoped message pages and replay events without building an entire Run view', async () => {
      const input = await draft();
      const {runId} = await store.admitRun(
        input,
        randomUUID(),
        30_000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      const message = await store.appendPublicMessage(
        runId,
        'assistant',
        'visible',
      );
      const query = jest.fn(() => {});
      db.pool.on('acquire', query);
      try {
        const messages = await service.listMessages(input.identity, runId);
        const pageReads = query.mock.calls.length;
        query.mockClear();
        const single = await service.getMessage(
          input.identity,
          runId,
          message.message_id,
        );
        const singleReads = query.mock.calls.length;
        query.mockClear();
        const tail = await service.listRunEventsAfter(
          input.identity,
          runId,
          '0:0',
        );
        expect([pageReads, singleReads, query.mock.calls.length]).toEqual([
          2, 2, 2,
        ]);
        expect(messages.items).toEqual([message]);
        expect(single).toEqual(message);
        expect(tail.events.map(e => e.event)).toEqual(['run.accepted']);
        expect(tail.terminal).toBe(false);
      } finally {
        db.pool.off('acquire', query);
      }
      for (const key of ['actorId', 'orgId', 'scopeId', 'projectId']) {
        const other = {...input.identity, [key]: randomUUID()};
        for (const read of [
          () => service.getRun(other, runId),
          () => service.getMessage(other, runId, message.message_id),
          () => service.listMessages(other, runId),
          () => service.listRunEventsAfter(other, runId, 'invalid-cursor'),
        ])
          await expect(read()).rejects.toMatchObject({code: 'run_not_found'});
      }
      await expect(
        service.listRunEventsAfter(input.identity, runId, 'invalid-cursor'),
      ).rejects.toMatchObject({code: 'invalid_cursor'});
    });

    it('persists configured request and tool limits at admission', async () => {
      const input = await draft();
      const configured = new SessionStore(db.db, {
        maxModelRequests: 1,
        maxToolSteps: 2,
      });
      const owner = randomUUID();
      const {runId} = await configured.admitRun(
        input,
        owner,
        30_000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      await expect(
        store.runtime.snapshot(runId, {ownerId: randomUUID()}),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      expect(
        (await store.runtime.snapshot(runId, {ownerId: owner})).remaining,
      ).toEqual({
        turns: 1,
        toolCalls: 2,
      });
      // Concurrent reservations for the active owner still use the admitted limits.
      const model = await Promise.all([
        store.runtime.reserveModelRequest(runId, owner),
        store.runtime.reserveModelRequest(runId, owner),
      ]);
      expect(model).toHaveLength(2);
      expect(model).toEqual(
        expect.arrayContaining([
          {allowed: true, used: 1, max: 1},
          {allowed: false, used: 1, max: 1},
        ]),
      );
      const tools = await Promise.all([
        store.runtime.reserveToolStep(runId, owner),
        store.runtime.reserveToolStep(runId, owner),
        store.runtime.reserveToolStep(runId, owner),
      ]);
      expect(tools).toHaveLength(3);
      expect(
        (await store.runtime.snapshot(runId, {ownerId: owner})).remaining,
      ).toEqual({
        turns: 0,
        toolCalls: 0,
      });
      expect(tools).toEqual(
        expect.arrayContaining([
          {allowed: true, used: 1, max: 2},
          {allowed: true, used: 2, max: 2},
          {allowed: false, used: 2, max: 2},
        ]),
      );
    });

    it('fences ordinary Pi writes and reconciles their original receipt without resuming a DAG', async () => {
      const owner = randomUUID();
      const {runId} = await store.admitRun(
        await draft(),
        owner,
        30000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      const op = {
        key: 'd'.repeat(64),
        name: 'canvas_create',
        callId: randomUUID(),
        contractVersion: 'v1' as const,
        inputHash: 'a'.repeat(64),
      };
      await store.checkpoints.recordRunOperation(runId, owner, op);
      await expect(
        store.checkpoints.recordRunOperation(runId, owner, op),
      ).rejects.toThrow('operation_conflict');
      await expect(
        store.checkpoints.recordRunOperation(runId, randomUUID(), op),
      ).rejects.toThrow('lease_lost');
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      expect(
        await store.checkpoints.reclaim(runId, randomUUID(), 30000),
      ).toBeUndefined();
      let reads = 0;
      for (let i = 0; i < 2; i++) {
        await reconcileInterrupted(
          store.checkpoints,
          runId,
          async checkpoint => {
            reads++;
            expect(checkpoint).toEqual(op);
            return randomUUID();
          },
        );
      }
      expect(reads).toBe(1);
    });

    it('keeps confirmed writes when a different receipt is missing, without exposing private checkpoints', async () => {
      const input = await draft(),
        owner = randomUUID();
      const resources = async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      });
      const {runId, acceptedRevision} = await store.admitRun(
        input,
        owner,
        30000,
        resources,
      );
      const ops: import('../src/infrastructure/go-business/operation-receipt.client.js').OperationCheckpoint[] =
        ['a', 'b', 'c'].map(c => ({
          key: c.repeat(64),
          inputHash: c.repeat(64),
          callId: randomUUID(),
          name: 'script_save',
          contractVersion: 'v1' as const,
        }));
      for (const op of ops)
        await store.checkpoints.recordRunOperation(runId, owner, op);
      const known = randomUUID(),
        found = randomUUID();
      await store.checkpoints.recordRunOperation(runId, owner, ops[2]!, known);
      await store.checkpoints.recordRunOperation(runId, owner, ops[2]!, known);
      await expect(
        store.checkpoints.recordRunOperation(
          runId,
          owner,
          ops[2]!,
          randomUUID(),
        ),
      ).rejects.toThrow('receipt_conflict');
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      const lookup = jest.fn(async (op: (typeof ops)[number]) => {
        if (op.key === ops[0]!.key) throw new Error('unconfirmed');
        return found;
      });
      const code = await reconcileInterrupted(store.checkpoints, runId, lookup);
      expect(code).toBe('plan_step_write_receipt_unconfirmed');
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(lookup).toHaveBeenCalledWith(ops[1]!);
      expect(await db.db.planStep.findFirst({where: {runId}})).toMatchObject({
        operations: {[ops[1]!.key]: {receiptId: found}},
      });
      const finish = () =>
        store.transitionRun(
          runId,
          ['running'],
          'failed',
          'run.failed',
          {code},
          {errorCode: code, expired: true},
        );
      const events = (await Promise.all([finish(), finish()])).flat();
      expect(events.map(e => e.event)).toEqual([
        'message.completed',
        'run.failed',
      ]);
      expect(events[1]?.data.partial_delivery).toMatchObject({
        confirmed_writes: 2,
        unconfirmed_writes: 1,
      });
      const view = await service.getRun(input.identity, runId);
      const messages = view.messages_page.items.filter(
        m => m.kind === 'assistant',
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]?.content).toContain('已确认 2 项写入');
      expect(messages[0]?.content).toContain('1 项写入待核实');
      for (const secret of [found, known, ops[0]!.callId, ops[1]!.inputHash])
        expect(JSON.stringify(view)).not.toContain(secret);
      await expect(
        store.admitRun(
          {
            ...input,
            requestId: randomUUID(),
            retryOfRunId: runId,
            expectedExecutionRevision: acceptedRevision,
          },
          owner,
          30000,
          resources,
        ),
      ).rejects.toMatchObject({code: 'revision_conflict'});
    });

    it('delivers completed steps and confirmed effects on expiry without replaying an incomplete step', async () => {
      const input = await draft(),
        owner = randomUUID(),
        planId = randomUUID();
      const resources = async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      });
      const {runId, acceptedRevision} = await store.admitRun(
        input,
        owner,
        30000,
        resources,
      );
      for (const [ordinal, state] of [
        'completed',
        'running',
        'pending',
      ].entries()) {
        const stepId = 'S' + (ordinal + 1);
        await db.db.planStep.create({
          data: {
            runId,
            planId,
            version: 1,
            ordinal,
            state,
            stepId,
            definition: {
              stepId,
              title: ['检查连续性', '修改第三镜', '提交生成'][ordinal]!,
              kind: 'tool',
              role: 'producer',
              dependsOn: [],
              goal: 'private-instruction',
            },
            capabilityDigest: 'b'.repeat(64),
            outputText: ordinal === 0 ? 'private-output' : null,
          },
        });
      }
      const op = {
        key: 'b'.repeat(64),
        inputHash: 'c'.repeat(64),
        name: 'script_save',
        callId: randomUUID(),
        contractVersion: 'v1' as const,
      };
      await store.checkpoints.recordOperation(
        runId,
        owner,
        planId,
        1,
        'S2',
        op,
      );
      await store.checkpoints.recordOperation(
        runId,
        owner,
        planId,
        1,
        'S2',
        op,
        randomUUID(),
      );
      await store.appendEvent(
        runId,
        'plan.step.updated',
        {
          plan_id: planId,
          version: 1,
          step_id: 'S1',
          status: 'completed',
          output_summary: '第三镜服装与前镜一致',
        },
        owner,
      );
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      const coordinator = createCoordinator();
      try {
        coordinator.startRecovery();
        await retryAssertion(
          async () =>
            expect(
              (await service.getRun(input.identity, runId)).state.status,
            ).toBe('failed'),
          {timeout: 2000},
        );
      } finally {
        await coordinator.stopRecovery();
      }
      const view = await service.getRun(input.identity, runId);
      const failed = view.events.find(
        e => e.event_type === 'run.failed',
      )!.payload;
      expect(failed).toMatchObject({
        code: 'plan_step_interrupted',
        partial_delivery: {confirmed_writes: 1, unconfirmed_writes: 0},
        task_plan: {
          plan_id: planId,
          steps: [
            {
              step_id: 'S1',
              status: 'completed',
              output_summary: '第三镜服装与前镜一致',
            },
            {step_id: 'S2', status: 'failed'},
            {step_id: 'S3', status: 'pending'},
          ],
        },
      });
      const msg = view.messages_page.items.find(
        m => m.kind === 'assistant',
      )!.content;
      expect(msg).toContain('检查连续性');
      expect(msg).toContain('第三镜服装与前镜一致');
      expect(msg).toContain('修改第三镜');
      expect(msg).toContain('提交生成');
      expect(JSON.stringify(view)).not.toContain('private-');
      await expect(
        store.admitRun(
          {
            ...input,
            requestId: randomUUID(),
            retryOfRunId: runId,
            expectedExecutionRevision: acceptedRevision,
          },
          owner,
          30000,
          resources,
        ),
      ).rejects.toMatchObject({code: 'revision_conflict'});
    });

    it('preserves one partial delivery on stop and fences receipts arriving after cancellation', async () => {
      const input = await draft(),
        owner = randomUUID();
      const {runId} = await store.admitRun(input, owner, 30000, async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      }));
      const op = {
        key: 'f'.repeat(64),
        inputHash: 'd'.repeat(64),
        name: 'canvas_create',
        callId: randomUUID(),
        contractVersion: 'v1' as const,
      };
      await store.checkpoints.recordRunOperation(runId, owner, op);
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      const late = randomUUID();
      await reconcileInterrupted(store.checkpoints, runId, async () => {
        // The owner lookup must not hold a database lock.
        const events = await store.transitionRun(
          runId,
          ['running'],
          'cancelled',
          'run.cancelled',
        );
        expect(events.at(-1)?.data.partial_delivery).toMatchObject({
          confirmed_writes: 0,
          unconfirmed_writes: 1,
        });
        return late;
      });
      const row = await db.db.planStep.findFirstOrThrow({where: {runId}});
      expect(JSON.stringify(row.operations)).not.toContain(late);
      expect((await service.getRun(input.identity, runId)).state.status).toBe(
        'cancelled',
      );
      expect(
        await store.transitionRun(
          runId,
          ['running'],
          'failed',
          'run.failed',
          {},
          {expired: true},
        ),
      ).toEqual([]);
    });
    it('refuses a new submission when the previous write receipt is unknown', async () => {
      const input = await draft(),
        owner = randomUUID();
      const resources = async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      });
      const prior = await store.admitRun(input, owner, 30000, resources);
      await store.transitionRun(
        prior.runId,
        [prior.status],
        'failed',
        'run.failed',
        {},
        {leaseOwner: owner, errorCode: 'plan_step_write_receipt_unconfirmed'},
      );
      await expect(
        store.admitRun(
          {
            ...input,
            requestId: randomUUID(),
            retryOfRunId: prior.runId,
            expectedExecutionRevision: prior.acceptedRevision,
          },
          owner,
          30000,
          resources,
        ),
      ).rejects.toMatchObject({code: 'revision_conflict'});
    });

    it('reconciles an interrupted write without making its Pi step resumable', async () => {
      const owner = randomUUID();
      const {runId} = await store.admitRun(
        await draft(),
        owner,
        30000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      const planId = randomUUID(),
        stepId = 'S1',
        version = 1;
      const where = {
        runId_planId_version_stepId: {runId, planId, version, stepId},
      };
      await db.db.planStep.create({
        data: {
          runId,
          planId,
          version,
          stepId,
          ordinal: 0,
          state: 'running',
          definition: {requiresWrite: true},
          capabilityDigest: 'a'.repeat(64),
        },
      });
      const op = {
        key: 'b'.repeat(64),
        name: 'script_save',
        callId: randomUUID(),
        contractVersion: 'v1' as const,
        inputHash: 'c'.repeat(64),
      };
      await store.checkpoints.recordOperation(
        runId,
        owner,
        planId,
        version,
        stepId,
        op,
      );
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      expect(
        await store.checkpoints.reclaim(runId, randomUUID(), 30000),
      ).toBeUndefined();
      expect(
        await reconcileInterrupted(store.checkpoints, runId, async () => {
          throw new Error('unknown');
        }),
      ).toBe('plan_step_write_receipt_unconfirmed');
      const receiptId = randomUUID();
      let reads = 0;
      const lookup = async (input: unknown) => {
        expect(input).toEqual(op);
        reads++;
        return receiptId;
      };
      for (let i = 0; i < 2; i++)
        expect(
          await reconcileInterrupted(store.checkpoints, runId, lookup),
        ).toBe('plan_step_interrupted');
      expect(reads).toBe(1);
      expect(await db.db.planStep.findUniqueOrThrow({where})).toMatchObject({
        state: 'running',
        operations: {[op.key]: {...op, receiptId}},
      });
      expect(
        await store.checkpoints.reclaim(runId, randomUUID(), 30000),
      ).toBeUndefined();
    });

    it('reclaims a pinned remote review under one new lease with the same task and evidence', async () => {
      const owner = randomUUID();
      const {runId} = await store.admitRun(
        await draft(),
        owner,
        30000,
        async () => ({skills: [], prompts: await team.snapshotPrompts()}),
      );
      const planId = randomUUID(),
        stepId = 'S1',
        version = 1;
      await db.db.planStep.create({
        data: {
          runId,
          planId,
          version,
          stepId,
          ordinal: 0,
          state: 'running',
          definition: {
            stepId,
            role: 'continuity_reviewer',
            status: 'pending',
            remoteReview: true,
          },
          capabilityDigest: 'a'.repeat(64),
        },
      });
      const pinned = {
        digest: 'a'.repeat(64),
        delegationId: randomUUID(),
        deadline: Date.now() + 60000,
        taskId: randomUUID(),
        contextId: randomUUID(),
        sources: [
          {
            key: 'E1',
            id: randomUUID(),
            kind: 'episode_passage' as const,
            part: 1,
            version: 'b'.repeat(64),
          },
        ],
      };
      await store.checkpoints.review(
        runId,
        owner,
        planId,
        version,
        stepId,
        pinned,
      );
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      const next = randomUUID();
      expect(
        (await store.checkpoints.reclaim(runId, next, 30000))?.plan.planId,
      ).toBe(planId);
      expect(
        await store.checkpoints.reclaim(runId, owner, 30000),
      ).toBeUndefined();
      expect(
        (await store.checkpoints.state(runId, planId, version, stepId)).state,
      ).toBe('ready');
      await db.db.planStep.updateMany({
        where: {runId},
        data: {state: 'running'},
      });
      expect(
        await store.checkpoints.review(runId, next, planId, version, stepId),
      ).toEqual(pinned);
      await expect(
        store.checkpoints.review(runId, next, planId, version, stepId, {
          ...pinned,
          taskId: randomUUID(),
        }),
      ).rejects.toThrow('delegation_conflict');
    });

    it('fences stale workers before budget, approval, renewal and completion', async () => {
      const input = await draft();
      const owner = randomUUID();
      const {runId} = await store.admitRun(input, owner, 30_000, async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      }));
      expect(await store.runtime.renewLease(runId, owner, 30000)).toBe(true);
      async function denied(worker: string) {
        await expect(
          store.appendEvent(runId, 'plan.step.updated', {}, worker),
        ).rejects.toMatchObject({code: 'revision_conflict'});
        expect(await store.runtime.renewLease(runId, worker, 30000)).toBe(
          false,
        );
        for (const result of await Promise.all([
          store.runtime.reserveModelRequest(runId, worker),
          store.runtime.reserveToolStep(runId, worker),
        ])) {
          expect(result).toMatchObject({allowed: false, used: 0});
        }
        expect(
          await store.transitionRun(
            runId,
            ['running'],
            'completed',
            'run.completed',
            {},
            {leaseOwner: worker, assistantText: 'stale'},
          ),
        ).toEqual([]);
      }
      await denied(randomUUID());
      await db.db.serviceRun.update({
        where: {id: runId},
        data: {leaseUntil: new Date(0)},
      });
      await denied(owner);
      await expect(
        store.handOffApproval(runId, owner, {operation_id: randomUUID()}),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      expect(
        await store.transitionRun(
          runId,
          ['running'],
          'failed',
          'run.failed',
          {},
          {expired: true},
        ),
      ).toHaveLength(1);
      await denied(owner);
    });

    it('only verifies a retry once and reuses the accepted resources on idempotent replay', async () => {
      const input = await draft();
      const owner = randomUUID();
      const prepare = jest.fn(async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      }));
      const prior = await store.admitRun(input, owner, 30000, prepare);
      await store.transitionRun(
        prior.runId,
        [prior.status],
        'failed',
        'run.failed',
      );
      const retry = {
        ...input,
        requestId: randomUUID(),
        retryOfRunId: prior.runId,
        expectedExecutionRevision: prior.acceptedRevision,
      };
      const verify = jest.fn(async () => {});
      const accepted = await store.admitRun(
        retry,
        owner,
        30000,
        prepare,
        false,
        verify,
      );
      expect(accepted.deduplicated).toBe(false);
      expect(
        await store.admitRun(retry, owner, 30000, prepare, false, verify),
      ).toMatchObject({deduplicated: true, runId: accepted.runId});
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(verify).toHaveBeenCalledTimes(1);
      expect(
        (await store.runtime.snapshot(accepted.runId, {ownerId: owner}))
          .prompts,
      ).toEqual((await store.runtime.snapshot(prior.runId, 'replay')).prompts);
    });

    it('releases the session lock for retry authorization and rechecks concurrent admission', async () => {
      const input = await draft();
      const owner = randomUUID();
      const resources = async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      });
      const original = await store.admitRun(input, owner, 30_000, resources);
      await store.transitionRun(
        original.runId,
        [original.status],
        'failed',
        'run.failed',
      );
      const next = {
        ...input,
        expectedExecutionRevision: original.acceptedRevision,
        requestId: randomUUID(),
      };
      const verify = jest.fn(async () => {
        // A separate connection must be able to acquire the same session while we verify.
        await db.db
          .$queryRaw`SELECT id FROM agent.service_sessions WHERE id=${input.sessionId}::uuid FOR UPDATE NOWAIT`;
        await store.admitRun(next, owner, 30_000, resources);
      });
      const retry = {
        ...next,
        requestId: randomUUID(),
        retryOfRunId: original.runId,
      };
      await expect(
        store.admitRun(retry, owner, 30_000, resources, false, verify),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      expect(verify).toHaveBeenCalledTimes(1);
      expect(
        await db.db.serviceRun.count({where: {sessionId: input.sessionId}}),
      ).toBe(2);
    });

    it('finds the original canvas draft target across multiple retries', async () => {
      const canvasId = randomUUID();
      const input = await draft(canvasId);
      const owner = randomUUID();
      const resources = async () => ({
        skills: [],
        prompts: await team.snapshotPrompts(),
      });
      const original = await store.admitRun(input, owner, 30_000, resources);
      let prior = original;
      for (let i = 0; i < 2; i++) {
        await store.transitionRun(
          prior.runId,
          [prior.status],
          'failed',
          'run.failed',
        );
        prior = await store.admitRun(
          {
            ...input,
            expectedExecutionRevision: prior.acceptedRevision,
            requestId: randomUUID(),
            retryOfRunId: prior.runId,
          },
          owner,
          30_000,
          resources,
        );
      }
      expect(await store.runtime.canvasDraftTarget(prior.runId)).toEqual({
        canvas_id: canvasId,
        source_run_id: original.runId,
      });
      const withoutCanvas = await store.admitRun(
        await draft(),
        owner,
        30_000,
        resources,
      );
      expect(
        await store.runtime.canvasDraftTarget(withoutCanvas.runId),
      ).toBeUndefined();
      expect(
        await store.runtime.canvasDraftTarget(randomUUID()),
      ).toBeUndefined();
    });

    it.each(['new', 'pending', 'completed'] as const)(
      'acknowledges an ordinary stop exactly once (%s)',
      async initial => {
        const input = await draft();
        const {runId, acceptedRevision, status} = await store.admitRun(
          input,
          randomUUID(),
          30_000,
          async () => ({skills: [], prompts: await team.snapshotPrompts()}),
        );
        const stop = {
          identity: input.identity,
          runId,
          decisionId: randomUUID(),
          action: 'stop',
          authorizationRevision: 2,
          payload: {},
        };
        if (initial === 'pending') {
          // Old workers could commit the inbox row before updating the Run.
          await db.db.serviceControlInbox.create({
            data: {
              decisionId: stop.decisionId,
              rootRunId: runId,
              authorizationRevision: BigInt(stop.authorizationRevision),
              contentHash: hashContent(stop.payload),
              input: stop.payload,
              receipt: {accepted: true, action: 'stop'},
            },
          });
        }
        if (initial === 'completed') {
          expect(
            await store.transitionRun(
              runId,
              [status],
              'completed',
              'run.completed',
            ),
          ).toHaveLength(1);
        }
        const receipts = await Promise.all([
          service.applyDecision(stop),
          service.applyDecision(stop),
        ]);
        const receipt = {
          receipt_id: runIdentifier(stop.decisionId, 'applied-receipt'),
          decision_id: stop.decisionId,
          authorization_revision: stop.authorizationRevision,
          execution_revision: acceptedRevision,
          status: 'applied',
        };
        expect(receipts).toEqual([receipt, receipt]);
        const view = await service.getRun(input.identity, runId);
        expect(view.state.status).toBe(
          initial === 'completed' ? 'completed' : 'cancelled',
        );
        const cancelled = view.events.filter(
          event => event.event_type === 'run.cancelled',
        );
        expect(cancelled).toHaveLength(initial === 'completed' ? 0 : 1);
        if (initial !== 'completed')
          expect(cancelled[0]?.payload).toMatchObject({
            action: 'stop',
            decision_id: stop.decisionId,
          });
      },
    );

    it('leaves a waiting Run unchanged when a newer decision replaces a decline', async () => {
      const input = await draft();
      const operationId = randomUUID();
      approval.prepare.mockImplementationOnce(async runId => ({
        root_run_id: runId,
        proposal_id: randomUUID(),
        candidate_hash: 'a'.repeat(64),
        authorization_revision: 2,
        canvas_revision: 0,
        quote_micros: 1,
        candidate: {operation_id: operationId},
      }));
      const runId = z.uuid().parse(
        (
          await service.startRun({
            ...input,
            manifest: {
              requires_approval: true,
              approval_operation_id: operationId,
            },
          })
        ).root_run_id,
      );
      expect(await service.markWaiting(runId)).toBe('ready');
      const reject = {
        identity: input.identity,
        runId,
        decisionId: randomUUID(),
        action: 'reject',
        authorizationRevision: 3,
        payload: {},
      };
      const stop = {
        ...reject,
        action: 'stop',
        decisionId: randomUUID(),
        authorizationRevision: 4,
      };
      await store.recordDecision(reject);
      expect(await service.resolveDecision(runId, reject.decisionId)).toBe(
        'reject',
      );
      await store.recordDecision(stop);
      expect(
        await service.finishDeclinedRun(runId, reject.decisionId, 'reject'),
      ).toBe(false);
      expect((await service.getRun(input.identity, runId)).state.status).toBe(
        'waiting_approval',
      );
      expect(await service.applyDecision(reject)).toMatchObject({
        status: 'superseded',
      });
      expect(
        await service.finishDeclinedRun(runId, stop.decisionId, 'stop'),
      ).toBe(true);
      expect(
        await service.finishDeclinedRun(runId, stop.decisionId, 'stop'),
      ).toBe(true);
      expect(await service.applyDecision(stop)).toMatchObject({
        status: 'applied',
      });
      const view = await service.getRun(input.identity, runId);
      expect(view.state.status).toBe('cancelled');
      expect(
        view.events.filter(event => event.event_type === 'run.cancelled'),
      ).toHaveLength(1);
    });

    it('never dispatches an approval superseded before the durable running transition', async () => {
      const input = await draft();
      const operationId = randomUUID();
      approval.prepare.mockImplementationOnce(async runId => ({
        root_run_id: runId,
        proposal_id: randomUUID(),
        candidate_hash: 'a'.repeat(64),
        authorization_revision: 2,
        canvas_revision: 0,
        quote_micros: 1,
        candidate: {operation_id: operationId},
      }));
      const runId = z.uuid().parse(
        (
          await service.startRun({
            ...input,
            manifest: {
              requires_approval: true,
              approval_operation_id: operationId,
            },
          })
        ).root_run_id,
      );
      expect(await service.markWaiting(runId)).toBe('ready');
      const approve = {
        identity: input.identity,
        runId,
        decisionId: randomUUID(),
        action: 'approve',
        authorizationRevision: 3,
        payload: {},
      };
      const reject = {
        ...approve,
        decisionId: randomUUID(),
        action: 'reject',
        authorizationRevision: 4,
      };
      await store.recordDecision(approve);
      expect(await service.resolveDecision(runId, approve.decisionId)).toBe(
        'approve',
      );
      await store.recordDecision(reject);
      approval.confirm.mockClear();
      expect(await service.executeApprovedRun(runId, approve.decisionId)).toBe(
        'superseded',
      );
      expect(
        await service.markExecutionUncertain(runId, approve.decisionId),
      ).toBe('superseded');
      expect((await service.getRun(input.identity, runId)).state.status).toBe(
        'waiting_approval',
      );
      expect(approval.confirm).not.toHaveBeenCalled();
      expect(await service.applyDecision(approve)).toMatchObject({
        status: 'superseded',
      });
      expect(
        await service.finishDeclinedRun(runId, reject.decisionId, 'reject'),
      ).toBe(true);
      expect(await service.applyDecision(reject)).toMatchObject({
        status: 'applied',
      });
      expect((await service.getRun(input.identity, runId)).state.status).toBe(
        'cancelled',
      );
    });

    async function checkHandoff(batch: boolean) {
      const input = await draft();
      const operationId = randomUUID();
      const proposalId = randomUUID();
      const target = batch
        ? {batch_id: operationId}
        : {operation_id: operationId};
      const candidate = batch
        ? batchCandidate(operationId)
        : {operation_id: operationId};
      const turn = jest
        .spyOn(team, 'createScopedProducer')
        .mockResolvedValueOnce({
          async generate(_goal, options) {
            const tools = options.tools;
            expect(tools?.glowloom_operation_confirm).toBeUndefined();
            expect(tools?.glowloom_operation_batch_confirm).toBeUndefined();
            const tool = batch
              ? tools?.glowloom_operation_batch_propose
              : tools?.glowloom_operation_propose;
            if (
              !tool ||
              typeof tool !== 'object' ||
              !('execute' in tool) ||
              typeof tool.execute !== 'function'
            )
              throw new Error('Missing authorized proposal tool');
            await tool.execute({
              ...target,
              expected_canvas_revision: 17,
            });
            options.abortSignal.throwIfAborted();
            throw new Error('Producer ran past durable handoff');
          },
        });
      try {
        const quoteFor = (runId: string) => ({
          root_run_id: runId,
          proposal_id: proposalId,
          authorization_revision: 2,
          candidate_hash: 'a'.repeat(64),
          canvas_revision: 17,
          quote_micros: 400,
          budget_micros: 400,
          candidate,
        });
        approval.prepare.mockImplementationOnce(async id => quoteFor(id));
        const runId = z
          .uuid()
          .parse((await service.startRun(input)).root_run_id);
        // Queuing assigns the workflow ID before the original quote is persisted.
        // Wait for both commits, then assert the handoff has not been replayed.
        await retryAssertion(async () => {
          expect(
            (await service.getRun(input.identity, runId)).state.workflow_run_id,
          ).toBe(approvalWorkflowId(runId));
          expect(await store.approvalRun(runId)).toEqual({
            status: 'waiting_approval',
            target,
            canvasRevision: 17,
          });
        });
        expect(originalPropose).not.toHaveBeenCalled();
        expect(
          (await service.getRun(input.identity, runId)).state.workflow_run_id,
        ).toBe(approvalWorkflowId(runId));
        expect((await service.startRun(input)).root_run_id).toBe(runId);
        expect(turn).toHaveBeenCalledTimes(1);
        const quote = quoteFor(runId);
        expect(approval.prepare).toHaveBeenCalledWith(runId, target, 17);
        expect(
          (await service.getRun(input.identity, runId)).state,
        ).toMatchObject({
          status: 'waiting_approval',
          proposal: quote,
          authorization_revision: 2,
        });
        await expect(
          service.startRun({
            ...input,
            requestId: randomUUID(),
            expectedExecutionRevision: 1,
          }),
        ).rejects.toMatchObject({code: 'run_already_active'});

        const stop = {
          identity: input.identity,
          runId,
          decisionId: randomUUID(),
          action: 'stop',
          authorizationRevision: 3,
          payload: {},
        };
        await expect(
          service.applyDecision({
            ...stop,
            identity: {...input.identity, scopeId: randomUUID()},
          }),
        ).rejects.toMatchObject({code: 'run_not_found'});
        await expect(
          service.applyDecision({...stop, action: 'pause'}),
        ).rejects.toMatchObject({code: 'invalid_request'});
        const applied = await service.applyDecision(stop);
        expect(applied).toMatchObject({
          status: 'applied',
          decision_id: stop.decisionId,
          authorization_revision: 3,
        });
        expect(await service.applyDecision(stop)).toEqual(applied);
        expect(
          (await service.getRun(input.identity, runId)).state,
        ).not.toHaveProperty('proposal');
        expect(approval.confirm).not.toHaveBeenCalled();
      } finally {
        turn.mockRestore();
      }
    }
    it.each([false, true])(
      'hands off the original Go quote (batch %s)',
      checkHandoff,
    );

    it('rejects ambiguity between a batch and a single approval target', async () => {
      const input = await draft();
      await expect(
        service.startRun({
          ...input,
          manifest: {
            requires_approval: true,
            approval_operation_id: randomUUID(),
            approval_batch_id: randomUUID(),
          },
        }),
      ).rejects.toMatchObject({code: 'invalid_request'});
    });

    it.each(['completed', 'declined', 'newer'] as const)(
      'reconciles only the decision that started the frozen batch (%s)',
      async outcome => {
        approval.lookupConfirmation.mockReset();
        approval.confirm.mockClear();
        const input = await draft();
        const batchId = randomUUID();
        const candidate = batchCandidate(batchId);
        approval.prepare.mockImplementationOnce(async runId => ({
          proposal_id: randomUUID(),
          root_run_id: runId,
          candidate_hash: 'a'.repeat(64),
          authorization_revision: 2,
          canvas_revision: 17,
          quote_micros: 400,
          budget_micros: 400,
          candidate,
        }));
        const runId = z.uuid().parse(
          (
            await service.startRun({
              ...input,
              manifest: {requires_approval: true, approval_batch_id: batchId},
            })
          ).root_run_id,
        );
        await service.markWaiting(runId);
        const foreignId = randomUUID();
        await service.markExecutionUncertain(runId, foreignId);
        expect((await service.getRun(input.identity, runId)).state.status).toBe(
          'waiting_approval',
        );
        const decision = {
          identity: input.identity,
          runId,
          decisionId: randomUUID(),
          action: 'approve',
          authorizationRevision: 3,
          payload: {},
        };
        await store.recordDecision(decision);
        approval.confirm.mockRejectedValueOnce(
          new Error('confirmation reply lost'),
        );
        await expect(
          service.executeApprovedRun(runId, decision.decisionId),
        ).rejects.toThrow('confirmation reply lost');
        await service.markExecutionUncertain(runId, foreignId);
        expect((await service.getRun(input.identity, runId)).state.status).toBe(
          'running',
        );
        expect(approval.lookupConfirmation).not.toHaveBeenCalled();
        approval.lookupConfirmation.mockRejectedValueOnce(
          new Error('gateway offline'),
        );
        expect(
          await service.markExecutionUncertain(
            runId,
            decision.decisionId,
            false,
          ),
        ).toBe('pending');
        approval.lookupConfirmation.mockRejectedValueOnce(
          new Error('still offline'),
        );
        await service.markExecutionUncertain(runId, decision.decisionId);
        expect(
          (await service.getRun(input.identity, runId)).state.error_code,
        ).toBe('execution_outcome_unknown');
        expect(await service.applyDecision(decision)).toMatchObject({
          status: 'applied',
          decision_id: decision.decisionId,
        });
        const retry = {
          ...input,
          requestId: randomUUID(),
          retryOfRunId: runId,
          expectedExecutionRevision: 1,
        };
        await expect(service.startRun(retry)).rejects.toMatchObject({
          statusCode: 409,
        });
        expect(
          (await service.getRun(input.identity, runId)).state,
        ).toMatchObject({
          status: 'failed',
          failure: {code: 'execution_outcome_unknown'},
        });
        const lookups = approval.lookupConfirmation.mock.calls.length;
        await expect(
          service.getRun({...input.identity, actorId: randomUUID()}, runId),
        ).rejects.toMatchObject({code: 'run_not_found'});
        expect(approval.lookupConfirmation.mock.calls.length).toBe(lookups);
        if (outcome === 'declined') {
          approval.lookupConfirmation.mockRejectedValueOnce(
            new ApprovalConfirmationDeclined('original receipt failed'),
          );
          const failed = await service.getRun(input.identity, runId);
          expect(failed.state).toMatchObject({
            status: 'failed',
            failure: {code: 'approval_confirmation_declined'},
          });
          expect(
            failed.events.filter(e => e.event_type === 'run.completed'),
          ).toHaveLength(0);
          const restarted = await service.startRun({
            ...retry,
            manifest: {
              requires_approval: true,
              approval_batch_id: randomUUID(),
            },
          });
          expect(restarted.root_run_id).not.toBe(runId);
          expect(approval.confirm).toHaveBeenCalledTimes(1);
          return;
        }
        const current = () =>
          service.getCurrentSubmission(input.identity, input.sessionId);
        expect((await current()).unresolved_run_ids).toEqual([runId]);
        const nextBatchId = randomUUID();
        if (outcome === 'newer')
          approval.prepare.mockImplementationOnce(async id => ({
            proposal_id: randomUUID(),
            root_run_id: id,
            candidate_hash: 'b'.repeat(64),
            authorization_revision: 2,
            canvas_revision: 17,
            quote_micros: 400,
            budget_micros: 400,
            candidate: batchCandidate(nextBatchId),
          }));
        const newer =
          outcome === 'newer'
            ? await service.startRun({
                ...input,
                requestId: randomUUID(),
                expectedExecutionRevision: 1,
                manifest: {
                  requires_approval: true,
                  approval_batch_id: nextBatchId,
                },
              })
            : undefined;
        if (newer) {
          expect((await current()).unresolved_run_ids).toEqual([
            newer.root_run_id,
            runId,
          ]);
          expect(
            (
              await service.getCurrentSubmission(
                {...input.identity, scopeId: randomUUID()},
                input.sessionId,
              )
            ).unresolved_run_ids,
          ).toEqual([]);
        }
        const admitted = {
          batch_id: batchId,
          confirmed_count: 2,
          quote_total_micros: 400,
          budget_revision: 3,
          items: candidate.items.map(({operation_id}) => ({
            operation_id,
            reservation_id: operation_id,
          })),
        };
        approval.lookupConfirmation.mockResolvedValue(admitted);
        const views = await Promise.all([
          service.getSession(input.identity, input.sessionId),
          service.getRun(input.identity, runId),
        ]);
        expect(views[0].run?.state.status).toBe(
          newer ? 'waiting_approval' : 'completed',
        );
        expect((await current()).unresolved_run_ids).toEqual(
          newer ? [newer.root_run_id] : [],
        );
        expect(views[1].state.status).toBe('completed');
        expect(views[1].state).not.toHaveProperty('error_code');
        expect(
          views[1].events.filter(event => event.event_type === 'run.completed'),
        ).toHaveLength(1);
        expect(
          views[1].messages_page.items.filter(
            message => message.kind === 'assistant',
          ),
        ).toHaveLength(1);
        expect(approval.confirm).toHaveBeenCalledTimes(1);
        await expect(service.startRun(retry)).rejects.toMatchObject({
          statusCode: 409,
        });
        approval.lookupConfirmation.mockReset();
        approval.confirm.mockClear();
      },
    );

    it.each(['reject', 'uncertain'] as const)(
      'settles only the bound plan step after %s',
      async outcome => {
        approval.confirm.mockClear();
        const input = await draft(),
          owner = randomUUID(),
          planId = randomUUID();
        const {runId} = await store.admitRun(
          input,
          owner,
          30_000,
          async () => ({skills: [], prompts: await team.snapshotPrompts()}),
        );
        const operation_id = randomUUID(),
          decisionId = randomUUID();
        for (const [ordinal, state] of ['failed', 'running'].entries()) {
          const stepId = 'step' + ordinal;
          await db.db.planStep.create({
            data: {
              runId,
              planId,
              version: 1,
              ordinal,
              state,
              stepId,
              definition: {
                stepId,
                title: '准备报价',
                kind: 'approval',
                role: 'production',
                dependsOn: [],
                goal: 'private-task-instruction',
              },
              capabilityDigest: 'c'.repeat(64),
            },
          });
        }
        await store.handOffApproval(runId, owner, {operation_id});
        approval.prepare.mockResolvedValueOnce({
          root_run_id: runId,
          proposal_id: randomUUID(),
          authorization_revision: 2,
          candidate_hash: 'c'.repeat(64),
          canvas_revision: 0,
          quote_micros: 200,
          candidate: {operation_id},
        });
        await service.markWaiting(runId);
        await store.recordDecision({
          identity: input.identity,
          runId,
          decisionId,
          action: outcome === 'reject' ? 'reject' : 'approve',
          authorizationRevision: 3,
          payload: {},
        });
        const states = async () =>
          (
            await db.db.planStep.findMany({
              where: {runId},
              orderBy: {ordinal: 'asc'},
            })
          ).map(s => s.state);
        expect(await states()).toEqual(['failed', 'waiting_approval']);
        if (outcome === 'reject') {
          expect(
            await service.finishDeclinedRun(runId, decisionId, 'reject'),
          ).toBe(true);
          expect(await states()).toEqual(['failed', 'skipped']);
        } else {
          approval.confirm.mockRejectedValueOnce(new Error('missing receipt'));
          await expect(
            service.executeApprovedRun(runId, decisionId),
          ).rejects.toThrow('missing receipt');
          expect(await states()).toEqual(['failed', 'running']);
          approval.lookupConfirmation.mockResolvedValueOnce(undefined);
          await service.markExecutionUncertain(runId, decisionId);
          expect(await states()).toEqual(['failed', 'failed']);
          approval.lookupConfirmation.mockResolvedValueOnce({
            operation_id,
            reservation_id: operation_id,
          });
          expect(
            (await service.getRun(input.identity, runId)).state.status,
          ).toBe('completed');
          expect(await states()).toEqual(['failed', 'completed']);
        }
        const reopened = await service.getRun(input.identity, runId);
        const events = reopened.events.filter(
          e => e.event_type === 'plan.step.updated',
        );
        expect(events.map(e => e.payload.status)).toEqual(
          outcome === 'reject'
            ? ['waiting_approval', 'skipped']
            : ['waiting_approval', 'running', 'failed', 'completed'],
        );
        expect(JSON.stringify(events)).not.toContain(
          'private-task-instruction',
        );
        expect(approval.confirm).toHaveBeenCalledTimes(
          outcome === 'reject' ? 0 : 1,
        );
        approval.confirm.mockClear();
      },
    );

    it.each(['approval_proposal_declined', 'agent_budget_exceeded'] as const)(
      'stops once on %s without signalling approval or charging',
      async code => {
        const input = await draft();
        const operationId = randomUUID();
        approval.prepare.mockRejectedValueOnce(
          new ApprovalProposalError('rejected by Go', code),
        );
        const runId = z.uuid().parse(
          (
            await service.startRun({
              ...input,
              manifest: {
                requires_approval: true,
                approval_operation_id: operationId,
              },
            })
          ).root_run_id,
        );
        expect(await service.markWaiting(runId)).toBe('closed');
        expect(await service.markWaiting(runId)).toBe('closed');
        expect(
          (await service.getRun(input.identity, runId)).state,
        ).toMatchObject({status: 'failed', error_code: code});
        expect(approval.confirm).not.toHaveBeenCalled();
      },
    );
  },
);
