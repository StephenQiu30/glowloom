import { Injectable } from '@nestjs/common';

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /GLOWLOOM_[A-Z0-9_]+\s*[:=]\s*\S+/gi,
  /X-Agent-Audience\s*:\s*\S+/gi,
  /sk-[A-Za-z0-9]{16,}/g,
];

export interface PublicHistoryTurn {
  role: 'user' | 'assistant';
  kind?: string;
  content: string;
}

/**
 * Enforces Glowloom's Chain-of-Thought safety and context hygiene contract:
 * 1. Within an active multi-step tool loop, raw `thinking` + `providerMetadata`
 *    (signatures) are preserved intact for upstream model continuity.
 * 2. Before streaming or persisting collapsible reasoning for the UI
 *    (`service_public_messages.kind = 'reasoning'`), secrets and internal headers
 *    are redacted and bounded.
 * 3. Across user turns, prior `kind === 'reasoning'` records are stripped from
 *    LLM prompt history to prevent exponential token growth.
 */
@Injectable()
export class ReasoningSanitizerService {
  redactForUi(rawReasoning: string, maxChars = 4000): string {
    let cleaned = rawReasoning.trim();
    for (const pattern of SENSITIVE_PATTERNS) {
      cleaned = cleaned.replace(pattern, '[REDACTED]');
    }
    const chars = Array.from(cleaned);
    if (chars.length > maxChars) {
      return `${chars.slice(0, maxChars).join('')}…`;
    }
    return cleaned;
  }

  stripReasoningFromCrossTurnHistory(
    turns: readonly PublicHistoryTurn[],
  ): Array<{ role: 'user' | 'assistant'; content: string }> {
    return turns
      .filter((turn) => turn.kind !== 'reasoning' && turn.content.trim() !== '')
      .map((turn) => ({ role: turn.role, content: turn.content }));
  }

  extractInlineThinkBlocks(text: string): {
    reasoning: string[];
    visibleText: string;
  } {
    const reasoning: string[] = [];
    const visibleText = text
      .replace(/<think>([\s\S]*?)<\/think>/gi, (_match, inner: string) => {
        const trimmed = inner.trim();
        if (trimmed) reasoning.push(trimmed);
        return '';
      })
      .trim();
    return { reasoning, visibleText };
  }
}
