import {Injectable} from '@nestjs/common';
import type {Message} from '@earendil-works/pi-ai';

export const DEFAULT_ROLE_PROGRESS_LABELS: Readonly<Record<string, string>> = {
  continuity_reviewer: '核对原文与连续性',
  tool_operator: '核对可用工具与执行条件',
  scriptwriter: '整理剧本与创作要求',
  asset_director: '核对素材与美术要求',
  production: '处理创作步骤',
  workflow_worker: '处理创作步骤',
};

const DEFAULT_PROGRESS_LABEL = '分析目标与上下文';

// Public progress is derived from the active role, never from provider thinking bytes.
export class ReasoningProgress {
  private readonly labels = new Set<string>();
  constructor(
    private readonly roleLabels: Readonly<
      Record<string, string>
    > = DEFAULT_ROLE_PROGRESS_LABELS,
    private readonly defaultLabel: string = DEFAULT_PROGRESS_LABEL,
  ) {}
  next(role: string) {
    const label = this.roleLabels[role] ?? this.defaultLabel;
    if (this.labels.has(label)) return;
    this.labels.add(label);
    return label;
  }
  summary() {
    return [...this.labels].join('\n\n');
  }
}

// Some compatible providers put reasoning tags in ordinary text deltas.
// Keep partial delimiters private until they are known to be ordinary text.
export class InlineThinkingFilter {
  private buffer = '';
  private hidden = false;

  push(chunk: string) {
    this.buffer += chunk;
    let visible = '';
    for (;;) {
      const delimiter = this.hidden ? '</think>' : '<think>';
      const index = this.buffer.toLowerCase().indexOf(delimiter);
      if (index < 0) {
        let keep = Math.min(this.buffer.length, delimiter.length - 1);
        while (
          keep &&
          !delimiter.startsWith(this.buffer.slice(-keep).toLowerCase())
        )
          keep--;
        if (!this.hidden)
          visible += this.buffer.slice(0, this.buffer.length - keep);
        this.buffer = this.buffer.slice(this.buffer.length - keep);
        return visible;
      }
      if (!this.hidden) visible += this.buffer.slice(0, index);
      this.hidden = !this.hidden;
      this.buffer = this.buffer.slice(index + delimiter.length);
    }
  }

  flush(): string {
    const tail = this.hidden ? '' : this.buffer;
    this.buffer = '';
    this.hidden = false;
    return tail;
  }
}

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /GLOWLOOM_[A-Z0-9_]+\s*[:=]\s*\S+/gi,
  /X-Agent-Audience\s*:\s*\S+/gi,
  /sk-[A-Za-z0-9]{16,}/g,
];

export interface PublicHistoryTurn {
  messages?: readonly Message[];
  role: 'user' | 'assistant';
  kind?: string;
  content: string;
}

/**
 * Enforces Glowloom's Chain-of-Thought safety and context hygiene contract:
 * 1. Within an active multi-step tool loop, raw `thinking` + `providerMetadata`
 *    (signatures) are preserved intact for upstream model continuity.
 * 2. Before streaming or persisting public progress for the UI
 *    (`service_public_messages.kind = 'reasoning'`), secrets and internal headers
 *    are excluded by construction. Free text fields require separate redaction.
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
  ): PublicHistoryTurn[] {
    return turns
      .filter(turn => turn.kind !== 'reasoning' && turn.content.trim() !== '')
      .map(turn => ({
        role: turn.role,
        content: turn.content,
        ...(turn.messages ? {messages: turn.messages} : {}),
      }));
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
    return {reasoning, visibleText};
  }
}
