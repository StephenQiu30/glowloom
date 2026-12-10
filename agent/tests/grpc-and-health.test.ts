import { existsSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { InMemoryEventBus } from '../src/modules/session/session-event-bus.service.js';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '../src/config/agent.config.js';
import { startAgentHybridServer, type AgentHybridServer } from '../src/main.js';
import { FsSkillProvider } from '../src/modules/skill/providers/fs-skill.provider.js';
import { SkillParserService } from '../src/modules/skill/skill-parser.service.js';
import { DynamicSkillRegistryService } from '../src/modules/skill/skill-registry.service.js';
import type {
  AgentApplication,
  RunEvent,
  RunView,
  SessionView,
} from '../src/modules/session/session.types.js';

import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';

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

const serviceToken = 't'.repeat(32);

function loadRuntimeClient(
  address: string,
  service: 'AgentRuntime' | 'AiRuntimeGateway' = 'AgentRuntime',
) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const protoPath = path.resolve(
    dir,
    '../../backend/api/proto/glowloom/agent/runtime.proto',
  );
  expect(existsSync(protoPath)).toBe(true);
  const def = protoLoader.loadSync(protoPath, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: false,
    oneofs: true,
  });
  const pkg = grpc.loadPackageDefinition(def) as {
    glowloom: {
      agent: Record<typeof service, grpc.ServiceClientConstructor>;
    };
  };
  return new pkg.glowloom.agent[service](
    address,
    grpc.credentials.createInsecure(),
  );
}

interface RunEventFrame {
  id: string;
  event: string;
  data_json: Buffer;
}

function openRunEventStream(address: string, runId: string) {
  const client = loadRuntimeClient(address) as unknown as grpc.Client & {
    StreamRunEvents(
      request: Record<string, unknown>,
      metadata: grpc.Metadata,
      options: grpc.CallOptions,
    ): grpc.ClientReadableStream<RunEventFrame>;
  };
  const metadata = new grpc.Metadata();
  metadata.set('authorization', `Bearer ${serviceToken}`);
  metadata.set('x-agent-audience', 'agent');
  const stream = client.StreamRunEvents(
    {
      identity: { actor_id: 'actor-1', project_id: 'proj-1' },
      run_id: runId,
      last_event_id: '1:0',
    },
    metadata,
    { deadline: Date.now() + 2_000 },
  );
  const frames: RunEventFrame[] = [];
  const done = new Promise<RunEventFrame[]>((resolve, reject) => {
    stream.on('data', (frame: RunEventFrame) => frames.push(frame));
    stream.on('error', reject);
    stream.on('end', () => resolve(frames));
  }).finally(() => client.close());
  return { stream, done, frames };
}

describe('AgentRuntime strongly-typed gRPC and minimal HTTP health servers', () => {
  const eventBus = new InMemoryEventBus();
  let hybridServer: AgentHybridServer;
  const cleanupCalls: Array<{ projectId: string; ids: readonly string[] }> = [];
  const directCalls: string[] = [];

  const stubService: AgentApplication = {
    async ready() {
      return true;
    },
    async listBuiltinSkills(projectId) {
      const registry = new DynamicSkillRegistryService({
        localProvider: new FsSkillProvider(
          [resourceDirectory(BUILTIN_SKILL_DIRECTORY)],
          'builtin',
          new SkillParserService(),
        ),
        localOverride: false,
      });
      const entries = await registry.catalog(
        projectId ? { projectId } : undefined,
      );
      return entries.map((e) => ({
        name: e.name,
        title: e.title,
        description: e.description,
        digest: e.digest,
        version: e.version,
        scope: e.scope,
        delivery_kind: e.deliveryKind,
        delivery_kinds: e.deliveryKinds,
        entries: e.entries,
        reasoning_effort: e.reasoningEffort,
        source_kind: e.sourceKind,
        ...(e.role ? { role: e.role } : {}),
        ...(e.previewImage ? { preview_image: e.previewImage } : {}),
        ...(e.generationKind ? { generation_kind: e.generationKind } : {}),
      }));
    },
    async createSession(input): Promise<SessionView> {
      return {
        id: 'sess-1',
        actor_id: input.identity.actorId,
        org_id: input.identity.orgId ?? input.identity.actorId,
        scope_id: input.identity.scopeId ?? input.identity.projectId,
        project_id: input.identity.projectId,
        title: input.title,
        execution_revision: 0,
        pinned: false,
        created_at: new Date().toISOString(),
      };
    },
    async listSessions() {
      return { items: [] };
    },
    async getSession(_id, sessionId): Promise<SessionView> {
      return {
        id: sessionId,
        actor_id: 'actor-1',
        org_id: 'org-1',
        scope_id: 'scope-1',
        project_id: 'proj-1',
        title: 'Demo',
        execution_revision: 1,
        pinned: false,
        created_at: new Date().toISOString(),
      };
    },
    async updateSession(input): Promise<SessionView> {
      return {
        id: input.sessionId,
        actor_id: input.identity.actorId,
        org_id: 'org-1',
        scope_id: 'scope-1',
        project_id: input.identity.projectId,
        title: input.title ?? 'Demo',
        execution_revision: 1,
        pinned: Boolean(input.pinned),
        created_at: new Date().toISOString(),
      };
    },
    async startRun(input) {
      return {
        root_run_id: 'run-1',
        session_id: input.sessionId,
        submission_id: 'sub-1',
        accepted_revision: 1,
        status: 'running',
      };
    },
    async listRuns() {
      return { items: [] };
    },
    async getRun(_id, runId): Promise<RunView> {
      return {
        root_run_id: runId,
        session_id: 'sess-1',
        submission_id: 'sub-1',
        goal: 'plan',
        manifest: {},
        execution_available: true,
        state: { status: 'completed', execution_revision: 1 },
        snapshot_cursor: '1:0',
        messages_page: { items: [], through: '1' },
        events: [],
      };
    },
    async getCurrentSubmission() {
      return {
        active_run: null,
        latest_accepted: null,
        unresolved_run_ids: [],
      };
    },
    async getSubmission() {
      return { root_run_id: 'run-1' };
    },
    async listMessages() {
      return { items: [], through: '0' };
    },
    async getMessage(_id, runId, messageId) {
      return {
        message_id: messageId,
        run_id: runId,
        conversation_id: 1,
        sequence: '1',
        part_index: 0,
        kind: 'assistant',
        content: 'ok',
      };
    },
    async listUserPreferences() {
      return { actor_preferences: [], project_preferences: [] };
    },
    async upsertUserPreference(_id, input) {
      return {
        preference: {
          id: '33333333-3333-4333-8333-333333333333',
          scope: input.scope,
          pref_key: input.pref_key,
          pref_value: input.pref_value,
          updated_at: new Date().toISOString(),
        },
      };
    },
    async deleteUserPreference(_id, preferenceId) {
      return { deleted: true, id: preferenceId };
    },
    async applyDecision(input) {
      return { decision_id: input.decisionId, applied: true };
    },
    async listRunEventsAfter(
      _id,
      runId,
    ): Promise<{
      events: RunEvent[];
      terminal: boolean;
    }> {
      return {
        events: [
          {
            id: '1',
            seq: 1,
            runId,
            event: 'run.accepted',
            data: { root_run_id: runId },
          },
          {
            id: '2',
            seq: 2,
            runId,
            event: 'run.completed',
            data: { root_run_id: runId },
          },
        ],
        terminal: true,
      };
    },
    subscribeRunEvents(runId, handler) {
      return eventBus.subscribe(runId, handler);
    },
    startRecovery() {},
    async stopRecovery() {},
  };

  beforeAll(async () => {
    const grpcPort = await allocateFreePort();
    hybridServer = await startAgentHybridServer({
      service: stubService,
      serviceToken,
      httpHost: '127.0.0.1',
      httpPort: 0,
      grpcAddr: `127.0.0.1:${grpcPort}`,
      cleanupProjectEvidence: async (scope, ids) => {
        cleanupCalls.push({ projectId: scope.projectId, ids });
      },
      runIndexPage: async (lease) => ({
        accepted: lease.epoch,
        stopped: false,
      }),
      directCreation: async (request) => {
        directCalls.push(request.idempotency_key);
        return {
          status_code: 201,
          problem_code: '',
          payload_json: Buffer.from('{"status":"quoted"}'),
        };
      },
    });
  });

  afterAll(async () => {
    await hybridServer.close();
    await eventBus.close();
  });

  it('admits ordinary creation only through the authenticated service RPC', async () => {
    const client = loadRuntimeClient(
      hybridServer.grpcAddress,
    ) as unknown as grpc.Client & {
      AdmitDirectCreation(
        request: Record<string, unknown>,
        metadata: grpc.Metadata,
        callback: (err: grpc.ServiceError | null, response?: unknown) => void,
      ): void;
    };
    const request = {
      action: 'DIRECT_CREATION_ACTION_QUOTE',
      actor: { identity: { actor_id: 'fixture' }, session_id: 'fixture' },
      idempotency_key: 'direct-grpc-test',
      quote_items_json: Buffer.from('[]'),
    };
    const call = (input: typeof request, metadata: grpc.Metadata) =>
      new Promise((resolve, reject) => {
        client.AdmitDirectCreation(input, metadata, (error, response) => {
          if (error) reject(error);
          else resolve(response);
        });
      });
    try {
      await expect(call(request, new grpc.Metadata())).rejects.toMatchObject({
        code: grpc.status.UNAUTHENTICATED,
      });
      const credentials = new grpc.Metadata();
      credentials.set('authorization', 'Bearer ' + serviceToken);
      credentials.set('x-agent-audience', 'agent');
      await expect(
        call(
          { ...request, action: 'DIRECT_CREATION_ACTION_UNSPECIFIED' },
          credentials,
        ),
      ).resolves.toMatchObject({ status_code: 422 });
      expect(directCalls).toEqual([]);
      await expect(call(request, credentials)).resolves.toMatchObject({
        status_code: 201,
        payload_json: Buffer.from('{"status":"quoted"}'),
      });
      expect(directCalls).toEqual(['direct-grpc-test']);
    } finally {
      client.close();
    }
  });

  it('serves /healthz and /readyz on minimal HTTP health server', async () => {
    const res = await fetch(`http://${hybridServer.httpAddress}/healthz`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body).toEqual({ status: 'ok', service: 'agent' });
  });

  it('authenticates cleanup and rejects an unbounded delete', async () => {
    const client = loadRuntimeClient(
      hybridServer.grpcAddress,
    ) as unknown as grpc.Client & {
      CleanupProjectEvidenceVectors(
        input: object,
        metadata: grpc.Metadata,
        callback: grpc.requestCallback<object>,
      ): void;
    };
    const projectId = '11111111-1111-4111-8111-111111111111';
    const vectorId = '22222222-2222-4222-8222-222222222222';
    const scope = {
      org_id: projectId,
      project_id: projectId,
      generation: projectId,
      model_release_id: projectId,
      profile: 'fixture',
    };
    const invoke = (metadata: grpc.Metadata, ids: string[]) =>
      new Promise((resolve, reject) => {
        client.CleanupProjectEvidenceVectors(
          { scope, vector_ids: ids },
          metadata,
          (error, response) => (error ? reject(error) : resolve(response)),
        );
      });
    try {
      await expect(
        invoke(new grpc.Metadata(), [vectorId]),
      ).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
      const metadata = new grpc.Metadata();
      metadata.set('authorization', `Bearer ${serviceToken}`);
      metadata.set('x-agent-audience', 'agent');
      await expect(invoke(metadata, [])).rejects.toMatchObject({
        code: grpc.status.INVALID_ARGUMENT,
      });
      await expect(invoke(metadata, [vectorId])).resolves.toEqual({});
      expect(cleanupCalls).toEqual([{ projectId, ids: [vectorId] }]);
    } finally {
      client.close();
    }
  });

  it('relays a index lease only through authenticated gRPC and preserves its epoch', async () => {
    const client = loadRuntimeClient(
      hybridServer.grpcAddress,
    ) as unknown as grpc.Client & {
      RunProjectEvidenceIndexPage(
        input: { generation: string; owner: string; epoch: string },
        metadata: grpc.Metadata,
        callback: grpc.requestCallback<{ accepted: number; stopped?: boolean }>,
      ): void;
    };
    const invoke = (metadata: grpc.Metadata, epoch = '42') =>
      new Promise((resolve, reject) => {
        client.RunProjectEvidenceIndexPage(
          {
            generation: '11111111-1111-4111-8111-111111111111',
            owner: 'fixture-worker',
            epoch,
          },
          metadata,
          (error, response) => (error ? reject(error) : resolve(response)),
        );
      });
    try {
      await expect(invoke(new grpc.Metadata())).rejects.toMatchObject({
        code: grpc.status.UNAUTHENTICATED,
      });
      const metadata = new grpc.Metadata();
      metadata.set('authorization', `Bearer ${serviceToken}`);
      metadata.set('x-agent-audience', 'agent');
      await expect(invoke(metadata, '0')).rejects.toMatchObject({
        code: grpc.status.INVALID_ARGUMENT,
      });
      await expect(invoke(metadata)).resolves.toMatchObject({ accepted: 42 });
    } finally {
      client.close();
    }
  });

  it('publishes the digest of the published method only through authenticated gRPC', async () => {
    const client = loadRuntimeClient(
      hybridServer.grpcAddress,
    ) as unknown as grpc.Client & {
      ListBuiltinSkills(
        input: { project_id?: string },
        metadata: grpc.Metadata,
        callback: grpc.requestCallback<{
          skills: Array<{ name: string; title: string; digest: string }>;
        }>,
      ): void;
    };
    const request = (
      metadata: grpc.Metadata,
      input: { project_id?: string } = {},
    ) =>
      new Promise((resolve, reject) => {
        client.ListBuiltinSkills(input, metadata, (error, response) =>
          error ? reject(error) : resolve(response?.skills),
        );
      });
    try {
      await expect(request(new grpc.Metadata())).rejects.toMatchObject({
        code: grpc.status.UNAUTHENTICATED,
      });
      const metadata = new grpc.Metadata();
      metadata.set('authorization', `Bearer ${serviceToken}`);
      metadata.set('x-agent-audience', 'agent');
      await expect(
        request(metadata, { project_id: 'invalid' }),
      ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
      await expect(request(metadata)).resolves.toContainEqual(
        expect.objectContaining({
          name: 'material-check',
          scope: 'current-project',
        }),
      );
      await expect(
        request(metadata, {
          project_id: '11111111-1111-4111-8111-111111111111',
        }),
      ).resolves.toContainEqual(
        expect.objectContaining({
          name: 'material-check',
          role: 'continuity_reviewer',
          version: '1.0.0',
        }),
      );
      const skillRegistry = new DynamicSkillRegistryService({
        localProvider: new FsSkillProvider(
          [resourceDirectory(BUILTIN_SKILL_DIRECTORY)],
          'builtin',
          new SkillParserService(),
        ),
        localOverride: false,
      });
      const skill = (await skillRegistry.catalog()).find(
        ({ name }) => name === 'proposal-questions',
      );
      expect(skill).toBeDefined();
      await expect(request(metadata)).resolves.toContainEqual(
        expect.objectContaining({
          name: 'proposal-questions',
          title: '提案问题清单',
          digest: skill?.digest,
        }),
      );
    } finally {
      client.close();
    }
  });

  it('meters a Seedance video without opening an Agent run', async () => {
    const client = loadRuntimeClient(
      hybridServer.grpcAddress,
      'AiRuntimeGateway',
    ) as unknown as grpc.Client & {
      EstimateVideoTokens(
        input: Record<string, string>,
        metadata: grpc.Metadata,
        callback: (
          error: grpc.ServiceError | null,
          reply?: { tokens: string },
        ) => void,
      ): void;
    };
    const input = {
      duration_seconds: '5',
      width: '1280',
      height: '720',
      frames_per_second: '24',
      pixels_per_token: '1024',
      maximum_tokens: '324000',
    };
    const estimate = (terms: Record<string, string>, metadata: grpc.Metadata) =>
      new Promise<{ tokens: string } | undefined>((resolve, reject) => {
        client.EstimateVideoTokens(terms, metadata, (error, reply) => {
          if (error) reject(error);
          else resolve(reply);
        });
      });
    try {
      const metadata = new grpc.Metadata();
      await expect(estimate(input, metadata)).rejects.toMatchObject({
        code: grpc.status.UNAUTHENTICATED,
      });
      metadata.set('authorization', `Bearer ${serviceToken}`);
      metadata.set('x-agent-audience', 'agent');
      await expect(estimate(input, metadata)).resolves.toEqual({
        tokens: '108000',
      });
      await expect(
        estimate(
          { ...input, pixels_per_token: '1025', minimum_tokens: '0' },
          metadata,
        ),
      ).resolves.toEqual({ tokens: '107895' });
      await expect(
        estimate({ ...input, maximum_tokens: '107999' }, metadata),
      ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    } finally {
      client.close();
    }
  });

  it.each([
    { source: 'replay', terminalEvent: 'run.completed' },
    { source: 'buffer', terminalEvent: 'run.failed' },
    { source: 'live', terminalEvent: 'run.cancelled' },
  ])(
    'closes on a $source terminal event with a stale status',
    async ({ source, terminalEvent }) => {
      const runId = `stream-${source}`;
      const event = (seq: number, event: string): RunEvent => ({
        id: `${seq}:0`,
        seq,
        runId,
        event,
        data: { root_run_id: runId, seq },
      });
      const accepted = event(1, 'run.accepted');
      const started = event(2, 'run.started');
      const progress = event(3, 'run.progress');
      const terminal = event(4, terminalEvent);
      const snapshot = jest
        .spyOn(stubService, 'listRunEventsAfter')
        .mockImplementationOnce(async () => {
          if (source === 'buffer') {
            await eventBus.publish(terminal);
            await eventBus.publish(progress);
            await eventBus.publish(started);
          }
          return {
            events:
              source === 'replay'
                ? [accepted, started, progress, terminal]
                : [accepted, started],
            terminal: false,
          };
        });

      try {
        const { stream, done } = openRunEventStream(
          hybridServer.grpcAddress,
          runId,
        );
        if (source === 'live') {
          stream.once('data', () => {
            void eventBus.publish(started);
            void eventBus.publish(accepted);
            void eventBus.publish(progress);
            void eventBus.publish(terminal);
          });
        }
        const frames = await done;
        expect(
          frames.map((frame) => ({
            id: frame.id,
            event: frame.event,
            data: JSON.parse(frame.data_json.toString('utf8')),
          })),
        ).toEqual(
          [started, progress, terminal].map(({ id, event, data }) => ({
            id,
            event,
            data,
          })),
        );
      } finally {
        snapshot.mockRestore();
      }
    },
  );

  it('unsubscribes once when the caller cancels during the snapshot lookup', async () => {
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const release = Promise.withResolvers<{
      events: RunEvent[];
      terminal: boolean;
    }>();
    const unsubscribe = jest.fn(() => cancelled.resolve());
    const subscription = jest
      .spyOn(stubService, 'subscribeRunEvents')
      .mockReturnValueOnce(unsubscribe);
    const snapshot = jest
      .spyOn(stubService, 'listRunEventsAfter')
      .mockImplementationOnce(() => {
        started.resolve();
        return release.promise;
      });
    const runId = 'stream-cancelled';
    const { stream, done, frames } = openRunEventStream(
      hybridServer.grpcAddress,
      runId,
    );

    try {
      await Promise.race([started.promise, done]);
      stream.cancel();
      await expect(done).rejects.toMatchObject({ code: grpc.status.CANCELLED });
      await cancelled.promise;
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(frames).toEqual([]);
    } finally {
      release.resolve({ events: [], terminal: true });
      subscription.mockRestore();
      snapshot.mockRestore();
    }
  });

  it('rejects unauthenticated gRPC calls and handles CreateSession + StreamRunEvents', async () => {
    const client = loadRuntimeClient(hybridServer.grpcAddress) as unknown as {
      CreateSession(
        req: Record<string, unknown>,
        md: grpc.Metadata,
        cb: (
          err: grpc.ServiceError | null,
          res?: { status_code: number; payload_json: Buffer },
        ) => void,
      ): void;
      StreamRunEvents(
        req: Record<string, unknown>,
        md: grpc.Metadata,
      ): grpc.ClientReadableStream<{
        id: string;
        event: string;
        data_json: Buffer;
      }>;
      close(): void;
    };

    try {
      const unauthErr = await new Promise<grpc.ServiceError | null>(
        (resolve) => {
          client.CreateSession(
            {
              identity: { actor_id: 'a', project_id: 'p' },
              request_id: 'r1',
              title: 'T',
            },
            new grpc.Metadata(),
            (err) => resolve(err),
          );
        },
      );
      expect(unauthErr?.code).toBe(grpc.status.UNAUTHENTICATED);

      const md = new grpc.Metadata();
      md.set('authorization', `Bearer ${serviceToken}`);
      md.set('x-agent-audience', 'agent');

      const created = await new Promise<{
        status_code: number;
        payload_json: Buffer;
      }>((resolve, reject) => {
        client.CreateSession(
          {
            identity: { actor_id: 'actor-1', project_id: 'proj-1' },
            request_id: 'req-1',
            title: 'Episode 1',
          },
          md,
          (err, res) => (err || !res ? reject(err) : resolve(res)),
        );
      });
      expect(created.status_code).toBe(201);
      expect(JSON.parse(created.payload_json.toString('utf8')).title).toBe(
        'Episode 1',
      );

      const frames: Array<{ id: string; event: string }> = [];
      await new Promise<void>((resolve, reject) => {
        const stream = client.StreamRunEvents(
          {
            identity: { actor_id: 'actor-1', project_id: 'proj-1' },
            run_id: 'run-1',
          },
          md,
        );
        stream.on('data', (frame) =>
          frames.push({ id: frame.id, event: frame.event }),
        );
        stream.on('error', reject);
        stream.on('end', () => resolve());
      });

      expect(frames).toEqual([
        { id: '1', event: 'run.accepted' },
        { id: '2', event: 'run.completed' },
      ]);
    } finally {
      client.close();
    }
  });
});
