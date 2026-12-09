import { z } from 'zod';

const preference = z.strictObject({
  model_key: z.string().min(1).max(200).optional(),
  release_id: z.uuid().optional(),
  params: z.record(z.string(), z.string().min(1).max(200)).optional(),
});
const mediaPreferences = z.strictObject({
  image: preference.optional(),
  video: preference.optional(),
});

// Go validates the creator's pins against the published project catalog and
// enforces them again for every quote. The planner chooses the remaining fields.
export function mediaPlanningContext(
  input: unknown,
  toolNames: readonly string[],
): string {
  if (input === undefined) return '';
  const choices = mediaPreferences.parse(input);
  const selected = Object.keys(choices).length
    ? '本轮创作者的媒体设置（未指定的字段由你选择）：' + JSON.stringify(choices)
    : '';
  const tools = new Set(
    toolNames.map((name) => name.replace(/^glowloom_/, '')),
  );
  const quoteTools = ['operation_quote', 'operation_batch_quote'].filter(
    (name) => tools.has(name),
  );
  if (!tools.has('catalog_models') || !quoteTools.length) return selected;
  return [
    '本轮如需生成图片或视频，必须先用 catalog_models 按 capability（"video.generate" 或 "image.generate"）和所需 mode（如 text2video / image2video / omni_reference / video_edit / video_extend / text2image / image2image）读取当前项目可用模型、发布版本、参数及 input_roles。根据创作要求、参考素材和预算选择模型、画幅、时长与画质，并严格保留创作者指定的字段。若没有匹配项，说明缺少的能力。',
    '若为图生视频、首尾帧生视频、多参考生视频、视频编辑或延长、图生图，须将项目已归档素材的真实 media_asset_id（可从用户附件、media_list、subject_get 或 canvas_inspect 读取）按模型支持的 role（如 first_frame / last_frame / reference_image / reference_video / subject / reference_audio）填入 media_inputs 数组，严禁伪造 UUID。',
    `使用目录中的模型 Key、可用模式、params 与可选 media_inputs 填写 ${quoteTools.join(' 或 ')}，取得真实报价后再调用 operation_propose 或 operation_batch_propose 供创作者确认。报价成功只代表取得估价，不代表已扣费或已生成。`,
    selected,
  ]
    .filter(Boolean)
    .join('\n');
}
