import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { startAgentHybridServer } from '../src/main.js';
import { bundleWorkflowCode } from '@temporalio/worker';
import { z } from 'zod';
import { BusinessApproval } from '../src/infrastructure/go-business/approval.client.js';
import { createDatabaseBundle } from '../src/infrastructure/prisma/prisma.service.js';
import { PipelineRegistry } from '../src/modules/orchestration/pipelines/pipeline-engine.service.js';
import { createAgentTeam } from '../src/modules/pi/pi-team.service.js';
import { PromptRegistry } from '../src/infrastructure/observability/langfuse.service.js';
import { createAgentLogger } from '../src/infrastructure/observability/logger.service.js';
import { InMemoryEventBus } from '../src/modules/session/session-event-bus.service.js';
import { SessionService } from '../src/modules/session/session.service.js';
import { SessionStore } from '../src/modules/session/session.repository.js';
import { SkillRegistry } from '../src/modules/skill/skill-definition.loader.js';
import { runIdentifier } from '../src/infrastructure/go-business/run-identity.types.js';
import type { TemporalRunGateway } from '../src/modules/orchestration/temporal/session-workflow.contracts.js';
import { connectTemporalRuns } from '../src/modules/orchestration/temporal/temporal-worker.runtime.js';

import { expect, it } from '@jest/globals';

import { retryAssertion } from './test-mocks.js';

function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function runtimeRpc(
  service: SessionService,
  methodName: string,
  request: object,
) {
  const token = 'runtime-tail-test-'.repeat(2);
  const grpcPort = await allocateFreePort();
  const server = await startAgentHybridServer({
    httpHost: '127.0.0.1',
    httpPort: 0,
    grpcAddr: `127.0.0.1:${grpcPort}`,
    service,
    serviceToken: token,
  });
  const client = new grpc.Client(
    server.grpcAddress,
    grpc.credentials.createInsecure(),
  );
  try {
    const definition = protoLoader.loadSync(
      fileURLToPath(
        new URL(
          '../../backend/api/proto/glowloom/agent/runtime.proto',
          import.meta.url,
        ),
      ),
      { keepCase: true, longs: String },
    );
    const methods = definition[
      'glowloom.agent.AgentRuntime'
    ] as protoLoader.ServiceDefinition;
    const method = methods[methodName];
    if (!method) throw new Error('Unknown test RPC');
    const headers = new grpc.Metadata();
    headers.set('authorization', 'Bearer ' + token);
    headers.set('x-agent-audience', 'agent');
    const reply = await new Promise<object>((resolve, reject) => {
      client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        headers,
        { deadline: Date.now() + 10_000 },
        (err, value) => {
          if (err || !value) reject(err ?? new Error('Empty gRPC reply'));
          else resolve(value);
        },
      );
    });
    const wire = z
      .object({ status_code: z.int(), payload_json: z.instanceof(Buffer) })
      .parse(reply);
    expect(wire.status_code).toBeLessThan(300);
    return z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(wire.payload_json.toString()));
  } finally {
    client.close();
    await server.close();
  }
}

const dsn = process.env.GLOWLOOM_TEST_APPROVAL_DB_DSN;
const address = process.env.GLOWLOOM_TEST_TEMPORAL_ADDRESS;

(!dsn || !address ? it.skip : it).each([
  { batch: false, loseConfirmationReply: false },
  { batch: false, loseConfirmationReply: true },
  { batch: true, loseConfirmationReply: true },
  { batch: true, loseConfirmationReply: false, replacedMember: true },
])(
  'recovers the original quote across worker outages (batch=$batch, lost confirmation=$loseConfirmationReply, replaced member=$replacedMember)',
  async ({ batch, loseConfirmationReply, replacedMember }) => {
    if (!address || !dsn)
      throw new Error(
        'An isolated Temporal server and PostgreSQL test database are required',
      );
    const url = new URL(dsn);
    if (
      url.hostname !== '127.0.0.1' ||
      !url.pathname.endsWith('_test') ||
      url.username !== 'glowloom_agent'
    )
      throw new Error(
        'Approval integration requires an isolated loopback *_test database with the restricted agent role',
      );

    const identity = {
      actorId: randomUUID(),
      orgId: randomUUID(),
      scopeId: randomUUID(),
      projectId: randomUUID(),
    };
    const decisionId = randomUUID();
    const operationId = randomUUID();
    const proposalId = randomUUID();
    const target = batch
      ? { batch_id: operationId }
      : { operation_id: operationId };
    const prefix = batch ? 'operation_batch_' : 'operation_';
    const items = [12, 30].map((price) => ({
      operation_id: randomUUID(),
      model_key: 'image-test',
      mode: 'image',
      final_prompt: '第四集第七镜',
      quote_micros: price,
      price_version: 'snapshot',
      canvas_revision: 7,
    }));
    const candidate = batch
      ? {
          kind: 'operation_batch',
          ...target,
          items,
          total_micros: 42,
          canvas_revision: 7,
        }
      : { ...target, title: '第四集第七镜' };
    const confirmation = batch
      ? {
          ...target,
          confirmed_count: items.length,
          quote_total_micros: 42,
          budget_revision: 3,
          items: items
            .map(({ operation_id }, index) => ({
              operation_id:
                replacedMember && index === 0 ? randomUUID() : operation_id,
              reservation_id: operation_id,
            }))
            .reverse(),
        }
      : { ...target, reservation_id: operationId };
    const candidateHash = createHash('sha256')
      .update(JSON.stringify(candidate))
      .digest('hex');
    const businessToken = 'approval-integration'.repeat(2);
    const receipts = new Map<string, unknown>();
    let runId = '';
    let approved = false;
    let proposeCount = 0;
    let confirmCount = 0;
    let hideReceiptReads = 0;
    const stubErrors: unknown[] = [];

    // The HTTP boundary below represents Go's frozen quote, grant and operation ledger.
    // Retain it while replacing both the SessionService and the Temporal worker.
    const business = createServer(async (req, res) => {
      function reply(status: number, body: unknown) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      }
      try {
        expect(req.headers.authorization).toBe('Bearer ' + businessToken);
        expect(req.headers['x-agent-audience']).toBe('agent-business');
        const path = new URL(req.url ?? '/', 'http://local.test').pathname;
        const initial = runIdentifier(runId, 'submission:initial');
        const continuation = runIdentifier(runId, 'continuation:' + decisionId);
        const base = '/internal/agent-business';
        if (
          req.method === 'GET' &&
          path === base + '/runs/' + runId + '/decisions'
        ) {
          reply(200, {
            root_run_id: runId,
            owner_epoch: 1,
            authorization_revision: approved ? 3 : 1,
            submission_id: initial,
            barrier: approved,
            terminal: false,
            ...(approved
              ? {
                  current: {
                    action: 'approve',
                    root_run_id: runId,
                    decision_id: decisionId,
                    authorization_revision: 3,
                    proposal_id: proposalId,
                    candidate_hash: candidateHash,
                  },
                }
              : {}),
          });
          return;
        }
        if (
          req.method === 'GET' &&
          path.startsWith(base + '/runs/' + runId + '/calls/')
        ) {
          const found = receipts.get(path.split('/').at(-1) ?? '');
          if (hideReceiptReads > 0 && found) {
            hideReceiptReads--;
            reply(404, {});
          } else {
            reply(found ? 200 : 404, found ?? {});
          }
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString());
        if (
          path === base + '/grants' ||
          path === base + '/runs/' + runId + '/quiesced'
        ) {
          const continuing = path.endsWith('/quiesced');
          expect(body).toMatchObject(
            continuing
              ? {
                  continuation_id: continuation,
                  decision_id: decisionId,
                  authorization_revision: 3,
                }
              : {
                  root_run_id: runId,
                  submission_id: initial,
                  authorization_revision: 1,
                },
          );
          reply(200, {
            grant_id: randomUUID(),
            root_run_id: runId,
            submission_id: continuing ? continuation : initial,
            authorization_revision: continuing ? 3 : 1,
          });
          return;
        }
        const tool = path.split('/').at(-2);
        expect([prefix + 'propose', prefix + 'confirm']).toContain(tool);
        const paying = tool === prefix + 'confirm';
        if (paying) expect(approved).toBe(true);
        const command = z
          .object({
            call: z.object({ call_id: z.uuid(), input_hash: z.string() }),
            grant: z.object({ submission_id: z.uuid() }),
            input: z.record(z.string(), z.unknown()),
            max_micros: z.int(),
          })
          .parse(body);
        expect(command.input).toEqual({
          ...target,
          ...(paying ? {} : { expected_canvas_revision: 7 }),
        });
        expect(command.call.input_hash).toBe(
          createHash('sha256')
            .update(
              JSON.stringify(command.input, Object.keys(command.input).sort()),
            )
            .digest('hex'),
        );
        expect(command.call.call_id).toBe(
          runIdentifier(
            paying ? continuation : initial,
            tool + ':' + operationId,
          ),
        );
        expect(command.max_micros).toBe(paying ? 42 : 0);
        expect(command.grant.submission_id).toBe(
          paying ? continuation : initial,
        );
        const receipt = {
          root_run_id: runId,
          submission_id: command.grant.submission_id,
          kind: 'tool',
          name: tool,
          status: 'completed',
          call: command.call,
          result: paying
            ? confirmation
            : {
                proposal_id: proposalId,
                root_run_id: runId,
                candidate_hash: candidateHash,
                canvas_revision: 7,
                authorization_revision: 2,
                quote_micros: 42,
                budget_micros: 42,
                candidate,
              },
        };
        expect(receipts.has(command.call.call_id)).toBe(false);
        receipts.set(command.call.call_id, receipt);
        if (paying) {
          confirmCount++;
          if (loseConfirmationReply) hideReceiptReads = 1;
          // Reconciliation reads the accepted receipt without issuing another POST.
          reply(
            loseConfirmationReply ? 503 : 200,
            loseConfirmationReply ? {} : receipt,
          );
        } else {
          proposeCount++;
          // The proposal committed just before its HTTP response was lost.
          reply(503, {});
        }
      } catch (error) {
        stubErrors.push(error);
        reply(500, {});
      }
    }).listen(0, '127.0.0.1');
    await once(business, 'listening');
    const bound = business.address();
    if (!bound || typeof bound === 'string')
      throw new Error('Missing mock business address');
    const config = {
      businessToken,
      businessOrigin: 'http://127.0.0.1:' + bound.port,
      defaultModel: 'fixture',
    };
    const storage = createDatabaseBundle(dsn, 4);
    const skills = new SkillRegistry();
    const logger = createAgentLogger('error');
    const promptRegistry = new PromptRegistry(undefined, logger);
    const runtimeConfig = {
      address,
      namespace: process.env.GLOWLOOM_TEST_TEMPORAL_NAMESPACE ?? 'default',
      taskQueue: 'approval-pg-' + randomUUID(),
    };
    const services: SessionService[] = [];
    const workers: Awaited<ReturnType<typeof connectTemporalRuns>>[] = [];
    try {
      const bundle = await bundleWorkflowCode({
        workflowsPath: fileURLToPath(
          new URL('../src/temporal/workflows.ts', import.meta.url),
        ),
      });
      const agentTeam = createAgentTeam({
        gatewayConfig: config,
        skills,

        prompts: promptRegistry,
        pipelines: new PipelineRegistry(),
      });
      async function openService(
        mode: 'start-outage' | 'signal-outage' | 'normal',
      ) {
        const runtime = await connectTemporalRuns(runtimeConfig, bundle);
        workers.push(runtime);
        const unavailable = async () => {
          throw new Error('simulated delivery interruption');
        };
        const temporal: TemporalRunGateway = {
          start: mode === 'start-outage' ? unavailable : runtime.gateway.start,
          signalDecision:
            mode === 'signal-outage'
              ? unavailable
              : runtime.gateway.signalDecision,
        };
        const service = new SessionService({
          store: new SessionStore(storage.db),
          agentTeam,
          logger,
          skills,
          eventBus: new InMemoryEventBus(),
          mcpConfig: config,
          leaseMs: 30_000,
          recoveryPollMs: 100,
          temporal,
          approval: new BusinessApproval(config),
        });
        services.push(service);
        if (mode !== 'start-outage') {
          await runtime.startWorker(service);
          service.startRecovery();
        }
        return { service, runtime };
      }
      const first = await openService('start-outage');
      const session = await first.service.createSession({
        identity,
        requestId: randomUUID(),
        title: '跨集评审',
      });
      const input = {
        identity,
        sessionId: session.id,
        requestId: randomUUID(),
        goal: '生成已报价镜头',
        expectedExecutionRevision: 0,
        manifest: {
          requires_approval: true,
          ...(batch
            ? { approval_batch_id: operationId }
            : { approval_operation_id: operationId }),
          expected_canvas_revision: 7,
        },
      };
      const wireIdentity = {
        actor_id: identity.actorId,
        org_id: identity.orgId,
        scope_id: identity.scopeId,
        project_id: identity.projectId,
      };
      const accepted = await runtimeRpc(first.service, 'StartRun', {
        identity: wireIdentity,
        session_id: session.id,
        request_id: input.requestId,
        goal: input.goal,
        expected_execution_revision: 0,
        manifest_json: Buffer.from(JSON.stringify(input.manifest)),
      });
      runId = z.uuid().parse(accepted.root_run_id);
      await first.service.stopRecovery();
      await first.runtime.close();
      const second = await openService('signal-outage');
      await retryAssertion(
        async () => {
          const view = await second.service.getRun(identity, runId);
          expect(view.state.status).toBe('waiting_approval');
          expect(
            view.events.find((e) => e.event_type === 'approval.required')
              ?.payload,
          ).toMatchObject({
            proposal_id: proposalId,
            candidate_hash: candidateHash,
            candidate,
            quote_micros: 42,
          });
        },
        { timeout: 20_000 },
      );
      expect(confirmCount).toBe(0);
      const decision = {
        identity,
        runId,
        decisionId,
        action: 'approve',
        authorizationRevision: 3,
        payload: { decision_id: decisionId },
      };
      approved = true;
      await expect(
        second.service.applyDecision(decision),
      ).rejects.toMatchObject({ statusCode: 503 });
      await second.service.stopRecovery();
      await second.runtime.close();
      const last = await openService('normal');
      await retryAssertion(
        async () => {
          const view = await last.service.getRun(identity, runId);
          if (replacedMember) {
            expect(view.state).toMatchObject({
              status: 'failed',
              error_code: 'execution_outcome_unknown',
            });
            expect(
              view.events.some((event) => event.event_type === 'run.completed'),
            ).toBe(false);
            return;
          }
          expect(view.state.status).toBe('completed');
          expect(
            view.events.filter((e) => e.event_type === 'run.completed'),
          ).toHaveLength(1);
          expect(
            view.events.find((event) => event.event_type === 'run.completed')
              ?.payload,
          ).toMatchObject(confirmation);
        },
        { timeout: replacedMember ? 45_000 : 20_000 },
      );
      const ack = await runtimeRpc(last.service, 'ApplyDecision', {
        identity: wireIdentity,
        run_id: runId,
        decision_id: decisionId,
        action: decision.action,
        authorization_revision: decision.authorizationRevision,
        payload_json: Buffer.from(JSON.stringify(decision.payload)),
      });
      expect(ack).toMatchObject({
        decision_id: decisionId,
        status: 'applied',
        authorization_revision: 3,
      });
      expect(await last.service.applyDecision(decision)).toEqual(ack);
      expect((await last.service.startRun(input)).root_run_id).toBe(runId);
      expect(stubErrors).toEqual([]);
      expect(proposeCount).toBe(1);
      expect(confirmCount).toBe(1);
      expect(hideReceiptReads).toBe(0);
    } finally {
      await Promise.all(services.map((service) => service.stopRecovery()));
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all([
        storage.close(),
        promptRegistry.shutdown(),
        new Promise<void>((resolve) => business.close(() => resolve())),
      ]);
    }
  },
  80_000,
);
