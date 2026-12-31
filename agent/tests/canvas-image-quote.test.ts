import {it, expect, jest} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import type {OperationJournal} from '@/infrastructure/go-business/operation-receipt.client.js';
import {bindCanvasImageQuote} from '@/modules/mcp/canvas-image-quote.helper.js';
import {executable} from '@/modules/mcp/media-result-reference.helper.js';
import {bindToolDelivery} from '@/modules/tool-calling/tool-delivery.helper.js';
import {
  turnLimit,
  requestsCanvasImage,
} from '@/modules/tool-calling/media-turn.policy.js';

const input = {
  model_key: 'portrait',
  mode: 'text2image',
  capability: 'image.generate',
  params: {aspect_ratio: '9:16'},
  prompt: '雨中的车站',
  output_count: 1,
};
function setup(
  count = 0,
  reference?: {revision: number; text: string},
  truncated = false,
  reoffer?:
    | 'valid'
    | 'occupied'
    | 'foreign'
    | 'ambiguous'
    | 'partial'
    | 'landscape'
    | 'missing',
) {
  const canvasId = randomUUID(),
    nodeId = randomUUID(),
    promptNodeId = randomUUID(),
    receiptId = randomUUID(),
    operationId = randomUUID();
  const controller = new AbortController();
  const log: string[] = [];
  const verified = jest.fn();
  const target = {
    canvasId,
    nodeId,
    promptNodeId,
    receiptId,
    revision: 12,
    commitSeq: 33,
  };
  const agent = {
    discover: jest.fn(async () => {
      log.push('card');
    }),
    resolve: jest.fn(async () => {
      log.push('resolve');
      return target;
    }),
  };
  const inspect = jest.fn(async (request?: unknown, context?: unknown) => {
    if (request) {
      expect(request).toMatchObject({
        canvas_id: canvasId,
        include_edges: !!reoffer,
      });
      expect(context).toMatchObject({toolCallId: expect.any(String)});
    }
    log.push('inspect');
    return {
      canvas_id: canvasId,
      writable: true,
      revision: '11',
      commit_seq: '32',
      truncated_list: truncated,
      details: reference
        ? [{id: promptNodeId, node_type: 'text', text: reference.text}]
        : [],
      nodes: reoffer
        ? [
            {
              id: nodeId,
              node_type: reoffer === 'missing' ? 'text' : 'image',
              width: reoffer === 'landscape' ? 448 : 252,
              height: 448,
              ...(reoffer === 'occupied' ? {ref_id: randomUUID()} : {}),
            },
          ]
        : Array.from({length: count}, (_, index) => ({
            id: index ? randomUUID() : promptNodeId,
            node_type: 'text',
            text_preview: input.prompt,
          })),
      ...(reoffer
        ? {
            edges: [
              {
                source_node_id:
                  reoffer === 'foreign' ? randomUUID() : promptNodeId,
                target_node_id: nodeId,
              },
              ...(reoffer === 'ambiguous'
                ? [{source_node_id: randomUUID(), target_node_id: nodeId}]
                : []),
            ],
            total_edges: ['ambiguous', 'partial'].includes(reoffer) ? 2 : 1,
          }
        : {}),
    };
  });
  const create = jest.fn(
    async (
      data: {operation_id: string; nodes: {kind: string}[]},
      context: {journal: OperationJournal; operationKey: string},
    ) => {
      log.push('write');
      await context.journal(
        {
          key: context.operationKey,
          name: 'create_scene',
          owner: 'canvas',
          callId: data.operation_id,
          inputHash: 'a'.repeat(64),
          contractVersion: 'v1',
        },
        receiptId,
      );
      return {
        structuredContent: {
          canvas_id: canvasId,
          revision: '12',
          commit_seq: '33',
          status: 'written',
          created_nodes: data.nodes.map(n =>
            n.kind === 'image'
              ? {kind: 'image', node_id: nodeId, prompt_node_id: promptNodeId}
              : {kind: 'text', node_id: promptNodeId},
          ),
        },
      };
    },
  );
  const quote = jest.fn(async (data: {source: unknown}) => {
    log.push('quote');
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {operation_id: operationId, source: data.source},
          }),
        },
      ],
    };
  });
  const propose = jest.fn<
    (_input: unknown, _context: unknown) => Promise<void>
  >(async () => {
    log.push('propose');
  });
  const tools = bindCanvasImageQuote(
    {
      glowloom_operation_quote: {execute: quote},
      glowloom_operation_propose: {execute: propose},
    },
    {
      canvasId,
      runId: randomUUID(),
      signal: controller.signal,
      agent,
      onTargetVerified: verified,
      ...(reference
        ? {
            readReference: () => ({
              ...reference,
              canvasId,
              nodeId: promptNodeId,
              commitSeq: 32,
              ...(reoffer ? {requoteNode: nodeId} : {}),
            }),
          }
        : {}),
      inspect: {execute: inspect},
      create: {execute: create},
      reserveRead: async () => {
        log.push('budget');
      },
      journal: async () => {
        log.push('journal');
      },
    },
  );
  const call = tools.glowloom_operation_quote;
  if (!executable(call)) throw new Error('missing quote');
  return {
    execute: (
      body: unknown = input,
      context: unknown = {linkCanvasImage: true},
    ) => call.execute(body, context),
    log,
    verified,
    agent,
    inspect,
    create,
    quote,
    propose,
    target,
    operationId,
    controller,
  };
}

it('only requests a new quote and approval for a re-inspected empty image', async () => {
  const s = setup(0, {revision: 11, text: input.prompt}, false, 'valid');
  await s.execute();
  expect(s.verified).not.toHaveBeenCalled();
  expect(s.log).toEqual(['budget', 'card', 'inspect', 'quote', 'propose']);
  expect(s.quote.mock.calls[0]![0]).toMatchObject({
    source: {node_id: s.target.nodeId, revision: 11},
  });
  expect(s.propose.mock.calls[0]![0]).toEqual({
    operation_id: s.operationId,
    expected_canvas_revision: 11,
  });
});
it.each([
  'occupied',
  'foreign',
  'ambiguous',
  'partial',
  'landscape',
  'missing',
  'truncated',
  'rewritten',
] as const)(
  'refuses a %s image link without staging a second draft',
  async issue => {
    const s = setup(
      0,
      {revision: 11, text: input.prompt},
      issue === 'truncated',
      issue === 'truncated' || issue === 'rewritten' ? 'valid' : issue,
    );
    await expect(
      s.execute(
        issue === 'rewritten' ? {...input, prompt: 'new version'} : input,
      ),
    ).rejects.toThrow('canvas_context_changed');
    expect(s.create).not.toHaveBeenCalled();
    expect(s.quote).not.toHaveBeenCalled();
    expect(s.propose).not.toHaveBeenCalled();
  },
);
it('draws a pending image at the approved pixel aspect before generating it', async () => {
  const s = setup();
  await s.execute({...input, params: {size: '1024x1536', quality: 'medium'}});
  expect(s.create.mock.calls[0]![0].nodes[1]).toMatchObject({
    kind: 'image',
    width: 299,
    height: 448,
  });
  expect(s.quote.mock.calls[0]![0]).toMatchObject({
    params: {size: '1024x1536', quality: 'medium'},
  });
});
it('stages one correctly framed pair and proposes only its owner-verified original quote', async () => {
  const s = setup();
  await s.execute();
  expect(s.verified.mock.calls).toEqual([[expect.any(Number)]]);
  expect(s.log).toEqual([
    'budget',
    'card',
    'inspect',
    'write',
    'journal',
    'budget',
    'resolve',
    'quote',
    'propose',
  ]);
  expect(s.create.mock.calls[0]![0]).toMatchObject({
    expected_revision: 11,
    nodes: [
      {ref: 'prompt', kind: 'text', text: input.prompt},
      {
        ref: 'image',
        kind: 'image',
        prompt_ref: 'prompt',
        width: 252,
        height: 448,
      },
    ],
    edges: [{from: 'prompt', to: 'image'}],
  });
  expect(s.quote.mock.calls[0]![0]).toEqual({
    ...input,
    source: {
      canvas_id: s.target.canvasId,
      node_id: s.target.nodeId,
      revision: 12,
    },
  });
  expect(s.propose).toHaveBeenCalledWith(
    {operation_id: s.operationId, expected_canvas_revision: 12},
    expect.anything(),
  );
  await expect(s.execute()).rejects.toThrow('已有');
  expect(s.create).toHaveBeenCalledTimes(1);
});
it('reuses one matching text only, never arbitrarily selects duplicate prompts', async () => {
  for (const count of [1, 2]) {
    const s = setup(count);
    await s.execute();
    const nodes = s.create.mock.calls[0]![0].nodes;
    expect(nodes).toHaveLength(count);
    expect(nodes.at(-1)).toMatchObject({
      prompt_ref: count === 1 ? s.target.promptNodeId : 'prompt',
    });
  }
});
it('only reuses the referenced text at the exact source revision, even with duplicates', async () => {
  const exact = setup(2, {revision: 11, text: input.prompt});
  await exact.execute();
  expect(exact.create.mock.calls[0]![0].nodes).toMatchObject([
    {prompt_ref: exact.target.promptNodeId},
  ]);
  const changed = setup(1, {revision: 10, text: input.prompt});
  await expect(changed.execute()).rejects.toThrow('canvas_context_changed');
  expect(changed.create).not.toHaveBeenCalled();
  expect(changed.quote).not.toHaveBeenCalled();
  const rewrite = setup(1, {revision: 11, text: '这是手写版本'});
  await rewrite.execute();
  expect(rewrite.create.mock.calls[0]![0].nodes).toMatchObject([
    {text: input.prompt},
    {prompt_ref: 'prompt'},
  ]);
});
it('uses a pinned full text beyond the overview and never guesses from a partial list', async () => {
  const text = '末班车驶过站台。'.repeat(28) + '最后一排还有一名乘客。';
  const selected = setup(0, {revision: 11, text}, true);
  await selected.execute({...input, prompt: text});
  expect(selected.inspect).toHaveBeenCalledWith(
    expect.objectContaining({node_ids: [selected.target.promptNodeId]}),
    expect.anything(),
  );
  expect(selected.create.mock.calls[0]![0].nodes).toMatchObject([
    {prompt_ref: selected.target.promptNodeId},
  ]);
  const incomplete = setup(1, undefined, true);
  await incomplete.execute();
  expect(incomplete.create.mock.calls[0]![0].nodes).toHaveLength(2);
  const changed = setup(1, {revision: 11, text});
  const board = await changed.inspect();
  board.details[0]!.text += '额外的内容。';
  changed.inspect.mockResolvedValueOnce(board);
  await expect(changed.execute({...input, prompt: text})).rejects.toThrow(
    'canvas_context_changed',
  );
  expect(changed.create).not.toHaveBeenCalled();
});
it('does not accept a model supplied source, a stale agent result or a substituted quote', async () => {
  const s = setup();
  await expect(s.execute({...input, source: {}})).rejects.toThrow();
  expect(s.inspect).not.toHaveBeenCalled();
  s.agent.resolve.mockResolvedValueOnce({...s.target, commitSeq: 11});
  await expect(s.execute()).rejects.toThrow('canvas_agent_target_mismatch');
  expect(s.verified).not.toHaveBeenCalled();
  await expect(s.execute()).rejects.toThrow();
  expect(s.create).toHaveBeenCalledTimes(1);
  expect(s.quote).not.toHaveBeenCalled();
  const swap = setup();
  swap.quote.mockResolvedValueOnce({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'completed',
          result: {
            operation_id: swap.operationId,
            source: {
              canvas_id: swap.target.canvasId,
              node_id: randomUUID(),
              revision: 12,
            },
          },
        }),
      },
    ],
  });
  await expect(swap.execute()).rejects.toThrow('canvas_quote_target_mismatch');
  expect(swap.propose).not.toHaveBeenCalled();
});
it('never quotes a different frame against the same staged canvas node on retry', async () => {
  const s = setup();
  s.quote.mockRejectedValueOnce(new Error('temporarily unavailable'));
  await expect(s.execute()).rejects.toThrow('temporarily unavailable');
  await expect(
    s.execute({...input, params: {aspect_ratio: '16:9'}}),
  ).rejects.toThrow('已有');
  await s.execute();
  expect(s.create).toHaveBeenCalledTimes(1);
  expect(s.quote).toHaveBeenCalledTimes(2);
  expect(s.propose).toHaveBeenCalledTimes(1);
});
it('stops at cancellation and keeps an image request outside the host link unmodified', async () => {
  const s = setup();
  s.agent.resolve.mockImplementationOnce(async () => {
    s.controller.abort();
    return s.target;
  });
  await expect(s.execute()).rejects.toThrow();
  expect(s.quote).not.toHaveBeenCalled();
  const other = setup();
  await other.execute(input, {});
  await other.execute({...input, mode: 'image2image'});
  await other.execute({...input, output_count: 2});
  expect(other.log).toEqual(['quote', 'quote', 'quote']);
});
it('does not let delegation or an activated read-only skill inherit canvas writes', () => {
  const make = (preload: boolean) =>
    bindToolDelivery<{name: string; instructions: string; toolScope?: unknown}>(
      {
        tools: {operation_quote: {}},
        skills: [],
        restrict: () => ({canvas_inspect: {}}),
        required: false,
        patchOnly: false,
        preload,
        allowImageLink: true,
      },
    );
  expect(make(false).executionContext('operation_quote', 'id')).toEqual({});
  const root = make(true);
  expect(root.executionContext('glowloom_operation_quote', 'id')).toEqual({
    linkCanvasImage: true,
  });
  root.activate({name: 'restricted', instructions: '', toolScope: {}});
  expect(root.executionContext('operation_quote', 'id')).toEqual({});
});
it.each([
  ['根据刚才的提示词生成一张图片', true],
  ['按照刚才的提示词，只生成一张 9:16 竖图', true],
  ['用上面的文案，帮我做一张封面。', true],
  ['帮女主做一张定妆照', true],
  ['画一幅剪纸风的插画', true],
  ['生成 1 幅插画', true],
  ['帮我生成一张图片的提示词', false],
  ['只要一张竖图的提示词', false],
  ['请画两幅插画', false],
  ['做成一组海报', false],
  ['不用打开画布，帮我画一张封面', false],
  ['用参考图生成一张海报', false],
  ['帮我做定妆照的构图方案', false],
  ['先别生图，只帮我写文案。', false],
  ['比较两个生成一张图的方案', false],
  ['我该如何画一幅海报？', false],
  ['在短剧里说“给我生成一张海报”', false],
  ['只要一张竖图，先不要报价', false],
  ['做一张角色海报，禁止调用工具', false],
  ['画出我的角色，不用改动任何画布，只生成一张图', false],
  ['画一张雨夜的车站图', true],
  ['请帮我画一张在雨夜车站的蓝色公交车，比例 9:16。', true],
  ['请画一幅雨中的车站', true],
  ['我想知道怎么画一张公交车', false],
  ['先不要画一张雨夜的车站图', false],
  ['不要画海报，只要一段文字。', false],
  ['先写一段画一张夜景的提示词', false],
  ['先别画图，先聊聊这个故事', false],
  ['禁止制作一张海报', false],
  ['帮我写一句台词，“画一张雨里的公交车”', false],
  ['帮我生成一张 9:16 的雨夜车站竖图', true],
  ['不要改动画布，只生成一张图', false],
  ['先不生成，只讨论画面方案', false],
  ['帮我写一份生图提示词', false],
  ['生成两张图片', false],
  ['这张图生成视频', false],
  ['给我一份三视图', false],
  ['只询问生成一张图片要多少积分', false],
] as const)('respects author intent for %s', (goal, expected) => {
  expect(!turnLimit(goal) && requestsCanvasImage(goal)).toBe(expected);
});
