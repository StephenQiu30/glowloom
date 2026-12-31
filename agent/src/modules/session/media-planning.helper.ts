import {canonicalToolName} from '@/modules/tool-calling/tool-capability.policy.js';
import {z} from 'zod';
import type {MediaRead} from '@/modules/tool-calling/media-turn.policy.js';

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
  read?: MediaRead,
  producing = false,
  characterSheet: boolean | number = false,
  linkCanvasImage: boolean | 'verbatim' = false,
  hostPlanning = false,
): string {
  if (read === 'pause')
    return '本轮停止提出新的操作。已提交的任务需要在原任务卡核实状态和可用控制，未收到取消回执不得声称已取消或已退款。';
  if (read === 'status')
    return toolNames.some(name => canonicalToolName(name) === 'operation_task')
      ? '本轮只查询原生成任务。进度先看本轮 studio_status 快照，缺少快照时用可用的 studio_status 查询。按原任务标识调用 operation_task，结合回执说明进度或交付情况。无法确定是哪一次时请用户指明，不重新提交。'
      : '当前无法查到原生成任务。请说明缺少可核实的进度，不推断成功或重新生成。';
  if (read === 'estimate')
    return '本轮只询价。只说明可核实的价格与条件，没有可靠计价依据就说明限制，不创建报价或提交生成。';
  if (read === 'draft')
    return '本轮只提供讨论、构思或提示词。按要求直接回答，不创建报价、提交生成或改动画布。';
  if (input === undefined && !producing && !characterSheet && !linkCanvasImage)
    return '';
  const choices = mediaPreferences.parse(input === undefined ? {} : input);
  const selected = Object.keys(choices).length
    ? '本轮创作者的媒体设置（未指定的字段由你选择）：' + JSON.stringify(choices)
    : '';
  const tools = new Set(toolNames.map(canonicalToolName));
  if (linkCanvasImage && hostPlanning) {
    return [
      selected,
      '只返回本轮制作参数的 JSON 对象。按项目目录选值，不添加说明、代码围栏或执行状态。',
      linkCanvasImage === 'verbatim'
        ? '画面描述已绑定。只填 model_key 和 params，不返回 prompt。'
        : '填写 model_key、params 和完整的画面描述 prompt。',
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (hostPlanning)
    return [
      selected,
      '本轮模型不能自行调用工具。未取得业务报价，不得输出价格、订单、提交按钮或工具回执。',
    ]
      .filter(Boolean)
      .join('\n');
  if (typeof characterSheet === 'number' && characterSheet > 1) {
    if (
      ![
        'catalog_models',
        'operation_batch_quote',
        'operation_batch_propose',
      ].every(name => tools.has(name))
    )
      return '当前缺少批量三视图制作能力。请勿拆单。';
    return [
      '本轮已按顺序选定 ' +
        characterSheet +
        ' 个角色，每人仅生成一张三视图。先核对 catalog_models。',
      '只调用一次 operation_batch_quote，items 数量必须为 ' +
        characterSheet +
        '。每项填写 model_key、params、capability=image.generate、mode=text2image、output_count=1、prompt=角色三视图。实际画面描述使用已确认的造型设定。',
      '只将原 batch_id 交给 operation_batch_propose，等待作者确认清单。不创建额外任务，归档后仍须逐项采用。',
      selected,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (characterSheet) {
    if (
      !['catalog_models', 'operation_quote', 'operation_propose'].every(k =>
        tools.has(k),
      )
    )
      return '当前缺少三视图制作能力，请说明原因，不得改用其他任务。';
    return [
      '为用户选定的角色制作一张正面、侧面和背面并排的三视图。先用 catalog_models 确认支持 text2image 的 image.generate 模型和参数。',
      '只调用一次 operation_quote，填写 model_key、params、prompt、capability=image.generate、mode=text2image、output_count=1。服务会加入已确认的角色与造型设定。不添加额外素材或任务。',
      '只将原 operation_id 交给 operation_propose 后停止，等待用户核价批准。归档后仍需作者选择才能写入角色。',
      selected,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (producing) {
    if (
      ![
        'catalog_models',
        'operation_batch_quote',
        'operation_batch_propose',
      ].every(name => tools.has(name))
    )
      return '当前无法为所选分镜准备清单，请说明缺少的能力。';
    return [
      '仅为所选分镜准备文生视频。先用 catalog_models 查找符合指定条件的 video.generate 模型及参数。没有可用模型时说明原因。',
      '按所选顺序一次调用 operation_batch_quote。每镜恰好一项，逐项原样保留 source，填写 model_key、params、prompt、capability=video.generate、mode=text2video、output_count=1。禁止拆单、换镜、增删或改写节点。',
      '取得报价后只用原 batch_id 调用 operation_batch_propose，请创作者核对每镜内容和金额。等待确认时不得声称已生成。',
      selected,
    ]
      .filter(Boolean)
      .join('\n');
  }
  const quoteTools = ['operation_quote', 'operation_batch_quote'].filter(name =>
    tools.has(name),
  );
  if (!tools.has('catalog_models') || !quoteTools.length) return selected;
  if (linkCanvasImage && tools.has('operation_quote')) {
    const name = (key: string) =>
      toolNames.find(n => canonicalToolName(n) === key) ?? key;
    return [
      `你负责准备一份单张文生图报价。第 1 步只调用 ${name('catalog_models')}，传空对象 {} 查询可用模型，等待返回。第 2 步从返回结果中选择可用的 model_key 和 params，只调用 ${name('operation_quote')}。${linkCanvasImage === 'verbatim' ? '系统已绑定上轮画布原文，只需填写 model_key 和 params，不填写 prompt。' : '包含完整画面描述 prompt。'}画布联动和确认卡由系统完成。每次只可调用一个工具，不得编造模型或来源。`,
      selected,
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    '本轮如需生成图片或视频，必须先用 catalog_models 按 capability（"video.generate" 或 "image.generate"）和所需 mode（如 text2video / image2video / omni_reference / video_edit / video_extend / text2image / image2image）读取当前项目可用模型、发布版本、参数及 input_roles。根据创作要求、参考素材和预算选择模型、画幅、时长与画质，并严格保留创作者指定的字段。若没有匹配项，说明缺少的能力。',
    '若为图生视频、首尾帧生视频、多参考生视频、视频编辑或延长、图生图，须将项目已归档素材的真实 media_asset_id（可从用户附件、media_list、subject_get 或 canvas_inspect 读取）按模型支持的 role（如 first_frame / last_frame / reference_image / reference_video / subject / reference_audio）填入 media_inputs 数组，严禁伪造 UUID。',
    `使用目录中的模型 Key、可用模式、params 与可选 media_inputs 填写 ${quoteTools.join(' 或 ')}，取得真实报价后再调用 operation_propose 或 operation_batch_propose 供创作者确认。报价成功只代表取得估价，不代表已扣费或已生成。`,
    selected,
  ]
    .filter(Boolean)
    .join('\n');
}
