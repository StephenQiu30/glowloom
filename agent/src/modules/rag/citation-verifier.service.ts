import { Injectable } from '@nestjs/common';

const CITATION_BRACKET_RE = /\[(E[1-9]\d*(?:\s*[,，、]\s*E[1-9]\d*)*)\]/g;

export interface CitationVerificationResult {
  text: string;
  verifiedCitations: string[];
  fabricatedCitations: string[];
  hasFabrications: boolean;
}

/**
 * Post-generation Citation Grounding Verifier for free-text Agent replies.
 *
 * Ensures zero fabricated `[E99]` citations reach the creator:
 * - Every `[E<n>]` token in the assistant reply is checked against the exact
 *   set of `RunEvidence` citations opened during the current run.
 * - Unopened / fabricated citation markers are stripped cleanly while valid
 *   citations in mixed groups (e.g. `[E1, E99]` -> `[E1]`) are preserved.
 */
@Injectable()
export class CitationVerifierService {
  verifyAndClean(
    assistantText: string,
    allowedCitations: ReadonlySet<string> | readonly string[],
  ): CitationVerificationResult {
    const allowed =
      allowedCitations instanceof Set
        ? allowedCitations
        : new Set(allowedCitations);
    const verified = new Set<string>();
    const fabricated = new Set<string>();

    const cleaned = assistantText.replace(
      CITATION_BRACKET_RE,
      (_full, inner: string) => {
        const tokens = inner
          .split(/[,，、]/)
          .map((t) => t.trim())
          .filter(Boolean);
        const kept: string[] = [];
        for (const token of tokens) {
          if (allowed.has(token)) {
            verified.add(token);
            kept.push(token);
          } else {
            fabricated.add(token);
          }
        }
        return kept.length > 0 ? `[${kept.join(', ')}]` : '';
      },
    );

    const normalizedText =
      fabricated.size > 0
        ? cleaned
            .replace(/[ \t]{2,}/g, ' ')
            .replace(/\s+([，。；：！？])/g, '$1')
        : assistantText;

    return {
      text: normalizedText,
      verifiedCitations: [...verified],
      fabricatedCitations: [...fabricated],
      hasFabrications: fabricated.size > 0,
    };
  }
}
