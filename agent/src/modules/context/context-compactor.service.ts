import {
  mergeSummaries,
  summarizeSource,
  type HistoryTurn,
  type MemorySource,
  type StructuredSummaryJson,
} from './summary-source.helper.js';
import {AgentError} from '../../common/errors/agent.errors.js';
import {Injectable} from '@nestjs/common';
import {createHash} from 'node:crypto';
import type {Message, ToolResultMessage} from '@earendil-works/pi-ai';
import type {
  ActiveSummaryRecord,
  ContextMemoryRepository,
} from './context-memory.repository.js';
import {TokenBudgetService} from './token-budget.service.js';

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
      .map(part => (part.type === 'text' ? part.text : '[binary]'))
      .join('\n');
  }
  if (message.role === 'assistant') {
    return message.content
      .map(part => {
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
      .map(part => (part.type === 'text' ? part.text : '[binary]'))
      .join('\n');
  }
  return typeof message.content === 'string' ? message.content : '';
}

function foldToolResultMessage(message: ToolResultMessage): ToolResultMessage {
  const originalText = message.content
    .map(part => (part.type === 'text' ? part.text : '[binary]'))
    .join('\n');
  if (
    originalText.length <= MAX_FOLDED_TOOL_CHARS + 64 &&
    !message.content.some(p => p.type === 'image')
  ) {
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

export interface SessionCompactionInput {
  sessionId: string;
  actorId: string;
  projectId: string;
  modelKey: string;
  promptDigest: string;
  history: readonly HistoryTurn[];
  source?: MemorySource;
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
 *    summary IDs for the compaction result.
 */
@Injectable()
export class ContextCompactorService {
  constructor(private readonly tokenBudget: TokenBudgetService) {}

  compactInLoopMessages(
    messages: readonly Message[],
    maxInputTokens: number,
  ): {
    messages: Message[];
    foldedToolResults: number;
    trimmedMessages: number;
  } {
    if (messages.length === 0 || maxInputTokens <= 0) {
      return {
        messages: [...messages],
        foldedToolResults: 0,
        trimmedMessages: 0,
      };
    }

    const costs = messages.map(
      msg =>
        this.tokenBudget.estimateTokens(messageTextEstimate(msg)) +
        // Owner frames are bounded at 640px. Include a conservative per-frame
        // allowance so older samples can be folded without serializing binary data.
        ((msg.role === 'toolResult' || msg.role === 'user') &&
        typeof msg.content !== 'string'
          ? msg.content.filter(p => p.type === 'image').length * 1024
          : 0),
    );
    let totalTokens = costs.reduce((sum, n) => sum + n, 0);
    if (totalTokens <= maxInputTokens) {
      return {
        messages: [...messages],
        foldedToolResults: 0,
        trimmedMessages: 0,
      };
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

    const hasProtectedImageRef = result.some(
      m =>
        (m.role === 'user' &&
          typeof m.content !== 'string' &&
          m.content.some(p => p.type === 'image')) ||
        (m.role === 'toolResult' &&
          !m.isError &&
          /^(?:glowloom_)?media_reference_inspect$/.test(m.toolName)),
    );

    if (totalTokens > maxInputTokens && hasProtectedImageRef) {
      throw new AgentError(
        'invalid_request',
        '参考内容超出当前模型的上下文，请减少素材或缩短文档。',
      );
    }

    // Tool-pair-safe atomic turn trimming: if still over budget after folding
    // oversized tool results, drop oldest complete turns while preserving the
    // leading system message and never splitting an assistant(toolCall) from
    // its matching toolResult messages.
    let trimmedMessages = 0;
    if (
      totalTokens > maxInputTokens &&
      result.length > PROTECTED_TAIL_MESSAGES + 1
    ) {
      const headStart = result[0]?.role === 'system' ? 1 : 0;
      const maxCut = Math.max(
        headStart,
        result.length - PROTECTED_TAIL_MESSAGES,
      );
      // Find the earliest safe cut boundary (a `user` message or a non-toolResult
      // message not preceded by an assistant toolCall batch) that brings tokens
      // within budget.
      let cut = headStart;
      let droppedTokens = 0;
      const isSafeBoundary = (idx: number) => {
        const msg = result[idx];
        if (!msg) return false;
        if (msg.role === 'toolResult') return false;
        const prev = idx > headStart ? result[idx - 1] : undefined;
        if (
          prev?.role === 'assistant' &&
          prev.content.some(part => part.type === 'toolCall')
        ) {
          return false;
        }
        return true;
      };

      let bestSafeCut = headStart;
      for (let i = headStart; i < maxCut; i += 1) {
        droppedTokens += costs[i]!;
        const candidate = i + 1;
        if (isSafeBoundary(candidate)) {
          bestSafeCut = candidate;
          if (totalTokens - droppedTokens <= maxInputTokens) {
            cut = candidate;
            break;
          }
        }
      }
      if (cut === headStart && bestSafeCut > headStart) {
        cut = bestSafeCut;
      }

      if (cut > headStart) {
        trimmedMessages = cut - headStart;
        const compactedNotice: Message = {
          role: 'user',
          content: `[上下文自动压缩：已安全折叠早期 ${trimmedMessages} 条历史消息以适配模型窗口，工具调用对保持完整]`,
          timestamp: Date.now(),
        };
        const head = headStart > 0 ? [result[0]!] : [];
        const tail = result.slice(cut);
        return {
          messages: [...head, compactedNotice, ...tail],
          foldedToolResults,
          trimmedMessages,
        };
      }
    }

    return {messages: result, foldedToolResults, trimmedMessages};
  }

  async compactSessionIfNeeded(
    input: SessionCompactionInput,
  ): Promise<SessionCompactionResult> {
    const invalidatedSummaryIds: string[] = [];
    if (input.history.length < MIN_TURNS_FOR_SESSION_COMPACTION) {
      return {compacted: false, invalidatedSummaryIds};
    }

    const existingSummaries: ActiveSummaryRecord[] =
      typeof input.repository.listActiveSummaries === 'function'
        ? await input.repository
            .listActiveSummaries(input.sessionId, 32, input.source)
            .catch(() => [])
        : [];

    // Separate short-session snapshots from true rolling interval summaries.
    const shortSnapshots = existingSummaries.filter(
      s => s.shortSessionSnapshot,
    );
    const intervalSummaries = existingSummaries.filter(
      s => !s.shortSessionSnapshot,
    );

    const lastCompactedThroughSeq = intervalSummaries.reduce(
      (max, item) => Math.max(max, item.throughSeq),
      0,
    );
    const seq = (index: number) => input.history[index]?.sequence ?? index + 1;
    const sliceStartIndex = input.history.findIndex(
      (_, i) => seq(i) > lastCompactedThroughSeq,
    );
    if (sliceStartIndex < 0) return {compacted: false, invalidatedSummaryIds};
    const uncompactedCount = input.history.length - sliceStartIndex;
    const shouldCompact =
      input.compactionRecommended === true ||
      uncompactedCount >= MIN_TURNS_FOR_SESSION_COMPACTION;
    if (!shouldCompact) {
      return {compacted: false, invalidatedSummaryIds};
    }

    const sliceEndIndex = Math.max(
      0,
      input.history.length - RETAINED_RECENT_TURNS,
    );
    if (sliceEndIndex - sliceStartIndex < 2) {
      return {compacted: false, invalidatedSummaryIds};
    }

    const fromSeq = seq(sliceStartIndex);
    const throughSeq = seq(sliceEndIndex - 1);
    const targetSlice = input.history.slice(sliceStartIndex, sliceEndIndex);
    const transcript = targetSlice
      .map(
        (turn, idx) =>
          `#${seq(sliceStartIndex + idx)} [${turn.role}]: ${turn.content}`,
      )
      .join('\n');
    const inputDigest = ensureSha256Hex(
      JSON.stringify([input.source?.sourceRevision, transcript]),
    );
    const promptDigest = ensureSha256Hex(input.promptDigest);

    let selected: string | undefined;
    if (input.summarize) {
      try {
        selected = await input.summarize(transcript);
      } catch {
        /* deterministic extraction below */
      }
    }
    const structured = summarizeSource(
      targetSlice,
      input.evidenceRefs,
      input.canvasRefs,
      selected,
    );
    if (!structured.text) {
      return {compacted: false, invalidatedSummaryIds};
    }

    const replaced = shortSnapshots.map(item => item.id);
    const summaryId = await input.repository.saveContextSummary({
      supersedes: replaced,
      ...(input.source ? {source: input.source} : {}),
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

    invalidatedSummaryIds.push(...replaced);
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
        .map(s => `[#${s.fromSeq}-${s.throughSeq}] ${s.summaryText}`)
        .join('\n');
      const mergedStructured = mergeSummaries(
        oldestBatch.map(row => row.summaryText),
      );
      const mergedEvidenceRefs = [
        ...new Set(oldestBatch.flatMap(s => s.evidenceRefs)),
      ];
      rolledUpSummaryId = await input.repository.saveContextSummary({
        supersedes: oldestBatch.map(row => row.id),
        ...(input.source ? {source: input.source} : {}),
        sessionId: input.sessionId,
        actorId: input.actorId,
        projectId: input.projectId,
        fromSeq: mergedFromSeq,
        throughSeq: mergedThroughSeq,
        inputDigest: ensureSha256Hex(
          JSON.stringify([
            'rollup',
            input.source?.sourceRevision,
            mergedTranscript,
          ]),
        ),
        summaryJson: mergedStructured as unknown as Record<string, unknown>,
        evidenceRefs: mergedEvidenceRefs,
        modelKey: input.modelKey,
        promptDigest: ensureSha256Hex(`rollup:${promptDigest}`),
      });
      rolledUpSummaryText = mergedStructured.text;
      invalidatedSummaryIds.push(...oldestBatch.map(s => s.id));
    }

    return {
      compacted: true,
      summaryId,
      summaryText: structured.text,
      hasDecisions: Boolean(structured.decisions?.length),
      ...(rolledUpSummaryId ? {rolledUpSummaryId} : {}),
      ...(rolledUpSummaryText ? {rolledUpSummaryText} : {}),
      invalidatedSummaryIds,
    };
  }

  deterministicExtractStructuredSummary(
    turns: ReadonlyArray<{role: 'user' | 'assistant'; content: string}>,
    evidenceRefs?: readonly string[],
    canvasRefs?: readonly string[],
  ): StructuredSummaryJson {
    return summarizeSource(turns, evidenceRefs, canvasRefs);
  }
}
