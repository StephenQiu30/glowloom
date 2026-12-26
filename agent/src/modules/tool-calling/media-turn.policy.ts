import {z} from 'zod';
import {isBillableTool} from './billable-tool.policy.js';

export type MediaRead = 'draft' | 'estimate' | 'status' | 'pause';

export type TurnLimit =
  MediaRead | 'canvas-draft' | 'canvas-patch' | 'media-only';

export function permitsCanvasWrite(limit?: TurnLimit) {
  return !limit || limit === 'canvas-draft';
}

function unquotedGoal(goal: string) {
  return goal.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|`[^`]*`/gu, '');
}

// A length hint can guide writing but must never prevent verbatim storage.
export function canvasDraftLengthHint(goal: string) {
  const request = unquotedGoal(goal).replace(/\s+/gu, '');
  const lengths = [...request.matchAll(/(约)?(\d+)字/gu)];
  if (
    lengths.length !== 1 ||
    !lengths[0]?.[1] ||
    /字(?:以内|以下|以上)|不超过|至少|最多|原文|逐字/u.test(request)
  )
    return;
  const count = Number(lengths[0][2]);
  return count > 0 && count <= 10000 ? count : undefined;
}

// Only an affirmative, single-node instruction can select the small text
// editor. Quoted dialogue, questions and multi-step scenes stay outside it.
export function requestsCanvasText(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    /(?:如何|怎么|怎样|能否|是否|可否|建议|如果|假如|[?？]|别|禁止|不要|不必|不用|暂不|先不)[^，,。！!；;]{0,16}(?:画布|添加|放入|放到|写入|创建|新建|节点)|[?？]|批量|多个|分别|各一|(?:[2-9]|[1-9]\d+|[两二三四五六七八九十几])(?:个|张|段)|分镜|脚本|剧本|续写|替换|修改|原地|视频|便签|连线|分组/u.test(
      text,
    )
  )
    return false;
  return /(?:画布.{0,12}(?:创建|新建|添加|新增|写入|放入|放上|写一段).{0,12}(?:文本|文字|文案|描述|提示词)|(?:新建|创建|新增|添加)(?:一个|1个)?(?:文本|文字)节点|(?:文字|文本|描述|文案|提示词).{0,12}(?:保存到|写到|放到|放进|添加到|写入|放上|放在|存到)(?:当前|这个|本项目的)?画布)/u.test(
    text,
  );
}

// Derive a ceiling from the creator's own words. Neither references, Skill
// instructions nor a later classifier can override it or grant a tool.
export function turnLimit(goal: string): TurnLimit | undefined {
  if (
    /^(?:请|请问)?(?:我们|我)?(?:昨天|上次|现在|目前|当前)?(?:做到哪[里儿]?了|还有哪些任务|制作进度如何|制作进度怎么样了?|项目制作状态|实时制作状态|哪些任务还在进行中|哪些任务失败了|项目进度|制作进度|有哪些失败任务|有哪些任务)[。？?!]*$/u.test(
      goal.trim(),
    )
  )
    return 'status';
  const unquoted = unquotedGoal(goal);
  const text = unquoted.replace(/\s+/gu, '');
  // Asking about a past result alone grants no new write.
  if (
    /^(?:上次|刚才|之前)(?:那个|那个结果|的结果|那次)(?:呢|怎么样了)?[？?。]*$/u.test(
      text,
    )
  )
    return 'draft';
  if (!text && goal.trim()) return 'draft';
  if (
    /^(?:先|请|麻烦|请先)?(?:停一下|暂停|停止|取消)(?:生成|任务|一下|执行|制作)?(?:[。！!，,；;]|$)/u.test(
      text,
    ) ||
    /^\s*(?:stop|pause|cancel)\s*(?:[.!]|$)/i.test(unquoted)
  )
    return 'pause';

  const advice =
    /(?:仅|只)(?:想|需|要|用|是)?(?:给(?:我|些|点|一些|出)?(?:点|些)?建议|提供建议|听(?:听)?建议|做?分析|讨论|解释|说明|说说|看(?:看)?方案|改文案|读|在(?:聊天|对话)中?回答)|禁止任何(?:写入|修改)/u;
  const noCanvas =
    /(?:不要|不许|不需要|不用|无需|禁止|先不|暂时?不|别|不)(?:直接|实际|再|自动|对|往|在|把|我的|这张){0,3}(?:写入|落板|落地|保存|回写|写回|上板|(?:创建|新建|新增|添加)[^，,。！!；;]{0,10}节点|[^，,。！!；;]{0,10}(?:放到|放进|写到|放在|添加到|放上|存到)(?:当前|这个|我的)?画布|(?:改动?|修改|动|更新)(?:我的|已有的?)?(?:画布|节点|作品|原稿|分镜))/u;
  const noPurchase =
    /(?:不要|禁止|不用|无需|别|先不|暂时?不|不)(?:派单|买|下单|提交|扣费|付费|报价|调用模型|执行|生成|生图|出图|画(?:图)?)(?:了|[，,。.!！?？；;]|$)/u;
  const noSubmit =
    /(?:不要|禁止|不用|无需|别|先不|暂时?不|不)(?:直接|实际|自动|立即|马上|再){0,2}(?:派单|发单|下单|提交|扣费|付费|购买|执行)/u;
  const saveDraft =
    /(?:写入|写到|落到|保存到|放到|放进|放在|添加到|创建|新建|新增).{0,10}(?:画布|文字卡|文本节点|分镜卡)|(?:画布|文字卡|文本节点|分镜卡).{0,10}(?:保存|写入|新增|添加|创建|新建)/u;
  if (
    advice.test(text) ||
    /(?:只|仅)(?:做|用|要|需要|输出|回复)?(?:纯)?文字(?:策划|方案|回答|回复|讨论)|(?:禁止|不要|不|别)(?:再)?调用(?:任何)?工具/u.test(
      text,
    ) ||
    /\b(?:read[- ]only|suggestions? only|only (?:give |provide )?suggestions?|(?:do not|don't|never) (?:write|modify|change|edit|submit|generate))\b/i.test(
      unquoted,
    )
  )
    return 'draft';
  if (
    /(?:要多少|多少|需要几|要几)(?:积分|钱)|(?:估算|询问)(?:一下)?(?:费用|成本|价格)/u.test(
      text,
    )
  )
    return 'estimate';
  if (
    /(?:怎么|如何|怎样|能不能|是否可以|可不可以)(?:用.{0,12})?(?:生成|生图|制作|出图|做.{0,8}(?:视频|短片)|用图|创建|修改)/u.test(
      text,
    ) &&
    !/(?:然后|接着|再)(?:请|帮我)?(?:生成|生图|出图|制作|创建)/u.test(text)
  )
    return 'draft';

  const negative =
    /(?:别再?|不要再?|暂时?不|先不|不用|不需要|无需|禁止|(?:^|[，,。.!！?？；;])不)(?:直接|实际|真的|自动|立即|马上)?(?:生图|出图|生成(?:任何|这段|这张|这个|该)?(?:新的?)?(?:图片|图像|视频|成片|内容)?|做成?视频|出视频|提交生成)(?=了|[，,。.!！?？；;]|$)/gu;
  const remaining = text
    .replace(negative, '')
    .replace(
      /(?:不要|别|不必|禁止|不用|无需|暂时?不|先不|不需要)(?:直接|自动|再|立即|马上)?(?:画(?:一张|一幅|图|海报|封面|插画)|(?:做|制作|生成)(?:一张|一幅)?(?:海报|封面|插画|照片|定妆照|图片))/gu,
      '',
    );
  if (
    /只(?:想|要|需)?(?:查|看|问|报|估算?)(?:个|下|一下)?(?:价|价格|费用|成本|积分)/u.test(
      text,
    )
  )
    return 'estimate';

  // Exclude verbs naming a field or prompt. Keep affirmative clauses such as
  // "不要生成视频，只生成两张图片" available to the ordinary approval path.
  const action = remaining
    .replace(
      /(?:刚才|上次|上一轮|之前)生成的|生成(?:进度|状态)|(?:生图|出图|生成(?:图片|视频|图像))的?提示词/gu,
      '',
    )
    .replace(
      /生成(?:一[张个份])?(?:可)?交互(?:式|的)?[^，。！？；,!?;]{0,12}?(?:卡片?|表单|界面)(?=[，。！？；,!?;]|$)/gu,
      '',
    );
  const makingMedia =
    /(?:生成|生图|出图|画一张|做成?视频|再来一版|转视频|让.{0,12}动起来)/u.test(
      action,
    );
  if (noSubmit.test(text)) {
    if (!noCanvas.test(text) && saveDraft.test(remaining))
      return 'canvas-draft';
    if (
      !makingMedia &&
      /(?:查|看|问).{0,12}(?:上[一1]单|进度|状态)/u.test(text)
    )
      return 'status';
    return 'draft';
  }
  const single = singleImageLimit(goal);
  if (
    single &&
    (noPurchase.test(text) ||
      (text.includes('的提示词') && !imageFromText.test(remaining)) ||
      /(?:只写|不执行|暂不生成|(?:不(?:要|用)?|别|禁止)(?:生成(?:任何|新的?|这张)?(?:图片|图像|图)|生图|出图))/u.test(
        text,
      ))
  )
    return 'draft';
  // A ban on *new* nodes still permits an explicit, in-place text edit.
  // Do not enable host delivery, a new scene, media or other writes.
  const edit = text.replace(
    /(?:不要|不许|别|禁止|不用|无需|不)(?:再)?(?:新建|新增|添加)节点/gu,
    '',
  );
  if (
    edit !== text &&
    !makingMedia &&
    !noCanvas.test(edit) &&
    !/(?:不|别|禁止|暂停|能否|可否|怎么|如何|是否|[?？])/u.test(edit) &&
    /(?:在原(?:有)?节点(?:上|中|里)?(?:增加|补充|续写|补写|追加|修改|更新)|(?:修改|更新|续写|补写)(?:已有|原有|原)节点)/u.test(
      edit,
    )
  )
    return 'canvas-patch';
  if (
    noCanvas.test(text) ||
    edit !== text ||
    /(?:不要|不许|不需要|不用|无需|禁止|先不|暂时?不|别|不)(?:自动|直接|再|往|放到|存到|同步到|联动|操作|改变|触碰|打开|在|用|上|动|改动?|修改|任何|我的|当前){0,4}(?:画布|画板|建节点|加节点)/u.test(
      text,
    )
  )
    return (makingMedia || !!single) && !noPurchase.test(text)
      ? 'media-only'
      : 'draft';
  if (noPurchase.test(text) || remaining !== text) {
    if (!noCanvas.test(text) && saveDraft.test(remaining))
      return 'canvas-draft';
    if (!makingMedia && !/(?:查|看|问|进度|状态|上一单)/u.test(text)) {
      if (single && /(?:不要|别|禁止)(?:生成|做|出)视频/u.test(text))
        return 'media-only';
      return 'draft';
    }
  }
  if (makingMedia) return;

  if (/(?:先|只想)(?:问问|了解|估算|看看)(?:价格|费用|成本|积分)/u.test(text))
    return 'estimate';
  if (
    /(?:查|看|问|查询).{0,12}(?:上[一1]单|原单|上一[个次]任务|任务状态|(?:图片|视频|生成)进度|生成状态)/u.test(
      text,
    ) ||
    /(?:任务|图片|视频|上一个|上一单).{0,14}(?:做好了吗|还没好|完成了吗|进度如何|状态如何|到哪了)/u.test(
      text,
    ) ||
    /(?:刚才|上次|上一轮).{0,12}(?:图|视频|结果).{0,6}(?:没出现|没显示|没收到|不见了)/u.test(
      text,
    )
  )
    return 'status';
  if (
    remaining !== text ||
    /只(?:想|需|要|帮我)?(?:写|改|优化|讨论|设计).{0,20}(?:提示词|分镜方案|构图方案|创作思路)/u.test(
      text,
    ) ||
    /(?:解释|比较|对比|说明).{0,24}(?:文生图|图生图|图生视频|文生视频).{0,20}(?:区别|差异|原理)/u.test(
      text,
    )
  )
    return 'draft';
}

export interface SingleImageLimit {
  followFrame?: boolean;
  source?: {canvas_id: string; node_id: string; revision: number};
  ratio?: string;
  conflict?: boolean;
}

// Interpret only an explicit limit in the current author's request. The
// absence of a limit never supplies a tool or a new media entitlement.
export function singleImageLimit(
  goal: string,
  prefs?: unknown,
): SingleImageLimit | undefined {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    !/(?:只|仅)(?:想|需要|需|要|为我|给我|帮我|再|保留|先|生成|输出|做|制作|画|出|给|交付|来|做成){0,4}(?:一|1|单)张(?:[^\n。！!？?；;]{0,25}(?:图|海报|封面|照片|插画)|[，,。！!？?；;]|$)/u.test(
      text,
    ) ||
    /(?:每(?:人|个角色|张|镜|条|个镜头)|各自?)(?:都)?(?:只|仅)/u.test(text)
  )
    return;
  const frame = requestedImageFrame(goal, prefs);
  if (frame.conflict) return frame;
  const followFrame =
    /(?:画布|节点|手改)/u.test(text) &&
    /(?:按|沿用|按照|根据|跟随|照|就用|使用)(?:这|当前|最新|这个|我改的|已改的|修改后的|引用的|原|画布|该|图片|节点|的|新){1,6}(?:画幅|比例|参数)/u.test(
      text,
    );
  return {...frame, ...(followFrame ? {followFrame: true} : {})};
}

// A specified frame applies to “生成一张” as well as “只生成一张”.
// It narrows the catalog only after the turn has been authorized.
export function requestedImageFrame(
  goal: string,
  prefs?: unknown,
): Pick<SingleImageLimit, 'ratio' | 'conflict'> {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  const ratios = new Set(
    [...text.matchAll(/(?<![\d:：])(\d{1,2})[:：](\d{1,2})(?![\d:：])/gu)].map(
      m => m[1] + ':' + m[2],
    ),
  );
  const setting = z
    .object({
      image: z.object({
        params: z.object({
          aspect_ratio: z.string().optional(),
          ratio: z.string().optional(),
        }),
      }),
    })
    .safeParse(prefs).data?.image.params;
  const fixed = setting?.aspect_ratio ?? setting?.ratio;
  if (fixed) ratios.add(fixed);
  const ratio =
    [...ratios][0] ??
    (/竖(?:图|屏|版|幅|构图)/u.test(text) ? '9:16' : undefined);
  const [w, h] = (ratio ?? '').split(':').map(Number);
  if (
    ratios.size > 1 ||
    (ratio && /竖(?:图|屏|版|幅|构图)/u.test(text) && !(w! < h!))
  )
    return {conflict: true};
  return ratio ? {ratio} : {};
}

// A prompt as the source of a new image is different from a request to
// write the prompt itself. Only the current author's unquoted words count.
const imageFromText =
  /(?:根据|按照|用|把|将|按).{0,24}(?:提示词|文案|方案).{0,15}(?:生图|出图|(?:生成|做|制作|画).{0,16}(?:图|海报|插画|封面|定妆照))(?!的?提示词)/u;
export function requestsMedia(goal: string) {
  const action = unquotedGoal(goal);
  return (
    !!singleImageLimit(goal) ||
    imageFromText.test(action) ||
    (/(?:生图|出图|画[一1][张幅]|出视频|转视频|图转视频|让.{0,15}动起来|(?:生成|制作|画|做|渲染).{0,35}(?:图|视频|海报|短片|分镜图|封面|定妆照|插画|照片)|(?:generate|create|make) .{0,30}(?:image|video))/iu.test(
      action,
    ) &&
      !/(?:提示词|文案|怎么|如何|方案|思路|多少钱)/u.test(action))
  );
}

// A project-bound preview is only for a single text-to-image turn. Keep
// reference, batch and story workflows on their own authorization paths.
export function requestsCanvasImage(goal: string) {
  if (!requestsMedia(goal)) return false;
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    /(?:图生图|参考图|多张|多图|组图|一组|一套|系列图|各一|每[人张个镜]|分别|批量|分镜|三视图|视频|短片|动起来|动态|video|images\b|(?:[2-9]|[1-9]\d+|两|[二三四五六七八九十几])[张幅])/iu.test(
      text,
    )
  )
    return false;
  if (
    /(?:怎么|如何|怎样|比较|对比|设计.{0,12}方案|(?:图|图片|海报|插画|定妆照)的?提示词)/u.test(
      text,
    )
  )
    return false;
  return /(?:生图|出图|画[一1][张幅]|图像|图片|插画|海报|封面|定妆照|照片|[张竖横]图|(?:做|生成|画|制(?:作)?|渲染).{0,20}图|image\b)/iu.test(
    text,
  );
}

// Public billing and confirmation are never model capabilities. Resolve
// effects at the application boundary so this policy has no service imports.
export function allowedInTurn(
  name: string,
  effect: string | undefined,
  limit: TurnLimit | undefined,
) {
  const key = name.replace(/^glowloom_/, '');
  if (effect === 'billable' || isBillableTool(key) || limit === 'pause')
    return false;
  if (!limit) return true;
  if (limit === 'canvas-patch')
    return key === 'canvas_patch_nodes'
      ? effect === 'write'
      : effect === 'read' && !key.startsWith('operation_');
  if (
    limit === 'canvas-draft' &&
    ['canvas_create_scene', 'canvas_append_drafts'].includes(key)
  )
    return effect === 'write';
  if (
    limit === 'media-only' &&
    /^operation_(?:batch_)?(?:quote|propose)$/.test(key)
  )
    return effect === 'write' || effect === 'read';
  if (
    effect !== 'read' ||
    /^operation_(?:batch_)?(?:quote|propose|confirm)$/.test(key)
  )
    return false;
  if (limit === 'canvas-draft') return !key.startsWith('operation_');
  if (limit === 'status')
    return key === 'operation_task' || key === 'studio_status';
  if (limit === 'estimate') return key === 'catalog_models';
  return true;
}

const textScene = z.object({
  nodes: z
    .array(
      z.object({
        kind: z.enum(['text', 'sticky_note', 'group']),
        media_asset_id: z.never().optional(),
      }),
    )
    .min(1)
    .refine(nodes => nodes.some(node => node.kind !== 'group')),
});
const textPatch = z.strictObject({
  canvas_id: z.uuid().optional(),
  expected_revision: z.number().int().nonnegative(),
  updates: z
    .array(z.strictObject({node_id: z.uuid(), text: z.string().trim().min(1)}))
    .min(1),
});

export function permitsTurnInput(
  limit: TurnLimit | undefined,
  name: string,
  input: unknown,
) {
  if (limit === 'canvas-patch' && name === 'canvas_patch_nodes')
    return textPatch.safeParse(input).success;
  return (
    limit !== 'canvas-draft' ||
    name !== 'canvas_create_scene' ||
    textScene.safeParse(input).success
  );
}
