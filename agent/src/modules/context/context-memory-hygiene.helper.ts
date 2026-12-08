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
    return { allowed: false, reason: 'empty', normalizedValue };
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

  return { allowed: true, reason: 'confirmed', normalizedValue };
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
