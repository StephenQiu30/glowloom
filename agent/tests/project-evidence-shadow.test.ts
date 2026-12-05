import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { describe, expect, it } from '@jest/globals';
import { status } from '@grpc/grpc-js';
import { Client, Connection } from '@temporalio/client';
import { Worker } from '@temporalio/worker';
import type { ProjectEvidenceShadowPage } from '../src/generated/proto/glowloom/agent/runtime.js';
import { connectTemporalRuns } from '../src/modules/orchestration/temporal/temporal-worker.runtime.js';
import type { TemporalRunActivities } from '../src/modules/orchestration/temporal/session-workflow.contracts.js';
import { projectEvidenceShadowActivities } from '../src/modules/rag/project-evidence-shadow-activity.service.js';
import { workflowBundle } from './fixtures/workflow-bundle.js';

const generation = randomUUID();
const lease = { generation, epoch: 1, owner: randomUUID() };
const vectorId = randomUUID();
const page: ProjectEvidenceShadowPage = {
  org_id: randomUUID(),
  project_id: randomUUID(),
  generation,
  model_release_id: randomUUID(),
  profile: 'fixture-profile',
  vectors: [
    {
      vector_id: vectorId,
      reference: {
        kind: 'brief',
        id: randomUUID(),
        part: 1,
        version: 'a'.repeat(64),
      },
      values: [0.12345678, 1],
    },
  ],
};
const milvusConfig = { origin: 'http://127.0.0.1:1' };

describe('Agent project shadow activity', () => {
  it('does not write or acknowledge a page when Go rejects the lease', async () => {
    const activity = projectEvidenceShadowActivities(
      {
        async prepareProjectEvidenceShadowPage() {
          throw Object.assign(new Error('stale lease'), {
            code: status.PERMISSION_DENIED,
          });
        },
        async commitProjectEvidenceShadowPage() {
          throw new Error('must not acknowledge');
        },
      },
      {
        async upsert() {
          throw new Error('must not write');
        },
      },
      milvusConfig,
      () => new AbortController().signal,
    );
    await expect(
      activity.copyProjectEvidenceShadowPage(lease),
    ).resolves.toEqual({
      accepted: 0,
      stopped: true,
    });
  });
});

const address = process.env.GLOWLOOM_TEST_TEMPORAL_ADDRESS;
const namespace = process.env.GLOWLOOM_TEST_TEMPORAL_NAMESPACE ?? 'default';

(!address ? describe.skip : describe)(
  'Project shadow on Temporal Server',
  () => {
    it('retries the same incarnation after worker replacement and replays without vectors in history', async () => {
      if (!address) throw new Error('Test Temporal address is required');
      const fixture: TemporalRunActivities = {
        markWaiting: async () => 'ready',
        resolveDecision: async () => 'ignore',
        executeApprovedRun: async () => undefined,
        finishDeclinedRun: async () => true,
        markExecutionUncertain: async () => undefined,
      };
      const config = {
        address,
        namespace,
        taskQueue: `project-shadow-${generation}`,
      };
      const connection = await Connection.connect({ address });
      const handle = new Client({ connection, namespace }).workflow.getHandle(
        `project-evidence-shadow/${lease.generation}/${lease.epoch}/${lease.owner}`,
      );
      const writes: string[][] = [];
      const enteredCommit = Promise.withResolvers<void>();
      const releaseCommit = Promise.withResolvers<void>();
      let confirms = 0;
      let replacement:
        Awaited<ReturnType<typeof connectTemporalRuns>> | undefined;
      const first = await connectTemporalRuns(config, workflowBundle);
      const activity = (fail: boolean) =>
        projectEvidenceShadowActivities(
          {
            async prepareProjectEvidenceShadowPage() {
              return page;
            },
            async commitProjectEvidenceShadowPage(req) {
              if (fail) {
                enteredCommit.resolve();
                await releaseCommit.promise;
                throw new Error('simulated disconnect before the Go receipt');
              }
              confirms++;
              expect(req.vector_ids).toEqual([vectorId]);
              return { accepted: req.vector_ids.length, stopped: false };
            },
          },
          {
            async upsert(_config, _scope, records) {
              writes.push(records.map((record) => record.vectorId));
            },
          },
          milvusConfig,
        );
      try {
        await first.startWorker(fixture, activity(true));
        const result = first.runProjectEvidenceShadowPage(lease);
        void result.catch(() => undefined);
        const timeout = new AbortController();
        try {
          await Promise.race([
            enteredCommit.promise,
            setTimeout(10_000, undefined, { signal: timeout.signal }).then(
              () => {
                throw new Error('The first worker did not reach the receipt');
              },
            ),
          ]);
        } finally {
          timeout.abort();
        }
        const originalRun = (await handle.describe()).runId;
        const closed = first.close();
        releaseCommit.resolve();
        await closed;
        replacement = await connectTemporalRuns(config, workflowBundle);
        await replacement.startWorker(fixture, activity(false));
        await expect(
          replacement.runProjectEvidenceShadowPage(lease),
        ).resolves.toEqual({ accepted: 1, stopped: false });
        await expect(
          replacement.runProjectEvidenceShadowPage(lease),
        ).resolves.toEqual({ accepted: 1, stopped: false });
        expect((await handle.describe()).runId).toBe(originalRun);
        expect(writes).toEqual([[vectorId], [vectorId]]);
        expect(confirms).toBe(1);
        const history = await handle.fetchHistory();
        const payloadTexts = (history.events ?? []).flatMap((event) =>
          [
            event.workflowExecutionStartedEventAttributes?.input,
            event.activityTaskScheduledEventAttributes?.input,
            event.activityTaskCompletedEventAttributes?.result,
            event.workflowExecutionCompletedEventAttributes?.result,
          ].flatMap((group) =>
            (group?.payloads ?? []).map((payload) =>
              Buffer.from(payload.data ?? []).toString('utf8'),
            ),
          ),
        );
        expect(payloadTexts.map((text) => JSON.parse(text))).toEqual([
          lease,
          lease,
          { accepted: 1, stopped: false },
          { accepted: 1, stopped: false },
        ]);
        await Worker.runReplayHistory({ workflowBundle }, history);
      } finally {
        releaseCommit.resolve();
        await first.close();
        await replacement?.close();
        await connection.close();
      }
    }, 50_000);
  },
);
