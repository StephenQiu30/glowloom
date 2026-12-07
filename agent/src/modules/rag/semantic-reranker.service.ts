import { Inject, Injectable, Optional } from '@nestjs/common';
import type { GatewayDispatchIdentity } from '../gateway/gateway.types.js';
import {
  RAG_SEMANTIC_RERANK_PROVIDER_TOKEN,
  type RagSemanticRerankProvider,
  type SemanticRerankDocument,
} from './rag.types.js';

const COUNTER_EVIDENCE_RE =
  /(?:还没|没有|未曾|从未|并未|不是|不能|遮住|遮挡|藏进|藏起|隐藏|未展示|首次|揭示|秘密|否认|绝不|尚未)/;

function tokenizeForCrossScore(text: string): Set<string> {
  const normalized = text.toLowerCase().trim();
  const tokens = new Set<string>();
  for (const word of normalized.split(
    /[\s,.;:!?()[\]{}<>/\\|"'，。；：！？（）【】《》、]+/,
  )) {
    if (word.length >= 2) {
      tokens.add(word);
    }
    const cjk = [...word].filter((ch) => /[\u4e00-\u9fa5]/.test(ch));
    for (let i = 0; i < cjk.length - 1; i += 1) {
      tokens.add(`${cjk[i]}${cjk[i + 1]}`);
    }
  }
  return tokens;
}

function tokenCoverage(
  queryTokens: ReadonlySet<string>,
  docTokens: ReadonlySet<string>,
): number {
  if (queryTokens.size === 0 || docTokens.size === 0) return 0;
  let hits = 0;
  for (const token of queryTokens) {
    if (docTokens.has(token)) hits += 1;
  }
  // Sub-linear saturation similar to BM25 TF scaling.
  const ratio = hits / queryTokens.size;
  return (ratio / (ratio + 0.35)) * 1.35;
}

export interface SemanticRerankRequest {
  query: string;
  documents: readonly SemanticRerankDocument[];
  entityHints?: readonly string[];
  locatorHints?: readonly string[];
  includeCounterQuery?: boolean;
  topK?: number;
  identity?: GatewayDispatchIdentity;
  modelKey?: string;
  signal?: AbortSignal;
}

export interface SemanticRerankResultItem {
  key: string;
  semanticScore: number;
  mode: 'provider' | 'local_cross';
}

/**
 * Second-stage semantic reranker for Agent RAG.
 *
 * Operates on authorized, read-back evidence documents (title + excerpt):
 * - Uses an injected external Cross-Encoder / Reranker provider when configured
 *   (`RAG_SEMANTIC_RERANK_PROVIDER_TOKEN`) and falls back gracefully on error;
 * - Otherwise applies a deterministic cross-feature scorer combining RRF prior,
 *   CJK-bigram + lexical title/body coverage, entity/locator precision hits,
 *   exact-match bonus, and counter-evidence/negation alignment.
 */
@Injectable()
export class SemanticRerankerService {
  constructor(
    @Optional()
    @Inject(RAG_SEMANTIC_RERANK_PROVIDER_TOKEN)
    private readonly provider?: RagSemanticRerankProvider,
  ) {}

  async rerank(
    input: SemanticRerankRequest,
  ): Promise<SemanticRerankResultItem[]> {
    const docs = input.documents;
    if (docs.length === 0) return [];

    const topK = Math.max(1, input.topK ?? docs.length);
    const maxRrf = Math.max(...docs.map((d) => d.rrfScore), 1e-6);

    if (this.provider) {
      try {
        const providerScores = await this.provider.rerank({
          query: input.query,
          documents: docs,
          topK,
          ...(input.identity ? { identity: input.identity } : {}),
          ...(input.modelKey ? { modelKey: input.modelKey } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        if (providerScores.length > 0) {
          const scoreByKey = new Map(
            providerScores.map((item) => [item.key, item.score]),
          );
          const ranked = docs
            .map((doc) => {
              const raw = scoreByKey.get(doc.key);
              const normalizedRrf = doc.rrfScore / maxRrf;
              const combined =
                raw !== undefined
                  ? raw * 0.8 + normalizedRrf * 0.2
                  : normalizedRrf * 0.2;
              return {
                key: doc.key,
                semanticScore: Number(combined.toFixed(6)),
                mode: 'provider' as const,
                rrfScore: doc.rrfScore,
              };
            })
            .sort((a, b) => {
              if (b.semanticScore !== a.semanticScore) {
                return b.semanticScore - a.semanticScore;
              }
              if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
              return a.key.localeCompare(b.key);
            })
            .slice(0, topK)
            .map(({ key, semanticScore, mode }) => ({
              key,
              semanticScore,
              mode,
            }));
          return ranked;
        }
      } catch {
        input.signal?.throwIfAborted();
        // Fall back to deterministic local cross-scoring.
      }
    }

    const queryTokens = tokenizeForCrossScore(input.query);
    const normalizedQuery = input.query.toLowerCase().trim();
    const entities = (input.entityHints ?? [])
      .map((item) => item.toLowerCase().trim())
      .filter(Boolean);
    const locators = (input.locatorHints ?? [])
      .map((item) => item.toLowerCase().trim())
      .filter(Boolean);

    return docs
      .map((doc) => {
        const titleLower = doc.title.toLowerCase();
        const excerptLower = doc.excerpt.toLowerCase();
        const combinedText = `${doc.title}\n${doc.excerpt}`;
        const combinedLower = combinedText.toLowerCase();

        const titleScore = tokenCoverage(
          queryTokens,
          tokenizeForCrossScore(doc.title),
        );
        const bodyScore = tokenCoverage(
          queryTokens,
          tokenizeForCrossScore(doc.excerpt),
        );

        let entityScore = 0;
        if (entities.length > 0) {
          let matched = 0;
          for (const entity of entities) {
            if (combinedLower.includes(entity)) matched += 1;
          }
          entityScore = matched / entities.length;
        }

        let locatorScore = 0;
        if (locators.length > 0) {
          let matched = 0;
          for (const locator of locators) {
            if (
              titleLower.includes(locator) ||
              excerptLower.includes(locator)
            ) {
              matched += 1;
            }
          }
          locatorScore = matched / locators.length;
        }

        const substringBonus =
          normalizedQuery.length >= 2 && combinedLower.includes(normalizedQuery)
            ? 0.2
            : 0;
        const exactBonus = doc.exact ? 0.25 : 0;
        const counterBonus =
          input.includeCounterQuery && COUNTER_EVIDENCE_RE.test(combinedText)
            ? 0.12
            : 0;
        const rrfPrior = doc.rrfScore / maxRrf;

        const semanticScore =
          rrfPrior * 0.35 +
          titleScore * 0.2 +
          bodyScore * 0.25 +
          entityScore * 0.12 +
          locatorScore * 0.08 +
          substringBonus +
          exactBonus +
          counterBonus;

        return {
          key: doc.key,
          semanticScore: Number(semanticScore.toFixed(6)),
          mode: 'local_cross' as const,
          rrfScore: doc.rrfScore,
        };
      })
      .sort((a, b) => {
        if (b.semanticScore !== a.semanticScore) {
          return b.semanticScore - a.semanticScore;
        }
        if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
        return a.key.localeCompare(b.key);
      })
      .slice(0, topK)
      .map(({ key, semanticScore, mode }) => ({
        key,
        semanticScore,
        mode,
      }));
  }
}
