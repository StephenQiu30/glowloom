// Keep the full bounds even when the per-turn tool budget can only open a
// prefix. Never treat the far endpoint of a long range as the next episode.
export function episodeSelection(question: string) {
  const requested = new Set<number>();
  let first = Infinity;
  let last = 0;
  let omitted = false;
  let mentions = 0;
  let ascending = false;
  for (const match of question.matchAll(
    /第\s*(\d{1,4}(?:\s*(?:集\s*)?[、，,和与至到–—~～-]\s*第?\s*\d{1,4})*)\s*集|\bep(?:isodes?)?\.?\s*(\d{1,4}(?:\s*(?:to|[–—~-])\s*(?:ep(?:isode)?\.?\s*)?\d{1,4})?)(?!\d)/giu,
  )) {
    let previous = 0;
    for (const part of (match[1] ?? match[2]!).matchAll(/(\D*)(\d+)/gu)) {
      const n = Number(part[2]);
      if (!n) continue;
      mentions++;
      first = Math.min(first, n);
      last = Math.max(last, n);
      if (previous && /至|到|to|[–—~～-]/iu.test(part[1]!)) {
        ascending = previous < n;
        const step = previous < n ? 1 : -1;
        for (let i = previous; i !== n && requested.size < 13; i += step)
          requested.add(i);
      }
      if (requested.size < 13) requested.add(n);
      else if (!requested.has(n)) omitted = true;
      previous = n;
    }
  }
  return {
    requested: [...requested],
    first,
    last,
    omitted,
    forwardRange: mentions === 2 && ascending,
  };
}

function interval(a: number, b: number) {
  return a === b ? String(a) : `${a} 至 ${b}`;
}

function ranges(numbers: number[]) {
  const groups: string[] = [];
  const sorted = [...numbers].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    while (sorted[i + 1] === sorted[i]! + 1) i++;
    groups.push(interval(start, sorted[i]!));
  }
  return groups.join('、');
}

export type ReviewScope = {
  first: number;
  last: number;
  forwardRange?: boolean;
  /** Left episode numbers of consecutive pairs fully read in this turn. */
  adjacent?: number[];
  complete: number[];
  partial: number[];
  passages: ReadonlyMap<string, {episode: number; text: string}>;
  requireQuotes: boolean;
  records?: {
    /** Episodes whose final relation page was received, not human verification. */
    paged?: number[];
    automatic: number;
    confirmed: number;
    truncated: boolean;
    incomplete: boolean;
  };
};

export function unreadBetween(
  scope: Pick<ReviewScope, 'first' | 'last' | 'complete' | 'partial'>,
) {
  const intervals: {from: number; to: number}[] = [];
  let next = scope.first;
  for (const n of [...scope.complete, ...scope.partial].sort((a, b) => a - b)) {
    if (n > next) intervals.push({from: next, to: n - 1});
    next = n + 1;
  }
  if (next <= scope.last) intervals.push({from: next, to: scope.last});
  return intervals;
}

// This status is rendered from successful reads. The model is only asked
// for the creative assessment, never the scope or the human review count.
export function reviewSummary(scope: ReviewScope) {
  const unread = unreadBetween(scope).map(({from, to}) => interval(from, to));
  const lines: string[] = [];
  if (scope.complete.length)
    lines.push(`已读第 ${ranges(scope.complete)} 集正文`);
  if (scope.partial.length)
    lines.push(`第 ${ranges(scope.partial)} 集仅部分读到`);
  if (unread.length) lines.push(`第 ${unread.join('、')} 集未读`);
  const {records} = scope;
  if (records) {
    if (records.truncated) {
      if (records.paged?.length)
        lines.push(`已查第 ${ranges(records.paged)} 集的关系记录`);
      lines.push(
        records.paged?.length ? '其余关系记录未读完' : '关系记录未读完',
      );
    } else {
      lines.push(
        `所查关系中有人工确认 ${records.confirmed} 条，自动建议 ${records.automatic} 条`,
      );
      if (records.incomplete) lines.push('部分场次尚未核对完');
    }
  }
  return lines.join('。') + '。';
}

export function asksForQuotations(question: string) {
  return question
    .split(/[。！？；，,;\n]/u)
    .some(
      clause =>
        !/(?:不用|不必|不需|不要|无需|避免|禁止|不要求)/u.test(clause) &&
        /(?:引用|附上?|列出|写出|给出|指出|摘录|给).{0,12}(?:原句|原文短句|原文片段|逐字引文)|逐字引用/u.test(
          clause,
        ),
    );
}

export function checkReviewClaim(
  scope: ReviewScope,
  judgment: string,
  statement: string,
  citations: readonly string[],
) {
  // A character opening a door or reading a message can be a story event.
  const compact = statement.replace(/\s/gu, '');
  if (
    /(?:本轮|本次|正文|[零〇一二三四五六七八九十百\d]集|范围)(?:均|都|仍|尚|并|只|仅|还|没有|已经|已|的){0,3}(?:未[能曾]?查|未读|未打开|已读|只读|仅读|查阅|打开正文|读取|通读)|(?:未|已|仅|只|没有)(?:全部|完整|部分|实际|能)?(?:查阅|查读|读取|读完|打开|通读)(?:了)?(?:第|本集|正文|分集)|(?:人工确认|人工核对|自动建议)(?:记录)?(?:共|有|为|数|只有|仅有)?\d+条/u.test(
      compact,
    )
  )
    return 'scope';
  // A negative line spoken by a character is evidence, not the reviewer's
  // verdict. Inspect the explanation outside quotations for self-refutation.
  const explanation = compact.replace(/「[^「」]*」|“[^“”]*”|"[^"]*"/gu, '');
  if (
    judgment === 'contradicted' &&
    /(?:不构成|并非|而非|没有|未见|不存在|不是|无|无法确认|无法认定)(?:直接|明显|实质性|明确)?(?:的)?(?:矛盾|冲突|互斥)|证据不足|无法同时确证|不足以(?:证明|判断|认定|成立)/u.test(
      explanation,
    )
  )
    return '判断与说明不一致';
  // Do not borrow a name or a quote from a different finding in the same
  // review. Only the passages attached to this judgment count.
  const pages = citations.flatMap(key => scope.passages.get(key) ?? []);
  const quoted = new Set<number>();
  for (const match of statement.matchAll(
    /第\s*([1-9]\d{0,3})\s*集[：:\s]*(?:「([^「」\r\n]+)」|“([^“”\r\n]+)”)/gu,
  )) {
    const no = Number(match[1]);
    const text = (match[2] ?? match[3] ?? '').trim();
    if (
      !/[\p{L}\p{N}]/u.test(text) ||
      !pages.some(p => p.episode === no && p.text.includes(text))
    )
      return '引文未在所标分集的引用段落中找到';
    quoted.add(no);
  }
  if (
    judgment !== 'insufficient' &&
    (judgment === 'contradicted' ||
      scope.requireQuotes ||
      /(?:两|(?<![第0-9])2)集(?:中|里)?(?:都|均|皆)/u.test(compact)) &&
    quoted.size < 2
  )
    return '缺少两个不同分集可定位的原文短句';
  if (
    judgment === 'contradicted' &&
    (!/(?:同一|同场|同日|同刻|同年|同月|同[个件场次]|同[时地]点)/u.test(
      explanation,
    ) ||
      !/(?:互斥|互相排斥|相互排斥|(?:不能|无法|不可能)同时(?:成立|为真|发生)|相反(?:的)?(?:事实|明文|陈述))/u.test(
        explanation,
      ))
  ) {
    return '未说明同一事实的两种说法为何不能同时成立';
  }
  if (scope.passages.size && /\p{Script=Han}/u.test(statement)) {
    const words = new Set(
      (pages.length ? pages : [...scope.passages.values()]).flatMap(
        p => p.text.toLowerCase().match(/[a-z]+/g) ?? [],
      ),
    );
    for (const [word] of statement.matchAll(/\b[A-Z][a-z]{2,}\b/gu)) {
      if (!words.has(word.toLowerCase()))
        return '英文专名未在本项引用段落中找到';
    }
  }
  return '';
}
