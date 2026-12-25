import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from '@jest/globals';
import {BACKGROUND_CONTEXT} from '@earendil-works/chord/context';
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import {createModels, type Provider} from '@earendil-works/pi-ai/models';
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import {z} from 'zod';
import {
  createPrismaDatabaseBundle,
  PrismaService,
  type PrismaDatabaseBundle,
} from '../src/infrastructure/prisma/prisma.service.js';
import {
  createApprovalGateExtension,
  createBudgetGuardExtension,
  createGlowloomToolsExtension,
  type PendingApprovalNotice,
} from '../src/modules/harness/glowloom-extensions.factory.js';
import {PiHarnessPoolService} from '../src/modules/harness/pi-harness-pool.service.js';
import {PrismaHarnessStorageRepository} from '../src/modules/harness/prisma-harness-storage.repository.js';

const dsn = process.env['GLOWLOOM_TEST_PI_STORAGE_DB_DSN'];
const describeDb = dsn ? describe : describe.skip;

function createScriptedModels(responses: readonly AssistantMessage[]) {
  const queue = responses.map(
    msg => JSON.parse(JSON.stringify(msg)) as AssistantMessage,
  );
  const model: Model<Api> = {
    id: 'faux-pg-1',
    name: 'Scripted PG Model',
    api: 'faux',
    provider: 'faux',
    baseUrl: 'http://localhost:0',
    reasoning: false,
    input: ['text'],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 128_000,
    maxTokens: 4096,
  };
  const runStream = () => {
    const out = createAssistantMessageEventStream();
    const next = queue.shift();
    void (async () => {
      try {
        if (!next) throw new Error('No scripted response left');
        const message = JSON.parse(JSON.stringify(next)) as AssistantMessage;
        out.push({type: 'start', partial: message});
        const reason =
          message.stopReason === 'toolUse' || message.stopReason === 'length'
            ? message.stopReason
            : 'stop';
        out.push({type: 'done', reason, message});
      } finally {
        out.end();
      }
    })();
    return out;
  };
  const provider: Provider<Api> = {
    id: 'faux',
    name: 'Scripted Faux Provider',
    auth: {
      apiKey: {
        name: 'Scripted',
        resolve: async () => ({auth: {apiKey: 'test-key'}, source: 'env'}),
      },
    },
    getModels: () => [model],
    stream: () => runStream(),
    streamSimple: () => runStream(),
  };
  const models = createModels();
  models.setProvider(provider);
  return models;
}

describeDb(
  'PiHarnessPoolService + PrismaHarnessStorage (PostgreSQL 18 E2E failover & multi-session)',
  () => {
    let bundle: PrismaDatabaseBundle;
    let prismaService: PrismaService;
    let storageRepo: PrismaHarnessStorageRepository;
    const partitionsToClean: string[] = [];

    beforeAll(() => {
      bundle = createPrismaDatabaseBundle(dsn!, 10);
      prismaService = new PrismaService(bundle, false);
      storageRepo = new PrismaHarnessStorageRepository(prismaService);
    });

    afterAll(async () => {
      for (const partitionKey of partitionsToClean) {
        await bundle.db.$transaction([
          bundle.db.piDocumentRevision.deleteMany({where: {partitionKey}}),
          bundle.db.piDocument.deleteMany({where: {partitionKey}}),
          bundle.db.piSubmission.deleteMany({where: {partitionKey}}),
          bundle.db.piTask.deleteMany({where: {partitionKey}}),
          bundle.db.piEntry.deleteMany({where: {partitionKey}}),
          bundle.db.piConversation.deleteMany({where: {partitionKey}}),
          bundle.db.piRecordId.deleteMany({where: {partitionKey}}),
          bundle.db.piDurableMetadata.deleteMany({where: {partitionKey}}),
        ]);
      }
      await bundle.close();
    });

    it('parks a billable tool in PostgreSQL, survives complete pod restart (closeAll -> new pool), and resumes on ApprovalDecisionSignal', async () => {
      const sessionId = `sess-pg-failover-${randomUUID()}`;
      partitionsToClean.push(sessionId);
      let executedCount = 0;

      const buildExtensions = (pending: PendingApprovalNotice[]) => [
        createGlowloomToolsExtension({
          name: 'glowloom-media-pg',
          toolset: {
            generate_shot_video: {
              description: 'Generate billable video shot',
              inputSchema: z.object({prompt: z.string()}),
              execute: async (args: {prompt: string}) => {
                executedCount += 1;
                return `pg_video_receipt:${args.prompt}`;
              },
            },
          },
        }),
        createApprovalGateExtension({
          name: 'glowloom-approval-pg',
          requiresApproval: name => name === 'generate_shot_video',
          onApprovalRequested: notice => pending.push(notice),
        }),
        createBudgetGuardExtension({
          name: 'glowloom-budget-pg',
          maxTurns: 8,
          maxToolCalls: 8,
        }),
      ];

      // Pod #1: submits request, tool parks on ApprovalDecisionSignal in PostgreSQL.
      const pendingPod1: PendingApprovalNotice[] = [];
      const pod1 = new PiHarnessPoolService(storageRepo);
      pod1.configure({
        models: createScriptedModels([
          fauxAssistantMessage(
            fauxToolCall('generate_shot_video', {prompt: 'Neon alley rain'}),
            {stopReason: 'toolUse'},
          ),
        ]),
        baseExtensions: buildExtensions(pendingPod1),
      });

      const sub1 = await pod1.submitInput(
        sessionId,
        {content: 'Generate neon alley rain shot', requestId: 'req-pg-1'},
        {model: {provider: 'faux', modelId: 'faux-pg-1'}},
      );

      const deadline = Date.now() + 5_000;
      while (pendingPod1.length === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      expect(pendingPod1).toHaveLength(1);
      expect(executedCount).toBe(0);
      const parked = pendingPod1[0]!;

      // Simulate full Pod #1 shutdown — zero state remains in memory.
      await pod1.closeAll();

      // Verify durable task state is actually persisted in PostgreSQL as 'sleeping'.
      const sleepingTasks = await bundle.db.piTask.findMany({
        where: {partitionKey: sessionId, status: 'sleeping'},
      });
      expect(sleepingTasks.length).toBeGreaterThanOrEqual(1);

      // Pod #2: brand new pool instance opens the same partition from PostgreSQL and delivers signal.
      const pendingPod2: PendingApprovalNotice[] = [];
      const pod2 = new PiHarnessPoolService(storageRepo);
      pod2.configure({
        models: createScriptedModels([
          fauxAssistantMessage(
            'Video shot generated and persisted via PostgreSQL.',
          ),
        ]),
        baseExtensions: buildExtensions(pendingPod2),
      });

      try {
        const sigResult = await pod2.deliverApprovalSignal(
          sessionId,
          parked.taskId,
          parked.key,
          {approved: true, decisionId: 'dec-pg-approve-1'},
        );
        expect(sigResult).toBe('delivered');

        const resumed = await pod2.submitInput(sessionId, {
          content: 'Generate neon alley rain shot',
          requestId: 'req-pg-1',
        });
        expect(resumed.id).toBe(sub1.id);

        const settled = await resumed.wait(BACKGROUND_CONTEXT);
        expect(settled.status).toBe('done');
        expect(executedCount).toBe(1);
        if (settled.status === 'done' && settled.type === 'input') {
          const text = await pod2.readAssistantText(sessionId, settled.answer);
          expect(text).toBe(
            'Video shot generated and persisted via PostgreSQL.',
          );
        }
      } finally {
        await pod2.closeAll();
      }
    });
  },
);
