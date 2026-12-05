import { describe, expect, it, jest } from '@jest/globals';

const stopRecovery = jest.fn(async () => {});
const startRecovery = jest.fn();
const closeDatabase = jest.fn(async () => {});
const closeWorker = jest.fn(async () => {});
const closeHybrid = jest.fn(async () => {});
const markDraining = jest.fn();
const logInfo = jest.fn();
const stages = ['connection', 'worker', 'hybrid'] as const;
type Stage = (typeof stages)[number];
let pauseStartup: (stage: Stage) => Promise<void>;

const startWorker = jest.fn(async () => {
  await pauseStartup('worker');
  return { done: Promise.resolve() };
});
const mockCreateApp = jest.fn(async () => {
  await pauseStartup('hybrid');
  return {
    connectMicroservice: jest.fn(),
    startAllMicroservices: jest.fn(async () => {}),
    listen: jest.fn(async () => {}),
    getHttpServer: () => ({
      address: () => ({ address: '127.0.0.1', port: 4401 }),
    }),
    close: closeHybrid,
  };
});

jest.unstable_mockModule('@nestjs/core', () => ({
  NestFactory: { create: mockCreateApp },
}));
jest.unstable_mockModule('../src/config/agent.config.js', () => ({
  BUILTIN_SKILL_DIRECTORY: 'unused-skill-directory',
  resourceDirectory: (name: string) => name,
  loadConfig: () => ({
    temporal: {},
    skillDirectories: [],
    skillLocalOverride: true,
    pipelineDirectories: [],
    httpHost: '127.0.0.1',
    httpPort: 4401,
    grpcAddr: '127.0.0.1:4402',
    serviceToken: 's'.repeat(32),
    businessOrigin: 'http://127.0.0.1:18080',
    businessToken: 'b'.repeat(32),
    maxModelRequests: 10,
    maxToolSteps: 12,
    logLevel: 'info',
  }),
}));
jest.unstable_mockModule(
  '../src/infrastructure/observability/logger.service.js',
  () => ({
    createAgentLogger: () => ({
      info: logInfo,
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
);
jest.unstable_mockModule(
  '../src/infrastructure/observability/langfuse.service.js',
  () => ({
    promptByRole: {},
    promptSnapshotSchema: {},
    PromptRegistry: class {
      async validateLocal() {}
      async shutdown() {}
    },
  }),
);
jest.unstable_mockModule(
  '../src/modules/skill/skill-registry.service.js',
  () => ({
    DynamicSkillRegistryService: class {
      async discover() {
        return [];
      }
    },
  }),
);
jest.unstable_mockModule(
  '../src/modules/orchestration/pipelines/pipeline-engine.service.js',
  () => ({
    PipelineRegistry: class {
      async reload() {}
      list() {
        return [];
      }
    },
  }),
);
jest.unstable_mockModule(
  '../src/infrastructure/prisma/prisma.service.js',
  () => ({
    PrismaService: class {},
    createPrismaDatabaseBundle: () => ({ close: closeDatabase }),
    createDatabaseBundle: () => ({ close: closeDatabase }),
  }),
);
jest.unstable_mockModule(
  '../src/modules/session/session-event-bus.service.js',
  () => ({
    createEventBus: () => ({ close: async () => {} }),
  }),
);
jest.unstable_mockModule('../src/modules/pi/pi-team.service.js', () => ({
  createAgentTeam: () => ({}),
}));
jest.unstable_mockModule(
  '../src/infrastructure/go-business/approval.client.js',
  () => ({
    BusinessApproval: class {},
  }),
);
jest.unstable_mockModule(
  '../src/modules/session/session.repository.js',
  () => ({
    SessionStore: class {},
  }),
);
jest.unstable_mockModule('../src/modules/session/session.service.js', () => ({
  SessionService: class {
    startRecovery = startRecovery;
    stopRecovery = stopRecovery;
  },
}));
jest.unstable_mockModule(
  '../src/modules/orchestration/temporal/temporal-worker.runtime.js',
  () => ({
    connectTemporalRuns: async () => {
      await pauseStartup('connection');
      return { startWorker, close: closeWorker };
    },
  }),
);

const signals = ['SIGTERM', 'SIGINT'] as const;

describe('Agent NestJS hybrid shutdown during startup', () => {
  it.each(stages)(
    'finishes shutdown when SIGTERM interrupts %s startup',
    async (stage) => {
      jest.resetModules();
      jest.clearAllMocks();
      markDraining.mockClear();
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
      const { bootstrapAgentProcess } = await import('../src/main.js');
      const launching = bootstrapAgentProcess({});
      try {
        await entered.promise;
        process.emit('SIGTERM');
        process.emit('SIGINT');
        await Promise.resolve();
        expect(closeWorker).not.toHaveBeenCalled();
        expect(closeDatabase).not.toHaveBeenCalled();

        release.resolve();
        await launching;

        const workerStarted = stage !== 'connection' ? 1 : 0;
        const hybridStarted = stage === 'hybrid' ? 1 : 0;
        expect(startRecovery).not.toHaveBeenCalled();
        expect(stopRecovery).toHaveBeenCalledTimes(workerStarted);
        expect(startWorker).toHaveBeenCalledTimes(workerStarted);
        expect(closeWorker).toHaveBeenCalledTimes(1);
        expect(closeDatabase).toHaveBeenCalledTimes(1);
        expect(mockCreateApp).toHaveBeenCalledTimes(hybridStarted);
        expect(closeHybrid).toHaveBeenCalledTimes(hybridStarted);
        expect(logInfo).not.toHaveBeenCalledWith(
          expect.anything(),
          'Glowloom Agent NestJS hybrid service listening',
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
