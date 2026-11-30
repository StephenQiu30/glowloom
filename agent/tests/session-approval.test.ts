import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ApprovalProposalError,
  type BusinessApproval,
} from '../src/business/approval.js';
import { createDatabaseBundle } from '../src/database/connection.js';
import { PipelineRegistry } from '../src/mastra/pipeline-engine.js';
import { createAgentTeam } from '../src/pi/team.js';
import { createAgentLogger } from '../src/observability/logger.js';
import { PromptRegistry } from '../src/observability/langfuse.js';
import { InMemoryEventBus } from '../src/sessions/event-bus.js';
import { SessionService } from '../src/sessions/service.js';
import { SessionStore } from '../src/sessions/store.js';
import { SkillRegistry } from '../src/skills/loader.js';
import { temporalWorkflowId } from '../src/temporal/contracts.js';

const originalPropose = vi.hoisted(() => vi.fn());
vi.mock('../src/business/mcp-client.js', () => ({
  createBusinessMcpClient: () => ({
    listTools: async () => ({
      glowloom_operation_propose: {
        inputSchema: z.object({ operation_id: z.uuid() }),
        execute: originalPropose,
      },
      glowloom_operation_confirm: {
        inputSchema: z.object({ operation_id: z.uuid() }),
        execute: vi.fn(),
      },
    }),
    disconnect: async () => {},
  }),
}));

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
describe.skipIf(!dsn)(
  'Session approval ownership and public projections',
  () => {
    let db: ReturnType<typeof createDatabaseBundle>;
    let service: SessionService;
    let store: SessionStore;
    let team: ReturnType<typeof createAgentTeam>;
    const temporal = {
      start: vi
        .fn<(id: string) => Promise<void>>()
        .mockResolvedValue(undefined),
      signalDecision: vi.fn(async () => {}),
    };
    const approval = {
      prepare: vi.fn<BusinessApproval['prepare']>(),
      confirm: vi.fn<BusinessApproval['confirm']>(),
      lookupConfirmation: vi.fn<BusinessApproval['lookupConfirmation']>(),
    };

    beforeAll(async () => {
      const url = new URL(dsn!);
      if (
        url.hostname !== '127.0.0.1' ||
        url.username !== 'glowloom_agent' ||
        !url.pathname.endsWith('_test')
      )
        throw new Error('Use a restricted, isolated Agent test database');
      db = createDatabaseBundle(url.toString(), 4);
      const skills = new SkillRegistry();
      const logger = createAgentLogger('error');
      const config = {
        businessOrigin: 'http://127.0.0.1:1',
        businessToken: 'test'.repeat(8),
        defaultModel: 'test-model',
      };
      team = createAgentTeam({
        gatewayConfig: config,
        skills,

        prompts: new PromptRegistry(undefined, logger),
        pipelines: new PipelineRegistry(),
      });
      store = new SessionStore(db.db);
      service = new SessionService({
        store,
        agentTeam: team,
        eventBus: new InMemoryEventBus(),
        temporal,
        approval,
        skills,
        logger,
        mcpConfig: config,
        leaseMs: 30_000,
        recoveryPollMs: 5_000,
      });
    });
    afterAll(async () => {
      await service?.stopRecovery();
      await db?.close();
    });
    async function draft() {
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

    it('hands an allowed proposal tool to Temporal inside the original run and exposes the Go quote for the canvas', async () => {
      const input = await draft();
      const operationId = randomUUID();
      const proposalId = randomUUID();
      const turn = vi
        .spyOn(team, 'createScopedProducer')
        .mockResolvedValueOnce({
          async generate(_goal, options) {
            const tools = options.toolsets?.glowloom;
            expect(tools?.glowloom_operation_confirm).toBeUndefined();
            const tool = tools?.glowloom_operation_propose;
            if (
              !tool ||
              typeof tool !== 'object' ||
              !('execute' in tool) ||
              typeof tool.execute !== 'function'
            )
              throw new Error('Missing authorized proposal tool');
            await tool.execute({
              operation_id: operationId,
              expected_canvas_revision: 17,
            });
            options.abortSignal.throwIfAborted();
            throw new Error('Producer ran past durable handoff');
          },
        });
      try {
        const runId = z
          .uuid()
          .parse((await service.startRun(input)).root_run_id);
        await vi.waitFor(() =>
          expect(temporal.start).toHaveBeenCalledWith(runId),
        );
        expect(originalPropose).not.toHaveBeenCalled();
        expect(await store.temporalApproval(runId)).toEqual({
          status: 'queued',
          operationId,
          canvasRevision: 17,
        });
        expect(
          (await service.getRun(input.identity, runId)).state.workflow_run_id,
        ).toBe(temporalWorkflowId(runId));
        expect((await service.startRun(input)).root_run_id).toBe(runId);
        expect(turn).toHaveBeenCalledOnce();
        const quote = {
          root_run_id: runId,
          proposal_id: proposalId,
          authorization_revision: 2,
          candidate_hash: 'a'.repeat(64),
          canvas_revision: 17,
          quote_micros: 400,
          candidate: { operation_id: operationId },
        };
        approval.prepare.mockResolvedValueOnce(quote);
        expect(await service.markWaiting(runId)).toBe('ready');
        expect(approval.prepare).toHaveBeenCalledWith(runId, operationId, 17);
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
        ).rejects.toMatchObject({ code: 'run_already_active' });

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
            identity: { ...input.identity, scopeId: randomUUID() },
          }),
        ).rejects.toMatchObject({ code: 'run_not_found' });
        await expect(
          service.applyDecision({ ...stop, action: 'pause' }),
        ).rejects.toMatchObject({ code: 'invalid_request' });
        await expect(service.applyDecision(stop)).rejects.toMatchObject({
          statusCode: 503,
        });
        await service.finishDeclinedRun(runId, stop.decisionId, 'stop');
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
    });

    it('fails an obsolete quote once, without looping on a rejected proposal or signalling approval', async () => {
      const input = await draft();
      const operationId = randomUUID();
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
      approval.prepare.mockRejectedValueOnce(
        new ApprovalProposalError('expired quote'),
      );
      expect(await service.markWaiting(runId)).toBe('closed');
      expect(await service.markWaiting(runId)).toBe('closed');
      expect((await service.getRun(input.identity, runId)).state).toMatchObject(
        { status: 'failed', error_code: 'approval_proposal_declined' },
      );
      expect(approval.confirm).not.toHaveBeenCalled();
    });
  },
);
