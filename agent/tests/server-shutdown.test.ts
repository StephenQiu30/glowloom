import { describe, expect, it, jest } from '@jest/globals';

const stopRecovery = jest.fn(async () => {});
const startRecovery = jest.fn();
const closeDatabase = jest.fn(async () => {});
const closeWorker = jest.fn(async () => {});
const closeHealth = jest.fn(async () => {});
const closeGrpc = jest.fn(async () => {});
const markDraining = jest.fn();
const logInfo = jest.fn();
const stages = ['connection', 'worker', 'health', 'grpc'] as const;
type Stage = (typeof stages)[number];
let pauseStartup: (stage: Stage) => Promise<void>;

const startWorker = jest.fn(async () => {
  await pauseStartup('worker');
  return { done: Promise.resolve() };
});
const startHealth = jest.fn(async () => {
  await pauseStartup('health');
  return { close: closeHealth, markDraining };
});
const startGrpc = jest.fn(async () => {
  await pauseStartup('grpc');
  return { close: closeGrpc };
});

jest.unstable_mockModule('../src/config.js', () => ({
  loadConfig: () => ({ temporal: {}, maxModelRequests: 10, maxToolSteps: 12 }),
}));
jest.unstable_mockModule('../src/observability/logger.js', () => ({
  createAgentLogger: () => ({ info: logInfo, error: jest.fn() }),
}));
jest.unstable_mockModule('../src/observability/langfuse.js', () => ({
  PromptRegistry: class {
    async validateLocal() {}
    async shutdown() {}
  },
}));
jest.unstable_mockModule('../src/skills/loader.js', () => ({
  SkillRegistry: class {
    async reload() {}
    list() {
      return [];
    }
  },
}));
jest.unstable_mockModule('../src/skills/domains.js', () => ({
  DomainRegistry: class {
    async validate() {}
  },
}));
jest.unstable_mockModule('../src/mastra/pipeline-engine.js', () => ({
  PipelineRegistry: class {
    async reload() {}
    list() {
      return [];
    }
  },
}));
jest.unstable_mockModule('../src/database/connection.js', () => ({
  createDatabaseBundle: () => ({ close: closeDatabase }),
}));
jest.unstable_mockModule('../src/sessions/event-bus.js', () => ({
  createEventBus: () => ({ close: async () => {} }),
}));
jest.unstable_mockModule('../src/pi/team.js', () => ({
  createAgentTeam: () => ({}),
}));
jest.unstable_mockModule('../src/business/approval.js', () => ({
  BusinessApproval: class {},
}));
jest.unstable_mockModule('../src/sessions/store.js', () => ({
  SessionStore: class {},
}));
jest.unstable_mockModule('../src/sessions/service.js', () => ({
  SessionService: class {
    startRecovery = startRecovery;
    stopRecovery = stopRecovery;
  },
}));
jest.unstable_mockModule('../src/temporal/runtime.js', () => ({
  connectTemporalRuns: async () => {
    await pauseStartup('connection');
    return { startWorker, close: closeWorker };
  },
}));
jest.unstable_mockModule('../src/transport/health-server.js', () => ({
  startHealthServer: startHealth,
}));
jest.unstable_mockModule('../src/transport/grpc-server.js', () => ({
  startAgentGrpcServer: startGrpc,
}));

const signals = ['SIGTERM', 'SIGINT'] as const;

describe('Agent shutdown during startup', () => {
  it.each(stages)(
    'finishes shutdown when SIGTERM interrupts %s startup',
    async (stage) => {
      jest.resetModules();
      jest.clearAllMocks();
      const existing = signals.map(
        (signal) => new Set(process.listeners(signal)),
      );
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      pauseStartup = async (current) => {
        if (current === stage) {
          entered.resolve();
          await release.promise;
        }
      };
      const launching = import('../src/server.js');
      try {
        await entered.promise;
        process.emit('SIGTERM');
        process.emit('SIGINT');
        await Promise.resolve();
        expect(closeWorker).not.toHaveBeenCalled();
        expect(closeDatabase).not.toHaveBeenCalled();
        if (stage === 'grpc') expect(markDraining).toHaveBeenCalled();

        release.resolve();
        await launching;

        const workerStarted = stage !== 'connection' ? 1 : 0;
        const healthStarted = stage === 'health' || stage === 'grpc' ? 1 : 0;
        const grpcStarted = stage === 'grpc' ? 1 : 0;
        expect(startRecovery).not.toHaveBeenCalled();
        expect(stopRecovery).toHaveBeenCalledTimes(workerStarted);
        expect(startWorker).toHaveBeenCalledTimes(workerStarted);
        expect(closeWorker).toHaveBeenCalledTimes(1);
        expect(closeDatabase).toHaveBeenCalledTimes(1);
        expect(startHealth).toHaveBeenCalledTimes(healthStarted);
        expect(closeHealth).toHaveBeenCalledTimes(healthStarted);
        expect(markDraining).toHaveBeenCalledTimes(healthStarted);
        expect(startGrpc).toHaveBeenCalledTimes(grpcStarted);
        expect(closeGrpc).toHaveBeenCalledTimes(grpcStarted);
        expect(logInfo).not.toHaveBeenCalledWith(
          expect.anything(),
          'Glowloom Agent service listening',
        );
      } finally {
        release.resolve();
        await launching.catch(() => undefined);
        for (const [index, signal] of signals.entries()) {
          for (const listener of process.listeners(signal)) {
            if (!existing[index]?.has(listener)) process.off(signal, listener);
          }
        }
      }
    },
  );
});
