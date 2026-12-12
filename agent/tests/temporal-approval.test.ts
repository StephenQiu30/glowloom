import {randomUUID} from 'node:crypto';
import {Client, Connection} from '@temporalio/client';
import {Worker} from '@temporalio/worker';
import {
  temporalWorkflowId,
  type TemporalRunActivities,
} from '../src/modules/orchestration/temporal/session-workflow.contracts.js';
import {connectTemporalRuns} from '../src/modules/orchestration/temporal/temporal-worker.runtime.js';

import {afterAll, beforeAll, describe, expect, it, jest} from '@jest/globals';

import {retryAssertion} from './test-mocks.js';
import {workflowBundle} from './fixtures/workflow-bundle.js';

const address = process.env.GLOWLOOM_TEST_TEMPORAL_ADDRESS;
const namespace = process.env.GLOWLOOM_TEST_TEMPORAL_NAMESPACE ?? 'default';

(!address ? describe.skip : describe)(
  'creative approval on Temporal Server',
  () => {
    let connection: Connection;
    let client: Client;

    beforeAll(async () => {
      if (!address) throw new Error('A test Temporal address is required');
      connection = await Connection.connect({address});
      client = new Client({connection, namespace});
    }, 45_000);

    afterAll(async () => {
      await connection?.close();
    });

    function open(queue: string) {
      if (!address) throw new Error('A test Temporal address is required');
      return connectTemporalRuns(
        {address, taskQueue: queue, namespace},
        workflowBundle,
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

    it('pins a read plan across retries, worker replacement and completed redelivery', async () => {
      const runId = randomUUID();
      const queue = 'read-dag-' + runId;
      const capability = {
        capabilityId: 'open_evidence',
        effect: 'read',
        contractVersion: 'v1',
        replay: 'safe',
      } as const;
      const input = {
        runId,
        projectId: randomUUID(),
        planId: 'plan:review',
        version: 1,
        nodes: [
          {id: 'sources', skill: 'research', after: [], capability},
          {id: 'review', skill: 'review', after: ['sources'], capability},
        ],
      };
      const first = await open(queue);
      let execution = '';
      const calls: string[] = [];
      try {
        await first.startWorker(fakeActivities(), undefined, async step => {
          calls.push(step.node.id);
          if (step.node.id === 'review')
            throw new Error('private activity detail');
          return 'source:1';
        });
        const original = await first.startReadPlan(input);
        execution = (await original.describe()).runId;
        await expect(
          first.startReadPlan({...input, projectId: randomUUID()}),
        ).rejects.toThrow('stage_plan_identity_conflict');
        await retryAssertion(
          () => expect(calls).toEqual(['sources', 'review']),
          {timeout: 10000},
        );
      } finally {
        await first.close();
      }
      const replacement = await open(queue);
      try {
        await replacement.startWorker(
          fakeActivities(),
          undefined,
          async step => {
            calls.push(step.node.id);
            if (
              step.plan?.id !== input.planId ||
              step.plan.version !== 1 ||
              step.upstream[0]?.text !== 'source:1'
            )
              throw new Error('lost plan');
            return 'review:1';
          },
        );
        const resumed = await replacement.startReadPlan(input);
        expect(await resumed.result()).toMatchObject({
          status: 'completed',
          results: [{text: 'source:1'}, {text: 'review:1'}],
        });
        const closed = await replacement.startReadPlan(input);
        expect((await closed.describe()).runId).toBe(execution);
        expect(calls).toEqual(['sources', 'review', 'review']);
        expect(JSON.stringify(await closed.fetchHistory())).not.toContain(
          'private activity detail',
        );
        await expect(
          replacement.startReadPlan({...input, nodes: input.nodes.slice(0, 1)}),
        ).rejects.toThrow('stage_plan_identity_conflict');
      } finally {
        await replacement.close();
      }
    }, 35000);

    it('rejects unbounded results without retry and propagates read cancellation', async () => {
      const runId = randomUUID();
      const runtime = await open('cancel-dag-' + runId);
      const calls: number[] = [];
      let aborted = false;
      const plan = {
        runId,
        projectId: randomUUID(),
        planId: 'plan:cancel',
        version: 1,
        nodes: [
          {
            id: 'read',
            skill: 'lookup',
            after: [],
            capability: {
              capabilityId: 'evidence',
              effect: 'read',
              contractVersion: 'v1',
              replay: 'safe',
            } as const,
          },
        ],
      };
      try {
        await runtime.startWorker(
          fakeActivities(),
          undefined,
          async (input, signal) => {
            calls.push(input.plan.version);
            if (input.plan.version === 1) return 'private result not allowed';
            return new Promise<string>((_, reject) =>
              signal.addEventListener(
                'abort',
                () => {
                  aborted = true;
                  reject(signal.reason);
                },
                {once: true},
              ),
            );
          },
        );
        const invalid = await runtime.startReadPlan(plan);
        await expect(invalid.result()).rejects.toThrow();
        expect(calls).toEqual([1]);
        const active = await runtime.startReadPlan({...plan, version: 2});
        await retryAssertion(() => expect(calls).toEqual([1, 2]), {
          timeout: 10000,
        });
        await active.cancel();
        await retryAssertion(() => expect(aborted).toBe(true), {
          timeout: 16000,
        });
        await expect(active.result()).rejects.toThrow();
      } finally {
        await runtime.close();
      }
    }, 35000);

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
          {timeout: 10_000},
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
          {workflowBundle},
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
          {timeout: 10_000},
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
      async outcome => {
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
            {workflowBundle},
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
      async superseded => {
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
            signal.addEventListener('abort', stop, {once: true});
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
            {timeout: 10_000},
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
                    event => event.activityTaskCancelRequestedEventAttributes,
                  ),
                ).toBe(true);
              },
              {timeout: 10_000},
            );
            release.resolve();
            await retryAssertion(
              () =>
                expect(activities.finishDeclinedRun).toHaveBeenCalledWith(
                  runId,
                  stopId,
                  'stop',
                ),
              {timeout: 10_000},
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
            {workflowBundle},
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
