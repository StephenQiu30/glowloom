import {z} from 'zod';
import {canvasDraftLengthHint} from '../tool-calling/media-turn.policy.js';
import {executable} from './result-reference.helper.js';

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
  const {canvas_inspect: inspect, canvas_create_scene: create} = tools;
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
