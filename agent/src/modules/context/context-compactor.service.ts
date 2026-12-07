import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Message, ToolResultMessage } from '@earendil-works/pi-ai';
import type {
  ActiveSummaryRecord,
  ContextMemoryRepository,
  StructuredSummaryJson,
} from './context-memory.repository.js';
import { TokenBudgetService } from './token-budget.service.js';

const PROTECTED_TAIL_MESSAGES = 6;
const MAX_FOLDED_TOOL_CHARS = 400;
const MIN_TURNS_FOR_SESSION_COMPACTION = 6;
const RETAINED_RECENT_TURNS = 4;
const MAX_ACTIVE_SUMMARIES_BEFORE_ROLLUP = 4;
const ROLLUP_BATCH_SIZE = 3;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

export function ensureSha256Hex(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (SHA256_HEX_PATTERN.test(normalized)) {
    return normalized;
  }
  return createHash('sha256').update(value).digest('hex');
}

function messageTextEstimate(message: Message): string {
  if (message.role === 'user') {
    if (typeof message.content === 'string') return message.content;
    return message.content
      .map((part) => (part.type === 'text' ? part.text : '[binary]'))
      .join('\n');
  }
  if (message.role === 'assistant') {
    return message.content
      .map((part) => {
        if (part.type === 'text') return part.text;
        if (part.type === 'thinking') return part.thinking;
        if (part.type === 'toolCall') {
          return `${part.name}(${JSON.stringify(part.arguments)})`;
        }
        return '';
      })
      .join('\n');
  }
  if (message.role === 'toolResult') {
    return message.content
      .map((part) => (part.type === 'text' ? part.text : '[binary]'))
      .join('\n');
  }
  return typeof message.content === 'string' ? message.content : '';
}

function foldToolResultMessage(message: ToolResultMessage): ToolResultMessage {
  const originalText = message.content
    .map((part) => (part.type === 'text' ? part.text : '[binary]'))
    .join('\n');
  if (originalText.length <= MAX_FOLDED_TOOL_CHARS + 64) {
    return message;
  }
  const head = originalText.slice(0, MAX_FOLDED_TOOL_CHARS).trimEnd();
  return {
    ...message,
    content: [
      {
        type: 'text',
        text: `[已折叠早期工具结果: ${message.toolName}, 原长 ${originalText.length} 字符]\n${head}…`,
      },
    ],
  };
}

function parseOptionalStructuredSummary(
  raw: string,
  evidenceRefs?: readonly string[],
): StructuredSummaryJson | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (text) {
        const stringArray = (value: unknown) =>
          Array.isArray(value)
            ? value
                .filter((v): v is string => typeof v === 'string')
                .map((v) => v.trim())
                .filter(Boolean)
                .slice(0, 8)
            : [];
        const goals = stringArray(obj.goals);
        const decisions = stringArray(obj.decisions);
        const openQuestions = stringArray(obj.openQuestions);
        const canvasRefs = stringArray(obj.canvasRefs);
        const citations = stringArray(obj.evidenceCitations);
        return {
          schemaVersion: 1,
          text: text.slice(0, 800),
          ...(goals.length > 0 ? { goals } : {}),
          ...(decisions.length > 0 ? { decisions } : {}),
          ...(openQuestions.length > 0 ? { openQuestions } : {}),
          ...(canvasRefs.length > 0 ? { canvasRefs } : {}),
          ...(citations.length > 0
            ? { evidenceCitations: citations }
            : evidenceRefs?.length
              ? { evidenceCitations: [...evidenceRefs].slice(0, 12) }
              : {}),
        };
      }
    }
  } catch {
    // Plain text fallback below.
  }
  return {
    schemaVersion: 1,
    text: trimmed.slice(0, 800),
    ...(evidenceRefs?.length
      ? { evidenceCitations: [...evidenceRefs].slice(0, 12) }
      : {}),
  };
}

export interface SessionCompactionInput {
  sessionId: string;
  actorId: string;
  projectId: string;
  modelKey: string;
  promptDigest: string;
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  evidenceRefs?: readonly string[];
  canvasRefs?: readonly string[];
  compactionRecommended?: boolean;
  repository: ContextMemoryRepository;
  summarize?: (transcript: string) => Promise<string>;
}

export interface SessionCompactionResult {
  compacted: boolean;
  summaryId?: string;
  summaryText?: string;
  hasDecisions?: boolean;
  rolledUpSummaryId?: string;
  rolledUpSummaryText?: string;
  invalidatedSummaryIds: string[];
}

/**
 * Dynamic Context Compactor for the standalone Agent service (Design 55 §4.1–§4.2):
 *
 * 1. L0 In-loop guard (`compactInLoopMessages`): invoked from Pi's `convertToLlm`
 *    to fold oversized historical tool results when multi-step tool calling
 *    approaches `availableInputTokens`.
 * 2. L1 Cross-turn rolling compaction (`compactSessionIfNeeded`): compresses
 *    uncompacted turns outside the protected 4-turn tail into structured
 *    `agent.context_summaries` (strict 64-char SHA-256 digests), performs
 *    Roll-up compaction when active summaries exceed 4, and returns invalidated
 *    summary IDs for Milvus synchronization.
 */
@Injectable()
export class ContextCompactorService {
  constructor(private readonly tokenBudget: TokenBudgetService) {}

  compactInLoopMessages(
    messages: readonly Message[],
    maxInputTokens: number,
  ): { messages: Message[]; foldedToolResults: number } {
    if (messages.length === 0 || maxInputTokens <= 0) {
      return { messages: [...messages], foldedToolResults: 0 };
    }

    const costs = messages.map((msg) =>
      this.tokenBudget.estimateTokens(messageTextEstimate(msg)),
    );
    let totalTokens = costs.reduce((sum, n) => sum + n, 0);
    if (totalTokens <= maxInputTokens) {
      return { messages: [...messages], foldedToolResults: 0 };
    }

    const result = [...messages];
    const foldableEnd = Math.max(0, result.length - PROTECTED_TAIL_MESSAGES);
    let foldedToolResults = 0;

    for (let i = 0; i < foldableEnd && totalTokens > maxInputTokens; i += 1) {
      const current = result[i]!;
      if (current.role !== 'toolResult') continue;
      const folded = foldToolResultMessage(current);
      if (folded === current) continue;
      const newCost = this.tokenBudget.estimateTokens(
        messageTextEstimate(folded),
      );
      if (newCost < costs[i]!) {
        totalTokens -= costs[i]! - newCost;
        costs[i] = newCost;
        result[i] = folded;
        foldedToolResults += 1;
      }
    }

    return { messages: result, foldedToolResults };
  }

  async compactSessionIfNeeded(
    input: SessionCompactionInput,
  ): Promise<SessionCompactionResult> {
    const invalidatedSummaryIds: string[] = [];
    if (input.history.length < MIN_TURNS_FOR_SESSION_COMPACTION) {
      return { compacted: false, invalidatedSummaryIds };
    }

    const existingSummaries: ActiveSummaryRecord[] =
      typeof input.repository.listActiveSummaries === 'function'
        ? await input.repository
            .listActiveSummaries(input.sessionId, 32)
            .catch(() => [])
        : [];

    // Separate short-session snapshots from true rolling interval summaries.
    const shortSnapshots = existingSummaries.filter(
      (s) => s.shortSessionSnapshot,
    );
    const intervalSummaries = existingSummaries.filter(
      (s) => !s.shortSessionSnapshot,
    );

    const lastCompactedThroughSeq = intervalSummaries.reduce(
      (max, item) => Math.max(max, item.throughSeq),
      0,
    );
    const uncompactedCount = input.history.length - lastCompactedThroughSeq;
    const shouldCompact =
      input.compactionRecommended === true ||
      uncompactedCount >= MIN_TURNS_FOR_SESSION_COMPACTION;
    if (!shouldCompact) {
      return { compacted: false, invalidatedSummaryIds };
    }

    const sliceStartIndex = Math.max(0, lastCompactedThroughSeq);
    const sliceEndIndex = Math.max(
      0,
      input.history.length - RETAINED_RECENT_TURNS,
    );
    if (sliceEndIndex - sliceStartIndex < 2) {
      return { compacted: false, invalidatedSummaryIds };
    }

    const fromSeq = sliceStartIndex + 1;
    const throughSeq = sliceEndIndex;
    const targetSlice = input.history.slice(sliceStartIndex, sliceEndIndex);
    const transcript = targetSlice
      .map(
        (turn, idx) =>
          `#${sliceStartIndex + idx + 1} [${turn.role}]: ${turn.content}`,
      )
      .join('\n');
    const inputDigest = ensureSha256Hex(transcript);
    const promptDigest = ensureSha256Hex(input.promptDigest);

    let structured: StructuredSummaryJson | undefined;
    if (input.summarize) {
      try {
        const raw = await input.summarize(transcript);
        structured = parseOptionalStructuredSummary(raw, input.evidenceRefs);
      } catch {
        // Fall back to deterministic extraction if summary generation fails.
      }
    }
    if (!structured) {
      structured = this.deterministicExtractStructuredSummary(
        targetSlice,
        input.evidenceRefs,
        input.canvasRefs,
      );
    }
    if (!structured.text) {
      return { compacted: false, invalidatedSummaryIds };
    }

    // Invalidate superseded short-session snapshots now that true L1 compaction runs.
    if (
      shortSnapshots.length > 0 &&
      typeof input.repository.invalidateSummaryIds === 'function'
    ) {
      const removed = await input.repository.invalidateSummaryIds(
        shortSnapshots.map((s) => s.id),
      );
      invalidatedSummaryIds.push(...removed);
    }

    const summaryId = await input.repository.saveContextSummary({
      sessionId: input.sessionId,
      actorId: input.actorId,
      projectId: input.projectId,
      fromSeq,
      throughSeq,
      inputDigest,
      summaryJson: structured as unknown as Record<string, unknown>,
      evidenceRefs: [...(input.evidenceRefs ?? [])],
      modelKey: input.modelKey,
      promptDigest,
    });

    // Roll-up Compaction: merge oldest 3 interval summaries when active count > 4.
    let rolledUpSummaryId: string | undefined;
    let rolledUpSummaryText: string | undefined;
    const updatedIntervalSummaries = [
      ...intervalSummaries,
      {
        id: summaryId,
        sessionId: input.sessionId,
        fromSeq,
        throughSeq,
        summaryText: structured.text,
        hasDecisions: Boolean(structured.decisions?.length),
        shortSessionSnapshot: false,
        createdAt: new Date(),
        evidenceRefs: [...(input.evidenceRefs ?? [])],
      },
    ];
    if (
      updatedIntervalSummaries.length > MAX_ACTIVE_SUMMARIES_BEFORE_ROLLUP &&
      typeof input.repository.invalidateSummaryIds === 'function'
    ) {
      const oldestBatch = updatedIntervalSummaries.slice(0, ROLLUP_BATCH_SIZE);
      const mergedFromSeq = oldestBatch[0]!.fromSeq;
      const mergedThroughSeq = oldestBatch[oldestBatch.length - 1]!.throughSeq;
      const mergedTranscript = oldestBatch
        .map((s) => `[#${s.fromSeq}-${s.throughSeq}] ${s.summaryText}`)
        .join('\n');
      let mergedStructured: StructuredSummaryJson | undefined;
      if (input.summarize) {
        try {
          const rawMerged = await input.summarize(mergedTranscript);
          mergedStructured = parseOptionalStructuredSummary(
            rawMerged,
            input.evidenceRefs,
          );
        } catch {
          // Deterministic roll-up fallback below.
        }
      }
      if (!mergedStructured) {
        mergedStructured = {
          schemaVersion: 1,
          text: oldestBatch
            .map((s) => s.summaryText.slice(0, 220))
            .join('\n')
            .slice(0, 760),
          rolledUp: true,
        };
      } else {
        mergedStructured.rolledUp = true;
      }
      const mergedEvidenceRefs = [
        ...new Set(oldestBatch.flatMap((s) => s.evidenceRefs)),
      ];
      rolledUpSummaryId = await input.repository.saveContextSummary({
        sessionId: input.sessionId,
        actorId: input.actorId,
        projectId: input.projectId,
        fromSeq: mergedFromSeq,
        throughSeq: mergedThroughSeq,
        inputDigest: ensureSha256Hex(`rollup:${mergedTranscript}`),
        summaryJson: mergedStructured as unknown as Record<string, unknown>,
        evidenceRefs: mergedEvidenceRefs,
        modelKey: input.modelKey,
        promptDigest: ensureSha256Hex(`rollup:${promptDigest}`),
      });
      rolledUpSummaryText = mergedStructured.text;
      const rolledOut = await input.repository.invalidateSummaryIds(
        oldestBatch.map((s) => s.id),
      );
      invalidatedSummaryIds.push(...rolledOut);
    }

    return {
      compacted: true,
      summaryId,
      summaryText: structured.text,
      hasDecisions: Boolean(structured.decisions?.length),
      ...(rolledUpSummaryId ? { rolledUpSummaryId } : {}),
      ...(rolledUpSummaryText ? { rolledUpSummaryText } : {}),
      invalidatedSummaryIds,
    };
  }

  deterministicExtractStructuredSummary(
    turns: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
    evidenceRefs?: readonly string[],
    canvasRefs?: readonly string[],
  ): StructuredSummaryJson {
    const goals: string[] = [];
    const decisions: string[] = [];
    const openQuestions: string[] = [];
    const lines: string[] = [];

    for (const turn of turns) {
      const compact = turn.content.replace(/\s+/g, ' ').trim();
      if (!compact) continue;
      const snippet =
        compact.length > 160 ? `${compact.slice(0, 160)}…` : compact;
      if (turn.role === 'user') {
        lines.push(`- 用户需求：${snippet}`);
        if (goals.length < 4) goals.push(snippet);
        if (/[？?]$/.test(compact) && openQuestions.length < 3) {
          openQuestions.push(snippet);
        }
      } else {
        lines.push(`- 助手结论：${snippet}`);
        if (
          /(确定|决定|采用|改为|保留|设定|统一|已创建|已完成)/.test(compact) &&
          decisions.length < 5
        ) {
          decisions.push(snippet);
        }
      }
    }

    return {
      schemaVersion: 1,
      text: lines.slice(-6).join('\n'),
      ...(goals.length > 0 ? { goals } : {}),
      ...(decisions.length > 0 ? { decisions } : {}),
      ...(openQuestions.length > 0 ? { openQuestions } : {}),
      ...(canvasRefs?.length
        ? { canvasRefs: [...canvasRefs].slice(0, 8) }
        : {}),
      ...(evidenceRefs?.length
        ? { evidenceCitations: [...evidenceRefs].slice(0, 12) }
        : {}),
    };
  }
}
