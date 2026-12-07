import { Inject, Injectable, Optional } from '@nestjs/common';
import type { GatewayDispatchIdentity } from '../gateway/gateway.types.js';
import {
  RAG_QUERY_REWRITE_PROVIDER_TOKEN,
  type OptimizedQueryPlan,
  type RagConversationTurn,
  type RagQueryRewriteProvider,
} from './rag.types.js';

const MAX_GO_QUERY_RUNES = 156;
const DEFAULT_MAX_SUB_QUERIES = 4;

const PRONOUN_OR_DEICTIC_RE =
  /(?:他|她|它|他们|她们|这枚|这个|那个|那把|这把|那封|这封|刚才|上面|上一场|上一集|该镜|这里|那里)/;
const QUOTE_RE = /[「『《"']([^「」『』《》"']{2,24})[」』》"']/g;
const LOCATOR_RE = /第[一二三四五六七八九十百千0-9]+[集场镜幕]/g;
const KEY_NOUN_RE =
  /(?:银戒|金戒|戒指|刻字|钥匙|玉佩|铜铃|手机|匕首|手枪|族徽|密信|合约|药瓶|项链|怀表|服装|道具|台词|伏笔)/g;
const BOILERPLATE_PREFIX_RE =
  /^(?:请帮我|麻烦你|帮忙|请|帮我)?(?:核查一下|核查|检查一下|检查|查一下|查查|确认一下|确认|分析一下|分析|看看|告诉我|请问)[:：，,\s]*/;
const TRAILING_PUNCT_RE = /[？?！!。.;；，,\s]+$/;

function truncateRunes(value: string, maxRunes: number): string {
  const chars = [...value.trim().replace(/\s+/g, ' ')];
  return chars.length <= maxRunes
    ? chars.join('')
    : chars.slice(0, maxRunes).join('');
}

function extractHintsFromText(text: string): {
  entities: string[];
  locators: string[];
} {
  const entities: string[] = [];
  const locators: string[] = [];

  QUOTE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = QUOTE_RE.exec(text)) !== null) {
    const token = match[1]?.trim();
    if (token) entities.push(token);
  }

  KEY_NOUN_RE.lastIndex = 0;
  while ((match = KEY_NOUN_RE.exec(text)) !== null) {
    if (match[0]) entities.push(match[0]);
  }

  LOCATOR_RE.lastIndex = 0;
  while ((match = LOCATOR_RE.exec(text)) !== null) {
    if (match[0]) locators.push(match[0]);
  }

  return {
    entities: [...new Set(entities)],
    locators: [...new Set(locators)],
  };
}

function stripBoilerplate(question: string): string {
  return question
    .trim()
    .replace(BOILERPLATE_PREFIX_RE, '')
    .replace(TRAILING_PUNCT_RE, '')
    .trim();
}

export interface QueryOptimizationInput {
  question: string;
  aliases?: readonly string[];
  recentHistory?: readonly RagConversationTurn[];
  maxSubQueries?: number;
  includeCounterQuery?: boolean;
  identity?: GatewayDispatchIdentity;
  modelKey?: string;
  signal?: AbortSignal;
}

/**
 * Standalone Agent-side Query & Prompt Optimizer for RAG retrieval.
 *
 * Performs:
 * 1. Optional LLM-backed query rewriting via `RAG_QUERY_REWRITE_PROVIDER_TOKEN`
 *    with automatic fallback to deterministic optimization;
 * 2. Coreference grounding from recent conversation turns when the question
 *    contains pronouns/deictic references;
 * 3. Boilerplate stripping, entity/locator extraction, alias expansion, and
 *    counter-evidence query generation for continuity review.
 */
@Injectable()
export class QueryOptimizerService {
  constructor(
    @Optional()
    @Inject(RAG_QUERY_REWRITE_PROVIDER_TOKEN)
    private readonly rewriteProvider?: RagQueryRewriteProvider,
  ) {}

  planSync(input: QueryOptimizationInput): OptimizedQueryPlan {
    return this.buildRulePlan(input);
  }

  async optimize(input: QueryOptimizationInput): Promise<OptimizedQueryPlan> {
    const rulePlan = this.buildRulePlan(input);
    if (!this.rewriteProvider) {
      return rulePlan;
    }

    const maxQueries = Math.max(
      1,
      Math.min(8, input.maxSubQueries ?? DEFAULT_MAX_SUB_QUERIES),
    );
    try {
      const rewritten = await this.rewriteProvider.rewrite({
        question: rulePlan.primaryQuery,
        ...(input.recentHistory ? { recentHistory: input.recentHistory } : {}),
        ...(input.aliases ? { aliases: input.aliases } : {}),
        ...(input.includeCounterQuery !== undefined
          ? { includeCounterQuery: input.includeCounterQuery }
          : {}),
        maxQueries,
        ...(input.identity ? { identity: input.identity } : {}),
        ...(input.modelKey ? { modelKey: input.modelKey } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      });
      const merged = this.mergeQueries(
        [rulePlan.primaryQuery, ...rewritten, ...rulePlan.queries],
        maxQueries,
      );
      if (merged.length > 0) {
        return {
          ...rulePlan,
          queries: merged,
          strategy: 'llm_rewrite',
        };
      }
    } catch {
      input.signal?.throwIfAborted();
      // Gracefully fall back to deterministic query optimization.
    }
    return rulePlan;
  }

  private buildRulePlan(input: QueryOptimizationInput): OptimizedQueryPlan {
    const maxQueries = Math.max(
      1,
      Math.min(8, input.maxSubQueries ?? DEFAULT_MAX_SUB_QUERIES),
    );
    const normalizedQuestion = truncateRunes(
      input.question,
      MAX_GO_QUERY_RUNES,
    );
    const currentHints = extractHintsFromText(normalizedQuestion);

    const historyEntities: string[] = [];
    const historyLocators: string[] = [];
    const needsCoref =
      PRONOUN_OR_DEICTIC_RE.test(normalizedQuestion) &&
      currentHints.entities.length === 0 &&
      (input.recentHistory?.length ?? 0) > 0;

    if (needsCoref && input.recentHistory) {
      const recentWindow = input.recentHistory.slice(-4);
      for (let i = recentWindow.length - 1; i >= 0; i -= 1) {
        const turn = recentWindow[i]!;
        const hints = extractHintsFromText(turn.content);
        for (const entity of hints.entities) {
          if (!historyEntities.includes(entity)) historyEntities.push(entity);
        }
        for (const locator of hints.locators) {
          if (!historyLocators.includes(locator)) historyLocators.push(locator);
        }
      }
    }

    const resolvedFromHistory =
      needsCoref && (historyEntities.length > 0 || historyLocators.length > 0);
    const entityHints = [
      ...new Set([
        ...(input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
        ...currentHints.entities,
        ...historyEntities,
      ]),
    ];
    const locatorHints = [
      ...new Set([...currentHints.locators, ...historyLocators]),
    ];

    const primaryQuery = resolvedFromHistory
      ? truncateRunes(
          `${[...historyLocators.slice(0, 1), ...historyEntities.slice(0, 2)].join(' ')} ${normalizedQuestion}`,
          MAX_GO_QUERY_RUNES,
        )
      : normalizedQuestion;

    const queries: string[] = [];
    const seen = new Set<string>();
    const push = (raw: string): boolean => {
      const normalized = truncateRunes(raw, MAX_GO_QUERY_RUNES);
      if (!normalized || seen.has(normalized) || queries.length >= maxQueries) {
        return false;
      }
      seen.add(normalized);
      queries.push(normalized);
      return true;
    };

    push(primaryQuery);

    // Reserve 1 slot for counter-evidence query when requested and maxQueries >= 2.
    const reserveCounterSlot =
      Boolean(input.includeCounterQuery) && maxQueries >= 2;
    const preCounterLimit = reserveCounterSlot ? maxQueries - 1 : maxQueries;

    const pushBeforeCounter = (raw: string) => {
      if (queries.length >= preCounterLimit) return;
      push(raw);
    };

    // 1. Explicit aliases first.
    for (const alias of input.aliases ?? []) {
      pushBeforeCounter(alias);
    }

    // 2. Quoted / extracted entity hints and locator hints.
    for (const entity of currentHints.entities) {
      pushBeforeCounter(entity);
    }
    for (const locator of currentHints.locators) {
      pushBeforeCounter(locator);
    }

    // 3. Denoised core question if meaningfully shorter than original.
    const cleaned = stripBoilerplate(normalizedQuestion);
    if (
      cleaned &&
      cleaned !== normalizedQuestion &&
      cleaned.length >= 4 &&
      cleaned.length <= normalizedQuestion.length - 2
    ) {
      pushBeforeCounter(cleaned);
    }

    // 4. History-grounded entities if coreference resolution triggered.
    for (const entity of historyEntities) {
      pushBeforeCounter(entity);
    }

    // 5. Counter-evidence query (supports negation & spoiler checks).
    let hasCounterQuery = false;
    if (input.includeCounterQuery && queries.length < maxQueries) {
      const primaryHint =
        input.aliases?.[0]?.trim() ||
        currentHints.entities[0] ||
        historyEntities[0] ||
        locatorHints[0];
      if (primaryHint) {
        hasCounterQuery = push(`${primaryHint} 未 还没 隐藏 揭示`);
      }
    }

    return {
      primaryQuery,
      queries,
      entityHints,
      locatorHints,
      resolvedFromHistory,
      hasCounterQuery,
      strategy: 'rule_optimized',
    };
  }

  private mergeQueries(candidates: readonly string[], max: number): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const normalized = truncateRunes(candidate, MAX_GO_QUERY_RUNES);
      if (!normalized || seen.has(normalized) || out.length >= max) continue;
      seen.add(normalized);
      out.push(normalized);
    }
    return out;
  }
}
