import {describe, expect, it} from '@jest/globals';
import {startAgentHttpServer} from '../src/main.js';
import type {AgentApplication} from '../src/modules/session/session.types.js';

function stubService(): AgentApplication {
  return {
    ready: async () => true,
    listBuiltinSkills: async () => [],
    createSession: async () => ({status: 201, body: {id: 's1'}}),
    listSessions: async () => ({status: 200, body: {items: []}}),
    getSession: async () => ({status: 200, body: {id: 's1'}}),
    updateSession: async () => ({status: 200, body: {id: 's1'}}),
    startRun: async () => ({status: 202, body: {id: 'r1'}}),
    listRuns: async () => ({status: 200, body: {items: []}}),
    getRun: async () => ({status: 200, body: {id: 'r1'}}),
    getCurrentSubmission: async () => ({status: 200, body: {id: 'r1'}}),
    getSubmission: async () => ({status: 200, body: {id: 'r1'}}),
    listMessages: async () => ({status: 200, body: {items: []}}),
    getMessage: async () => ({status: 200, body: {id: 'm1'}}),
    submitRunInput: async () => ({status: 202, body: {sequence: 1}}),
    getRunInteraction: async () => ({status: 200, body: {}}),
    respondRunInteraction: async () => ({status: 200, body: {}}),
    applyDecision: async () => ({status: 200, body: {applied: true}}),
    subscribeRunEvents: async () => ({
      replay: [],
      subscribe: () => () => {},
    }),
    listUserPreferences: async () => [],
    upsertUserPreference: async () => ({}),
    deleteUserPreference: async () => ({deleted: true}),
  } as unknown as AgentApplication;
}

describe('Agent NestJS Fastify HTTP transport & health probes', () => {
  it('serves /healthz, flips /readyz to 503 when draining, and enforces service auth headers', async () => {
    const token = 'agent-http-service-token-32bytes!!';
    const server = await startAgentHttpServer({
      httpHost: '127.0.0.1',
      httpPort: 0,
      service: stubService(),
      serviceToken: token,
    });
    const base = `http://${server.httpAddress}`;
    try {
      const healthz = await fetch(`${base}/healthz`);
      expect(healthz.status).toBe(200);

      const readyz = await fetch(`${base}/readyz`);
      expect(readyz.status).toBe(200);

      // Missing credentials rejected
      const unauth = await fetch(`${base}/internal/agent/skills`);
      expect(unauth.status).toBe(401);

      // Wrong audience rejected
      const badAud = await fetch(`${base}/internal/agent/skills`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Agent-Audience': 'wrong',
        },
      });
      expect(badAud.status).toBe(403);

      // Valid credentials succeed
      const ok = await fetch(`${base}/internal/agent/skills`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Agent-Audience': 'agent',
        },
      });
      expect(ok.status).toBe(200);

      server.markDraining();
      const drainingReady = await fetch(`${base}/readyz`);
      expect(drainingReady.status).toBe(503);
    } finally {
      await server.close();
    }
  });
});
