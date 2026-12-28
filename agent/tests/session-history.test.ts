import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {retryAssertion} from './test-mocks.js';
import {afterAll, beforeAll, describe, expect, it} from '@jest/globals';
import {NestFactory} from '@nestjs/core';
import {createModels} from '@earendil-works/pi-ai/models';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {AppModule} from '../src/app.module.js';
import {createPrismaDatabaseBundle} from '../src/infrastructure/prisma/prisma.service.js';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import {PromptRegistry} from '../src/infrastructure/observability/prompt-registry.service.js';
import {PipelineRegistry} from '../src/modules/orchestration/pipelines/pipeline-engine.service.js';
import {createAgentTeam} from '../src/modules/pi/pi-team.service.js';
import {PiHarnessPoolService} from '../src/modules/harness/pi-harness-pool.service.js';
import {InMemoryEventBus} from '../src/modules/session/session-event-bus.service.js';
import {SessionStore} from '../src/modules/session/session.repository.js';
import {SessionService} from '../src/modules/session/session.service.js';
import {SkillRegistry} from '../src/modules/skill/skill-definition.loader.js';
import {fixtureProvider} from './pi-provider-fixture.js';

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
(dsn ? describe : describe.skip)('Owner-scoped conversation history', () => {
  let db: ReturnType<typeof createPrismaDatabaseBundle>;
  let service: SessionService;
  let createService: () => SessionService;
  let app: NestFastifyApplication;
  let base: string;
  const modelInputs: string[] = [];
  const mock = createServer(async (request, response) => {
    if (request.url !== '/api/ai/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString()) as {
      model: string;
      messages: unknown[];
    };
    const transcript = JSON.stringify(input.messages);
    modelInputs.push(transcript);
    const text = transcript.includes('第二镜')
      ? '纸风车转过半圈。'
      : '逆光下，纸风车缓慢转动。';
    const event = JSON.stringify({
      id: randomUUID(),
      model: input.model,
      choices: [
        {
          index: 0,
          delta: {role: 'assistant', content: text},
          finish_reason: 'stop',
        },
      ],
      usage: {prompt_tokens: 30, completion_tokens: 20, total_tokens: 50},
    });
    response
      .writeHead(200, {'Content-Type': 'text/event-stream'})
      .end('data: ' + event + '\n\ndata: [DONE]\n\n');
  });
  const token = randomUUID();
  const headers = {
    authorization: 'Bearer ' + token,
    'x-agent-audience': 'agent',
  };
  const identity = () => ({
    actorId: randomUUID(),
    orgId: randomUUID(),
    scopeId: randomUUID(),
    projectId: randomUUID(),
  });
  const wire = (id: ReturnType<typeof identity>) => ({
    actor_id: id.actorId,
    org_id: id.orgId,
    scope_id: id.scopeId,
    project_id: id.projectId,
  });
  const draft = (id: ReturnType<typeof identity>) =>
    service.createSession({
      identity: id,
      requestId: randomUUID(),
      title: '对话',
    });
  const patch = (
    id: ReturnType<typeof identity>,
    sid: string,
    fields: Record<string, unknown>,
  ) =>
    fetch(base + '/' + sid, {
      method: 'PATCH',
      headers: {...headers, 'Content-Type': 'application/json'},
      body: JSON.stringify({...wire(id), ...fields}),
    });
  const seedRun = (
    sessionId: string,
    revision: number,
    status = 'completed',
    errorCode?: string,
  ) =>
    db.db.serviceRun.create({
      data: {
        id: randomUUID(),
        sessionId,
        submissionId: randomUUID(),
        requestId: randomUUID(),
        contentHash: 'a'.repeat(64),
        acceptedRevision: BigInt(revision),
        goal: 'private compiled context',
        input: {plain_text: '要求 ' + revision},
        promptRevisions: {},
        manifest: {},
        status,
        ...(errorCode ? {errorCode} : {}),
      },
    });

  beforeAll(async () => {
    const url = new URL(dsn!);
    if (
      url.hostname !== '127.0.0.1' ||
      url.username !== 'glowloom_agent' ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use a restricted, isolated Agent test database');
    db = createPrismaDatabaseBundle(url.toString(), 4);
    const logger = createAgentLogger('error');
    const skills = new SkillRegistry();
    mock.listen(0, '127.0.0.1');
    await once(mock, 'listening');
    const address = mock.address();
    if (!address || typeof address === 'string')
      throw new Error('Fixture listener unavailable');
    const config = {
      businessOrigin: 'http://127.0.0.1:' + address.port,
      businessToken: 'test'.repeat(8),
      defaultModel: 'test-model',
    };
    const agentTeam = createAgentTeam({
      defaultModel: config.defaultModel,
      defaultStreamFactory: fixtureProvider(config),
      skills,
      prompts: new PromptRegistry(undefined, logger),
      pipelines: new PipelineRegistry(),
    });
    createService = () =>
      new SessionService({
        store: new SessionStore(db.db),
        agentTeam,
        eventBus: new InMemoryEventBus(),
        skills,
        logger,
        mcpConfig: config,
        leaseMs: 30000,
        recoveryPollMs: 5000,
      });
    service = createService();
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule.register({
        service,
        serviceToken: token,
        healthState: {draining: false},
      }),
      new FastifyAdapter({logger: false}),
      {logger: false},
    );
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()) + '/internal/agent/sessions';
  });
  afterAll(async () => {
    await app?.close();
    await service?.stopRecovery();
    await db?.close();
    if (mock.listening)
      await new Promise<void>(resolve => mock.close(() => resolve()));
  });

  it('continues from a direct creation through two Pi turns, a duplicate send and a session reload', async () => {
    const owner = identity(),
      operationId = randomUUID();
    const session = await service.attachOperation({
      identity: owner,
      operationId,
      creationType: 'image',
      acceptedAt: '2025-12-26T00:00:00.000Z',
      title: '纸风车',
    });
    const start = async (goal: string, expected: number) => {
      const body = JSON.stringify({
        ...wire(owner),
        request_id: randomUUID(),
        goal,
        manifest: {},
        input: {schema_version: 1, plain_text: goal, media_pins: []},
        expected_execution_revision: expected,
      });
      const post = async () => {
        const response = await fetch(base + '/' + session.id + '/runs', {
          method: 'POST',
          headers: {...headers, 'Content-Type': 'application/json'},
          body,
        });
        const accepted = (await response.json()) as {
          root_run_id: string;
          execution_revision: number;
        };
        expect(response.status).toBe(202);
        return accepted;
      };
      const receipt = await post();
      expect((await post()).root_run_id).toBe(receipt.root_run_id);
      await retryAssertion(
        async () => {
          const view = await service.getRun(owner, receipt.root_run_id);
          expect(view.state).toMatchObject({status: 'completed'});
        },
        {timeout: 8000},
      );
      return service.getRun(owner, receipt.root_run_id);
    };
    const first = await start('请写风车的第一镜，只输出一句话。', 0);
    const assistant = first.messages_page.items.find(
      part => part.kind === 'assistant',
    );
    expect(assistant?.content).toContain('逆光下');
    const second = await start(
      '沿用光线，写第二镜。',
      first.state.execution_revision,
    );
    expect(
      second.messages_page.items.some(part =>
        String(part.content).includes('转过半圈'),
      ),
    ).toBe(true);
    expect(modelInputs.at(-1)).toContain('逆光下');
    expect(modelInputs.at(-1)).toContain('第一镜');
    const visible = await service.getSession(owner, session.id);
    expect(visible.run?.root_run_id).toBe(second.root_run_id);
    const page = await service.listRuns(owner, session.id, 20, undefined, true);
    expect(page.timeline?.map(item => item.id)).toEqual([
      operationId,
      first.root_run_id,
      second.root_run_id,
    ]);
    expect(page.items).toHaveLength(2);
  }, 25000);

  it('links a verified receipt once and paginates it between real turns', async () => {
    const owner = identity(),
      session = await draft(owner);
    const first = await seedRun(session.id, 1);
    await db.db.serviceRun.update({
      where: {id: first.id},
      data: {createdAt: new Date('2025-01-01T00:00:00Z')},
    });
    const post = (payload: Record<string, unknown>) =>
      fetch(new URL('/internal/agent/conversation-operations', base), {
        method: 'POST',
        headers: {...headers, 'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
      });
    const receipt = {
      ...wire(owner),
      session_id: session.id,
      operation_id: randomUUID(),
      accepted_at: '2025-01-02T00:00:00.000Z',
      creation_type: 'video',
      title: '风车',
    };
    const replies = await Promise.all([post(receipt), post(receipt)]);
    for (const r of replies) {
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({id: session.id, pinned: false});
    }
    expect((await post({...receipt, actor_id: randomUUID()})).status).toBe(404);
    const other = await draft(owner);
    expect((await post({...receipt, session_id: other.id})).status).toBe(409);
    const last = await seedRun(session.id, 2);
    const query = new URLSearchParams({
      ...wire(owner),
      limit: '2',
      include_operations: 'true',
    });
    const page = (await (
      await fetch(base + '/' + session.id + '/runs?' + query, {headers})
    ).json()) as {timeline: {id: string}[]; next_cursor: string};
    expect(page.timeline?.map(row => row.id)).toEqual([
      receipt.operation_id,
      last.id,
    ]);
    expect(page.next_cursor).toBe(receipt.operation_id);
    const earlier = await service.listRuns(
      owner,
      session.id,
      2,
      page.next_cursor,
      true,
    );
    expect(earlier.timeline?.map(row => row.id)).toEqual([first.id]);
    expect(earlier.items).toHaveLength(1);
    await expect(
      service.listRuns(owner, other.id, 2, page.next_cursor, true),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
    expect((await service.listRuns(owner, session.id)).items).toHaveLength(2);
    expect(
      (await service.listRuns(owner, session.id)).timeline,
    ).toBeUndefined();
    expect((await patch(owner, session.id, {action: 'delete'})).status).toBe(
      409,
    );
    const operations = async (actor: ReturnType<typeof identity>) =>
      (
        await fetch(
          base +
            '/' +
            session.id +
            '/operation-ids?' +
            new URLSearchParams(wire(actor)),
          {headers},
        )
      ).json();
    expect(await operations(owner)).toEqual({items: [receipt.operation_id]});
    expect(await operations(identity())).toEqual({items: []});
    // A new receipt arrived after the business side checked the first one.
    expect((await post({...receipt, operation_id: randomUUID()})).status).toBe(
      200,
    );
    expect(
      (
        await patch(owner, session.id, {
          action: 'delete',
          verified_operation_count: 1,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await patch(owner, session.id, {
          action: 'delete',
          verified_operation_count: 2,
        })
      ).status,
    ).toBe(200);
    expect(
      (await service.listRuns(owner, session.id, 5, undefined, true)).timeline,
    ).toEqual([]);
    expect((await post(receipt)).status).toBe(404);
  });

  it('recovers the first direct submission and sorts microsecond ties without extra runs', async () => {
    const owner = identity(),
      operationId = randomUUID();
    const input = {
      identity: owner,
      operationId,
      creationType: 'image' as const,
      acceptedAt: '2026-01-01T00:00:00.000012Z',
      title: '风车',
    };
    const [session, replay] = await Promise.all([
      service.attachOperation(input),
      service.attachOperation(input),
    ]);
    expect(replay.id).toBe(session.id);
    expect((await service.listSessions(owner)).items).toHaveLength(1);
    const earlier = randomUUID();
    await service.attachOperation({
      ...input,
      sessionId: session.id,
      operationId: earlier,
      acceptedAt: '2026-01-01T00:00:00.000011Z',
    });
    const page = await service.listRuns(owner, session.id, 1, undefined, true);
    expect(page.items).toEqual([]);
    expect(page.next_cursor).toBe(operationId);
    expect(
      (await service.listRuns(owner, session.id, 1, page.next_cursor, true))
        .timeline?.[0]?.id,
    ).toBe(earlier);
    expect(
      (await service.getSession(owner, session.id)).execution_revision,
    ).toBe(0);
  });

  it('applies the Go history actions and rejects empty or conflicting patches', async () => {
    const owner = identity();
    const first = await draft(owner);
    const second = await draft(owner);
    const pin = await patch(owner, first.id, {action: 'pin'});
    expect(pin.status).toBe(200);
    expect(await pin.json()).toMatchObject({pinned: true});
    expect((await service.listSessions(owner, 1)).items[0]?.id).toBe(first.id);
    expect(
      await (await patch(owner, first.id, {action: 'unpin'})).json(),
    ).toMatchObject({pinned: false});
    expect(
      await (
        await patch(owner, first.id, {action: 'rename', title: '  纸风车  '})
      ).json(),
    ).toMatchObject({title: '纸风车'});
    for (const fields of [
      {},
      {action: 'rename'},
      {action: 'unknown'},
      {action: 'pin', pinned: false},
      {action: 'delete', title: 'x'},
    ]) {
      expect((await patch(owner, first.id, fields)).status).toBe(422);
    }
    expect(
      (
        await patch({...owner, actorId: randomUUID()}, first.id, {
          action: 'delete',
        })
      ).status,
    ).toBe(404);
    expect((await patch(owner, first.id, {action: 'delete'})).status).toBe(200);
    expect((await service.listSessions(owner)).items.map(s => s.id)).toEqual([
      second.id,
    ]);
    await expect(service.getSession(owner, first.id)).rejects.toMatchObject({
      code: 'session_not_found',
    });
    await expect(
      service.startRun({
        identity: owner,
        sessionId: first.id,
        requestId: randomUUID(),
        expectedExecutionRevision: 0,
        goal: 'test',
        manifest: {},
      }),
    ).rejects.toMatchObject({code: 'session_not_found'});
  });

  it('blocks removal while running, waiting for confirmation or awaiting reconciliation', async () => {
    const owner = identity();
    for (const status of ['running', 'queued', 'waiting_approval', 'failed']) {
      const session = await draft(owner);
      await seedRun(
        session.id,
        1,
        status,
        status === 'failed' ? 'execution_outcome_unknown' : undefined,
      );
      expect((await patch(owner, session.id, {action: 'delete'})).status).toBe(
        409,
      );
      expect(
        (await service.getSession(owner, session.id)).run?.state.status,
      ).toBe(status);
    }
  });

  it('lists accepted conversations across authorized space projects without leaking other scopes or empty drafts', async () => {
    const owner = identity();
    const related = {...owner, projectId: randomUUID()};
    const otherActor = {...owner, actorId: randomUUID()};
    const empty = await draft(owner);
    const legacy = await draft(owner);
    await seedRun(legacy.id, 1, 'failed', 'execution_failed');
    const pinned = await service.attachOperation({
      identity: related,
      operationId: randomUUID(),
      creationType: 'image',
      acceptedAt: '2026-01-01T00:00:00.000012Z',
      title: '片头',
    });
    await db.db.serviceSession.update({
      where: {id: pinned.id},
      data: {pinned: true},
    });
    const recent = await draft(owner);
    await db.db.serviceSession.update({
      where: {id: recent.id},
      data: {lastInputAt: new Date()},
    });
    const hidden: string[] = [empty.id];
    for (const id of [
      otherActor,
      {...owner, orgId: randomUUID()},
      {...owner, scopeId: randomUUID()},
      owner,
    ]) {
      const item = await draft(id);
      hidden.push(item.id);
      await db.db.serviceSession.update({
        where: {id: item.id},
        data: {
          lastInputAt: new Date(),
          ...(id === owner ? {archivedAt: new Date()} : {}),
        },
      });
    }
    const query = {
      actor_id: owner.actorId,
      org_id: owner.orgId,
      scope_id: owner.scopeId,
      limit: '2',
    };
    const list = (extra: Record<string, string> = {}) =>
      fetch(
        new URL(
          'session-history?' + new URLSearchParams({...query, ...extra}),
          base,
        ),
        {headers},
      );
    const response = await list();
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      items: {id: string}[];
      next_cursor: string;
    };
    expect(page.items.map(s => s.id)).toEqual([pinned.id, recent.id]);
    expect(page.next_cursor).toBe(recent.id);
    const next = (await (
      await list({cursor: page.next_cursor})
    ).json()) as typeof page;
    expect(next.items.map(s => s.id)).toEqual([legacy.id]);
    expect(next.next_cursor).toBeUndefined();
    expect(JSON.stringify(next)).not.toContain('private compiled context');
    for (const cursor of hidden)
      expect((await list({cursor})).status).toBeGreaterThanOrEqual(400);
    for (const bad of [
      {scope_id: ''},
      {actor_id: ''},
      {org_id: ''},
      {project_id: owner.projectId},
      {limit: '51'},
    ]) {
      expect((await list(bad)).status).toBe(400);
    }
    expect((await service.listSessions(related)).items.map(s => s.id)).toEqual([
      pinned.id,
    ]);
    expect((await service.listSessions(owner)).items.map(s => s.id)).toContain(
      empty.id,
    );
  });

  it('pages sessions and runs without repeating the head or returning compiled goals', async () => {
    const owner = identity();
    const sessions = [];
    for (let i = 0; i < 4; i++) sessions.push(await draft(owner));
    const sid = sessions[0]!.id;
    await db.db.serviceSession.update({
      where: {id: sid},
      data: {lastInputAt: new Date()},
    });
    const query = new URLSearchParams({...wire(owner), limit: '2'});
    const page = (await (
      await fetch(base + '?' + query, {headers})
    ).json()) as {items: {id: string}[]; next_cursor: string};
    expect(page.next_cursor).toBeTruthy();
    expect(page.items[0]!.id).toBe(sid);
    const tail = await service.listSessions(owner, 2, page.next_cursor);
    expect(new Set([...page.items, ...tail.items].map(s => s.id)).size).toBe(4);
    expect(tail.next_cursor).toBeUndefined();
    await expect(
      service.listSessions(identity(), 2, page.next_cursor),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
    for (let i = 1; i <= 3; i++) await seedRun(sid, i);
    const latest = await service.listRuns(owner, sid, 2);
    expect(latest.items.map(x => x.input_excerpt)).toEqual([
      '要求 2',
      '要求 3',
    ]);
    expect(JSON.stringify(latest)).not.toContain('private compiled context');
    expect(latest.next_cursor).toBeTruthy();
    await seedRun(sid, 4);
    const older = await service.listRuns(owner, sid, 2, latest.next_cursor);
    expect(older.items.map(x => x.accepted_revision)).toEqual([1]);
    expect(older.next_cursor).toBeUndefined();
    await expect(
      service.listRuns(owner, sessions[1]!.id, 2, latest.next_cursor),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
  });

  it('loads the latest message window, preserves split messages and freezes the upper bound', async () => {
    const owner = identity();
    const session = await draft(owner);
    const {id: runId} = await seedRun(session.id, 1);
    const messageId = randomUUID();
    await db.db.servicePublicMessage.createMany({
      data: Array.from({length: 52}, (_, i) => ({
        runId,
        seq: BigInt(i < 3 ? 1 : i - 1),
        partIndex: i < 3 ? i : 0,
        messageId: i < 3 ? messageId : randomUUID(),
        kind: 'assistant',
        content: String(i),
      })),
    });
    const page = (await service.getRun(owner, runId)).messages_page;
    expect(page.items.length).toBe(50);
    expect(page.items.at(-1)?.content).toBe('51');
    expect(page.through).toBe('50:0');
    expect(page.next_cursor).toBe('1:2');
    const tail = await service.listMessages(
      owner,
      runId,
      50,
      page.next_cursor,
      page.through,
    );
    expect(tail.items.map(m => m.content)).toEqual(['0', '1']);
    expect(tail.next_cursor).toBeUndefined();
    expect((await service.getMessage(owner, runId, messageId)).content).toBe(
      '012',
    );
    const frozen = await service.listMessages(
      owner,
      runId,
      10,
      undefined,
      '1:1',
    );
    expect(frozen.items.map(m => m.content)).toEqual(['0', '1']);
    await expect(
      service.listMessages(owner, runId, 1, '1:2147483648'),
    ).rejects.toMatchObject({code: 'invalid_cursor'});
  });

  it('queues live input once for the run owner without opening a second session partition', async () => {
    const receiver = createService();
    const owner = identity();
    const {id: sessionId} = await draft(owner);
    const {id: runId} = await seedRun(sessionId, 1, 'running');
    const scope = {...owner, sessionId, runId};
    const leaseOwner = randomUUID();
    const attempt = randomUUID();
    await db.db.serviceSession.update({
      where: {id: sessionId},
      data: {executionRevision: 1n},
    });
    await db.db.serviceRun.update({
      where: {id: runId},
      data: {
        leaseOwner,
        leaseUntil: new Date(Date.now() + 60000),
        events: {
          create: {seq: 1n, eventType: 'run.input.opened', payload: {attempt}},
        },
      },
    });
    const pool = new PiHarnessPoolService();
    const partitions: string[] = [];
    pool.configure({
      models: createModels(),
      storageFactory: async key => {
        partitions.push(key);
        throw new Error('The receiver is not the running Pi owner');
      },
    });
    receiver.attachPiHarnessPool(pool);
    const received: number[] = [];
    const unsubscribe = receiver.subscribeRunEvents(runId, event =>
      received.push(event.seq),
    );
    try {
      for (const mode of ['follow_up', 'steer'] as const) {
        const input = {
          attempt,
          request_id: randomUUID(),
          mode,
          content: '保留近景',
        };
        const sequence = await receiver.submitRunInput(scope, input, false);
        expect(await receiver.submitRunInput(scope, input, false)).toBe(
          sequence,
        );
        expect(await receiver.submitRunInput(scope, input, true)).toBe(
          sequence,
        );
      }
      const inbox = new SessionStore(db.db).inputs;
      const pending = await inbox.read(runId, leaseOwner, attempt, 0);
      expect(pending.map(item => item.mode)).toEqual(['follow_up', 'steer']);
      expect(received).toEqual(pending.map(item => item.seq));
      expect(partitions).toEqual([]);
    } finally {
      unsubscribe();
      await pool.onModuleDestroy();
      await receiver.stopRecovery();
    }
  });
});
