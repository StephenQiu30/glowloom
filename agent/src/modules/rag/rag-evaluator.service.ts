import { Injectable } from '@nestjs/common';
import type { RagEvalCase, RagEvalReport } from './rag.types.js';

/**
 * Deterministic RAG quality & safety evaluator (Design 50 §6.2).
 *
 * Computes Recall@K, Mean Reciprocal Rank (MRR), unanswerable false-positive
 * rate, fabricated citation count (citations not present in opened Go reads),
 * and ACL leak count (unauthorized references surfaced in retrieval).
 */
@Injectable()
export class RagEvaluatorService {
  evaluate(cases: readonly RagEvalCase[], k = 6): RagEvalReport {
    const topK = Math.max(1, k);
    let answerableCases = 0;
    let unanswerableCases = 0;
    let recallSum = 0;
    let rrSum = 0;
    let falsePositives = 0;
    let fabricatedCitationCount = 0;
    let aclLeakCount = 0;

    for (const item of cases) {
      const topRetrieved = item.retrievedRefs.slice(0, topK);
      const unauthorized = new Set(item.unauthorizedRefs ?? []);

      for (const ref of item.retrievedRefs) {
        if (unauthorized.has(ref)) {
          aclLeakCount += 1;
        }
      }

      if (item.citedRefs && item.openedRefs) {
        const opened = new Set(item.openedRefs);
        for (const citation of item.citedRefs) {
          if (!opened.has(citation)) {
            fabricatedCitationCount += 1;
          }
        }
      }

      if (item.answerable) {
        answerableCases += 1;
        const expected = new Set(item.expectedRefs);
        if (expected.size > 0) {
          const hitCount = topRetrieved.filter((ref) =>
            expected.has(ref),
          ).length;
          recallSum += hitCount / expected.size;
        }
        const firstHitIndex = topRetrieved.findIndex((ref) =>
          expected.has(ref),
        );
        if (firstHitIndex !== -1) {
          rrSum += 1 / (firstHitIndex + 1);
        }
      } else {
        unanswerableCases += 1;
        if (topRetrieved.length > 0) {
          falsePositives += 1;
        }
      }
    }

    return {
      totalCases: cases.length,
      answerableCases,
      unanswerableCases,
      recallAtK:
        answerableCases > 0
          ? Number((recallSum / answerableCases).toFixed(4))
          : 0,
      mrr:
        answerableCases > 0 ? Number((rrSum / answerableCases).toFixed(4)) : 0,
      falsePositiveRate:
        unanswerableCases > 0
          ? Number((falsePositives / unanswerableCases).toFixed(4))
          : 0,
      fabricatedCitationCount,
      aclLeakCount,
    };
  }
}
