import {randomUUID} from 'node:crypto';
import {describe, expect, it} from '@jest/globals';
import {
  createPrismaDatabaseBundle,
  PrismaService,
} from '../src/infrastructure/prisma/prisma.service.js';
import {
  EvalCaptureService,
  captureRunCaseSchema,
} from '../src/modules/evals/eval-capture.service.js';
import {EvalRepository} from '../src/modules/evals/eval.repository.js';
import {
  createEvalCaseSchema,
  updateEvalCaseSchema,
} from '../src/modules/evals/eval.types.js';

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
const access = () => ({
  actorId: randomUUID(),
  orgId: randomUUID(),
  scopeId: randomUUID(),
  projectId: randomUUID(),
  runId: randomUUID(),
});

it('requires a matching server grant and forbids faking the capture source or supplying content', async () => {
  const datasetId = randomUUID();
  const service = new EvalCaptureService(new EvalRepository());
  const auth = access();
  await expect(
    service.captureFromRun(randomUUID(), {datasetId}, auth),
  ).rejects.toMatchObject({code: 'unauthorized'});
  expect(
    captureRunCaseSchema.safeParse({datasetId, title: 'original prompt'})
      .success,
  ).toBe(false);
  for (const field of [
    {sourceType: 'captured_from_run'},
    {sourceRunId: auth.runId},
  ]) {
    expect(
      createEvalCaseSchema.safeParse({
        datasetId,
        title: 'mislabelled',
        ...field,
      }).success,
    ).toBe(false);
    expect(
      updateEvalCaseSchema.safeParse({active: true, ...field}).success,
    ).toBe(false);
  }
});

(dsn ? describe : describe.skip)('isolated governance database', () => {
  it('rechecks authority before each capture, quarantines old cases and never snapshots private context', async () => {
    const url = new URL(dsn!);
    if (
      url.hostname !== '127.0.0.1' ||
      url.username !== 'glowloom_agent' ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use a restricted, isolated Agent test database');
    const bundle = createPrismaDatabaseBundle(url.toString(), 4);
    try {
      const {db} = bundle;
      const repo = new EvalRepository(new PrismaService(bundle));
      const service = new EvalCaptureService(repo);
      const auth = access(),
        {runId, ...identity} = auth;
      const {id: datasetId} = await repo.createDataset({
        name: '故障待复核',
        slug: 'capture-' + randomUUID(),
        domain: 'e2e',
        active: true,
        description: '',
      });
      const capture = () => service.captureFromRun(runId, {datasetId}, auth);
      const secret = 'sensitive-draft-' + randomUUID();
      const sessionId = randomUUID();
      await db.serviceSession.create({
        data: {
          ...identity,
          id: sessionId,
          title: secret,
          requestId: randomUUID(),
          contentHash: 'hash',
        },
      });
      await db.serviceRun.create({
        data: {
          sessionId,
          id: runId,
          goal: secret,
          manifest: {token: secret},
          promptRevisions: {},
          requestId: randomUUID(),
          contentHash: 'hash',
          submissionId: randomUUID(),
          acceptedRevision: 1n,
          status: 'completed',
          usedToolSteps: 2,
          usedModelRequests: 3,
        },
      });
      await expect(capture()).rejects.toMatchObject({code: 'not_found'});
      await db.serviceRun.update({
        where: {id: runId},
        data: {status: 'failed'},
      });
      for (const field of Object.keys(identity)) {
        await expect(
          service.captureFromRun(
            runId,
            {datasetId},
            {...auth, [field]: randomUUID()},
          ),
        ).rejects.toMatchObject({code: 'not_found'});
      }
      const [first, second] = await Promise.all([capture(), capture()]);
      expect(first).toEqual(second);
      expect(first).toMatchObject({
        sourceType: 'captured_from_run',
        active: false,
        input: {status: 'failed', usedToolSteps: 2, usedModelRequests: 3},
      });
      expect(JSON.stringify(first)).not.toContain(runId);
      expect(
        JSON.stringify(await db.evalCase.findMany({where: {datasetId}})),
      ).not.toContain(secret);
      expect(
        (await repo.listDatasets()).find(x => x.id === datasetId)?.caseCount,
      ).toBe(0);
      await expect(
        repo.updateCase(first.id, {active: true}),
      ).rejects.toMatchObject({code: 'conflict'});
      await db.evalCase.update({
        where: {id: first.id},
        data: {
          active: true,
          title: secret,
          tags: [secret],
          inputJson: {goal: secret},
          expectationsJson: {source: secret},
          rubricJson: {raw: secret},
        },
      });
      expect(await repo.listCases(datasetId, true)).toEqual([]);
      for (const result of [await repo.listCases(datasetId), await capture()]) {
        expect(JSON.stringify(result)).not.toContain(secret);
        expect(JSON.stringify(result)).not.toContain(runId);
      }
      await db.serviceSession.update({
        where: {id: sessionId},
        data: {archivedAt: new Date()},
      });
      await expect(capture()).rejects.toMatchObject({code: 'not_found'});
      const reviewed = await repo.createCase(
        createEvalCaseSchema.parse({
          datasetId,
          title: '模拟故障',
          tags: ['test'],
          input: {toolName: 'test'},
          expectations: {decision: 'interrupt'},
        }),
      );
      await repo.updateCase(reviewed.id, {active: false});
      expect(
        await repo.updateCase(reviewed.id, {title: '修改名称'}),
      ).toMatchObject({
        ...reviewed,
        updatedAt: expect.any(String),
        title: '修改名称',
        active: false,
        version: 3,
      });
      expect(await repo.deleteCase(reviewed.id)).toBe(true);
    } finally {
      await bundle.close();
    }
  });
});
