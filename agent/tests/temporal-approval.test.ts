import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client, Connection } from '@temporalio/client';
import { bundleWorkflowCode, Worker } from '@temporalio/worker';
import {
  temporalWorkflowId,
  type TemporalRunActivities,
} from '../src/modules/orchestration/temporal/session-workflow.contracts.js';
import { connectTemporalRuns } from '../src/modules/orchestration/temporal/temporal-worker.runtime.js';

import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';

import { retryAssertion } from './test-mocks.js';

const address = process.env.GLOWLOOM_TEST_TEMPORAL_ADDRESS;
const namespace = process.env.GLOWLOOM_TEST_TEMPORAL_NAMESPACE ?? 'default';

(!address ? describe.skip : describe)(
  'creative approval on Temporal Server',
  () => {
    let connection: Connection;
    let client: Client;
    let bundle: { code: string };

    beforeAll(async () => {
      if (!address) throw new Error('A test Temporal address is required');
      connection = await Connection.connect({ address });
      client = new Client({ connection, namespace });
      bundle = await bundleWorkflowCode({
        workflowsPath: fileURLToPath(
          new URL('../src/temporal/workflows.ts', import.meta.url),
        ),
      });
    }, 45_000);

    afterAll(async () => {
      await connection?.close();
    });

    function open(queue: string) {
      if (!address) throw new Error('A test Temporal address is required');
      return connectTemporalRuns(
        { address, taskQueue: queue, namespace },
        bundle,
      );
    }

    function fakeActivities() {
      return {
        markWaiting: jest
          .fn<TemporalRunActivities['markWaiting']>()
          .mockResolvedValue('ready'),
        resolveDecision: jest
          .fn<TemporalRunActivities['resolveDecision']>()
          .mockResolvedValue('approve'),
        executeApprovedRun: jest
          .fn<TemporalRunActivities['executeApprovedRun']>()
          .mockResolvedValue(undefined),
        finishDeclinedRun: jest
          .fn<TemporalRunActivities['finishDeclinedRun']>()
          .mockResolvedValue(true),
        markExecutionUncertain: jest
          .fn<TemporalRunActivities['markExecutionUncertain']>()
          .mockResolvedValue(undefined),
      };
    }

    it('continues the same waiting run after replacing its worker and replays history', async () => {
      const runId = randomUUID();
      const queue = `approval-test-${runId}`;
      const decisionId = randomUUID();
      const handle = client.workflow.getHandle(temporalWorkflowId(runId));
      const activities = fakeActivities();
      const first = await open(queue);
      try {
        await first.startWorker(activities);
        await first.gateway.start(runId);
        await retryAssertion(
          () => expect(activities.markWaiting).toHaveBeenCalledTimes(1),
          { timeout: 10_000 },
        );
      } finally {
        await first.close();
      }
      const originalExecution = (await handle.describe()).runId;
      const replacement = await open(queue);
      try {
        await replacement.gateway.start(runId);
        await replacement.gateway.signalDecision(runId, decisionId);
        await replacement.gateway.signalDecision(runId, decisionId);
        await replacement.startWorker(activities);
        await handle.result();
        await replacement.gateway.signalDecision(runId, decisionId);
        await replacement.gateway.start(runId);
        expect((await handle.describe()).runId).toBe(originalExecution);
        expect(activities.markWaiting).toHaveBeenCalledTimes(1);
        expect(activities.resolveDecision).toHaveBeenCalledTimes(1);
        expect(activities.resolveDecision).toHaveBeenCalledWith(
          runId,
          decisionId,
        );
        expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1);
        expect(activities.markExecutionUncertain).not.toHaveBeenCalled();
        await Worker.runReplayHistory(
          { workflowBundle: bundle },
          await handle.fetchHistory(),
        );
      } finally {
        await replacement.close();
      }
    }, 60_000);

    it('uses the latest confirmed decision if it changes while preparing the proposal', async () => {
      const runId = randomUUID();
      const replacement = randomUUID();
      const queue = 'superseded-test-' + runId;
      const runtime = await open(queue);
      const activities = fakeActivities();
      const release = Promise.withResolvers<'ready'>();
      activities.markWaiting.mockImplementation(() => release.promise);
      try {
        await runtime.startWorker(activities);
        await runtime.gateway.signalDecision(runId, randomUUID());
        await runtime.gateway.signalDecision(runId, replacement);
        await retryAssertion(
          () => expect(activities.resolveDecision).toHaveBeenCalledTimes(2),
          { timeout: 10_000 },
        );
        release.resolve('ready');
        await client.workflow.getHandle(temporalWorkflowId(runId)).result();
        expect(
          activities.executeApprovedRun.mock.calls.map(([id, decision]) => [
            id,
            decision,
          ]),
        ).toEqual([[runId, replacement]]);
      } finally {
        release.resolve('ready');
        await runtime.close();
      }
    }, 45_000);

    it('continues to the replacement approval when a decline is superseded during application', async () => {
      const runId = randomUUID();
      const rejectedId = randomUUID();
      const approvedId = randomUUID();
      const runtime = await open(`approval-test-${runId}`);
      const activities = fakeActivities();
      const superseded = Promise.withResolvers<void>();
      activities.resolveDecision.mockResolvedValueOnce('reject');
      activities.finishDeclinedRun.mockImplementationOnce(async () => {
        await superseded.promise;
        return false;
      });
      try {
        await runtime.startWorker(activities);
        await runtime.gateway.signalDecision(runId, rejectedId);
        await retryAssertion(() =>
          expect(activities.finishDeclinedRun).toHaveBeenCalledWith(
            runId,
            rejectedId,
            'reject',
          ),
        );
        await runtime.gateway.signalDecision(runId, approvedId);
        superseded.resolve();
        await client.workflow.getHandle(temporalWorkflowId(runId)).result();
        expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1);
        expect(activities.executeApprovedRun).toHaveBeenCalledWith(
          runId,
          approvedId,
          expect.any(AbortSignal),
        );
      } finally {
        superseded.resolve();
        await runtime.close();
      }
    }, 45_000);

    it.each(['activity result', 'reconciliation'] as const)(
      'applies a newer rejection when an active approval is superseded (%s)',
      async (outcome) => {
        const runId = randomUUID();
        const approvedId = randomUUID();
        const rejectedId = randomUUID();
        const runtime = await open(`approval-test-${runId}`);
        const activities = fakeActivities();
        const release = Promise.withResolvers<void>();
        activities.resolveDecision.mockImplementation(
          async (_id, decisionId) =>
            decisionId === approvedId ? 'approve' : 'reject',
        );
        activities.executeApprovedRun.mockImplementation(async () => {
          await release.promise;
          if (outcome === 'reconciliation') throw new Error('lost result');
          return 'superseded';
        });
        activities.markExecutionUncertain.mockResolvedValue('superseded');
        const handle = client.workflow.getHandle(temporalWorkflowId(runId));
        try {
          await runtime.startWorker(activities);
          await runtime.gateway.signalDecision(runId, approvedId);
          await retryAssertion(() =>
            expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1),
          );
          await runtime.gateway.signalDecision(runId, rejectedId);
          await retryAssertion(() =>
            expect(activities.resolveDecision).toHaveBeenCalledWith(
              runId,
              rejectedId,
            ),
          );
          release.resolve();
          await handle.result();
          expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1);
          expect(activities.finishDeclinedRun).toHaveBeenCalledTimes(1);
          expect(activities.finishDeclinedRun).toHaveBeenCalledWith(
            runId,
            rejectedId,
            'reject',
          );
          await Worker.runReplayHistory(
            { workflowBundle: bundle },
            await handle.fetchHistory(),
          );
        } finally {
          release.resolve();
          await runtime.close();
        }
      },
      45_000,
    );

    it('records a rejected early decision without dispatching any generation', async () => {
      const runId = randomUUID();
      const decisionId = randomUUID();
      const runtime = await open(`approval-test-${runId}`);
      const activities = fakeActivities();
      activities.resolveDecision
        .mockResolvedValueOnce('ignore')
        .mockResolvedValueOnce('reject');
      try {
        await runtime.gateway.signalDecision(runId, randomUUID());
        await runtime.gateway.signalDecision(runId, decisionId);
        await runtime.gateway.start(runId);
        await runtime.startWorker(activities);
        await client.workflow.getHandle(temporalWorkflowId(runId)).result();
        expect(activities.finishDeclinedRun).toHaveBeenCalledTimes(1);
        expect(activities.finishDeclinedRun).toHaveBeenCalledWith(
          runId,
          decisionId,
          'reject',
        );
        expect(activities.executeApprovedRun).not.toHaveBeenCalled();
      } finally {
        await runtime.close();
      }
    }, 45_000);

    it('retries the status projection and records an unknown dispatch outcome without resubmission', async () => {
      const runId = randomUUID();
      const decisionId = randomUUID();
      const runtime = await open(`approval-test-${runId}`);
      const activities = fakeActivities();
      activities.markWaiting.mockRejectedValueOnce(
        new Error('temporary projection outage'),
      );
      activities.executeApprovedRun.mockRejectedValue(
        new Error('private upstream response'),
      );
      const handle = client.workflow.getHandle(temporalWorkflowId(runId));
      try {
        await runtime.startWorker(activities);
        await runtime.gateway.signalDecision(runId, decisionId);
        await handle.result();
        expect(activities.markWaiting).toHaveBeenCalledTimes(2);
        expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1);
        expect(activities.markExecutionUncertain).toHaveBeenCalledTimes(1);
        expect(activities.markExecutionUncertain).toHaveBeenCalledWith(
          runId,
          decisionId,
          false,
        );
        expect(JSON.stringify(await handle.fetchHistory())).not.toContain(
          'private upstream response',
        );
      } finally {
        await runtime.close();
      }
    }, 45_000);

    it.each([false, true])(
      'cancels an in-flight approved activity (stop superseded: %s)',
      async (superseded) => {
        const runId = randomUUID();
        const stopId = randomUUID();
        const cancelId = randomUUID();
        const approvedId = randomUUID();
        const runtime = await open(`approval-test-${runId}`);
        const activities = fakeActivities();
        activities.resolveDecision
          .mockResolvedValueOnce('approve')
          .mockResolvedValueOnce('stop')
          .mockResolvedValueOnce('cancel');
        if (superseded)
          activities.finishDeclinedRun.mockResolvedValueOnce(false);
        const release = Promise.withResolvers<void>();
        activities.executeApprovedRun.mockImplementation(
          async (_id, _decision, signal) => {
            if (!signal) throw new Error('Missing cancellation signal');
            signal.throwIfAborted();
            const cancelled = Promise.withResolvers<void>();
            const stop = () => cancelled.resolve();
            signal.addEventListener('abort', stop, { once: true });
            try {
              await Promise.race([cancelled.promise, release.promise]);
            } finally {
              signal.removeEventListener('abort', stop);
            }
          },
        );
        try {
          await runtime.startWorker(activities);
          await runtime.gateway.signalDecision(runId, approvedId);
          await retryAssertion(
            () =>
              expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1),
            { timeout: 10_000 },
          );
          await runtime.gateway.signalDecision(runId, stopId);
          const handle = client.workflow.getHandle(temporalWorkflowId(runId));
          if (superseded) {
            // Allow execution to settle only after Temporal persists the cancellation.
            await retryAssertion(
              async () => {
                const history = await handle.fetchHistory();
                expect(
                  history.events?.some(
                    (event) => event.activityTaskCancelRequestedEventAttributes,
                  ),
                ).toBe(true);
              },
              { timeout: 10_000 },
            );
            release.resolve();
            await retryAssertion(
              () =>
                expect(activities.finishDeclinedRun).toHaveBeenCalledWith(
                  runId,
                  stopId,
                  'stop',
                ),
              { timeout: 10_000 },
            );
            await runtime.gateway.signalDecision(runId, cancelId);
          }
          await handle.result();
          expect(activities.executeApprovedRun).toHaveBeenCalledTimes(1);
          expect(activities.finishDeclinedRun).toHaveBeenCalledTimes(
            superseded ? 2 : 1,
          );
          expect(activities.finishDeclinedRun).toHaveBeenLastCalledWith(
            runId,
            superseded ? cancelId : stopId,
            superseded ? 'cancel' : 'stop',
          );
          await Worker.runReplayHistory(
            { workflowBundle: bundle },
            await handle.fetchHistory(),
          );
          expect(activities.markExecutionUncertain).toHaveBeenCalledTimes(1);
          expect(activities.markExecutionUncertain).toHaveBeenCalledWith(
            runId,
            approvedId,
            false,
          );
        } finally {
          release.resolve();
          await runtime.close();
        }
      },
      60_000,
    );
  },
);
