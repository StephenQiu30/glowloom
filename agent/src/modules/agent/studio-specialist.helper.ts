import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import type {PiSubAgentAssignment} from '@/modules/pi/pi-runtime.types.js';
import {z} from 'zod';
import type {DomainExpert} from '@/modules/skill/skill-domains.loader.js';

export const propAttribution =
  '原文所有格可确认剧中的归属称谓，不能推断法律所有权、购买或转交。区分道具归属、实际持有和操作，来电显示、设备归属和接听人分别核对。';

type Specialist = DomainExpert & {stages: number[]};
export const studioSpecialists: readonly Specialist[] = [
  {
    id: 'studio-script',
    role: 'scriptwriter',
    stages: [1, 2],
    instructions:
      '按集场和原句核对分集边界、事件、人物和道具。区分出镜、声音、提及和未核内容，列出未归集的原文。',
  },
  {
    id: 'studio-art',
    role: 'asset_director',
    stages: [2],
    instructions:
      '按原句核对角色、场景和道具。明确同一人物换装与多人共用道具的差别，区分所有者和操作者。列出已采用版本、缺图、复用范围与冲突。',
  },
  {
    id: 'studio-board',
    role: 'production',
    stages: [3],
    instructions:
      '按指定交付格式拆镜，保留场次、角色、道具和原句依据，逐镜说明景别、动作与衔接。',
  },
  {
    id: 'studio-continuity',
    role: 'continuity_reviewer',
    stages: [2, 3, 4, 5],
    instructions:
      '独立检查跨集连戏和悬念兑现，列明冲突依据与未核范围。涉及通信时分别核对呼叫人、设备所有者、实际接听者与发声人。',
  },
  {
    id: 'studio-development',
    role: 'scriptwriter',
    stages: [1],
    instructions:
      '按目标受众与制作限制比较选题、核心冲突和开场钩子，已确认方向直接沿用。',
  },
  {
    id: 'studio-writing',
    role: 'scriptwriter',
    stages: [1],
    instructions:
      '按已采用设定和改编范围交付大纲、人物小传或正文，明确标出增写和待确认的改动。',
  },
  {
    id: 'studio-generation',
    role: 'production',
    stages: [4],
    instructions:
      '对选定镜头和参考版本准备图像或视频提示词与生成清单，标出缺项，报价与任务状态只认业务回执。',
  },
  {
    id: 'studio-audio',
    role: 'production',
    stages: [4, 5],
    instructions:
      '按原句和采用片段整理声线、对白、画外音与字幕，标明时间码缺口、重叠及越界。',
  },
  {
    id: 'studio-edit',
    role: 'production',
    stages: [5],
    instructions:
      '按采用素材核对选片、入出点、轨道和剪辑节奏，保留人工剪辑并交付时间线建议。',
  },
  {
    id: 'studio-delivery',
    role: 'continuity_reviewer',
    stages: [6],
    instructions:
      '独立核对交付范围、缺镜、音轨、字幕、成片与工程回执，未验证项不得声称完成。',
  },
];
export const studioExperts: readonly DomainExpert[] = studioSpecialists.map(
  ({id, role, instructions}) => ({
    id,
    role,
    instructions: instructions + '只交付建议或草案，不自行写入、计费或发布。',
  }),
);

// Resolve only an admitted built-in Skill via its declared SKILL.md metadata.
// Its name or imported declaration never grants a studio specialist identity.
export function studioSkillExpert(
  packages: readonly {
    name: string;
    imported?: boolean | undefined;
    runtime?: {studioSpecialist?: string | undefined} | undefined;
  }[],
) {
  const [pkg] = packages;
  const specialistId = pkg?.runtime?.studioSpecialist;
  if (packages.length !== 1 || !pkg || pkg.imported || !specialistId) return;
  return studioExperts.find(e => e.id === specialistId);
}

export function studioAssignment(
  runId: string,
  kind: 'script' | 'board',
  sequence: number,
): PiSubAgentAssignment {
  const expert = studioExperts.find(item => item.id === 'studio-' + kind);
  if (!expert || !Number.isSafeInteger(sequence) || sequence < 0)
    throw new Error('invalid_studio_assignment');
  const stepId = (kind === 'script' ? 'episode:' : 'scene:') + sequence;
  return {
    id: expert.id,
    role: expert.role,
    instructions: expert.instructions,
    ...(kind === 'script' ? {historyPolicy: 'conversation' as const} : {}),
    stepId,
    delegationId: runIdentifier(
      runId,
      (kind === 'script' ? 'studio:reading:' : 'storyboard:') + stepId,
    ),
  };
}

const count = z.number().int().nonnegative();
const snapshot = z.object({
  canvas_id: z.uuid().nullable(),
  has_more: z.boolean(),
  next_operation_id: z.uuid().optional(),
  next_episode_offset: count.optional(),
  analysis_candidates: z
    .array(
      z.object({
        episode_id: z.uuid(),
        headings: count,
        speeches: count,
        actions: count,
      }),
    )
    .max(12)
    .optional(),
  episode_progress: z
    .array(
      z.object({
        episode_id: z.uuid(),
        episode_no: count,
        structured: z.boolean(),
        scenes: count,
        verified: count,
        failed: count,
        unassigned: count,
      }),
    )
    .max(12)
    .nullish(),
  script_available: z.boolean(),
  operations: z
    .array(
      z.object({
        operation_id: z.uuid(),
        status: z.string().regex(/^[a-z_]+$/i),
        capability: z.string().regex(/^[a-z0-9_.-]+$/i),
        cancel_requested: z.boolean(),
      }),
    )
    .max(12),
  script: z
    .object({
      version_id: z.uuid().nullable(),
      analyzed_episodes: count.optional(),
      source_index_pending: z.boolean().optional(),
      revision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      lines: count.optional(),
      reviewed: count.optional(),
      unbound_speakers: count.optional(),
      unchecked_actions: count.optional(),
      episodes: count,
      missing_structures: count,
      scenes: count,
      verified: count,
      failed: count,
      pending: count,
      unassigned: count,
      complete: z.boolean(),
    })
    .optional(),
});
function unpack(raw: unknown) {
  let value = raw;
  const envelope = z
    .object({content: z.array(z.object({text: z.string()}))})
    .safeParse(raw);
  if (envelope.success) {
    try {
      value = JSON.parse(envelope.data.content[0]?.text ?? '');
    } catch {
      return undefined;
    }
  }
  return value;
}
function studioPage(raw: unknown) {
  const value = unpack(raw);
  const receipt = z
    .object({status: z.literal('completed'), result: snapshot})
    .safeParse(value);
  const result = receipt.success
    ? receipt.data.result
    : snapshot.safeParse(value).data;
  return result;
}
export function studioDigest(raw: unknown) {
  const result = studioPage(raw);
  return result
    ? '当前授权范围的近期制作快照（仅本人，非全量）。已请求取消不代表已取消。需要详情时按 operation_id 回查 operation_task，禁止根据历史重发。analysis_candidates 仅为自动识别的场标、发言与动作行数量，不能当成已核对的事实。分集明细可能分页，核对进度不能证明剧情。source_index_pending 为真时原文索引尚未就绪，未命中不能判作不存在。全剧解析按 episode_id 顺序逐页读取 episode_passage，记录读到哪一集、哪一段；没有读完就明确标注范围。查人物出场、关系、动机、指代、身份与道具流转时用 search_project_evidence 的 occurrences.timeline=true，按 through_episode 或 through_scene 限定截止位置并翻完分页。分析隐含动机时回读行为、受益者和反证，列出其他合理解释。指代必须核对前文，歧义保留候选。impersonates 仅为冒充，identity_reveal 不合并人物，不可把后续揭晓提前用于早集。automatic 标记为待核对，previous 只指向前次记录，不能据交接推定所有权。回答人物、事件与连戏问题时查当前项目证据并回读原句，区分出镜、声音和提及，标明未核范围。\n' +
        JSON.stringify(result)
    : undefined;
}

export function needsStudioSnapshot(goal: string, selectedEpisode = false) {
  // Short references only imply a script read in a conversation already
  // anchored to an episode. Leave unrelated requests and writing actions alone.
  if (
    selectedEpisode &&
    /^(?:那|那么|还有|请问)?(?:他|她|它|这两人|这两个人|这个人|那个人)(?:们|俩)?(?:呢|是谁|之间是什么关系|是什么关系|怎么了|为什么.{1,30})[？?。！!]*$/u.test(
      goal.trim(),
    )
  )
    return true;
  return /^(?:请|帮我|我们)?(?:继续上次|接着上次|接着之前|接上次|延续上次)|(?:动机|指代|前者|后者|真实身份|身份揭晓|假扮|冒充|到底是谁|为什么要|人物.{0,12}关系|角色.{0,12}关系|有哪些人物|有哪些角色|人物出场|角色出场|道具流转|谁拿着|谁持有|状态变化|全剧|整部剧|整本剧本|整个剧本|全本剧本|跨集|各集|每一集|全部分集|剧本解析|解析剧本|剧本核对|剧本拆解|拆解剧本)/u.test(
    goal.trim(),
  );
}

// A read-only turn can ground a chat-only model without granting it tool access.
const passages = z.object({
  status: z.literal('ok'),
  script_index_pending: z.boolean().optional(),
  next_after_part: count.optional(),
  items: z
    .array(
      z.object({
        kind: z.literal('episode_passage'),
        id: z.uuid(),
        parent_id: z.uuid(),
        part: count,
        excerpt: z.string().min(1),
        draft: z.literal(false).optional(),
      }),
    )
    .min(1)
    .max(12),
});
export async function episodeReading(
  question: string,
  initial: unknown,
  read: (
    name: 'studio_status' | 'search_project_evidence',
    args: Record<string, unknown>,
  ) => Promise<unknown>,
  expectedID?: string,
  verifyDialogue = false,
) {
  const match = /^请?解析剧本第\s*([1-9]\d{0,3})\s*集(?:[，。,.\s]|$)/u.exec(
    question.trim(),
  );
  const page = studioPage(initial);
  const mentions = [...question.matchAll(/第\s*([1-9]\d{0,3})\s*集/gu)];
  const wholeWork =
    /(?:全剧|整部剧|整本剧本|整个剧本|全本剧本|跨集|各集|每一集|全部分集)/u.test(
      question,
    );
  const localFollowup =
    expectedID &&
    (verifyDialogue || needsStudioSnapshot(question, true)) &&
    !wholeWork;
  let selectedNumber = page?.episode_progress?.find(
    e => e.episode_id === expectedID,
  )?.episode_no;
  // Studio status pages contain at most 12 episodes. Follow the pinned
  // revision's cursor when the selected episode is on a later page.
  if (localFollowup && !mentions.length && selectedNumber === undefined) {
    let cursor = page?.next_episode_offset;
    const revision = page?.script?.revision;
    const version = page?.script?.version_id;
    for (let i = 0; revision && version && cursor && i < 12; i++) {
      const next = studioPage(
        await read('studio_status', {
          episode_offset: cursor,
          revision,
        }),
      );
      if (
        next?.script?.revision !== revision ||
        next.script.version_id !== version
      )
        break;
      selectedNumber = next.episode_progress?.find(
        e => e.episode_id === expectedID,
      )?.episode_no;
      if (selectedNumber !== undefined) break;
      if (!next.next_episode_offset || next.next_episode_offset <= cursor)
        break;
      cursor = next.next_episode_offset;
    }
  }
  // A follow-up can refer to the selected episode without repeating its number.
  const n = match
    ? Number(match[1])
    : mentions.length === 1 && needsStudioSnapshot(question) && !wholeWork
      ? Number(mentions[0]![1])
      : mentions.length === 0 && localFollowup
        ? selectedNumber
        : undefined;
  const unavailable =
    '本次无法核实该集当前版本或完整原文，请提示检查采用状态和索引，不得根据历史猜测剧情。';
  if (!n) return localFollowup && !mentions.length ? unavailable : undefined;
  const version = page?.script?.version_id;
  if (!page?.script || !version || n > (page?.script?.episodes ?? 0))
    return unavailable;
  const revision = page.script.revision;
  if (revision) {
    const data = unpack(
      await read('studio_status', {read_episode: n, revision}),
    );
    const schema = z.object({
      version_id: z.literal(version),
      revision: z.literal(revision),
      episode_no: z.literal(n),
      episode_id: z.uuid(),
      body: z.string().min(1).max(48000),
    });
    const receipt = z
      .object({status: z.literal('completed'), result: schema})
      .safeParse(data);
    const value = receipt.success
      ? receipt.data.result
      : schema.safeParse(data).data;
    const known = page.episode_progress?.find(e => e.episode_no === n);
    if (
      !value ||
      (expectedID && value.episode_id !== expectedID) ||
      (known && value.episode_id !== known.episode_id)
    )
      return unavailable;
    return {episode: n, episodeId: value.episode_id, version, body: value.body};
  }
  if (page.script.source_index_pending) return unavailable;
  const id = page.episode_progress?.find(e => e.episode_no === n)?.episode_id;
  if (!id || (expectedID && id !== expectedID)) return unavailable;
  let after = 0;
  const parts: string[] = [];
  for (let i = 0; i < 4; i++) {
    const data = unpack(
      await read('search_project_evidence', {
        query: id,
        episode_id: id,
        kinds: ['episode_passage'],
        limit: 6,
        after_part: after,
      }),
    );
    const result = z
      .object({status: z.literal('completed'), result: passages})
      .safeParse(data);
    const value = result.success
      ? result.data.result
      : passages.safeParse(data).data;
    if (!value || value.script_index_pending) return unavailable;
    for (const item of value.items) {
      if (
        item.id !== id ||
        item.parent_id !== version ||
        item.part !== after + 1
      )
        return unavailable;
      parts.push(item.excerpt);
      after = item.part;
    }
    if (!value.next_after_part) break;
    if (value.next_after_part !== after || i === 3) return unavailable;
  }
  const body = parts.join('');
  if (body.length > 24000)
    return '此集超出单次精读范围，请作者选择较短的原文片段，不要推断未读内容。';
  return {episode: n, episodeId: id, version, body};
}

// A local-only instruction removes the remote directory from the turn. It
// cannot opt the caller into remote dispatch or authorize sharing sources.
export function delegationScope(goal: string) {
  // A following line may further restrict sharing. Never promote a line
  // in attached material into an affirmative dispatch request.
  const instructions = goal.slice(0, 1000).split(/\r?\n\s*\r?\n/u, 1)[0]!;
  const request = instructions.split('\n', 1)[0]!.slice(0, 500);
  if (
    /(?:只在|仅在|仅限|限于|仅用|只用).{0,15}(?:内部|本地|本项目)|(?:不要|禁止|无需|不许|不得|不|别).{0,12}(?:外部|远程|对外|外发|A2A)|local only|no remote|(?:do not|don't|never) (?:send|share|delegate).{0,40}(?:externally|external|remote|outside)/iu.test(
      instructions,
    )
  )
    return 'local';
  if (
    /(?:请|通过|使用|调用|交给|委派|转交|安排).{0,20}(?:A2A|远程专家)|(?:A2A|远程专家).{0,16}(?:核对|复核|委派|审稿)/iu.test(
      request,
    )
  )
    return 'remote';
  return undefined;
}

// Route only an explicit, local review request. The roster supplies identities
// and role instructions, never task text, remote endpoints or extra grants.
export function requestedSpecialists(goal: string) {
  const heading = goal.split('\n', 1)[0]!.slice(0, 500);
  if (
    !/(?:协调|委派|分派|协作|分别核查|联合审查)/u.test(heading) ||
    !/(?:专业|专家|智能体|agent|助手|部门)/iu.test(heading) ||
    /(?:不要|禁止|无需|不必|别|不)(?:协调|委派|分派|协作)/iu.test(heading) ||
    (/(?:A2A|远程专家)/iu.test(heading) && delegationScope(goal) !== 'local')
  )
    return [];
  const roles: Record<string, {title: string; keywords: RegExp}> = {
    'studio-script': {title: '编剧', keywords: /编剧|剧本/u},
    'studio-art': {title: '美术', keywords: /资产|美术|造型/u},
    'studio-board': {title: '分镜', keywords: /分镜|镜头设计/u},
    'studio-continuity': {title: '连戏', keywords: /连戏|连续性|审稿/u},
  };
  const selected = studioExperts.flatMap(expert => {
    const role = roles[expert.id];
    return role?.keywords.test(heading) ? [{...expert, title: role.title}] : [];
  });
  return selected.length >= 2 ? selected : [];
}

export function unverifiedOperation(text: string) {
  return (
    /<(?:call|result|tool_call|tool_result|function_call)\b|["'](?:quote_id|approval_operation_id|approval_batch_id)["']\s*:|mock_(?:quote|catalog)_result/iu.test(
      text,
    ) ||
    (/```studio-ui|["']component["']\s*:/iu.test(text) &&
      /确认(?:报价|并提交|支付|扣费|下单|生成)|批准(?:生成|提交|扣费)|提交生成|立即支付|支付并生成|confirm (?:quote|payment|generation)/iu.test(
        text,
      ))
  );
}
