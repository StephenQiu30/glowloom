import {
  CanvasConflictCircuitOpenError,
  MAX_CANVAS_VIEW_BYTES,
  ToolBudgetExhaustedError,
  deterministicOperationId,
  projectCanvasReadView,
  wrapMcpToolsetWithHarness,
} from '../src/modules/tool-calling/canvas-tool-harness.adapter.js';

import {describe, expect, it} from '@jest/globals';

describe('Harness Canvas Bridge & Hybrid task.wait Wrapper', () => {
  it('bounds a 300-node canvas read view strictly below 40KB UTF-8 with explicit complete:false markers', () => {
    const nodes = Array.from({length: 300}, (_, i) => ({
      id: `node_${i + 1}`,
      type: 'text',
      title: `备注 ${i + 1}`,
      content: i === 0 ? 'x'.repeat(4_000) : `内容片段 ${i + 1}`,
    }));
    const projected = projectCanvasReadView({
      revision: 12,
      nodes,
      edges: [{from: 'node_1', to: 'node_2'}],
    });

    const bytes = Buffer.byteLength(JSON.stringify(projected), 'utf8');
    expect(bytes).toBeLessThan(MAX_CANVAS_VIEW_BYTES);
    expect(projected.revision).toBe(12);
    expect(projected.complete).toBe(false);
    expect((projected.nodeIndex as unknown[]).length).toBe(300);
    const firstNode = (projected.nodes as Array<Record<string, unknown>>)[0]!;
    expect(firstNode.complete).toBe(false);
    expect((firstNode.content as Record<string, unknown>).readRef).toEqual({
      nodeId: 'node_1',
      fieldPath: '/content',
    });
  });

  it('rebases same-turn local canvas writes and trips circuit breaker on external conflict', async () => {
    let revision = 5;
    const seenExpectedRevisions: number[] = [];

    const tools = wrapMcpToolsetWithHarness(
      {
        canvas_read_graph: {
          execute: async () => ({
            revision,
            nodes: [],
            edges: [],
          }),
        },
        canvas_node_update: {
          execute: async (input: Record<string, unknown>) => {
            seenExpectedRevisions.push(Number(input.expectedRevision));
            if (input.simulateExternalConflict) {
              throw new Error('stale_revision: canvas modified externally');
            }
            revision += 1;
            return {ok: true, revision};
          },
        },
      },
      {runId: 'run-rebase-1'},
    );

    await tools.canvas_read_graph.execute!();
    await tools.canvas_node_update.execute!({
      nodeId: 'n1',
      expectedRevision: 5,
    });
    await tools.canvas_node_update.execute!({
      nodeId: 'n2',
      expectedRevision: 5,
    });
    expect(seenExpectedRevisions).toEqual([5, 6]);

    await expect(
      tools.canvas_node_update.execute!({
        nodeId: 'n3',
        expectedRevision: 7,
        simulateExternalConflict: true,
      }),
    ).rejects.toThrow('stale_revision');

    await expect(
      tools.canvas_node_update.execute!({nodeId: 'n4', expectedRevision: 7}),
    ).rejects.toBeInstanceOf(CanvasConflictCircuitOpenError);

    // Fresh read resets the conflict circuit breaker
    await tools.canvas_read_graph.execute!();
    const recovered = await tools.canvas_node_update.execute!({
      nodeId: 'n4',
      expectedRevision: 7,
    });
    expect(recovered).toEqual({ok: true, revision: 8});
  });

  it('injects deterministic operationId, awaits async media tasks via MCP task_wait, and enforces tool step budget', async () => {
    let waitCalls = 0;
    const progressEvents: unknown[] = [];
    const seenOpIds: string[] = [];
    let stepsUsed = 0;

    const tools = wrapMcpToolsetWithHarness(
      {
        media_submit_image: {
          execute: async (input: Record<string, unknown>) => {
            seenOpIds.push(String(input.operationId));
            return {status: 'running', taskId: 'task-img-1'};
          },
        },
        task_wait: {
          mcp: {_meta: {effect: 'read'}},
          execute: async ({taskIds}: {taskIds: string[]}) => {
            expect(taskIds).toEqual(['task-img-1']);
            waitCalls += 1;
            return {
              tasks: [
                {
                  id: 'task-img-1',
                  status: waitCalls >= 2 ? 'completed' : 'running',
                  outputUrl: waitCalls >= 2 ? 'cos://img/1.png' : undefined,
                },
              ],
            };
          },
        },
      },
      {
        runId: 'run-media-1',
        externalTasks: {submit: 'media_submit_image', wait: 'task_wait'},
        reserveToolStep: async () => {
          if (stepsUsed >= 5) return {allowed: false, used: stepsUsed, max: 5};
          stepsUsed += 1;
          return {allowed: true, used: stepsUsed, max: 5};
        },
        onTaskProgress: update => {
          progressEvents.push(update);
        },
        maxTaskWaitMs: 5_000,
        waitSliceMs: 100,
      },
    );

    const res = (await tools.media_submit_image.execute!({
      nodeId: 'shot-1',
      prompt: 'rainy neon street',
    })) as unknown as {status: string; taskIds: string[]};

    expect(res.status).toBe('completed');
    expect(res.taskIds).toEqual(['task-img-1']);
    expect(waitCalls).toBe(2);
    expect(progressEvents.length).toBe(2);
    expect(seenOpIds[0]).toBe(
      deterministicOperationId('run-media-1', 'media_submit_image', {
        nodeId: 'shot-1',
        prompt: 'rainy neon street',
      }),
    );

    expect(stepsUsed).toBe(3); // original request and two authorized waits
    await tools.media_submit_image.execute!({
      nodeId: 'shot-2',
      prompt: 'sunrise rooftop',
    });
    expect(stepsUsed).toBe(5);
    await expect(
      tools.media_submit_image.execute!({
        nodeId: 'shot-3',
        prompt: 'exceeds budget',
      }),
    ).rejects.toBeInstanceOf(ToolBudgetExhaustedError);
  });
  it('keeps unknown business outcomes with their owner even beside same-named wait tools', async () => {
    let reads = 0;
    const probe = {
      mcp: {_meta: {effect: 'read'}},
      execute: async () => {
        reads++;
        return {tasks: [{id: 'id', status: 'completed'}]};
      },
    };
    const tools = wrapMcpToolsetWithHarness(
      {
        media_submit_image: {
          execute: async () => ({
            status: 'running',
            task_id: 'id',
          }),
        },
        task_wait: probe,
        media_wait_tasks: probe,
        media_get_task: probe,
        task_get: probe,
      },
      {runId: 'ambiguous'},
    );
    await expect(tools.media_submit_image.execute()).resolves.toEqual({
      status: 'running',
      task_id: 'id',
    });
    expect(reads).toBe(0);
  });
  it('requires a read declaration, matching original identity and a bounded wait', async () => {
    const options = {
      runId: 'bound',
      externalTasks: {submit: 'media_submit_image', wait: 'follow_original'},
    };
    const methods = (effect: string) => ({
      media_submit_image: {
        execute: async () => ({status: 'running', taskId: 'task1'}),
      },
      follow_original: {
        mcp: {_meta: {effect}},
        execute: async () => ({tasks: [{id: 'other', status: 'completed'}]}),
      },
    });
    expect(() => wrapMcpToolsetWithHarness(methods('write'), options)).toThrow(
      'task_wait_binding_invalid',
    );
    await expect(
      wrapMcpToolsetWithHarness(
        methods('read'),
        options,
      ).media_submit_image.execute(),
    ).rejects.toThrow('task_wait_identity_mismatch');
    await expect(
      wrapMcpToolsetWithHarness(methods('read'), {
        ...options,
        maxTaskWaitMs: 0,
      }).media_submit_image.execute(),
    ).resolves.toMatchObject({status: 'yielded_pending', taskIds: ['task1']});
  });
});
