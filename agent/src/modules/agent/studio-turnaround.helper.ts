import {z} from 'zod';
import {
  studioTool,
  type StudioToolContext,
} from '@/modules/agent/studio-tool.helper.js';
import {availableImageModels} from '@/modules/mcp/canvas-image-planner.helper.js';
import {receipt} from '@/modules/mcp/media-result-reference.helper.js';
import type {mediaPreferences} from '@/modules/tool-calling/media-turn.policy.js';

// Go reopens the confirmed character and look, enforces the pinned release,
// and prepends its own prompt. No model chooses an ID, order or destination.
export async function prepareTurnaroundQuote(
  input: StudioToolContext,
  choice: NonNullable<z.infer<typeof mediaPreferences>['image']>,
) {
  const {model_key, release_id, params = {}} = choice;
  if (!model_key || !release_id)
    return '请在「模型与偏好」的「图片」中选择文生图模型，再从该造型准备三视图。本轮尚未报价或提交生成。';
  if (input.budget.remaining().toolCalls < 3)
    return '本轮剩余操作次数不足，请重新发起三视图。本轮尚未报价或提交生成。';
  const tool = studioTool(input, 'turnaround');
  const quote = tool('operation_quote');
  const propose = tool('operation_propose');
  const request = {capability: 'image.generate', mode: 'text2image', model_key};
  const models = availableImageModels(await tool('catalog_models')(request));
  const selected = models.filter(m => m.Key === model_key);
  if (selected.length !== 1)
    return '当前图片模型无法为该造型准备三视图，请更换文生图模型。本轮尚未报价或提交生成。';
  const result = await quote({
    ...request,
    params,
    output_count: 1,
    prompt: '单人全身设定图，三面等高，背景简洁，不加文字。',
  });
  const {operation_id} = z
    .object({operation_id: z.uuid()})
    .parse(receipt(result));
  await propose({operation_id});
  return '尚未确认生成，请核对造型和报价。';
}
