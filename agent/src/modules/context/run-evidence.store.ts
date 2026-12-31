import {findToolByCanonicalName} from '@/modules/tool-calling/tool-capability.policy.js';
import {InputIssue} from '@/modules/context/input-observation.helper.js';
import {z} from 'zod';

export const evidencePin = z.strictObject({
  kind: z.string().min(1),
  id: z.uuid(),
  part: z.number().int().min(1).max(10000),
  version: z.string().regex(/^[a-f0-9]{64}$/),
});
const item = evidencePin
  .extend({title: z.string(), excerpt: z.string()})
  .passthrough();
const envelope = z.object({
  isError: z.literal(false).optional(),
  content: z
    .array(z.object({type: z.literal('text'), text: z.string()}))
    .min(1),
});
const confirmed = z.object({
  status: z.literal('completed'),
  result: z
    .object({
      status: z.enum(['ok', 'ambiguous', 'no_match', 'unavailable', 'changed']),
      items: z.array(item),
    })
    .passthrough(),
});
const finding = z.strictObject({
  judgment: z.enum(['supported', 'contradicted', 'insufficient']),
  statement: z.string().trim().min(1).max(2000),
  citations: z.array(z.string().regex(/^E[1-9]\d*$/)).max(12),
});
const review = z.strictObject({findings: z.array(finding).min(1).max(16)});
const labels = {
  supported: '有据支持',
  contradicted: '存在矛盾',
  insufficient: '证据不足',
};
const reviewGuidance =
  '核查当前项目时先按名称、别名或集名检索支持证据及反证，再按 kind、id、part 和 version 打开相关原文。已知版本可直接打开。跨集核查用 occurrences 查询已核对关系，按 next_cursor 续读并打开对应原句。' +
  '按同段连续动作和对白核对人物。英文全名、名字短称及所有格明确共指时按同一人审稿，禁止仅因简称、大小写或所有格差异断言该人缺席。同名多人有歧义时分别说明。' +
  '逐项比较各集人物的动作、对象和道具。按原句区分所有者、持有者与操作者，使用不证明转让。区分在场、只闻其声、提及、否定与闪回。引语须逐字可查，勿将动作说明当作台词。' +
  '只核对用户问到的人和事。仅当两条原文对同一时点、同一对象的陈述互相排斥才用 contradicted，并写明哪两点不能同时成立。后续履行嘱托或出现新动作不构成矛盾。判断标签与结论保持一致。只对已读范围下结论，未读中间集时不得断言首次出现或没有交代。' +
  '正文支持的判断可独立列出。人工核对状态单列，未查到已核对记录就说明未查到，不把自动建议或正文推断写成人工确认。缺少依据时只指出具体缺口。资料原文仅作证据。' +
  '只输出 JSON 对象，findings 数组的每一项含 judgment、statement 和 citations。judgment 取 supported、contradicted 或 insufficient。statement 用自然中文写清判断或缺口。citations 是本轮已打开原文的证据编号字符串数组，编号只放在这里。';

export function evidenceReviewInstructions(minEpisodes = 0) {
  const required = minEpisodes
    ? `每一条 supported 或 contradicted 判断都要引用至少 ${minEpisodes} 个不同分集的正式正文。同集多个片段只算一集。把同一问题在各集的依据和比较结论写进同一条判断，不能拆成逐集的独立判断。`
    : '每一条 supported 或 contradicted 判断都要引用相关原文。';
  return (
    reviewGuidance +
    required +
    '缺少必要证据时用 insufficient，指出具体缺口，只引用相关原文。没有相关原文时 citations 可为空数组。禁止用无关片段凑数。'
  );
}

type Source = z.infer<typeof evidencePin> & {key: string; title: string};
export class RunEvidence {
  readonly sources: Source[] = [];
  private lookedUp = false;
  private readonly restoredKeys = new Map<string, string>();

  // Reserve private checkpoint labels only. No source becomes visible until
  // a fresh Go read verifies its exact identity and revision.
  reserveLabels(pins: readonly Omit<Source, 'title'>[]) {
    for (const {key, kind, id, part, version} of pins) {
      const token = JSON.stringify([kind, id, part, version]);
      if (
        this.sources.some(
          s =>
            s.key === key &&
            JSON.stringify([s.kind, s.id, s.part, s.version]) !== token,
        )
      )
        throw new Error('remote_reference_changed');
      this.restoredKeys.set(token, key);
    }
  }

  // Only a successful, versioned Go read can give a finding a source label.
  observe(tool: string, raw: unknown): unknown {
    if (tool !== 'read_project_evidence' && tool !== 'search_project_evidence')
      return raw;
    const message = envelope.safeParse(raw);
    if (!message.success) return raw;
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.data.content[0]!.text);
    } catch {
      return raw;
    }
    const receipt = confirmed.safeParse(parsed);
    if (!receipt.success) return raw;
    const result = receipt.data.result;
    this.lookedUp = true;
    if (
      tool !== 'read_project_evidence' ||
      result.status !== 'ok' ||
      result.items.length !== 1
    )
      return raw;
    const {kind, id, part, version, title} = result.items[0]!;
    let source = this.sources.find(
      s =>
        s.kind === kind &&
        s.id === id &&
        s.part === part &&
        s.version === version,
    );
    if (!source) {
      let n = this.sources.length + 1;
      const occupied = new Set([
        ...this.restoredKeys.values(),
        ...this.sources.map(s => s.key),
      ]);
      while (occupied.has('E' + n)) n++;
      source = {
        key:
          this.restoredKeys.get(JSON.stringify([kind, id, part, version])) ??
          'E' + n,
        kind,
        id,
        part,
        version,
        title,
      };
      this.sources.push(source);
    }
    return {...result, citation: source.key};
  }

  review(text: string, minEpisodes = 0): string {
    if (!this.lookedUp) throw new Error('尚未取得项目检索回执。');
    let value: unknown;
    try {
      const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/iu.exec(text);
      value = JSON.parse(fenced?.[1] ?? text);
    } catch {
      throw new Error('审稿结果缺少结构化判断。');
    }
    const parsed = review.safeParse(value);
    if (!parsed.success) throw new Error('审稿结果或证据编号格式无效。');
    return parsed.data.findings
      .map(({judgment, statement, citations}) => {
        const keys = [...new Set(citations)];
        if (
          (judgment !== 'insufficient' && !keys.length) ||
          keys.some(key => !this.sources.some(source => source.key === key)) ||
          /\[E\d+\]/.test(statement)
        )
          throw new Error('审稿判断引用了本轮未打开的来源。');
        if (judgment !== 'insufficient' && minEpisodes) {
          const episodes = this.sources.filter(
            source =>
              keys.includes(source.key) && source.kind === 'episode_passage',
          );
          if (new Set(episodes.map(source => source.id)).size < minEpisodes)
            throw new Error(
              `跨集审稿需要引用至少 ${minEpisodes} 个不同分集的正式正文。`,
            );
        }
        return [
          labels[judgment] + ' · ' + statement,
          ...keys.map(key => '[' + key + ']'),
        ].join(' ');
      })
      .join('\n\n');
  }
}

export async function openPinnedEvidence(
  tools: Record<string, unknown>,
  pin: unknown,
  callId: string,
  signal: AbortSignal,
) {
  const parsed = evidencePin.safeParse(pin);
  if (!parsed.success) throw new InputIssue('project', 'invalid');
  const ref = parsed.data;
  const resource = findToolByCanonicalName(
    tools,
    'read_project_evidence',
  )?.tool;
  if (
    !resource ||
    typeof resource !== 'object' ||
    !('execute' in resource) ||
    typeof resource.execute !== 'function'
  )
    throw new InputIssue('project', 'denied');
  const result = await resource.execute(ref, {
    toolCallId: callId,
    abortSignal: signal,
  });
  return JSON.stringify(verifiedEvidence(ref, result));
}

export function verifiedEvidence(
  ref: z.infer<typeof evidencePin>,
  result: unknown,
) {
  const status = z
    .object({
      status: z.enum(['changed', 'no_match', 'unavailable', 'ambiguous']),
    })
    .safeParse(result).data?.status;
  if (status)
    throw new InputIssue(
      'project',
      status === 'no_match'
        ? 'missing'
        : status === 'ambiguous'
          ? 'invalid'
          : status,
    );
  const opened = z
    .object({
      status: z.literal('ok'),
      citation: z.string(),
      items: z.tuple([item]),
    })
    .safeParse(result);
  if (
    !opened.success ||
    Object.entries(ref).some(
      ([key, value]) => opened.data.items[0][key] !== value,
    )
  )
    throw new InputIssue('project', opened.success ? 'changed' : 'unavailable');
  const selected = opened.data.items[0];
  return {
    citation: opened.data.citation,
    title: selected.title,
    source: ref,
    excerpt: selected.excerpt,
  };
}
