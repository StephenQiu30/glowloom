import 'reflect-metadata';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {expect, it} from '@jest/globals';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {PrismaModule} from '../src/infrastructure/prisma/prisma.module.js';
import {createPrismaDatabaseBundle} from '../src/infrastructure/prisma/prisma.service.js';
import {EvalRepository} from '../src/modules/evals/eval.repository.js';
import {GovernanceModule} from '../src/modules/governance/governance.module.js';

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
const base = '/internal/admin/governance/';
const cli = promisify(execFile);
@Module({})
class LocalApp {}

(dsn ? it : it.skip)(
  'loads PostgreSQL suites through the real governance listener, CLI and atomic result transactions',
  async () => {
    const url = new URL(dsn!);
    if (
      url.hostname !== '127.0.0.1' ||
      url.username !== 'glowloom_agent' ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use a restricted, isolated Agent test database');
    const bundle = createPrismaDatabaseBundle(url.toString(), 4);
    const serviceToken = randomUUID();
    const app = await NestFactory.create<NestFastifyApplication>(
      {
        module: LocalApp,
        imports: [
          PrismaModule.register({bundle}),
          GovernanceModule.register({serviceToken}),
        ],
      },
      new FastifyAdapter({logger: false}),
      {logger: false, abortOnError: false},
    );
    try {
      await app.listen(0, '127.0.0.1');
      const actor = randomUUID();
      const headers = {
        authorization: 'Bearer ' + serviceToken,
        'x-glowloom-admin-actor': actor,
      };
      const post = async (
        path: string,
        payload: Record<string, unknown>,
        method: 'POST' | 'PATCH' = 'POST',
      ) => {
        const response = await app.inject({
          url: base + path,
          method,
          payload,
          headers,
        });
        if (response.statusCode >= 300) throw new Error(response.body);
        return response.json<{id: string}>();
      };
      expect(
        (await app.inject({url: base + 'evals/datasets', method: 'GET'}))
          .statusCode,
      ).toBe(401);
      const p = randomUUID();
      const command = {
        scopeType: 'project',
        scopeId: p,
        mode: 'strict',
        forceInterruptToolNames: ['canvas_get'],
        interruptTimeoutSec: 300,
        expectedUpdatedAt: null,
      };
      const policy = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'PUT',
          url: base + 'hitl/policies',
          headers,
          payload,
        });
      const loadPolicy = () =>
        app.inject({
          method: 'GET',
          url: base + 'hitl/effective-policy?projectId=' + p,
          headers,
        });
      expect((await loadPolicy()).json()).toMatchObject({scopeType: 'global'});
      const once = await policy(command);
      expect(once.statusCode).toBe(200);
      const before = once.json<{updatedAt: string}>().updatedAt;
      expect((await policy(command)).statusCode).toBe(409);
      expect(
        (
          await policy({
            ...command,
            mode: 'balanced',
            expectedUpdatedAt: before,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await policy({...command, expectedUpdatedAt: before})).statusCode,
      ).toBe(409);
      expect((await loadPolicy()).json()).toMatchObject({
        scopeType: 'project',
        mode: 'balanced',
        forceInterruptToolNames: ['canvas_get'],
      });
      const {id: datasetId} = await post('evals/datasets', {
        slug: 'qa-' + randomUUID(),
        name: '引文',
        domain: 'e2e',
        createdBy: randomUUID(),
      });
      const {db} = bundle;
      expect(
        (await db.evalDataset.findUniqueOrThrow({where: {id: datasetId}}))
          .createdBy,
      ).toBe(actor);
      const input = {replyText: '有据 [E1]', allowedCitations: ['E1']};
      const sample = await post('evals/cases', {
        datasetId,
        title: '复验',
        input,
        expectations: {},
      });
      const slug = 'qa-' + randomUUID();
      const suite = await post('evals/suites', {
        datasetId,
        slug,
        name: '引文',
        graders: [{id: 'citation.fabrication_guard'}],
        thresholds: {fabricated_citations: 0},
      });
      const invoke = async () =>
        cli('pnpm', ['eval:run', '--suite', slug], {
          timeout: 15000,
          env: {
            ...process.env,
            AGENT_INTERNAL_URL: await app.getUrl(),
            AGENT_SERVICE_TOKEN: serviceToken,
          },
        });
      const cliRun = await invoke();
      expect(cliRun.stdout).toContain('"passed": true');
      const old = await db.evalRun.findFirstOrThrow({
        where: {suiteId: suite.id},
      });
      expect(old.status).toBe('passed');
      expect(old.triggerSource).toBe('ci_api');
      await post('evals/suites/' + suite.id, {baselineRunId: old.id}, 'PATCH');
      await post(
        'evals/cases/' + sample.id,
        {input: {...input, replyText: '无依据 [E2]'}},
        'PATCH',
      );
      await expect(invoke()).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining('"passed": false'),
      });
      const repository = app.get(EvalRepository);
      const [latest] = await repository.listRuns(suite.id);
      expect(latest).toMatchObject({
        status: 'failed',
        summaryMetrics: {fabricated_citations: 1},
        gateResult: {diff: [{caseId: sample.id, status: 'changed'}]},
      });
      expect(
        (await repository.findRunWithResults(old.id))?.results,
      ).toHaveLength(1);
      expect(await repository.deleteCase(sample.id)).toBe(false);

      // A second finalization must roll back its inserts, even after the INSERT succeeded.
      const original = await repository.findRunWithResults(old.id);
      await expect(
        repository.recordResultsAndFinalizeRun(old.id, {
          status: 'failed',
          summaryMetrics: {},
          gateResult: {passed: false, checks: []},
          results: original!.results,
        }),
      ).rejects.toThrow();
      expect(await repository.findRunWithResults(old.id)).toEqual(original);
      const detail = await app.inject({
        method: 'GET',
        url: base + 'evals/runs/' + old.id,
        headers,
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({
        results: [
          {
            caseId: sample.id,
            caseVersion: 1,
            passed: true,
            scores: {'citation.fabrication_guard': 1},
          },
        ],
      });
      expect(detail.body).not.toMatch(
        /targetSnapshot|actualOutput|traceId|triggeredBy|replyText/,
      );
      const path = 'evals/datasets/' + datasetId;
      const update = await post(
        path,
        {version: 1, name: '修订后', active: false},
        'PATCH',
      );
      expect(update).toMatchObject({version: 2, name: '修订后', active: false});
      const oldWrite = await app.inject({
        method: 'PATCH',
        url: base + path,
        headers,
        payload: {version: 1, name: '已过期'},
      });
      expect(oldWrite.statusCode).toBe(409);
      const inactive = await app.inject({
        method: 'POST',
        url: base + 'evals/suites/' + slug + '/run',
        headers,
        payload: {},
      });
      expect(inactive.statusCode).toBe(409);
      await post(path, {version: 2, active: true}, 'PATCH');
      for (const target of [
        path,
        'evals/cases/' + sample.id,
        'evals/suites/' + suite.id,
      ]) {
        const response = await app.inject({
          method: 'DELETE',
          url: base + target,
          headers,
        });
        expect(response.json()).toEqual({deleted: false});
      }
      const empty = await post('evals/datasets', {
        slug: 'qa-' + randomUUID(),
        domain: 'e2e',
        name: '临时集',
      });
      const disposable = await post('evals/suites', {
        slug: 'qa-' + randomUUID(),
        name: '临时',
        datasetId: empty.id,
        graders: [{id: 'citation.fabrication_guard'}],
      });
      for (const target of [
        'evals/suites/' + disposable.id,
        'evals/datasets/' + empty.id,
      ]) {
        const response = await app.inject({
          method: 'DELETE',
          url: base + target,
          headers,
        });
        expect(response.json()).toEqual({deleted: true});
      }
      const attempts = await db.evalRun.count({where: {suiteId: suite.id}});
      const invalid = await app.inject({
        method: 'POST',
        url: base + 'evals/suites/' + slug + '/run',
        headers,
        payload: {triggeredBy: randomUUID()},
      });
      expect(invalid.statusCode).toBe(400);
      expect(await db.evalRun.count({where: {suiteId: suite.id}})).toBe(
        attempts,
      );
    } finally {
      await app.close();
      await bundle.close();
    }
  },
  40000,
);
