import 'reflect-metadata';
import {randomUUID} from 'node:crypto';
import {describe, expect, it} from '@jest/globals';
import {NestFactory} from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {AppModule} from '../src/app.module.js';
import type {
  AgentApplication,
  PublicMessageView,
  RunEvent,
  RunView,
  SessionView,
} from '../src/modules/session/session.types.js';

function createStubApplication(): {
  service: AgentApplication;
  emit: (runId: string, event: RunEvent) => void;
} {
  const listeners = new Map<string, Set<(event: RunEvent) => void>>();
  const submittedInputs: Array<{
    sessionId: string;
    runId: string;
    mode: string;
    content: string;
  }> = [];

  const stubSession = (
    id: string,
    title: string,
    projectId: string,
  ): SessionView => ({
    id,
    actor_id: '00000000-0000-4000-8000-000000000001',
    org_id: '00000000-0000-4000-8000-000000000002',
    scope_id: '00000000-0000-4000-8000-000000000003',
    project_id: projectId,
    title,
    execution_revision: 1,
    pinned: false,
    created_at: new Date().toISOString(),
  });

  const stubRun = (runId: string): RunView => ({
    root_run_id: runId,
    session_id: '11111111-1111-4111-8111-111111111111',
    submission_id: '33333333-3333-4333-8333-333333333333',
    goal: 'Test',
    manifest: {},
    execution_available: true,
    state: {status: 'running', execution_revision: 1},
    snapshot_cursor: '0',
    messages_page: {items: [], through: '0'},
    events: [],
  });

  const stubMessage = (messageId: string): PublicMessageView => ({
    message_id: messageId,
    run_id: '44444444-4444-4444-8444-444444444444',
    conversation_id: 1,
    sequence: '1',
    part_index: 0,
    kind: 'assistant',
    content: 'hello',
  });

  const service: AgentApplication = {
    async ready() {
      return true;
    },
    async listBuiltinSkills() {
      return [
        {
          name: 'storyboard',
          title: 'Storyboard',
          description: 'Storyboard skill',
          digest: 'a'.repeat(64),
          version: '1.0.0',
          source_kind: 'builtin',
        },
      ];
    },
    async createSession(input) {
      return stubSession(
        '11111111-1111-4111-8111-111111111111',
        input.title,
        input.identity.projectId,
      );
    },
    async listHistory() {
      return {items: []};
    },
    async listSessions() {
      return {items: []};
    },
    async getSession(identity, sessionId) {
      return stubSession(sessionId, 'Test Session', identity.projectId);
    },
    async updateSession(input) {
      return stubSession(
        input.sessionId,
        input.title ?? 'Updated',
        input.identity.projectId,
      );
    },
    async startRun(input) {
      return {
        id: '44444444-4444-4444-8444-444444444444',
        session_id: input.sessionId,
        request_id: input.requestId,
        goal: input.goal,
        status: 'queued',
        accepted_revision: 1,
      };
    },
    async listRuns() {
      return {items: []};
    },
    async getRun(_id, runId) {
      return stubRun(runId);
    },
    async getCurrentSubmission() {
      return {status: 'idle'};
    },
    async getSubmission() {
      return {status: 'idle'};
    },
    async listMessages() {
      return {items: [], through: '0'};
    },
    async getMessage(_id, _runId, messageId) {
      return stubMessage(messageId);
    },
    async applyDecision(input) {
      return {
        run_id: input.runId,
        decision_id: input.decisionId,
        status: 'accepted',
      };
    },
    async submitRunInput(scope, input) {
      submittedInputs.push({
        sessionId: scope.sessionId,
        runId: scope.runId,
        mode: input.mode,
        content: input.content,
      });
      return submittedInputs.length;
    },
    async listRunEventsAfter(_identity, runId, lastEventId) {
      const afterSeq = Number.parseInt(lastEventId ?? '0', 10) || 0;
      const events: RunEvent[] = [
        {
          id: '1',
          seq: 1,
          runId,
          event: 'run.started',
          data: {status: 'running'},
        },
        {
          id: '2',
          seq: 2,
          runId,
          event: 'run.completed',
          data: {status: 'completed', text: 'done'},
        },
      ].filter(e => e.seq > afterSeq);
      return {events, terminal: true};
    },
    subscribeRunEvents(runId, handler) {
      let set = listeners.get(runId);
      if (!set) {
        set = new Set();
        listeners.set(runId, set);
      }
      set.add(handler);
      return () => set?.delete(handler);
    },
    async listUserPreferences() {
      return {actor_preferences: [], project_preferences: []};
    },
    async upsertUserPreference(_id, input) {
      return {
        preference: {
          id: randomUUID(),
          scope: input.scope,
          pref_key: input.pref_key,
          pref_value: input.pref_value,
          updated_at: new Date().toISOString(),
        },
      };
    },
    async deleteUserPreference(_id, preferenceId) {
      return {deleted: true, id: preferenceId};
    },
    startRecovery() {},
    async stopRecovery() {},
  };

  return {
    service,
    emit(runId, event) {
      for (const listener of listeners.get(runId) ?? []) {
        listener(event);
      }
    },
  };
}

describe('Native Fastify 5 HTTP + SSE Transport', () => {
  it('opens an authorized idle stream without waiting for generation or a heartbeat', async () => {
    const token = 't'.repeat(40);
    const {service, emit} = createStubApplication();
    service.listRunEventsAfter = async () => ({events: [], terminal: false});
    const app = await NestFactory.create<NestFastifyApplication>(
      AppModule.register({
        service,
        serviceToken: token,
        healthState: {draining: false},
      }),
      new FastifyAdapter({logger: false}),
      {logger: false},
    );
    const run = randomUUID();
    await app.listen(0, '127.0.0.1');
    try {
      const response = await fetch(
        `${await app.getUrl()}/internal/agent/runs/${run}/events?actor_id=${randomUUID()}&project_id=${randomUUID()}`,
        {
          signal: AbortSignal.timeout(2500),
          headers: {
            authorization: `Bearer ${token}`,
            'x-agent-audience': 'agent',
            'last-event-id': '1:0',
          },
        },
      );
      expect(response.status).toBe(200);
      emit(run, {
        id: '2:0',
        seq: 2,
        runId: run,
        event: 'run.completed',
        data: {status: 'completed'},
      });
      const text = await response.text();
      expect(text).toContain('event: run.completed');
      expect(text.match(/^event:/gm)).toHaveLength(1);
    } finally {
      await app.close();
    }
  }, 12000);
  it('enforces ServiceAuthGuard and serves sessions, runs, live inputs, and SSE replay with Last-Event-ID', async () => {
    const token = 't'.repeat(40);
    const {service} = createStubApplication();
    const app = await NestFactory.create<NestFastifyApplication>(
      AppModule.register({
        service,
        serviceToken: token,
        healthState: {draining: false},
      }),
      new FastifyAdapter({logger: false}),
      {logger: false},
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    try {
      const authHeaders = {
        authorization: `Bearer ${token}`,
        'x-agent-audience': 'agent',
      };

      const unauth = await app.inject({
        method: 'GET',
        url: '/internal/agent/skills',
      });
      expect(unauth.statusCode).toBe(401);

      const wrongAud = await app.inject({
        method: 'GET',
        url: '/internal/agent/skills',
        headers: {
          authorization: `Bearer ${token}`,
          'x-agent-audience': 'wrong',
        },
      });
      expect(wrongAud.statusCode).toBe(403);

      const skillsRes = await app.inject({
        method: 'GET',
        url: '/internal/agent/skills',
        headers: authHeaders,
      });
      expect(skillsRes.statusCode).toBe(200);
      expect(
        skillsRes.json<{skills: Array<{name: string}>}>().skills[0]?.name,
      ).toBe('storyboard');

      const actorId = randomUUID();
      const projectId = randomUUID();
      const sessRes = await app.inject({
        method: 'POST',
        url: '/internal/agent/sessions',
        headers: authHeaders,
        payload: {
          actor_id: actorId,
          project_id: projectId,
          request_id: randomUUID(),
          title: 'Fastify Native Session',
        },
      });
      expect(sessRes.statusCode).toBe(201);
      const sessId = sessRes.json<{id: string}>().id;

      const runRes = await app.inject({
        method: 'POST',
        url: `/internal/agent/sessions/${sessId}/runs`,
        headers: authHeaders,
        payload: {
          actor_id: actorId,
          project_id: projectId,
          request_id: randomUUID(),
          goal: 'Write a scene',
        },
      });
      expect(runRes.statusCode).toBe(202);
      const runId = runRes.json<{id: string}>().id;

      const inputRes = await app.inject({
        method: 'POST',
        url: `/internal/agent/sessions/${sessId}/runs/${runId}/inputs`,
        headers: authHeaders,
        payload: {
          actor_id: actorId,
          org_id: randomUUID(),
          scope_id: randomUUID(),
          project_id: projectId,
          attempt: randomUUID(),
          request_id: randomUUID(),
          mode: 'steer',
          content: 'Focus on night lighting',
        },
      });
      expect(inputRes.statusCode).toBe(202);
      expect(inputRes.json<{sequence: number}>().sequence).toBe(1);

      const sseRes = await app.inject({
        method: 'GET',
        url: `/internal/agent/runs/${runId}/events?actor_id=${actorId}&project_id=${projectId}`,
        headers: {
          ...authHeaders,
          'last-event-id': '1',
        },
      });
      expect(sseRes.statusCode).toBe(200);
      expect(sseRes.headers['content-type']).toContain('text/event-stream');
      expect(sseRes.body).not.toContain('event: run.started');
      expect(sseRes.body).toContain('id: 2\nevent: run.completed\n');
    } finally {
      await app.close();
    }
  });
});
