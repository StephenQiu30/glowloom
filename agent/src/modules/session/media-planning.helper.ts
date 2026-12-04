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
    '本轮如需生成图片或视频，先用 catalog_models 按对应 capability 和所需 mode 读取当前项目可用模型、发布版本和参数。根据创作要求、参考素材和预算选择模型、画幅与画质，保留创作者指定的字段。若没有匹配项，说明缺少的能力。',
    `使用目录中的模型 Key、可用模式及参数填写 ${quoteTools.join(' 或 ')} 的 model_key、capability、mode 和 params，再提交报价供创作者确认。报价成功只代表取得估价。`,
    selected,
  ]
    .filter(Boolean)
    .join('\n');
}
