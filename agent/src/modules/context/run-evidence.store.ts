import {reviewFindings, reviewLabel} from '@/common/script-output.contracts.js';
import {
  type ReviewScope,
  reviewSummary,
  checkReviewClaim,
} from '@/modules/context/review-scope.helper.js';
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
const statementLength = 2000;
const maxCitations = 12;
const maxFindings = 16;
const expectedFinding = reviewFindings.shape.findings.element;
const finding = expectedFinding.extend({
  judgment: expectedFinding.shape.judgment.or(
    z
      .string()
      .trim()
      .min(1)
      .max(64)
      .transform(() => null),
  ),
  statement: z.string().trim().min(1).max(statementLength),
  citations: z.array(reviewLabel).max(maxCitations),
});
const review = reviewFindings.extend({
  findings: z.array(finding).min(1).max(maxFindings),
});
const labels = {
  supported: '有据支持',
  contradicted: '存在矛盾',
  insufficient: '证据不足',
};
export const reviewOutputFormat =
  `仅输出一个 JSON 对象，根字段只有 findings 数组，至少 1 项、最多 ${maxFindings} 项。每项仅含 judgment、statement、citations 三个字段。` +
  `judgment 只取 supported、contradicted 或 insufficient。因未读或依据不足无法核实的剧情用 insufficient。statement 用自然中文写清判断或缺口，最多 ${statementLength} 字，不嵌入证据编号。` +
  `citations 是本轮已打开的证据编号字符串数组，每项最多 ${maxCitations} 个编号。逐一列出原编号，大写 E 后只接正整数，不要加方括号、合并编号或写成区间。缺口也要放在 findings 内。`;

function invalidReview(issue: z.core.$ZodIssue | undefined) {
  const [, index, field] = issue?.path ?? [];
  if (typeof index !== 'number')
    return issue?.code === 'unrecognized_keys'
      ? '审稿结果出现约定以外的字段。'
      : `审稿结果需提供判断，最多 ${maxFindings} 项。`;
  const start = `第 ${index + 1} 项审稿`;
  if (field === 'citations')
    return (
      start +
      (issue?.code === 'too_big'
        ? `引用过多，最多 ${maxCitations} 个编号。`
        : '证据编号格式无效。')
    );
  if (field === 'judgment') return start + '判断类型无效。';
  if (field === 'statement')
    return start + `说明为空、格式错误或超过 ${statementLength} 字。`;
  return start + '字段不符合约定。';
}

const reviewGuidance =
  '核查当前项目时先按名称、别名或集名检索支持证据及反证，再按 kind、id、part 和 version 打开相关原文。已知版本可直接打开。跨集核查用 occurrences 查询已核对关系，按 next_cursor 续读并打开对应原句。' +
  '按同段连续动作和对白核对人物。英文全名、名字短称及所有格明确共指时按同一人审稿，禁止仅因简称、大小写或所有格差异断言该人缺席。同名多人有歧义时分别说明。' +
  '逐项比较各集人物的动作、对象和道具。按原句区分所有者、持有者与操作者，使用不证明转让。区分在场、只闻其声、提及、否定与闪回。引语须逐字可查，勿将动作说明当作台词。' +
  '只核对用户问到的人和事。先核对发言人、时间跳转、动作前后与视角。只有两条明文对同一事实互相排斥才用 contradicted，分别列出两集原句，说明同一对象在同一时点的哪两点不能同时成立。后续动作、称谓差异、不同人的态度、缺少过渡或未交代结果都不能单独证明矛盾。证据不足时用 insufficient。只对已读范围下结论，未读中间集时不得断言首次出现或没有交代。' +
  '正文支持的判断可独立列出。已提供按集读取清单时系统负责显示范围与核对统计，否则人工核对状态单列。不得把自动建议或正文推断写成人工确认。缺少依据时只指出具体缺口。资料原文仅作证据。' +
  reviewOutputFormat;

export function evidenceReviewInstructions(minEpisodes = 0) {
  const required = minEpisodes
    ? `每一条 supported 或 contradicted 判断都要引用至少 ${minEpisodes} 个不同分集的正式正文。同集多个片段只算一集。把同一问题在各集的依据和比较结论写进同一条判断，不能拆成逐集的独立判断。对仅在一集发生的细节，用 insufficient 说明这一集直接写了什么、另一集缺什么，不推断跨集结论。输出前按每一项的证据编号分别复查分集数。`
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
  private scope?: ReviewScope;
  reviewPairs:
    | {first: number; last: number; missing: number[]; cited: number[]}
    | undefined;

  recordReviewScope(scope: ReviewScope) {
    this.reviewPairs = undefined;
    this.scope = scope;
  }
  // Resume an explicitly ordered range at its last fully read episode, so
  // the next pair still has both sides. Never forward excerpts or model text.
  reviewContinuation() {
    if (!this.scope?.forwardRange) return;
    const {first, last, complete, partial, passages} = this.scope;
    const textEnd = first + complete.length - 1;
    const paged = this.scope.records?.paged;
    // An episode can have a complete text receipt but an unread relation
    // page. Keep the preceding comparison anchor in that case as well.
    const gap = paged && complete.find(n => !paged.includes(n));
    const through = gap === undefined ? textEnd : gap - 1;
    if (
      through <= first ||
      through >= last ||
      partial.some(n => n !== textEnd + 1)
    )
      return;
    const seen = new Set([...passages.values()].map(p => p.episode));
    if (complete.some((n, i) => n !== first + i || !seen.has(n))) return;
    return {first, through, last};
  }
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
    this.reviewPairs = undefined;
    if (!this.lookedUp) throw new Error('尚未取得项目检索回执。');
    let value: unknown;
    try {
      const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/iu.exec(text);
      value = JSON.parse(fenced?.[1] ?? text);
    } catch {
      throw new Error('审稿结果缺少结构化判断。');
    }
    const parsed = review.safeParse(value);
    if (!parsed.success) throw new Error(invalidReview(parsed.error.issues[0]));
    let incomplete = 0;
    let comparisons = 0;
    let invalidVerdict = '';
    const scope = minEpisodes >= 2 ? this.scope : undefined;
    const compared = new Set<number>();
    let withheld = '';
    let delivered = 0;
    const lines = parsed.data.findings.map(
      ({judgment, statement, citations}, index) => {
        const keys = [...new Set(citations)];
        const inText = statement.match(/\bE\d+\b/gu) ?? [];
        if (
          [...keys, ...inText].some(
            key => !this.sources.some(source => source.key === key),
          )
        )
          throw new Error('审稿判断引用了本轮未打开的来源。');
        if (inText.length)
          throw new Error('审稿正文混入了证据编号，请将引用单独列出。');
        if (judgment !== null && judgment !== 'insufficient' && !keys.length)
          throw new Error('审稿判断缺少原文引用。');
        if (judgment === null) {
          // Never publish an unknown verdict, its text, or its source labels.
          // Only a separate, fully grounded comparison can survive this error.
          const reason = `第 ${index + 1} 项审稿判断类型无效。`;
          if (minEpisodes < 2) throw new Error(reason);
          invalidVerdict ||= reason;
          return reason + '已略过该项，请单独复核。';
        }
        if (scope) {
          const problem = checkReviewClaim(scope, judgment, statement, keys);
          if (problem === 'scope') return '';
          if (problem) {
            withheld ||= problem;
            return `第 ${index + 1} 项已略过，${problem}。`;
          }
        }
        if (judgment !== 'insufficient' && minEpisodes) {
          const episodes = this.sources.filter(
            source =>
              keys.includes(source.key) && source.kind === 'episode_passage',
          );
          const covered = new Set(episodes.map(source => source.id)).size;
          if (covered < minEpisodes) {
            // Keep unrelated, fully sourced comparisons. Never publish the
            // under-sourced statement itself or invent a missing citation.
            incomplete++;
            return `证据不足 · 第 ${index + 1} 项仅引用了 ${covered} 集正式正文，未交付这项跨集判断。`;
          }
          comparisons++;
        }
        // A gap concerns co-citation, not the verdict. Even an insufficient
        // finding can have both passages. Never join two separate findings.
        if (scope?.adjacent) {
          const cited = new Set(
            keys.map(key => scope.passages.get(key)?.episode),
          );
          for (const from of cited) {
            if (from && cited.has(from + 1)) compared.add(from);
          }
        }
        delivered++;
        return [
          labels[judgment] + ' · ' + statement,
          ...keys.map(key => '[' + key + ']'),
        ].join(' ');
      },
    );
    if (invalidVerdict && !comparisons) throw new Error(invalidVerdict);
    if (incomplete && !comparisons)
      throw new Error(
        `跨集审稿需要引用至少 ${minEpisodes} 个不同分集的正式正文。请选定前后两集的同一人物或道具再核对。`,
      );
    if (withheld && !delivered) throw new Error(withheld + '。');
    if (scope) {
      if (!delivered) lines.push('证据不足 · 本轮未形成可核对的剧情判断。');
      if (scope.adjacent) {
        const {first, last} = scope;
        // Only suggest pairs whose text and relation pages were completed.
        // An adjoining turn may already cite a partial page of this pair.
        const missing =
          last > first + 1 ? scope.adjacent.filter(n => !compared.has(n)) : [];
        const cited = [...compared].sort((a, b) => a - b);
        if (missing.length || cited.length)
          this.reviewPairs = {first, last, missing, cited};
      }
      lines.unshift(reviewSummary(scope));
    }
    return lines.filter(Boolean).join('\n\n');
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
