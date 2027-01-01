import {positiveNumber} from '@/modules/tool-calling/positive-quantity.helper.js';
import {z} from 'zod';
import {
  canonicalToolName,
  isBillableTool,
} from '@/modules/tool-calling/tool-capability.policy.js';

const preference = z.strictObject({
  model_key: z.string().min(1).max(200).optional(),
  release_id: z.uuid().optional(),
  params: z.record(z.string(), z.string().min(1).max(200)).optional(),
});
export const mediaPreferences = z.strictObject({
  image: preference.optional(),
  video: preference.optional(),
});

export type MediaRead = 'draft' | 'estimate' | 'status' | 'pause';

export type TurnLimit =
  MediaRead | 'canvas-draft' | 'canvas-patch' | 'media-only';

export const explicitTurnModeSchema = z.enum([
  'direct-text',
  'draft',
  'estimate',
  'status',
  'pause',
  'canvas-draft',
  'canvas-patch',
  'media-only',
  'unrestricted',
]);
export type ExplicitTurnMode = z.infer<typeof explicitTurnModeSchema>;

export function parseExplicitTurnMode(
  raw: unknown,
): ExplicitTurnMode | undefined {
  const parsed = explicitTurnModeSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Resolves the turn's capability limit. When Go/Frontend supplies an explicit
 * structured `manifest.turn_mode`, it takes precedence over natural-language
 * regex classification so UI-driven workflows do not rely on Chinese phrasing heuristics.
 */
export function resolveTurnLimit(
  explicitMode: ExplicitTurnMode | undefined,
  goal: string,
  studioDraft = false,
): TurnLimit | undefined {
  if (explicitMode === 'unrestricted') return undefined;
  if (explicitMode === 'direct-text') return 'draft';
  if (explicitMode !== undefined) return explicitMode;
  return turnLimit(goal, studioDraft);
}

export function permitsCanvasWrite(limit?: TurnLimit) {
  return !limit || limit === 'canvas-draft';
}

function unquotedGoal(goal: string) {
  return goal.replace(
    /“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'|`[^`]*`/gu,
    '',
  );
}

// A pinned target alone cannot authorize a quote for a discussion or a
// rewritten task. This host path only handles the single-sheet preset.
export function singleTurnaroundRequest(goal: string) {
  return /^(?:请)?(?:为)?生成一张(?:正面、侧面、背面并排的)?角色三视图[。.!！]?$/u.test(
    unquotedGoal(goal).replace(/\s+/gu, ''),
  );
}

function plainTextRequest(text: string) {
  return /纯文本|纯文字|文字回复|(?:只|仅)(?:要|需|用|给我|发|给|写|输出|回复|返回)?(?:文字|文本|正文)|markdown/iu.test(
    text,
  );
}

const externalAction =
  /配音|朗读|音频|录音|合成|制作|剪辑|插入|上传|发送|发给|导入|文档|文件|打开|下载|删除|同步|授权|审批/u;

// An explicit shot selection supplies the subject of an in-chat question.
// Only the new author text can request an action beyond this discussion.
export function requestsShotDiscussion(goal: string) {
  const text = unquotedGoal(goal).trim();
  return (
    !!text &&
    !externalAction.test(text) &&
    !requestsMedia(text) &&
    !requestsCreativeChoice(text) &&
    !/生成|查找|最新|调研|画图|生图|渲染|写入|新建|替换节点|出片|记住|偏好|费用|积分|退款|状态|\b(?:web|search|tool|canvas|generate)\b/iu.test(
      text,
    )
  );
}

// A sentence count can specify the entire deliverable. Keep compound requests
// on the tool path unless the trailing clauses only constrain the wording.
function requestsShortCopy(task: string) {
  if (externalAction.test(task)) return false;
  const clauses = task.replace(/[。！!]$/u, '').split(/[，,]/u);
  if (
    /^(?:请)?(?:沿用|接着|根据|按照|用)(?:上面|上述|上文|前文|刚才)/u.test(
      clauses[0] ?? '',
    ) &&
    clauses.length > 1 &&
    !/写|创作/u.test(clauses[0] ?? '')
  )
    clauses.shift();
  const writing =
    /(?:写|创作)(?:成|为)?[一二两三四五六七八九十\d]+句[^，,。！？!?；;]{0,32}(?:旁白|台词|独白|对白|开场白|广告语|文案|诗句)$/u;
  return (
    writing.test(clauses.shift() ?? '') &&
    clauses.every(clause =>
      /^(?:(?:最多|不超|不超过|限)[一二两三四五六七八九十百零\d]+字|(?:必须|要|请)?(?:带上|保留|包含)[^。；;！!]{1,16})$/u.test(
        clause,
      ),
    )
  );
}

// Offer one workable split only when a single total and an exact count
// are explicit. A per-shot duration, range or dialogue is not a total.
function durationSplit(text: string) {
  if (text.split('秒').length !== 2) return;
  const total =
    /(?:^|[，,。；;！!]|(?:总时长|总长|片长|全长|共计?|合计)(?:是|为|[：:])?)([一二两三四五六七八九十\d]+)秒(?:钟)?(?=$|[，,。；;！!])/u.exec(
      text,
    );
  const count = requestedShotCount(text);
  if (!total || !count || count < 2 || count > 20) return;
  const seconds = positiveNumber(total[1]!);
  if (!Number.isSafeInteger(seconds) || seconds < count) return;
  return Array.from(
    {length: count},
    (_, i) => Math.floor(seconds / count) + Number(i < seconds % count),
  );
}

// Display preferences only. This neither grants a write nor removes tools.
export function chatShotFormat(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    /^关于(?:片段[\p{L}\d.-]{1,8}的)?分镜[S#]?\d{1,4}(?:[.-]\d{1,3})?[，,]/iu.test(
      text,
    ) &&
    /(?:只|仅)(?:写|要|给我?|回复|返回|输出)(?:这|一)句(?:话)?[。!！]?$/u.test(
      text,
    ) &&
    !/[?？]|表格|分镜表|每镜|画布|生成|工具|json/iu.test(text)
  )
    return {kind: 'sentence'} as const;
  if (
    /分镜表|镜头表/u.test(text) &&
    /(?:只|仅)在(?:对话|聊天)|(?:不|不要|无需|不用)(?:创建|新建|写入|打开|使用)?画布/u.test(
      text,
    ) &&
    !/(?:不要|不想|不需|不用|禁止|别|无需|去掉|省略)[^，,。！!；;]{0,12}(?:分镜表|镜头表|表格|表头|分隔行|markdown)/iu.test(
      text,
    ) &&
    !/[?？]|如何|怎么|什么是|教我|讲解|介绍|评价|示例|举例|解释|翻译|原样|纯文本|逐字|列表|json|csv|yaml|html|xml|只给一句|生成(?:图片|视频)|报价|导出|意图书|提示词|(?:另外|再|还要|然后)(?:给|写|附|输出)/iu.test(
      text,
    )
  )
    return {
      kind: 'table',
      director: /摄影角度|叙事目的/u.test(text),
      durations: durationSplit(text),
    } as const;
}

export function roleRewriteHint(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    !/(?:改成|改为|换成|换为|调整成|调整为)[^，,。！!；;]{0,20}(?:独白|第一人称)/u.test(
      text,
    ) ||
    /不要|不想|不许|不需|不用|不能|不得|禁止|避免|别用|去掉|省略|隐去|不出现|第二人称|第三人称/u.test(
      text,
    )
  )
    return;
  // Only suggest a second subject when the writer asks for a named pair.
  if (
    /(?:两|2)句独白/u.test(text) &&
    /(?:保留|沿用|带上)[^，,。！!；;]{0,8}名/u.test(text) &&
    !/开头|句首|主语|句式|排比|重复|换行|分行|一行|第二句|首句|末句|原样|格式/u.test(
      text,
    )
  )
    return '用手边的工具体现身份。首句用“我”，次句以专名开头。分行。';
  return '用“我”自述，以手上的动作体现角色。';
}

// Recall is limited to a single question about the preceding exchange.
// Never drop tools for a lookup, a quoted instruction or a second action.
function requestsChatRecall(text: string) {
  return (
    /^(?:请问|请告诉我)?(?:刚才|刚刚|上文|前文|上面|前面|上一轮|上一条|这段对话)(?:中|里)?(?:提到|说到|出现)?的?[\p{L}\d]{1,16}(?:叫什么(?:名字|名称)?|名字是什么|名称是什么|是哪里|是哪儿)(?:来着)?[？?，,。]?(?:(?:只|仅)(?:给我?|回答|返回|回复)(?:完整的?)?[\p{L}]{0,4}名(?:字|称)?)?[。！!]?$/u.test(
      text,
    ) &&
    !/图|视频|音频|音乐|语音|任务|工作流|模型|文档|文件|订单|记录|账号|团队|权限|知识库|设定|读取|获取|打开|查询|搜索|检索|生成|调用|价格|积分|报价|审批/u.test(
      text,
    )
  );
}

// Suppress tool definitions only when the creator's own request can be
// satisfied from this conversation. Ambiguous work keeps the normal tools.
export function requestsDirectText(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  const task = text.replace(
    /(?:不必|不用|不要|无需|无须|不需要)(?:创建|新建|读取|访问|写入|使用|调用)(?:任何|新的?)?(?:节点|画布|项目|工具)(?:或(?:创建|新建|读取|访问|写入|使用|调用)(?:节点|画布|项目|工具))?/gu,
    '',
  );
  // A bare “改成” can also request an edit to a stored object. Only accept
  // an explicit reference to prose in this chat and a text-only reply.
  const rewrite =
    /^(?:请|帮我|再)*(?:把|将)?(?:这|上面|前面|刚才|上|前)的?[一二两三四五六七八九十几0-9]{0,3}(?:句|段|行)(?:话|文字|文案|旁白|台词)?(?:改|换|合并|压缩|精简|缩短|调整)(?:成|为|至)/u.test(
      task,
    ) &&
    plainTextRequest(task) &&
    !/视频|图像|图片|海报|短片|语音|音乐|时间线/u.test(task);
  const recall = goal.replace(/\s+/gu, '') === task && requestsChatRecall(task);
  if (
    externalAction.test(task) ||
    (!recall &&
      (/[?？]/u.test(task) ||
        (!rewrite && !/(?:写|创作|润色|翻译|改编)/u.test(task)))) ||
    /[@/]|项目|画布|节点|剧本|分镜|第.{1,5}集|原文|事实|依据|参考|引用|资料|附件|链接|素材|工作室|查|联网|上网|搜索|调研|从网上|最新|专家|委派|技能|助理|工具|选项|让我选|表单|交互|记住|偏好|保存|发布|导出|生成图|生成视频|上次的|mcp|skill|agent|web/iu.test(
      task,
    ) ||
    requestsMedia(goal) ||
    requestsStoryboard(goal) ||
    requestsCreativeChoice(goal)
  )
    return false;
  return (
    recall ||
    plainTextRequest(task) ||
    requestsShortCopy(task) ||
    /^(?:请|帮我|给我|麻烦|直接|试着|再)*(?:写|创作|编写)(?:一|个|篇|段|首).{0,70}(?:故事|短篇|散文|诗|小说|独白|童话)[。！!]*$/u.test(
      task,
    )
  );
}

export function requestsCreativeChoice(goal: string, studio = false) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  return (
    !requestsMedia(goal) &&
    !requestsStoryboard(goal) &&
    !plainTextRequest(text) &&
    !/(?:不要|不用|禁止|只给文字|代码|原文|台词[：:]|支付|授权|审批|扣费)/u.test(
      text,
    ) &&
    (studio ||
      /(?:让我选|供我选|我来选|我想选|可选方案|提供选项|给我选项|(?:可交互|交互式?)(?:表单|界面|选项|控件|组件)|单选题|多选题)/u.test(
        text,
      ))
  );
}

// Only specialize an explicit single choice. Leave compound forms, ranges,
// multiple selections and ambiguous counts to the full set of controls.
export function singleChoiceSize(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    !/让我选|供我选|我来选|我想选|单选/u.test(text) ||
    /多选|表单|滑块|滑杆|范围|输入框|分别|每[个道题项]|至少|最多|左右|[一二两三四五六七八九十\d](?:个|种|版|套|条|项)?[至到~～–-][一二两三四五六七八九十\d]/u.test(
      text.replace(/每个选项/gu, ''),
    )
  )
    return;
  const counts = [
    ...text.matchAll(
      /([一二两三四五六七八九十百\d]+)(?:个|种|版|套|条|项)(?!字|人|角色|镜头|分镜)/gu,
    ),
  ]
    .map(match => positiveNumber(match[1]!))
    .filter(value => value !== 1);
  const size = counts[0];
  return counts.length === 1 && size && size >= 2 && size <= 8
    ? size
    : undefined;
}

// For a self-contained preference question the host can resolve a pinned
// shot itself. Don't send business tool schemas to the model for that choice.
export function requestsDirectChoice(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  return (
    /开头|结尾|方向|基调|色调|动作|构图|情绪|氛围|对白|台词|风格|走向|视角|创意/u.test(
      text,
    ) &&
    !/查|联网|上网|搜索|资料|依据|调研|项目|剧本|素材|附件|链接|最新|专家|委派|技能|工具|模型|记住|设置|制作|报价|估价|任务|保存|写入|添加|发布|导出|改成|创建|工作流|mcp|agent|skill|web/iu.test(
      text,
    ) &&
    requestsCreativeChoice(goal) &&
    !!singleChoiceSize(goal)
  );
}

// A standalone ban on rendering does not cancel a written shot list.
// Keep mixed requests and all canvas/tool restrictions for the normal checks.
function storyboardInstruction(goal: string) {
  const instruction = unquotedGoal(goal);
  if (!/(?:分镜|镜头|[一二两三四五六七八九十百几\d]\s*镜)/u.test(instruction))
    return instruction;
  return instruction.replace(
    /(^|[，,。！!；;])\s*(?:请)?(?:不要|禁止|无需|不用|别|不)(?:生成(?:任何)?(?:图片|图像|视频|音频|媒体)(?:[、或和及与](?:图片|图像|视频|音频))*|调用媒体生成工具)\s*(?=$|[，,。！!；;])/gu,
    '$1',
  );
}

function storyboardGoal(instruction: string) {
  return instruction
    .replace(/\s+/gu, '')
    .replace(/拆(?:分|解)(?:成|为)/gu, '拆成')
    .replace(/(?:改编|改写|转换?|做|写)(?:成|为)/gu, '生成');
}

export function storyboardDiscussion(goal: string) {
  const instruction = storyboardInstruction(goal);
  const text = storyboardGoal(instruction);
  return (
    !permitsCanvasWrite(turnLimit(goal)) ||
    requestsMedia(instruction) ||
    plainTextRequest(text) ||
    /(?:不|别|无需|禁止).{0,12}(?:画布|节点)/u.test(text) ||
    /(?:他|她|对方|有人)(?:说|让|要|请|建议)[^。！?？；]{0,12}(?:拆|生成|创作|制作|设计|写|做)/u.test(
      text,
    ) ||
    /(?:不要|不用|不想|不许|不必|没让|没有让|别[把将让给再帮为]|勿|无需|禁止)[^。！？；!?;]{0,64}(?:拆|生成|创作|制作|设计|写|做|上画布)/u.test(
      text,
    ) ||
    /(?:不|别)(?:要|必|用|需|许|再|直接|自动|帮我|给我|现在|先)*(?:拆|生成|创作|制作|设计|写|做|上画布)/u.test(
      text,
    ) ||
    /[?？]|如何|怎么|怎样|为什么|能否|可否|能不能|如果|假如|是否|建议|讨论|介绍|分析|评价|示例|讲解|解释|打分|检查|修改|替换|续写|改成|禁止|不用|不需|先不|暂不|别再|仅在|只在|只要文本|仅文字|纯文本|分镜图|分镜前|分镜后|分镜的/u.test(
      text,
    )
  );
}

// A command can narrow an already authorized canvas turn to its frozen
// storyboard skill. Quoted scripts, questions and follow-up edits cannot.
export function requestsStoryboard(goal: string) {
  if (storyboardDiscussion(goal)) return false;
  const text = storyboardGoal(storyboardInstruction(goal));
  if (/^(?:剧本|原文|台词|对白)[：:]|不要/u.test(text)) return false;
  return /(?:拆(?:解|出|成|为)?|生成|创作|制作|设计|写出?|做)(?:(?:[一二两三四五六七八九十百几\d]+(?:个|组|份|张|镜|段)?)?(?:(?:文字|文本)?分镜(?:脚本|表|头脚本)?|镜头表?)|[一二两三四五六七八九十百几\d]+镜)(?=$|[，,。：:！!；;]|并|放|按|用|每|写|共|总)/u.test(
    text,
  );
}

// Only an unambiguous total is a delivery constraint. An ordinal, a range
// or quoted material does not set how many nodes the author requested.
export function requestedShotCount(goal: string) {
  const text = storyboardGoal(storyboardInstruction(goal));
  if (
    /(?:每[场集段]|左右|大约|大概|至少|最多|不超过|以上|以下|备选|分别)/u.test(
      text,
    )
  )
    return;
  const matches = [
    ...text.matchAll(
      /(?:^|[，,。：:！!；;]|拆(?:解|出|成|为)?|生成|创作|制作|设计|写出?|做|总共|共计?|总计|需要|给我)([一二两三四五六七八九十百\d]+)(?:个)?(?:(?:文字|文本)?分镜(?:头)?|镜头|镜)(?=$|[，,。：:！!；;]|分镜|并|表|脚本|按|用|每)/gu,
    ),
  ];
  if (matches.length !== 1) return;
  const count = matches[0]![1]!;
  const n = positiveNumber(count);
  if (n > 0 && Number.isSafeInteger(n)) return n;
}

// Only a single, unambiguous instruction constrains a dialogue edit. The
// quoted text is material, and character names are not spoken content.
export function dialogueLength(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (
    /不要|别用|不用|禁止|不必|至少|以上|左右|大概|大约|约(?=用|[一二两三四五六七八九十\d])|或|还是|分别|[?？]|含标点/u.test(
      text,
    )
  )
    return;
  const limits = [
    ...text.matchAll(
      /(最多|至多|不超过|恰好|正好|改为|改成|写成|换成|用|限定|限制在|控制在)?([一二两三四五六七八九十\d]+)个?字(以内|之内)?/gu,
    ),
  ];
  const match = limits[0];
  if (limits.length !== 1 || !match || (!match[1] && !match[3])) return;
  const count = positiveNumber(match[2]!);
  if (count < 1 || count > 500) return;
  return {
    count,
    maximum:
      !!match[3] || /最多|至多|不超过|限制在|控制在/u.test(match[1] ?? ''),
  };
}

// An explicit single framing edit is verifiable. Free-form camera notes,
// compound changes, alternatives and other fields stay open to the author.
export function requestedFraming(goal: string) {
  const text = unquotedGoal(goal).replace(/\s+/gu, '');
  if (/不要|别改|不想|不用|不必|禁止|勿|或者|分别|[?？]/u.test(text)) return;
  const matches = [
    ...text.matchAll(
      /(?:^|(?:改|换|调|调整|设|替换)(?:成|为)|景别为)(大远景|远景|大全景|全景|中全景|中景|中近景|近景|特写|大特写)(?=$|[，,。!！;；])/gu,
    ),
  ];
  return matches.length === 1 ? matches[0]?.[1] : undefined;
}

// Pin only explicit, numbered lines from the author's own words. Quoted
// signs, background text and indirect descriptions are not dialogue locks.
export function requestedShotDialogue(goal: string) {
  const lines: {position: number; text: string; repeated?: true}[] = [];
  const repeated =
    /重复|反复|同一句|回声|呼应|贯穿|齐声|一齐说|再说|都说|各说|每镜|每个镜头|都要|全程/u.test(
      unquotedGoal(goal),
    );
  const pattern =
    /(?:^|[，,。!！?？;；\n])\s*第\s*([一二两三四五六七八九十百\d]{1,4})\s*(?:个)?(?:分镜|镜头|镜)\s*[，,：:]?\s*(?:(?:必须|请|要)?(?:保留原话|保留原句|原话|台词|对白)|(?:他|她|[\p{Script=Han}]{1,8})?(?:说|说道|低语|喊道))\s*[：:]?\s*(?:“([^”\n]+)”|「([^」\n]+)」|"([^"\n]+)")/gu;
  for (const match of goal.matchAll(pattern)) {
    const prefix = match[0].split(/[“「"]/u, 1)[0]!;
    if (/[不未别没禁改换]|例如|假设|不要/u.test(prefix)) continue;
    const position = positiveNumber(match[1]!);
    const text = (match[2] ?? match[3] ?? match[4])?.trim();
    if (text && position > 0 && position <= 100)
      lines.push({
        position,
        text,
        ...(repeated || goal.indexOf(text) !== goal.lastIndexOf(text)
          ? {repeated: true}
          : {}),
      });
  }
  return lines;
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

// Studio creators can ask for a finished, single written asset without
// naming an editor. Form labels, quoted lines and requests for ideas do
// not authorize the writer. The turn ceiling below still applies.
function studioWritingRequest(goal: string) {
  const unquoted = unquotedGoal(goal).trim();
  const answer = /^[^：:\n]{1,80}[：:]/u;
  // StudioReply can prefix the answers with a model-written heading.
  // Neither that heading nor the answer labels grant a write.
  const text = unquoted
    .split(/\r?\n/u)
    .filter(
      (line, i, lines) =>
        !answer.test(line) && !(i === 0 && answer.test(lines[1] ?? '')),
    )
    .join('。')
    .replace(/\s+/gu, '');
  if (
    /(?:如果|假如|教我|举例|示例|能否|怎么|如何|是否|[?？]|讨论|建议|聊聊|挑一挑|选完|考虑|再决定|备选|选项|只在(?:聊天|对话)|只(?:用|给|要)?(?:纯)?文字回答|不用工具|批量|分别|各一|多个|多份|[2-9二两三四五六七八九十几](?:份|版|个)|剧本|脚本|分镜|修改|替换|选一|让我选|只要文字|只给文字|只给正文)/u.test(
      text,
    ) ||
    /(?:先不|暂时?不|不要|不许|不用|不必|别|禁止|无需|不想|不能|不需要)[^，。！,!；;]{0,16}(?:写|创作|整理|保存|画布|节点|定稿|成稿)/u.test(
      unquoted.replace(/\s+/gu, ''),
    )
  )
    return;
  return text;
}

export function requestsStudioContinuation(goal: string) {
  const text = studioWritingRequest(goal);
  return (
    !!text &&
    !/(?:重新|重写|改写|改成|替换|翻译|润色|另写|另外|从头|多段|几段|[2-9二两三四五六七八九十](?:段|场|篇)|选择|联网|查找|查询|设定稿|定妆稿|小传|文档|文件|附件|生图|出图|画布|节点|新建|删除|参考图|工具|搜索|视频|直接发布)/u.test(
      text,
    ) &&
    /(?:^|[，。！；,!;])(?:请|帮我|给我|麻烦|请你|就|再|沿着刚才的情节|按这个方向){0,3}(?:接着(?:往下)?写|继续(?:往下)?写|往下写|续写)(?=$|[，,。！!；;]|一段|一点|下去|后面|下文|剧情|这段|这场|这个故事|上文|上一段|上段|刚才|约?\d+字)/u.test(
      text,
    )
  );
}

export function studioDraftTitle(goal: string): string | undefined {
  const text = studioWritingRequest(goal);
  if (!text || /续写|接着写|往下写|继续写/u.test(text)) return;
  const assets = text.match(
    /(?:定妆(?:设计)?稿|人物小传|角色小传|角色(?:设定|设计)稿|造型稿|场景设定稿|第[一1]场戏|开场戏)/gu,
  );
  if (assets?.length !== 1) return;
  if (
    assets[0]!.endsWith('场戏') &&
    /(?:灵感|参考|示范|样例|提示词|思路|大纲|提纲|方向让|方案让|两场|[二三四五六七八九十几2-9]场|多场|下一场|第二场)/u.test(
      text,
    )
  )
    return;
  const before = text.slice(0, text.indexOf(assets[0]!));
  if (
    /(?:写(?:好|出|成)?|整理成|创作|完成|拟(?:好|出)?|撰写|定稿为)[^。，；！,;!]{0,20}$/u.test(
      before,
    )
  )
    return assets[0];
}

// Derive a ceiling from the creator's own words. Neither references, Skill
// instructions nor a later classifier can override it or grant a tool.
export function turnLimit(
  goal: string,
  studioDraft = false,
): TurnLimit | undefined {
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
    /(?:别再?|不要再?|暂时?不|先不|不用|不需要|无需|禁止|(?:^|[，,。.!！?？；;])不)(?:直接|实际|真的|自动|立即|马上|给我|为我|帮我){0,2}(?:生图|出图|生成(?:任何|这段|这张|这个|该)?(?:新的?)?(?:内容|(?:图片|图像|视频|音频|成片|剧照)(?:[、和或及](?:图片|图像|视频|音频|成片|剧照)){0,5})?|做成?视频|出视频|提交生成)(?=了|[，,。.!！?？；;]|$)/gu;
  // A blanket ban on media applies to a pending sheet or image too.
  if (
    /(?:别再?|不要再?|暂时?不|先不|不用|不需要|无需|禁止|(?:^|[，,。.!！?？；;])不)(?:直接|实际|自动|立即|马上){0,2}生成(?:任何)?(?:新的?)?媒体(?:内容|资源|素材|文件)?(?=了|[，,。.!！?？；;]|$)/u.test(
      text,
    )
  )
    return 'draft';
  const remaining = text
    .replace(negative, '')
    .replace(
      /(?:不要|别|不必|禁止|不用|无需|暂时?不|先不|不需要)(?:直接|自动|再|立即|马上|给我|帮我|为我){0,2}(?:画(?:一张|一幅|图|海报|封面|插画)|(?:做|制作|生成)(?:[一1][张幅])?(?:竖版|横版|竖屏|横屏|竖构图|横构图)?(?:海报|封面|插画|照片|定妆照|剧照|图片))/gu,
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
    if (
      !noCanvas.test(text) &&
      (saveDraft.test(remaining) || (studioDraft && !makingMedia))
    )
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
    if (
      !noCanvas.test(text) &&
      (saveDraft.test(remaining) || (studioDraft && !makingMedia))
    )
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
  orientation?: 'portrait' | 'landscape';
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
    !/(?:只|仅)(?:想|需要|需|要|为我|给我|帮我|再|保留|先|生成|输出|做|制作|画|出|给|交付|来|做成){0,4}(?:一|1|单)张(?:[^\n。！!？?；;]{0,25}(?:图|海报|封面|照片|剧照|插画)|[，,。！!？?；;]|$)/u.test(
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
  catalogOrientation = false,
): Pick<SingleImageLimit, 'ratio' | 'orientation' | 'conflict'> {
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
  const portrait = /竖(?:图|屏|版|幅|构图)/u.test(text);
  const landscape = catalogOrientation && /横(?:图|屏|版|幅|构图)/u.test(text);
  const ratio = [...ratios][0];
  const [w, h] = (ratio ?? '').split(':').map(Number);
  if (
    ratios.size > 1 ||
    (portrait && landscape) ||
    (ratio && ((portrait && !(w! < h!)) || (landscape && !(w! > h!))))
  )
    return {conflict: true};
  if (ratio) return {ratio};
  if (catalogOrientation && (portrait || landscape))
    return {orientation: portrait ? 'portrait' : 'landscape'};
  return portrait ? {ratio: '9:16'} : {};
}

// A prompt as the source of a new image is different from a request to
// write the prompt itself. Only the current author's unquoted words count.
const imageFromText =
  /(?:根据|按照|用|把|将|按).{0,24}(?:提示词|文案|方案).{0,15}(?:生图|出图|(?:生成|做|制作|画).{0,16}(?:图|海报|插画|封面|定妆照|剧照))(?!的?提示词)/u;
export function requestsMedia(goal: string) {
  const action = unquotedGoal(goal);
  return (
    !!singleImageLimit(goal) ||
    imageFromText.test(action) ||
    (/(?:生图|出图|画[一1][张幅]|出视频|转视频|图转视频|让.{0,15}动起来|(?:生成|制作|画|做|渲染).{0,35}(?:图|视频|海报|短片|分镜图|封面|定妆照|插画|剧照|照片)|(?:generate|create|make) .{0,30}(?:image|video))/iu.test(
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
    /(?:怎么|如何|怎样|比较|对比|设计.{0,12}方案|(?:图|图片|海报|插画|定妆照|剧照)的?提示词)/u.test(
      text,
    )
  )
    return false;
  return /(?:生图|出图|画[一1][张幅]|图像|图片|插画|海报|封面|定妆照|剧照|照片|[张竖横]图|(?:做|生成|画|制(?:作)?|渲染).{0,20}图|image\b)/iu.test(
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
  const key = canonicalToolName(name);
  if (effect === 'billable' || isBillableTool(key) || limit === 'pause')
    return false;
  if (!limit) return true;
  if (limit === 'canvas-patch')
    return key === 'canvas_patch_nodes'
      ? effect === 'write'
      : effect === 'read' && !key.startsWith('operation_');
  if (
    limit === 'canvas-draft' &&
    [
      'canvas_create_scene',
      'canvas_append_drafts',
      'script_stage_assets',
    ].includes(key)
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

// Real pricing belongs to the quote flow. In particular "生成三视图，给报价
// 和方案" is not a simple creative-choice request even though it says 方案.
export function requestsLiveQuote(goal: string) {
  const request = unquotedGoal(goal)
    .replace(/\s+/gu, '')
    .replace(
      /(?:不要|禁止|无需|不用|先不|不|别)(?:给我|生成|提供|获取|创建)?(?:真实)?报价/gu,
      '',
    );
  return /(?:真实|实际|本次|确认|创建|获取|查询|先给|请给|给我|提交|生成).{0,24}报价|报价.{0,12}(?:确认|提交|生成|扣费)|^(?:请)?报价[。？！!?]?$/u.test(
    request,
  );
}
