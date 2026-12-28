import {z} from 'zod';
import {InputIssue} from '@/modules/context/input-observation.helper.js';

// Only references from a verified scene in the conversation branch can
// nominate a node. Names, message bodies and agent-provided IDs cannot.
const scene = z.object({
  canvas_id: z.uuid(),
  focus_node_id: z.uuid(),
  created_node_ids: z.array(z.uuid()).max(64),
  created_count: z.int().nonnegative(),
  revision: z.int().positive(),
  change: z.object({
    version: z.literal(1),
    revision: z.int().positive(),
    commit_seq: z.int().positive(),
    kind: z.enum(['create', 'update']),
    targets: z.array(z.object({node_id: z.uuid()})).optional(),
  }),
});

export function previousCanvasPin(input: unknown, canvasId: string) {
  if (input === undefined || input === null) return;
  const ref = scene.safeParse(input).data;
  if (
    !ref ||
    ref.canvas_id !== canvasId ||
    ref.change.revision !== ref.revision ||
    ref.created_count !== ref.created_node_ids.length
  )
    throw new InputIssue('references', 'invalid');
  const created = ref.change.kind === 'create';
  const ids = created
    ? ref.created_node_ids
    : ref.change.targets?.map(target => target.node_id);
  if (
    (!created && ref.created_count) ||
    ids?.length !== 1 ||
    ids[0] !== ref.focus_node_id
  )
    throw new InputIssue('references', 'missing');
  return {
    canvas_id: canvasId,
    node_ids: ids,
    revision: String(ref.revision),
    commit_seq: String(ref.change.commit_seq),
  };
}

const imageDraft = z.object({
  staged: scene.extend({
    change: scene.shape.change.extend({kind: z.literal('create')}),
  }),
  candidate: z.object({
    canvas_id: z.uuid(),
    node_id: z.uuid(),
    canvas_revision: z.int().positive(),
    operation_id: z.uuid(),
  }),
});

// A signed but unadmitted draft is a coordinate, not an authorization.
// Its only allowed predecessor is the source scene from the same branch.
export function canvasRequote(
  pin: NonNullable<ReturnType<typeof previousCanvasPin>>,
  input: unknown,
) {
  const draft = imageDraft.safeParse(input).data;
  if (!draft) throw new InputIssue('references', 'invalid');
  const {staged, candidate} = draft;
  const target = previousCanvasPin(staged, pin.canvas_id);
  if (
    !target ||
    staged.revision !== Number(pin.revision) + 1 ||
    staged.change.commit_seq !== Number(pin.commit_seq) + 1 ||
    candidate.canvas_id !== pin.canvas_id ||
    candidate.canvas_revision !== staged.revision ||
    candidate.node_id !== staged.focus_node_id ||
    candidate.node_id === pin.node_ids[0]
  )
    throw new InputIssue('references', 'invalid');
  return {
    pin: {...pin, revision: target.revision, commit_seq: target.commit_seq},
    image: candidate.node_id,
  };
}

// This only narrows an already authorized single-image request. Never
// interpret the contents of a quotation as a follow-up or an instruction.
export function canvasTextFollowup(goal: string) {
  const text = goal
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|\x60[^\x60]*\x60/gu, '')
    .replace(/\s+/gu, '');
  if (
    /(?:不要|别|禁止|不用|无需|不再)(?:沿用|按|用|依据|参考|根据|照|保留)?(?:刚才|刚刚|上|原|前|这|那)/u.test(
      text,
    )
  )
    return;
  const draft =
    /(?:用|按|把|将|照|根据|沿用|依据)(?:刚才|刚刚|上[一轮个条段面]|前面|这|那)[^，。！？；,!?;]{0,12}(?:定妆稿|定妆设计稿|人物小传|角色小传|角色设定稿|角色设计稿|造型稿|场景设定稿)/u.test(
      text,
    );
  if (
    !draft &&
    !/(?:刚才|刚刚|刚写|上[一个轮条段面]|前面|上文).{0,25}(?:原文|文字|文本|描述|文案|提示词|写的|那段|这段|内容|节点)|(?:用|按|把|将|照|根据)(?:这|那)(?:一)?段(?:话|文字|文本|原文|描述|文案|提示词)?/u.test(
      text,
    )
  )
    return;
  if (
    /(?:改成|换成|改为|换为|改写|优化|添加|补充|调整|扩写|重写|润色|增加|删掉|不要用原文|不保留)/u.test(
      text,
    )
  )
    return 'context';
  return draft ||
    /(?:原文|原样|原封不动|一字不改|逐字|不要改|不改动|保持不变|直接生图)/u.test(
      text,
    )
    ? 'verbatim'
    : 'context';
}
