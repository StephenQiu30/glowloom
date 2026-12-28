import {ToolOrchestratorService} from '../src/modules/tool-calling/tool-orchestrator.service.js';
import {randomUUID} from 'node:crypto';
import {sceneProjectionDigest} from '../src/infrastructure/go-business/operation-receipt.client.js';
import {restoreScene} from '../src/modules/tool-calling/canvas-receipt.helper.js';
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
    expect.objectContaining({
      revision: 3,
      createdNodeIds: [node_id],
      change: {version: 1, kind: 'create', revision: 3, commit_seq: 2},
    }),
  );
  expect(projectCanvasReadView({revision: '9007199254740992'}).revision).toBe(
    0,
  );
});

it('recovers only the original projection without persisting text or accepting a newer head', async () => {
  const canvas_id = randomUUID();
  const cards = Array.from({length: 34}, (_, i) => ({
    kind: 'text',
    ref: 'a' + i,
    title: '车站' + i,
    text: '蓝伞' + i,
  }));
  const source = {canvas_id, revision: '8', commit_seq: '6'};
  const receipt = {
    canvas_id,
    created_count: cards.length,
    created_nodes: cards.map(({ref, kind}) => ({
      ref,
      kind,
      node_id: randomUUID(),
    })),
    status: 'written',
    revision: '9',
    commit_seq: '7',
  };
  const digest = sceneProjectionDigest(cards);
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  let changed = false;
  const inspect = jest.fn(async (ids: string[]) => ({
    canvas_id,
    revision: '9',
    commit_seq: '7',
    details: ids
      .map(id => {
        const i = receipt.created_nodes.findIndex(node => node.node_id === id);
        const card = cards[i]!;
        return {
          id,
          title: card.title,
          text: changed && i === 33 ? '手改' : card.text,
        };
      })
      .reverse(),
  }));
  const proof = await restoreScene(source, digest!, receipt, inspect);
  expect(proof.change).toEqual({
    version: 1,
    kind: 'create',
    revision: 9,
    commit_seq: 7,
  });
  expect(proof.created_node_ids).toEqual(
    receipt.created_nodes.map(n => n.node_id),
  );
  expect(inspect.mock.calls.map(([ids]) => ids.length)).toEqual([32, 2]);
  changed = true;
  await expect(restoreScene(source, digest!, receipt, inspect)).rejects.toThrow(
    'canvas_scene_unconfirmed',
  );
  changed = false;
  for (const invalid of [
    {canvas_id: randomUUID()},
    {revision: '9'},
    {commit_seq: '7'},
  ]) {
    await expect(
      restoreScene({...source, ...invalid}, digest!, receipt, inspect),
    ).rejects.toThrow('canvas_scene_unconfirmed');
  }
  expect(inspect).toHaveBeenCalledTimes(4);
});
it('refuses a stale workflow source even when Pi inspected a newer canvas just before writing', async () => {
  const canvas_id = randomUUID();
  const source = {canvas_id, revision: '3', commit_seq: '8'};
  const write = jest.fn<(input: Record<string, unknown>) => Promise<unknown>>(
    async () => ({
      isError: true,
    }),
  );
  for (const mismatch of [
    {canvas_id: randomUUID()},
    {revision: '4'},
    {commit_seq: '9'},
  ]) {
    const tools = wrapMcpToolsetWithHarness(
      {
        canvas_inspect: {
          execute: async () => ({
            structuredContent: {...source, writable: true, ...mismatch},
          }),
        },
        canvas_create_scene: {execute: write},
      },
      {runId: randomUUID(), frozenScene: source, verifyScene: true},
    );
    await tools.canvas_inspect.execute();
    await expect(
      tools.canvas_create_scene.execute({nodes: []}),
    ).rejects.toThrow(CanvasConflictCircuitOpenError);
  }
  expect(write).not.toHaveBeenCalled();
});

describe('verified in-place canvas edits', () => {
  const canvas_id = randomUUID();
  const node_id = randomUUID();
  const source = {canvas_id, writable: true, revision: '5', commit_seq: '4'};
  const detail = {id: node_id, title: '回信', text: '童年的声音'};
  const updated = {
    canvas_id,
    status: 'updated',
    revision: '6',
    commit_seq: '5',
    operation_count: 1,
  };
  const input = {
    expected_revision: 5,
    updates: [{node_id, text: '  童年的声音\n'}],
  };
  function fixture(
    options: {
      before?: object;
      receipt?: object;
      after?: object;
      frozen?: boolean;
      rejected?: boolean;
    } = {},
  ) {
    const inspect = jest.fn(async (args: Record<string, unknown>) => ({
      structuredContent: args.node_ids
        ? {...updated, details: [detail], ...options.after}
        : {...source, ...options.before},
    }));
    const write = jest.fn<
      (args: Record<string, unknown>, context?: unknown) => Promise<unknown>
    >(async () => ({
      isError: !!options.rejected,
      structuredContent: {...updated, ...options.receipt},
    }));
    const published = jest.fn<(event: CanvasSceneAppliedEvent) => void>();
    const confirmed = jest.fn();
    const tools = wrapMcpToolsetWithHarness(
      {
        canvas_inspect: {execute: inspect},
        canvas_patch_nodes: {execute: write},
      },
      {
        runId: randomUUID(),
        verifyScene: true,
        onCanvasSceneApplied: published,
        ...(options.frozen ? {frozenScene: source} : {}),
      },
    );
    return {
      read: () => tools.canvas_inspect.execute({}),
      patch: (args: Record<string, unknown> = input) =>
        tools.canvas_patch_nodes.execute(args, {confirmScene: confirmed}),
      write,
      inspect,
      published,
      confirmed,
    };
  }

  it('recovers a lost read-back connection with fresh authorization and one write', async () => {
    const f = fixture();
    const beforeRetry = jest
      .fn<(name: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    const supervised = new ToolOrchestratorService().superviseToolset(
      {
        canvas_inspect: {
          mcp: {_meta: {effect: 'read', replay: 'safe'}},
          execute: f.inspect,
        },
        canvas_patch_nodes: {mcp: {_meta: {effect: 'write'}}, execute: f.write},
      },
      {baseRetryDelayMs: 0, beforeRetry},
    );
    const tools = wrapMcpToolsetWithHarness(supervised, {
      runId: randomUUID(),
      verifyScene: true,
      onCanvasSceneApplied: f.published,
    });
    const lost = new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}});
    await tools.canvas_inspect.execute({});
    f.inspect.mockRejectedValueOnce(lost);
    await tools.canvas_patch_nodes.execute(input, {confirmScene: f.confirmed});
    expect(f.inspect).toHaveBeenCalledTimes(3);
    expect(f.inspect.mock.calls[1]?.[0]).toEqual(f.inspect.mock.calls[2]?.[0]);
    expect(beforeRetry.mock.calls).toEqual([['canvas_inspect']]);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.published).toHaveBeenCalledTimes(1);
    expect(f.confirmed).toHaveBeenCalledTimes(1);

    f.write.mockRejectedValueOnce(lost);
    await expect(supervised.canvas_patch_nodes.execute(input)).rejects.toBe(
      lost,
    );
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(beforeRetry).toHaveBeenCalledTimes(1);
  });

  it('cancels interrupted verification before another read and never retries an unsafe tool', async () => {
    const abort = new AbortController();
    const lost = new TypeError('fetch failed', {
      cause: {code: 'UND_ERR_SOCKET'},
    });
    const read = jest.fn(async () => {
      throw lost;
    });
    const beforeRetry = jest.fn(async () => {
      abort.abort();
    });
    const tools = new ToolOrchestratorService().superviseToolset(
      {
        canvas_inspect: {mcp: {_meta: {effect: 'read'}}, execute: read},
        external: {
          mcp: {_meta: {effect: 'read', replay: 'unsafe'}},
          execute: read,
        },
      },
      {signal: abort.signal, baseRetryDelayMs: 0, beforeRetry},
    );
    await expect(tools.external.execute()).rejects.toBe(lost);
    expect(beforeRetry).not.toHaveBeenCalled();
    await expect(tools.canvas_inspect.execute()).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(beforeRetry).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not treat an unclassified fetch, a TLS failure or a revoked grant as a recoverable read', async () => {
    const f = fixture();
    const beforeRetry = jest.fn(async () => {
      throw new Error('permission revoked');
    });
    const tool = new ToolOrchestratorService().superviseToolset(
      {
        canvas_inspect: {mcp: {_meta: {effect: 'read'}}, execute: f.inspect},
      },
      {baseRetryDelayMs: 0, beforeRetry},
    ).canvas_inspect;
    for (const cause of [undefined, {code: 'CERT_HAS_EXPIRED'}]) {
      const failure = new TypeError('fetch failed', {cause});
      f.inspect.mockRejectedValueOnce(failure);
      await expect(tool.execute({})).rejects.toBe(failure);
    }
    expect(beforeRetry).not.toHaveBeenCalled();
    f.inspect.mockRejectedValueOnce(
      new TypeError('fetch failed', {cause: {code: 'ECONNREFUSED'}}),
    );
    await expect(tool.execute({})).rejects.toThrow('permission revoked');
    expect(beforeRetry).toHaveBeenCalledTimes(1);
    expect(f.inspect).toHaveBeenCalledTimes(3);
  });

  it('uses the original identity for focus and verifies the exact committed revision without announcing new cards', async () => {
    const f = fixture();
    await f.read();
    await f.patch();
    expect(f.inspect.mock.calls.at(-1)?.[0]).toMatchObject({
      canvas_id,
      node_ids: [node_id],
    });
    expect(f.published).toHaveBeenCalledWith({
      canvasId: canvas_id,
      focusNodeId: node_id,
      createdNodeIds: [],
      createdCount: 0,
      change: {
        version: 1,
        kind: 'update',
        base_revision: 5,
        revision: 6,
        commit_seq: 5,
        targets: [{node_id, fields: ['text']}],
      },
      revision: 6,
    });
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  });

  it('binds only verified content fields in input order without leaking text, layout or model-supplied actions', async () => {
    const other = randomUUID(),
      layout = randomUUID();
    const f = fixture({
      receipt: {operation_count: 3, change: {kind: 'create'}},
      after: {
        details: [
          {id: other, title: '标题', text: '正文'},
          detail,
          {id: layout, title: '布局', text: ''},
        ],
      },
    });
    await f.read();
    await f.patch({
      expected_revision: 5,
      updates: [
        {node_id: layout, x: 100},
        {node_id, text: detail.text},
        {node_id: other, title: '标题', text: '正文'},
      ],
    });
    const event = f.published.mock.calls[0]![0];
    expect(event.focusNodeId).toBe(node_id);
    expect(event.change).toEqual({
      version: 1,
      kind: 'update',
      base_revision: 5,
      revision: 6,
      commit_seq: 5,
      targets: [
        {node_id, fields: ['text']},
        {node_id: other, fields: ['title', 'text']},
      ],
    });
    expect(JSON.stringify(event)).not.toMatch(/童年的声音|标题|正文|布局/);
  });

  it('refuses a stale or unauthorized edit before a write, without rebasing submitted text', async () => {
    for (const options of [
      {},
      {before: {writable: false}},
      {before: {commit_seq: undefined}},
      {frozen: true},
    ]) {
      const f = fixture(options);
      await expect(f.patch()).rejects.toThrow('canvas_inspect_required');
      await f.read();
      await expect(
        f.patch({...input, canvas_id: randomUUID()}),
      ).rejects.toThrow('canvas_inspect_required');
      await expect(f.patch({...input, expected_revision: 4})).rejects.toThrow(
        /canvas_context_changed|canvas_inspect_required/,
      );
      await expect(
        f.patch({updates: [...input.updates, ...input.updates]}),
      ).rejects.toThrow('canvas_scene_unconfirmed');
      if (Object.keys(options).length)
        await expect(f.patch()).rejects.toThrow('canvas_inspect_required');
      expect(f.write).not.toHaveBeenCalled();
      expect(f.confirmed).not.toHaveBeenCalled();
    }
  });

  it.each([
    {receipt: {status: 'written'}},
    {receipt: {operation_count: 0}},
    {receipt: {canvas_id: randomUUID()}},
    {receipt: {revision: '7'}},
    {receipt: {commit_seq: '4'}},
    {after: {canvas_id: randomUUID()}},
    {after: {revision: '7'}},
    {after: {commit_seq: undefined}},
    {after: {commit_seq: '6'}},
    {after: {details: []}},
    {after: {details: [{...detail, id: randomUUID()}]}},
    {after: {details: [{...detail, text: '协作者的新版本'}]}},
    {after: {details: [{...detail, title: '别的标题'}]}},
  ])(
    'does not confirm an inconsistent receipt or projection %#',
    async options => {
      const f = fixture(options);
      await f.read();
      await expect(
        f.patch({
          expected_revision: 5,
          updates: [{node_id, title: detail.title, text: detail.text}],
        }),
      ).rejects.toThrow('canvas_scene_unconfirmed');
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(f.published).not.toHaveBeenCalled();
      expect(f.confirmed).not.toHaveBeenCalled();
    },
  );

  it('does not present rejected edits or layout-only changes as content', async () => {
    const rejected = fixture({rejected: true});
    await rejected.read();
    await rejected.patch();
    const layout = fixture();
    await layout.read();
    await layout.patch({expected_revision: 5, updates: [{node_id, x: 100}]});
    for (const f of [rejected, layout]) {
      expect(f.published).not.toHaveBeenCalled();
      expect(f.confirmed).not.toHaveBeenCalled();
    }
  });
});
