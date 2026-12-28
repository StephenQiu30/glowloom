import {z} from 'zod';
import {findToolByCanonicalName} from '@/modules/tool-calling/tool-capability.policy.js';
import {canvasDraftLengthHint} from '@/modules/tool-calling/media-turn.policy.js';
import {canvasReadData} from '@/modules/tool-calling/canvas-read-projection.helper.js';
import {readDetails} from '@/modules/tool-calling/canvas-receipt.helper.js';
import type {CanvasTextReference} from '@/modules/mcp/canvas-image-quote.helper.js';
import {executable} from '@/modules/mcp/media-result-reference.helper.js';

export const canvasTextDraft = z.strictObject({
  title: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(10000),
});

// A single author-requested text node needs no coordinates, IDs, media or
// permissions from the model. Pi preloads the authorized revision and the
// ordinary scene harness verifies the accepted content before replying.
export function canvasTextPlanner(
  tools: Record<string, unknown>,
  canvasId: string,
  goal = '',
) {
  const inspect = findToolByCanonicalName(tools, 'canvas_inspect')?.tool;
  const create = findToolByCanonicalName(tools, 'canvas_create_scene')?.tool;
  if (!executable(inspect) || !executable(create))
    throw new Error('canvas_inspect_required');
  const target = canvasDraftLengthHint(goal);
  let started = false;
  return {
    canvas_inspect: inspect,
    canvas_create_scene: {
      ...create,
      description: '在本轮画布新建一个文本节点。填写标题和完整正文。',
      inputSchema: {
        type: 'object',
        properties: {
          title: {type: 'string', minLength: 1, maxLength: 128},
          text: {
            type: 'string',
            minLength: 1,
            maxLength: 10000,
            description:
              (target ? `本轮正文目标约 ${target} 字。` : '') +
              '写出完整正文。按要求展开细节，保留用户指定的全部特征。保存原文时不改字句。',
          },
        },
        required: ['title', 'text'],
        additionalProperties: false,
      },
      async execute(input: unknown, context?: unknown) {
        const node = canvasTextDraft.parse(input);
        if (
          started ||
          !z.object({confirmScene: z.function()}).safeParse(context).success
        )
          throw new Error('canvas_scene_unconfirmed');
        started = true;
        return create.execute(
          {
            canvas_id: canvasId,
            nodes: [{ref: 'text', kind: 'text', format: 'plain', ...node}],
          },
          context,
        );
      },
    },
  };
}

// Selection supplies a bounded preview. Only a detail read pinned to the
// same commit can supply the original body of an append operation.
export function canvasContinuationPlanner(
  tools: Record<string, unknown>,
  source: CanvasTextReference | undefined,
) {
  const inspect = findToolByCanonicalName(tools, 'canvas_inspect')?.tool;
  const patch = findToolByCanonicalName(tools, 'canvas_patch_nodes')?.tool;
  if (!source || !executable(inspect) || !executable(patch))
    throw new Error('canvas_inspect_required');
  const {canvasId, nodeId, revision, commitSeq} = source;
  const suffix = canvasTextDraft.pick({text: true});
  let original: string | undefined;
  let started = false;
  return {
    canvas_inspect: {
      ...inspect,
      async execute(_input: unknown, context?: unknown) {
        original = undefined;
        const result = await inspect.execute(
          {canvas_id: canvasId, node_ids: [nodeId], include_edges: false},
          context,
        );
        const data = canvasReadData(result);
        if (data?.writable !== true)
          throw new Error('canvas_scene_unconfirmed');
        const [detail] = await readDetails(
          canvasId,
          [nodeId],
          revision,
          commitSeq,
          async () => data,
          true,
        );
        if (
          !detail?.text ||
          (detail.text !== source.text &&
            Array.from(detail.text).slice(0, 2000).join('') + '…' !==
              source.text)
        )
          throw new Error('canvas_scene_unconfirmed');
        original = detail.text;
        return result;
      },
    },
    canvas_patch_nodes: {
      ...patch,
      description: '续写本轮原稿。只填写接在原稿末尾的新段落，不重复前文。',
      inputSchema: {
        type: 'object',
        properties: {text: {type: 'string', minLength: 1, maxLength: 10000}},
        required: ['text'],
        additionalProperties: false,
      },
      async execute(input: unknown, context?: unknown) {
        if (
          !original ||
          started ||
          !z.object({confirmScene: z.function()}).safeParse(context).success
        )
          throw new Error('canvas_scene_unconfirmed');
        let {text} = suffix.parse(input);
        if (text.startsWith(original))
          text = text.slice(original.length).trim();
        if (!text) throw new Error('invalid_studio_draft');
        const body = canvasTextDraft.shape.text.parse(original + '\n\n' + text);
        started = true;
        return patch.execute(
          {
            canvas_id: canvasId,
            expected_revision: revision,
            updates: [{node_id: nodeId, text: body}],
          },
          context,
        );
      },
    },
  };
}
