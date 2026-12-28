import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import type {PiSubAgentAssignment} from '../pi/pi-runtime.types.js';
import {z} from 'zod';
import type {DomainExpert} from '../skill/skill-domains.loader.js';

export const studioExperts: readonly DomainExpert[] = [
  {
    id: 'studio-script',
    role: 'scriptwriter',
    instructions:
      '按集、场与原句梳理人物和事件，区分在场、声音、提及与未核对内容。',
  },
  {
    id: 'studio-art',
    role: 'asset_director',
    instructions: '检查已采用的造型、场景和道具版本，列出缺图与冲突。',
  },
  {
    id: 'studio-board',
    role: 'production',
    instructions:
      '给出分镜草案，逐镜说明景别、动作和衔接。不得提交或修改项目。',
  },
  {
    id: 'studio-continuity',
    role: 'continuity_reviewer',
    instructions: '独立检查跨集连戏，列明依据、冲突与待核范围。',
  },
];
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

export function needsStudioSnapshot(goal: string) {
  return /^(?:请|帮我|我们)?(?:继续上次|接着上次|接着之前|接上次|延续上次)|(?:动机|指代|前者|后者|真实身份|身份揭晓|假扮|冒充|到底是谁|为什么要|人物关系|角色关系|人物出场|角色出场|道具流转|谁拿着|谁持有|状态变化|全剧|整部剧|整本剧本|整个剧本|全本剧本|跨集|各集|每一集|全部分集|剧本解析|解析剧本|剧本核对|剧本拆解|拆解剧本)/u.test(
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
) {
  const match = /^请?解析剧本第\s*([1-9]\d{0,3})\s*集(?:[，。,.\s]|$)/u.exec(
    question.trim(),
  );
  if (!match) return;
  const n = Number(match[1]);
  const unavailable =
    '本次无法核实该集当前版本或完整原文，请提示检查采用状态和索引，不得根据历史猜测剧情。';
  const page = studioPage(initial);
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
    if (!value || (known && value.episode_id !== known.episode_id))
      return unavailable;
    return {episode: n, body: value.body};
  }
  if (page.script.source_index_pending) return unavailable;
  const id = page.episode_progress?.find(e => e.episode_no === n)?.episode_id;
  if (!id) return unavailable;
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
  return {episode: n, body};
}
