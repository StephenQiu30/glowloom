import {randomUUID} from 'node:crypto';
import {it, expect, jest} from '@jest/globals';
import {RunEvidence} from '../src/modules/context/run-evidence.store.js';
import {executeRemoteReview} from '../src/modules/delegation/remote-review.service.js';
import {RunLoopBudget} from '../src/modules/pi/run-loop-budget.service.js';

it.each([true, false, 'cancel'])(
  'rechecks sources after remote review before reporting success (changed=%s)',
  async changed => {
    const controller = new AbortController();
    const pin = {
      id: randomUUID(),
      kind: 'episode_passage',
      part: 1,
      version: 'a'.repeat(64),
      title: 'fixture',
      excerpt: 'fixture',
    };
    const evidence = new RunEvidence();
    const statuses: string[] = [];
    const response = {status: 'ok', items: [pin]};
    evidence.observe('read_project_evidence', {
      content: [
        {
          type: 'text',
          text: JSON.stringify({status: 'completed', result: response}),
        },
      ],
    });
    const order: string[] = [];
    const read = jest.fn(async () => {
      order.push('read');
      if (changed === 'cancel' && order.length > 1) controller.abort();
      return {
        ...response,
        citation: 'E1',
        items: [
          changed === true && order.length > 1
            ? {...pin, version: 'b'.repeat(64)}
            : pin,
        ],
      };
    });
    const run = jest.fn(async () => {
      order.push('remote');
      return {
        findings: [
          {judgment: 'supported', statement: 'fixture', citations: ['E1']},
        ],
      };
    });
    const reserveTool = jest.fn(async () => ({allowed: true, used: 1, max: 3}));
    const invocation = executeRemoteReview({
      client: {run},
      identity: {
        runId: randomUUID(),
        projectId: randomUUID(),
        scopeId: randomUUID(),
        actorId: randomUUID(),
        orgId: randomUUID(),
      },
      stepId: 's1',
      delegationId: randomUUID(),
      pinned: {name: 'review', digest: 'a'.repeat(64)},
      available: {read_project_evidence: {execute: read}},
      evidence,
      signal: controller.signal,
      runBudget: new RunLoopBudget(1, 3),
      reserveTool,
      checkpoint: async () => undefined,
      recordDelegation: async event => {
        statuses.push(
          event.type === 'delegation.end' ? event.status : 'started',
        );
      },
    });
    if (changed === 'cancel') {
      await expect(invocation).rejects.toMatchObject({name: 'AbortError'});
      expect(statuses).toEqual(['started', 'cancelled']);
      return;
    }
    if (changed)
      await expect(invocation).rejects.toMatchObject({
        kind: 'project',
        problem: 'changed',
        message: '项目原文已变更，请重新选择当前版本。',
      });
    else
      await expect(invocation).resolves.toEqual({
        text: '有据支持 · fixture [E1]',
      });
    expect(statuses).toEqual(['started', changed ? 'failed' : 'completed']);
    expect(order).toEqual(['read', 'remote', 'read']);
    expect(reserveTool).toHaveBeenCalledTimes(1);
  },
);
