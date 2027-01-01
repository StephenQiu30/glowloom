// Keep the full bounds even when the per-turn tool budget can only open a
// prefix. Never treat the far endpoint of a long range as the next episode.
export function episodeSelection(question: string) {
  const requested = new Set<number>();
  let first = Infinity;
  let last = 0;
  let omitted = false;
  for (const match of question.matchAll(
    /第\s*(\d{1,4}(?:\s*(?:集\s*)?[、，,和与至到–—~～-]\s*第?\s*\d{1,4})*)\s*集|\bep(?:isode)?\.?\s*(\d{1,4}(?:\s*(?:to|[–—~-])\s*(?:ep(?:isode)?\.?\s*)?\d{1,4})?)(?!\d)/giu,
  )) {
    let previous = 0;
    for (const part of (match[1] ?? match[2]!).matchAll(/(\D*)(\d+)/gu)) {
      const n = Number(part[2]);
      if (!n) continue;
      first = Math.min(first, n);
      last = Math.max(last, n);
      if (previous && /至|到|to|[–—~～-]/iu.test(part[1]!)) {
        const step = previous < n ? 1 : -1;
        for (let i = previous; i !== n && requested.size < 13; i += step)
          requested.add(i);
      }
      if (requested.size < 13) requested.add(n);
      else if (!requested.has(n)) omitted = true;
      previous = n;
    }
  }
  return {requested: [...requested], first, last, omitted};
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
  complete: number[];
  partial: number[];
  words: ReadonlySet<string>;
  records?: {
    automatic: number;
    confirmed: number;
    truncated: boolean;
    incomplete: boolean;
  };
};

export function unreadBetween(scope: Omit<ReviewScope, 'words'>) {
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
    if (records.truncated) lines.push('关系记录未读完');
    else {
      lines.push(
        `所查关系中有人工确认 ${records.confirmed} 条，自动建议 ${records.automatic} 条`,
      );
      if (records.incomplete) lines.push('部分场次尚未核对完');
    }
  }
  return lines.join('。') + '。';
}

export function checkReviewClaim(
  scope: ReviewScope,
  judgment: string,
  statement: string,
) {
  // A character opening a door or reading a message can be a story event.
  const compact = statement.replace(/\s/gu, '');
  if (
    /(?:本轮|本次|正文|[零〇一二三四五六七八九十百\d]集|范围)(?:均|都|仍|尚|并|只|仅|还|没有|已经|已|的){0,3}(?:未[能曾]?查|未读|未打开|已读|只读|仅读|查阅|打开正文|读取|通读)|(?:未|已|仅|只|没有)(?:全部|完整|部分|实际|能)?(?:查阅|查读|读取|读完|打开|通读)(?:了)?(?:第|本集|正文|分集)|(?:人工确认|人工核对|自动建议)(?:记录)?(?:共|有|为|数|只有|仅有)?\d+条/u.test(
      compact,
    )
  )
    return 'scope';
  if (
    judgment === 'contradicted' &&
    /不构成(?:直接)?(?:矛盾|冲突)|(?:并非|而非|没有|未见|不存在|不是)(?:直接|明显|实质性|明确)?(?:的)?(?:矛盾|冲突)/u.test(
      compact,
    )
  )
    return '判断与说明不一致';
  // In Chinese copy about a Latin-script source, an unseen title-case name
  // can be a fabricated character or location. Never silently autocorrect it.
  if (scope.words.size && /\p{Script=Han}/u.test(statement)) {
    for (const [word] of statement.matchAll(/\b[A-Z][a-z]{2,}\b/gu)) {
      if (!scope.words.has(word.toLowerCase()))
        return '英文专名未在已读正文中找到';
    }
  }
  return '';
}
