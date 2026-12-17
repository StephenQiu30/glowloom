import {describe, expect, it, jest} from '@jest/globals';
import {
  CanvasConflictCircuitOpenError,
  projectCanvasReadView,
  wrapMcpToolsetWithHarness,
  type CanvasSceneAppliedEvent,
} from '../src/modules/tool-calling/canvas-tool-harness.adapter.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';

describe('Canvas MCP Harness & ToolPolicy Integration', () => {
  it('projects Go node_type into nodeIndex instead of unknown', () => {
    const view = projectCanvasReadView({
      id: 'canvas-1',
      name: '短剧主画布',
      revision: 4,
      nodes: [
        {id: 'n1', node_type: 'group', title: '第一幕'},
        {id: 'n2', node_type: 'sticky_note', title: '导演提示'},
      ],
      edges: [],
    });

    expect(view.nodeIndex).toEqual([
      {id: 'n1', type: 'group', title: '第一幕'},
      {id: 'n2', type: 'sticky_note', title: '导演提示'},
    ]);
  });

  it('injects deterministic operation_id, emits onCanvasSceneApplied, rebases snake_case expected_revision, and resets conflict on canvas_inspect', async () => {
    const appliedEvents: CanvasSceneAppliedEvent[] = [];
    const createExec = jest.fn<
      (input: Record<string, unknown>, context?: unknown) => Promise<unknown>
    >(async input => ({
      isError: false,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {
              status: 'written',
              canvas_id: '11111111-1111-4111-8111-111111111111',
              revision: 5,
              focus_node_id: '22222222-2222-4222-8222-222222222222',
              created_count: 2,
              created_nodes: [
                {node_id: '22222222-2222-4222-8222-222222222222'},
                {node_id: '33333333-3333-4333-8333-333333333333'},
              ],
              bounds: {min_x: 80, min_y: 80, max_x: 500, max_y: 320},
              echo_op: input.operation_id,
            },
          }),
        },
      ],
    }));
    const patchExec = jest
      .fn<
        (
          input: Record<string, unknown>,
          context?: unknown,
        ) => Promise<{
          isError: boolean;
          content: Array<{type: string; text: string}>;
        }>
      >()
      .mockResolvedValueOnce({
        isError: false,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'completed',
              result: {status: 'updated', revision: 6},
            }),
          },
        ],
      })
      .mockResolvedValueOnce({
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              code: 'canvas_context_changed',
            }),
          },
        ],
      });
    const inspectExec = jest.fn<
      (input?: unknown, context?: unknown) => Promise<unknown>
    >(async () => ({
      isError: false,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {
              canvas_id: '11111111-1111-4111-8111-111111111111',
              revision: 8,
            },
          }),
        },
      ],
    }));

    const wrapped = wrapMcpToolsetWithHarness(
      {
        canvas_inspect: {execute: inspectExec},
        canvas_create_scene: {execute: createExec},
        canvas_patch_nodes: {execute: patchExec},
      },
      {
        runId: 'run-canvas-1',
        onCanvasSceneApplied: event => {
          appliedEvents.push(event);
        },
      },
    );

    await wrapped.canvas_create_scene.execute({
      nodes: [{ref: 'a', kind: 'text', title: '场次 1', text: '雨夜'}],
    });
    expect(createExec).toHaveBeenCalledWith(
      expect.objectContaining({
        operation_id: expect.stringMatching(/^op_[0-9a-f]{32}$/),
      }),
      undefined,
    );
    expect(appliedEvents).toEqual([
      {
        canvasId: '11111111-1111-4111-8111-111111111111',
        focusNodeId: '22222222-2222-4222-8222-222222222222',
        createdNodeIds: [
          '22222222-2222-4222-8222-222222222222',
          '33333333-3333-4333-8333-333333333333',
        ],
        createdCount: 2,
        revision: 5,
        bounds: {min_x: 80, min_y: 80, max_x: 500, max_y: 320},
      },
    ]);

    // Known revision is 5; stale expected_revision=3 rebases to 5.
    await wrapped.canvas_patch_nodes.execute({
      expected_revision: 3,
      updates: [],
    });
    expect(patchExec).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({expected_revision: 5}),
      undefined,
    );

    // Second patch triggers external conflict -> circuit opens.
    await wrapped.canvas_patch_nodes.execute({
      expected_revision: 6,
      updates: [],
    });
    await expect(
      wrapped.canvas_create_scene.execute({nodes: []}),
    ).rejects.toThrow(CanvasConflictCircuitOpenError);

    // Calling canvas_inspect resets circuit breaker and updates revision to 8.
    await wrapped.canvas_inspect.execute({});
    await wrapped.canvas_create_scene.execute({nodes: []});
    expect(createExec).toHaveBeenCalledTimes(2);
  });

  it('allows producer to write via canvas_* tools while restricting continuity_reviewer to read-only', () => {
    const policy = new ToolPolicyService();
    const discovered = {
      canvas_read_guide: {
        mcp: {
          _meta: {effect: 'read', roles: ['producer', 'continuity_reviewer']},
        },
      },
      canvas_inspect: {
        mcp: {
          _meta: {effect: 'read', roles: ['producer', 'continuity_reviewer']},
        },
      },
      canvas_create_scene: {
        mcp: {_meta: {effect: 'write', roles: ['producer', 'production']}},
      },
      canvas_delete_elements: {
        mcp: {_meta: {effect: 'write', roles: ['producer', 'production']}},
      },
    };

    const producerTools = policy.filterTools(discovered, {role: 'producer'});
    expect(Object.keys(producerTools).sort()).toEqual([
      'canvas_create_scene',
      'canvas_delete_elements',
      'canvas_inspect',
      'canvas_read_guide',
    ]);

    const reviewerTools = policy.filterTools(discovered, {
      role: 'continuity_reviewer',
    });
    expect(Object.keys(reviewerTools).sort()).toEqual([
      'canvas_inspect',
      'canvas_read_guide',
    ]);
  });
});
it('checks the scoped revision and reads the actual cards before publishing a scene', async () => {
  const canvas_id = '11111111-1111-4111-8111-111111111111';
  const node_id = '22222222-2222-4222-8222-222222222222';
  const node = {ref: 'a', kind: 'text', title: '候车亭', text: '蓝伞'};
  const published = jest.fn<(event: CanvasSceneAppliedEvent) => void>();
  let text = '已被他人修改';
  const inspect = jest.fn(async (args: Record<string, unknown>) => ({
    structuredContent: {
      canvas_id,
      writable: true,
      revision: args.node_ids ? '3' : '2',
      details: [{id: node_id, title: node.title, text}],
    },
  }));
  const write = jest.fn<
    (input: Record<string, unknown>, context?: unknown) => Promise<unknown>
  >(async () => ({
    structuredContent: {
      canvas_id,
      status: 'written',
      revision: '3',
      commit_seq: '2',
      created_count: 1,
      created_nodes: [{ref: 'a', node_id}],
    },
  }));
  const create = () =>
    wrapMcpToolsetWithHarness(
      {
        canvas_inspect: {execute: inspect},
        canvas_create_scene: {execute: write},
      },
      {runId: 'run', verifyScene: true, onCanvasSceneApplied: published},
    );
  const first = create();
  await expect(
    first.canvas_create_scene.execute({nodes: [node]}),
  ).rejects.toThrow('canvas_inspect_required');
  expect(write).not.toHaveBeenCalled();
  await first.canvas_inspect.execute({});
  await expect(
    first.canvas_create_scene.execute({nodes: [node]}),
  ).rejects.toThrow('canvas_scene_unconfirmed');
  expect(published).not.toHaveBeenCalled();
  text = node.text;
  const second = create();
  await second.canvas_inspect.execute({});
  await second.canvas_create_scene.execute({nodes: [node]});
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({expected_revision: 2}),
    undefined,
  );
  expect(published).toHaveBeenCalledWith(
    expect.objectContaining({revision: 3, createdNodeIds: [node_id]}),
  );
  expect(projectCanvasReadView({revision: '9007199254740992'}).revision).toBe(
    0,
  );
});
