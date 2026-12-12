import { createServer as createNetServer } from 'node:net';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { describe, expect, it } from '@jest/globals';
import {
  resolveRuntimeProtoPath,
  startAgentHybridServer,
} from '../src/main.js';
import type { AgentApplication } from '../src/modules/session/session.types.js';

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

function createStubApplication(): AgentApplication {
  const notUsed = (): never => {
    throw new Error('not used in hybrid transport smoke test');
  };
  return {
    ready: async () => true,
    listBuiltinSkills: async () => [
      {
        name: 'short-drama-review',
        title: '跨集连戏审稿',
        description: '核查跨集连戏连续性',
        digest: 'a'.repeat(64),
        version: '1.0.0',
      },
    ],
    createSession: notUsed,
    listSessions: notUsed,
    getSession: notUsed,
    updateSession: notUsed,
    startRun: notUsed,
    listRuns: notUsed,
    getRun: notUsed,
    getCurrentSubmission: notUsed,
    getSubmission: notUsed,
    listMessages: notUsed,
    getMessage: notUsed,
    applyDecision: notUsed,
    listRunEventsAfter: notUsed,
    subscribeRunEvents: notUsed,
    listUserPreferences: notUsed,
    upsertUserPreference: notUsed,
    deleteUserPreference: notUsed,
    startRecovery: () => undefined,
    stopRecovery: async () => undefined,
  };
}

describe('NestJS 11 + Fastify 5 + ts-proto gRPC Hybrid Server', () => {
  it('releases gRPC when the HTTP listener cannot bind', async () => {
    const occupied = createNetServer();
    const probe = createNetServer();
    const host = '127.0.0.1';
    try {
      await new Promise<void>((resolve, reject) =>
        occupied.once('error', reject).listen(0, host, resolve),
      );
      const address = occupied.address();
      if (!address || typeof address === 'string')
        throw new Error('missing address');
      const grpcPort = await allocateFreePort();
      await expect(
        startAgentHybridServer({
          service: createStubApplication(),
          serviceToken: 'test-service-token-at-least-32-characters-long',
          httpHost: host,
          httpPort: address.port,
          grpcAddr: `${host}:${grpcPort}`,
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
      await new Promise<void>((resolve, reject) =>
        probe.once('error', reject).listen(grpcPort, host, resolve),
      );
    } finally {
      occupied.close();
      probe.close();
    }
  });

  it('serves Fastify health probes and strongly-typed authenticated gRPC RPCs', async () => {
    const token = 'test-service-token-at-least-32-characters-long';
    const grpcPort = await allocateFreePort();
    const server = await startAgentHybridServer({
      service: createStubApplication(),
      serviceToken: token,
      httpHost: '127.0.0.1',
      httpPort: 0,
      grpcAddr: `127.0.0.1:${grpcPort}`,
    });

    const pkgDef = protoLoader.loadSync(resolveRuntimeProtoPath(), {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: false,
      oneofs: true,
    });
    const proto = grpc.loadPackageDefinition(pkgDef) as {
      glowloom: {
        agent: {
          AgentRuntime: grpc.ServiceClientConstructor;
          AiRuntimeGateway: grpc.ServiceClientConstructor;
        };
      };
    };
    const runtimeClient = new proto.glowloom.agent.AgentRuntime(
      `127.0.0.1:${grpcPort}`,
      grpc.credentials.createInsecure(),
    );
    const gatewayClient = new proto.glowloom.agent.AiRuntimeGateway(
      `127.0.0.1:${grpcPort}`,
      grpc.credentials.createInsecure(),
    );

    try {
      // 1. Fastify HTTP probes
      const healthRes = await fetch(`http://${server.httpAddress}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({
        status: 'ok',
        service: 'agent',
      });

      const readyBefore = await fetch(`http://${server.httpAddress}/readyz`);
      expect(readyBefore.status).toBe(200);
      expect(await readyBefore.json()).toEqual({ ready: true });

      server.markDraining();
      const readyDraining = await fetch(`http://${server.httpAddress}/readyz`);
      expect(readyDraining.status).toBe(503);
      expect(await readyDraining.json()).toEqual({ ready: false });

      // 2. Unauthenticated gRPC health check
      const healthGrpc = await new Promise<{ status: string }>(
        (resolve, reject) => {
          runtimeClient.CheckHealth!(
            {},
            (err: grpc.ServiceError | null, res: { status: string }) =>
              err ? reject(err) : resolve(res),
          );
        },
      );
      expect(healthGrpc).toEqual({ status: 'SERVING' });

      // 3. Guard rejects missing auth metadata
      await expect(
        new Promise((resolve, reject) => {
          runtimeClient.ListBuiltinSkills!(
            {},
            (err: grpc.ServiceError | null, res: unknown) =>
              err ? reject(err) : resolve(res),
          );
        }),
      ).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });

      // 4. Authenticated strongly-typed ListBuiltinSkills & EstimateVideoTokens
      const meta = new grpc.Metadata();
      meta.set('authorization', `Bearer ${token}`);
      meta.set('x-agent-audience', 'agent');
      meta.set(
        'traceparent',
        '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      );

      const skillsRes = await new Promise<{
        skills: Array<{ name: string; source_kind: string }>;
      }>((resolve, reject) => {
        runtimeClient.ListBuiltinSkills!(
          {},
          meta,
          (
            err: grpc.ServiceError | null,
            res: { skills: Array<{ name: string; source_kind: string }> },
          ) => (err ? reject(err) : resolve(res)),
        );
      });
      expect(skillsRes.skills[0]).toMatchObject({
        name: 'short-drama-review',
        source_kind: 'builtin',
      });

      const videoRes = await new Promise<{ tokens: string }>(
        (resolve, reject) => {
          gatewayClient.EstimateVideoTokens!(
            {
              duration_seconds: 5,
              width: 1280,
              height: 720,
              frames_per_second: 24,
              pixels_per_token: 1024,
              minimum_tokens: 1000,
              maximum_tokens: 1000000,
            },
            meta,
            (err: grpc.ServiceError | null, res: { tokens: string }) =>
              err ? reject(err) : resolve(res),
          );
        },
      );
      expect(videoRes.tokens).toBe('108000');
    } finally {
      runtimeClient.close();
      gatewayClient.close();
      await server.close();
    }
  });
});
