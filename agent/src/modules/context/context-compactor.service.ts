import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Message, ToolResultMessage } from '@earendil-works/pi-ai';
import type { ContextMemoryRepository } from './context-memory.repository.js';
import { TokenBudgetService } from './token-budget.service.js';

const PROTECTED_TAIL_MESSAGES = 6;
const MAX_FOLDED_TOOL_CHARS = 400;
const MIN_TURNS_FOR_SESSION_COMPACTION = 6;
const RETAINED_RECENT_TURNS = 4;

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

export interface SessionCompactionInput {
  sessionId: string;
  actorId: string;
  projectId: string;
  modelKey: string;
  promptDigest: string;
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  evidenceRefs?: readonly string[];
  repository: ContextMemoryRepository;
  summarize?: (transcript: string) => Promise<string>;
}

/**
 * Dynamic Context Compactor for the standalone Agent service (Design 48 §4.7):
 *
 * 1. In-loop guard (`compactInLoopMessages`): invoked from Pi's `convertToLlm`
 *    to fold oversized historical tool results when multi-step tool calling
 *    approaches `availableInputTokens`, preserving system instructions, active
 *    user goals, recent turns, and paired `toolCall / toolResult` integrity.
 * 2. Cross-turn session compaction (`compactSessionIfNeeded`): persists
 *    idempotent interval summaries to `agent.context_summaries` when
 *    `ContextAssemblerService` signals `compactionRecommended`.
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
  ): Promise<{ compacted: boolean; summaryId?: string }> {
    if (input.history.length < MIN_TURNS_FOR_SESSION_COMPACTION) {
      return { compacted: false };
    }
    const sliceEnd = Math.max(0, input.history.length - RETAINED_RECENT_TURNS);
    if (sliceEnd < 2) {
      return { compacted: false };
    }

    const targetSlice = input.history.slice(0, sliceEnd);
    const transcript = targetSlice
      .map((turn, idx) => `#${idx + 1} [${turn.role}]: ${turn.content}`)
      .join('\n');
    const inputDigest = createHash('sha256').update(transcript).digest('hex');

    let summaryText = '';
    if (input.summarize) {
      try {
        summaryText = (await input.summarize(transcript)).trim();
      } catch {
        // Fall back to deterministic extraction if summary generation fails.
      }
    }
    if (!summaryText) {
      summaryText = this.deterministicExtractSummary(targetSlice);
    }
    if (!summaryText) {
      return { compacted: false };
    }

    const summaryId = await input.repository.saveContextSummary({
      sessionId: input.sessionId,
      actorId: input.actorId,
      projectId: input.projectId,
      fromSeq: 1,
      throughSeq: sliceEnd,
      inputDigest,
      summaryJson: { text: summaryText },
      evidenceRefs: [...(input.evidenceRefs ?? [])],
      modelKey: input.modelKey,
      promptDigest: input.promptDigest,
    });
    return { compacted: true, summaryId };
  }

  private deterministicExtractSummary(
    turns: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  ): string {
    const lines: string[] = [];
    for (const turn of turns) {
      const compact = turn.content.replace(/\s+/g, ' ').trim();
      if (!compact) continue;
      const prefix = turn.role === 'user' ? '用户需求' : '助手结论';
      lines.push(
        `- ${prefix}：${compact.length > 160 ? `${compact.slice(0, 160)}…` : compact}`,
      );
    }
    return lines.slice(-6).join('\n');
  }
}
