/**
 * Memory write hygiene guards (Design 58 §4.1 & FR-AGOV-03):
 * Filters tentative speculation / unconfirmed drafts and deduplicates redundant
 * entries before persisting L1 summaries or L2 preferences / episodic memories.
 */

const TENTATIVE_SPECULATION_RE =
  /(?:也许可以|或许试一下|先随便聊聊|假设如果|脑暴草稿|不确定是不是|纯猜测|还没定下来)/;

const CONFIRMED_DECISION_RE =
  /(?:已确认|确定采用|统一按|以后都|记住|定稿|必须遵守|最终决定)/;

export interface MemoryHygieneResult {
  allowed: boolean;
  reason: 'confirmed' | 'filtered_speculation' | 'duplicate' | 'empty';
  normalizedValue: string;
}

export function normalizeMemoryText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function evaluateMemoryWriteHygiene(
  candidate: string,
  existingValues: readonly string[] = [],
): MemoryHygieneResult {
  const normalizedValue = normalizeMemoryText(candidate);
  if (normalizedValue.length < 2) {
    return {allowed: false, reason: 'empty', normalizedValue};
  }

  if (
    TENTATIVE_SPECULATION_RE.test(normalizedValue) &&
    !CONFIRMED_DECISION_RE.test(normalizedValue)
  ) {
    return {
      allowed: false,
      reason: 'filtered_speculation',
      normalizedValue,
    };
  }

  const lower = normalizedValue.toLowerCase();
  for (const existing of existingValues) {
    const existingLower = normalizeMemoryText(existing).toLowerCase();
    if (!existingLower) continue;
    if (
      existingLower === lower ||
      (lower.length >= 16 && existingLower.includes(lower))
    ) {
      return {
        allowed: false,
        reason: 'duplicate',
        normalizedValue,
      };
    }
  }

  return {allowed: true, reason: 'confirmed', normalizedValue};
}

export function sanitizeSummaryDecisions(
  decisions: readonly string[],
): string[] {
  const accepted: string[] = [];
  for (const item of decisions) {
    const verdict = evaluateMemoryWriteHygiene(item, accepted);
    if (verdict.allowed) {
      accepted.push(verdict.normalizedValue);
    }
  }
  return accepted;
}

export function preferenceIntent(text: string) {
  const source = normalizeMemoryText(text);
  if (
    !source ||
    source.length > 700 ||
    /[?？]|(?:不要|不用|别|禁止|不必|不想|无需|没有要求|并非)(?:再|帮我)?(?:记|保存|存|忘|删除)|假设|也许|可能|仅本次|只这次|测试语句|台词|[“”`"]|密码|密钥|口令|api[_ -]?key|authorization:|bearer\s+|sk-[a-z0-9]{8,}/i.test(
      source,
    )
  )
    return;
  const scope = /(?:所有项目|每个项目|全局|跨项目)/u.test(source)
    ? ('actor' as const)
    : ('project' as const);
  const save =
    /(?:^|[，,。；;])(?:请|帮我|请帮我)?(?:记住|记下|保存为个人偏好|以后(?:都|输出|回复|请|默认)|后续(?:都|统一|默认|回复)|今后(?:都|请|默认))/u.test(
      source,
    );
  const remove =
    /(?:^|[，,。；;])(?:请|帮我|请帮我)?(?:忘掉|忘记|删除(?:全局|项目|之前|我的)?偏好|移除(?:全局|项目|之前|我的)?偏好)/u.test(
      source,
    );
  if (save === remove) return;
  return {
    scope,
    source,
    action: save ? ('save' as const) : ('delete' as const),
  };
}
