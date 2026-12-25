import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it} from '@jest/globals';
import {
  registerStorageConformance,
  type ExpectLike,
} from '@earendil-works/pi-durable/testing';
import {
  createPrismaDatabaseBundle,
  type PrismaDatabaseBundle,
} from '../src/infrastructure/prisma/prisma.service.js';
import {openPrismaHarnessStorage} from '../src/modules/harness/prisma-harness-storage.repository.js';

const dsn = process.env['GLOWLOOM_TEST_PI_STORAGE_DB_DSN'];
const describeDb = dsn ? describe : describe.skip;

describeDb(
  'PrismaHarnessStorage (@earendil-works/pi-durable official Storage Conformance)',
  () => {
    let bundle: PrismaDatabaseBundle;

    beforeAll(() => {
      bundle = createPrismaDatabaseBundle(dsn!, 10);
    });

    afterAll(async () => {
      await bundle?.close();
    });

    registerStorageConformance(
      {
        describe: (name, suite) => describe(name, suite),
        it: (name, testFn, timeoutMs) => it(name, testFn, timeoutMs ?? 30_000),
        expect: ((actual: unknown) => expect(actual)) as unknown as ExpectLike,
      },
      'PrismaHarnessStorage (PostgreSQL 18 + Prisma 7)',
      async use => {
        const partitionKey = `conformance-${randomUUID()}`;
        const storage = await openPrismaHarnessStorage(bundle.db, partitionKey);
        try {
          await use(storage);
        } finally {
          await storage.close().catch(() => undefined);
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
      },
    );
  },
);
