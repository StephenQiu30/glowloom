import { Injectable } from '@nestjs/common';
import { ReasoningSanitizerService } from '../reasoning/reasoning-sanitizer.service.js';
import type { PublicHistoryTurn } from '../reasoning/reasoning-sanitizer.service.js';
import {
  TokenBudgetService,
  type TokenBudgetConfig,
  type TokenBudgetPlan,
} from './token-budget.service.js';

const EVIDENCE_HEADER = '已授权项目证据：\n';
const SUMMARY_HEADER = '历史区间摘要：\n';
const TRUNCATION_SUFFIX = '…[已截断]';
const MIN_TRUNCATED_EXCERPT_TOKENS = 24;

export interface ContextSummarySlice {
  id: string;
  fromSeq: number;
  throughSeq: number;
  summaryText: string;
}

export interface ContextEvidenceSnippet {
  citation: string;
  title: string;
  version: string;
  excerpt: string;
}

export interface ContextAssemblyInput {
  runId: string;
  modelKey: string;
  budget: TokenBudgetConfig;
  systemInstructions: string;
  skillInventoryText?: string;
  activeSkillInstructions?: string;
  currentGoal: string;
  selectionSnapshot?: string;
  confirmedConstraints?: readonly string[];
  evidence?: readonly ContextEvidenceSnippet[];
  preferences?: readonly string[];
  summaries?: readonly ContextSummarySlice[];
  recentHistory?: readonly PublicHistoryTurn[];
}

export interface ContextManifest {
  runId: string;
  modelKey: string;
  budget: TokenBudgetPlan;
  estimatedInputTokens: number;
  compactionRecommended: boolean;
  includedSummaryIds: string[];
  includedEvidenceCitations: string[];
  droppedHistoryCount: number;
  droppedEvidenceCount: number;
}

export interface AssembledContext {
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userPrompt: string;
  manifest: ContextManifest;
}

/**
 * 8-layer priority Context Assembler per Design 48 §7.6.1:
 * 1. System & role instructions
 * 2. Active Skill instructions & progressive discovery inventory
 * 3. Current user request & canvas selection
 * 4. Confirmed task constraints (non-droppable)
 * 5. Authorized project evidence [E1]
 * 6. Persistent user/project preferences
 * 7. Interval compaction summaries
 * 8. Recent full conversation turns (with cross-turn reasoning stripped)
 */
@Injectable()
export class ContextAssemblerService {
  constructor(
    private readonly tokenBudget: TokenBudgetService,
    private readonly reasoningSanitizer: ReasoningSanitizerService,
  ) {}

  assemble(input: ContextAssemblyInput): AssembledContext {
    const budget = this.tokenBudget.plan(input.budget);

    const systemSections = [
      input.systemInstructions.trim(),
      input.activeSkillInstructions?.trim(),
      input.skillInventoryText?.trim(),
      input.confirmedConstraints?.length
        ? `已确认约束（必须遵守）：\n${input.confirmedConstraints.map((c) => `- ${c}`).join('\n')}`
        : undefined,
      input.preferences?.length
        ? `创作者显式偏好：\n${input.preferences.map((p) => `- ${p}`).join('\n')}`
        : undefined,
    ].filter((s): s is string => Boolean(s && s.length > 0));

    const userSections = [
      input.selectionSnapshot?.trim()
        ? `当前选区快照：\n${input.selectionSnapshot.trim()}`
        : undefined,
      input.currentGoal.trim(),
    ].filter((s): s is string => Boolean(s && s.length > 0));

    const systemBase = systemSections.join('\n\n');
    const userPrompt = userSections.join('\n\n');
    let usedTokens =
      this.tokenBudget.estimateTokens(systemBase) +
      this.tokenBudget.estimateTokens(userPrompt);

    // Layer 5: Evidence snippets (gracefully truncate oversized single snippets
    // when budget allows instead of dropping high-priority evidence outright).
    const includedEvidence: ContextEvidenceSnippet[] = [];
    let droppedEvidenceCount = 0;
    const evidenceHeaderCost = this.tokenBudget.estimateTokens(EVIDENCE_HEADER);
    const suffixCost = this.tokenBudget.estimateTokens(TRUNCATION_SUFFIX);
    for (const item of input.evidence ?? []) {
      const headerOverhead =
        includedEvidence.length === 0 ? evidenceHeaderCost : 0;
      const prefix = `[${item.citation}] ${item.title} (${item.version.slice(0, 8)}): `;
      const rendered = `${prefix}${item.excerpt}`;
      const cost = headerOverhead + this.tokenBudget.estimateTokens(rendered);
      if (usedTokens + cost <= budget.availableInputTokens) {
        includedEvidence.push(item);
        usedTokens += cost;
      } else {
        const prefixCost =
          headerOverhead + this.tokenBudget.estimateTokens(prefix) + suffixCost;
        const remainingForExcerpt =
          budget.availableInputTokens - usedTokens - prefixCost;
        if (remainingForExcerpt >= MIN_TRUNCATED_EXCERPT_TOKENS) {
          const truncatedExcerpt = this.tokenBudget.truncateToTokens(
            item.excerpt,
            remainingForExcerpt,
          );
          if (truncatedExcerpt.length > 0) {
            const finalExcerpt = `${truncatedExcerpt}${TRUNCATION_SUFFIX}`;
            const finalCost =
              headerOverhead +
              this.tokenBudget.estimateTokens(`${prefix}${finalExcerpt}`);
            if (usedTokens + finalCost <= budget.availableInputTokens) {
              includedEvidence.push({ ...item, excerpt: finalExcerpt });
              usedTokens += finalCost;
              continue;
            }
          }
        }
        droppedEvidenceCount += 1;
      }
    }

    // Layer 7: Interval summaries (account for section header and seq prefix).
    const includedSummaries: ContextSummarySlice[] = [];
    const summaryHeaderCost = this.tokenBudget.estimateTokens(SUMMARY_HEADER);
    for (const summary of input.summaries ?? []) {
      const headerOverhead =
        includedSummaries.length === 0 ? summaryHeaderCost : 0;
      const rendered = `[#${summary.fromSeq}-${summary.throughSeq}] ${summary.summaryText}`;
      const cost = headerOverhead + this.tokenBudget.estimateTokens(rendered);
      if (usedTokens + cost <= budget.availableInputTokens) {
        includedSummaries.push(summary);
        usedTokens += cost;
      }
    }

    // Layer 8: Recent full turns (strip prior reasoning blocks; keep newest first)
    const cleanHistory =
      this.reasoningSanitizer.stripReasoningFromCrossTurnHistory(
        input.recentHistory ?? [],
      );
    const keptReversed: Array<{ role: 'user' | 'assistant'; content: string }> =
      [];
    let droppedHistoryCount = 0;
    for (let i = cleanHistory.length - 1; i >= 0; i -= 1) {
      const turn = cleanHistory[i]!;
      const cost = this.tokenBudget.estimateTokens(turn.content);
      if (usedTokens + cost <= budget.availableInputTokens) {
        keptReversed.push(turn);
        usedTokens += cost;
      } else {
        droppedHistoryCount += i + 1;
        break;
      }
    }
    const history = keptReversed.reverse();

    const extraSystemParts: string[] = [systemBase];
    if (includedEvidence.length > 0) {
      extraSystemParts.push(
        `${EVIDENCE_HEADER}${includedEvidence
          .map(
            (e) =>
              `[${e.citation}] ${e.title} (${e.version.slice(0, 8)}): ${e.excerpt}`,
          )
          .join('\n')}`,
      );
    }
    if (includedSummaries.length > 0) {
      extraSystemParts.push(
        `${SUMMARY_HEADER}${includedSummaries
          .map((s) => `[#${s.fromSeq}-${s.throughSeq}] ${s.summaryText}`)
          .join('\n')}`,
      );
    }

    return {
      systemPrompt: extraSystemParts.filter(Boolean).join('\n\n'),
      history,
      userPrompt,
      manifest: {
        runId: input.runId,
        modelKey: input.modelKey,
        budget,
        estimatedInputTokens: usedTokens,
        compactionRecommended:
          usedTokens >= budget.compactionThresholdTokens ||
          droppedHistoryCount > 0,
        includedSummaryIds: includedSummaries.map((s) => s.id),
        includedEvidenceCitations: includedEvidence.map((e) => e.citation),
        droppedHistoryCount,
        droppedEvidenceCount,
      },
    };
  }
}
