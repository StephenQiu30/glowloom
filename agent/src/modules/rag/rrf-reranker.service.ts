import { Injectable } from '@nestjs/common';
import type {
  EvidenceCandidate,
  RankedEvidenceCandidate,
} from './rag.types.js';

export interface RankedCandidateList {
  query: string;
  weight?: number;
  items: readonly EvidenceCandidate[];
}

export interface RrfRerankOptions {
  /** Standard RRF smoothing constant (default 60). */
  k?: number;
  /** Additional boost multiplier for exact title/ID/alias matches. */
  exactMatchBoost?: number;
  /** Maximum number of fused candidates to return. */
  limit?: number;
}

function candidateKey(item: EvidenceCandidate): string {
  return `${item.kind}:${item.id}:${item.part}:${item.version}`;
}

/**
 * Reciprocal Rank Fusion (RRF) reranker & deduplicator for multi-query
 * Agentic RAG retrieval. Deduplicates by exact `(kind, id, part, version)`,
 * boosts exact business-locator hits, and preserves provenance of which
 * sub-queries surfaced each evidence fragment.
 */
@Injectable()
export class RrfRerankerService {
  fuse(
    lists: readonly RankedCandidateList[],
    options: RrfRerankOptions = {},
  ): RankedEvidenceCandidate[] {
    const k = Math.max(1, options.k ?? 60);
    const exactMatchBoost = Math.max(1, options.exactMatchBoost ?? 1.35);

    const fused = new Map<
      string,
      {
        item: EvidenceCandidate;
        score: number;
        queries: Set<string>;
        bestRank: number;
      }
    >();

    for (const list of lists) {
      const weight = list.weight ?? 1;
      for (let idx = 0; idx < list.items.length; idx += 1) {
        const item = list.items[idx]!;
        const rank = idx + 1;
        const key = candidateKey(item);
        const contribution =
          (weight / (k + rank)) * (item.exact ? exactMatchBoost : 1);

        const existing = fused.get(key);
        if (existing) {
          existing.score += contribution;
          existing.queries.add(list.query);
          existing.bestRank = Math.min(existing.bestRank, rank);
          const mergedVectorId = existing.item.vectorId ?? item.vectorId;
          const mergedTitle = existing.item.title || item.title;
          const mergedExcerpt = existing.item.excerpt || item.excerpt;
          const mergedMode =
            existing.item.retrievalMode &&
            item.retrievalMode &&
            existing.item.retrievalMode !== item.retrievalMode
              ? 'hybrid'
              : (existing.item.retrievalMode ?? item.retrievalMode);
          const mergedExact = Boolean(existing.item.exact || item.exact);
          existing.item = {
            ...item,
            ...existing.item,
            title: mergedTitle,
            excerpt: mergedExcerpt,
            ...(mergedVectorId ? { vectorId: mergedVectorId } : {}),
            ...(mergedMode ? { retrievalMode: mergedMode } : {}),
            ...(mergedExact ? { exact: true } : {}),
          };
        } else {
          fused.set(key, {
            item,
            score: contribution,
            queries: new Set([list.query]),
            bestRank: rank,
          });
        }
      }
    }

    const sorted: RankedEvidenceCandidate[] = [...fused.values()]
      .map((entry) => ({
        ...entry.item,
        rrfScore: Number(entry.score.toFixed(6)),
        matchedQueries: [...entry.queries],
        bestRank: entry.bestRank,
      }))
      .sort((a, b) => {
        if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
        if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
        return candidateKey(a).localeCompare(candidateKey(b));
      });

    if (options.limit !== undefined && options.limit > 0) {
      return sorted.slice(0, options.limit);
    }
    return sorted;
  }
}
