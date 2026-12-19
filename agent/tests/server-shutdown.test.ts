import * as nestCore from '@nestjs/core';
import {describe, expect, it, jest} from '@jest/globals';

const stopRecovery = jest.fn(async () => {});
const startRecovery = jest.fn();
const closeDatabase = jest.fn(async () => {});
const closeWorker = jest.fn(async () => {});
const closeHybrid = jest.fn(async () => {});
const attachSessionSummarizer = jest.fn();
const startMicroservices = jest.fn(async () => {});
const markDraining = jest.fn();
const logInfo = jest.fn();
const stages = ['connection', 'worker', 'hybrid'] as const;
type Stage = (typeof stages)[number];
let pauseStartup: (stage: Stage) => Promise<void>;

const startWorker = jest.fn(async () => {
  await pauseStartup('worker');
  return {done: Promise.resolve()};
});
const mockCreateApp = jest.fn(async () => {
  await pauseStartup('hybrid');
  return {
    connectMicroservice: jest.fn(),
    get: jest.fn(() => ({})),
    startAllMicroservices: startMicroservices,
    listen: jest.fn(async () => {}),
    getHttpServer: () => ({
      address: () => ({address: '127.0.0.1', port: 4401}),
    }),
    close: closeHybrid,
  };
});

jest.unstable_mockModule('@nestjs/core', () => ({
  ...nestCore,
  NestFactory: {create: mockCreateApp},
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
  '../src/infrastructure/observability/agent-logger.factory.js',
  () => ({
    createAgentLogger: () => ({
      info: logInfo,
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
);
jest.unstable_mockModule(
  '../src/infrastructure/observability/prompt-registry.service.js',
  () => ({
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
    createPrismaDatabaseBundle: () => ({close: closeDatabase}),
  }),
);
jest.unstable_mockModule(
  '../src/modules/session/session-event-bus.service.js',
  () => ({
    createEventBus: () => ({close: async () => {}}),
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
    attachContextMemory = jest.fn();
    attachSessionSummarizer = attachSessionSummarizer;
    startRecovery = startRecovery;
    stopRecovery = stopRecovery;
  },
}));
jest.unstable_mockModule(
  '../src/modules/orchestration/temporal/temporal-worker.runtime.js',
  () => ({
    connectTemporalRuns: async () => {
      await pauseStartup('connection');
      return {startWorker, close: closeWorker};
    },
  }),
);

const signals = ['SIGTERM', 'SIGINT'] as const;

describe('Agent NestJS hybrid shutdown during startup', () => {
  it.each(stages)(
    'finishes shutdown when SIGTERM interrupts %s startup',
    async stage => {
      jest.resetModules();
      jest.clearAllMocks();
      markDraining.mockClear();
      const existing = signals.map(
        signal => new Set(process.listeners(signal)),
      );
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      pauseStartup = async current => {
        if (current === stage) {
          entered.resolve();
          await release.promise;
        }
      };
      const {bootstrapAgentProcess} = await import('../src/main.js');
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

        const workerStarted = stage === 'worker' ? 1 : 0;
        const hybridStarted = stage === 'connection' ? 0 : 1;
        if (workerStarted) {
          expect(attachSessionSummarizer).toHaveBeenCalledTimes(1);
          expect(
            attachSessionSummarizer.mock.invocationCallOrder[0],
          ).toBeLessThan(startWorker.mock.invocationCallOrder[0]!);
        }
        expect(startMicroservices).not.toHaveBeenCalled();
        expect(startRecovery).not.toHaveBeenCalled();
        expect(stopRecovery).toHaveBeenCalledTimes(hybridStarted);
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
