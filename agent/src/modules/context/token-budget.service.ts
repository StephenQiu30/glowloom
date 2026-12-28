import {Injectable} from '@nestjs/common';
import {
  getBuiltinModels,
  getBuiltinProviders,
} from '@earendil-works/pi-ai/providers/all';
import {AGENT_RUNTIME_DEFAULTS} from '../../config/agent-defaults.config.js';

export interface TokenBudgetConfig {
  contextWindow: number;
  reservedOutputTokens: number;
  reasoningBudgetTokens: number;
  safetyMarginTokens?: number;
  compactionThresholdRatio?: number;
}

export interface TokenBudgetPlan {
  contextWindow: number;
  availableInputTokens: number;
  reservedOutputTokens: number;
  reasoningBudgetTokens: number;
  safetyMarginTokens: number;
  compactionThresholdTokens: number;
}

interface CatalogWindowEntry {
  readonly id: string;
  readonly contextWindow: number;
}

let cachedCatalogEntries: readonly CatalogWindowEntry[] | undefined;

function getCatalogEntries(): readonly CatalogWindowEntry[] {
  if (cachedCatalogEntries) return cachedCatalogEntries;
  const byId = new Map<string, number>();
  for (const provider of getBuiltinProviders()) {
    for (const model of getBuiltinModels(provider)) {
      if (
        typeof model.contextWindow !== 'number' ||
        !Number.isFinite(model.contextWindow) ||
        model.contextWindow <= 0
      ) {
        continue;
      }
      const key = model.id.trim().toLowerCase();
      const existing = byId.get(key);
      if (existing === undefined || model.contextWindow > existing) {
        byId.set(key, model.contextWindow);
      }
    }
  }
  cachedCatalogEntries = [...byId.entries()]
    .map(([id, contextWindow]) => ({id, contextWindow}))
    .sort((a, b) => b.id.length - a.id.length);
  return cachedCatalogEntries;
}

@Injectable()
export class TokenBudgetService {
  /**
   * Resolves a context window size from the authoritative `@earendil-works/pi-ai`
   * model catalog (when Go does not supply an explicit release window), falling
   * back to the configured default window rather than hardcoded model substring guesses.
   */
  resolveContextWindow(
    modelKey?: string,
    fallbackWindow: number = AGENT_RUNTIME_DEFAULTS.modelContextWindow,
  ): number {
    const raw = modelKey?.trim().toLowerCase() ?? '';
    if (!raw) return fallbackWindow;
    const candidates = raw.includes('/')
      ? [raw, raw.slice(raw.lastIndexOf('/') + 1)]
      : [raw];
    const entries = getCatalogEntries();

    for (const candidate of candidates) {
      const exact = entries.find(entry => entry.id === candidate);
      if (exact) return exact.contextWindow;
    }
    for (const candidate of candidates) {
      const prefixMatch = entries.find(
        entry =>
          candidate.startsWith(`${entry.id}-`) ||
          candidate.startsWith(`${entry.id}.`) ||
          entry.id.startsWith(`${candidate}-`) ||
          entry.id.startsWith(`${candidate}.`),
      );
      if (prefixMatch) return prefixMatch.contextWindow;
    }
    return fallbackWindow;
  }

  /**
   * Conservative token estimator suitable for mixed CJK + English + JSON payloads.
   * CJK characters are counted conservatively (~1 token per 1.5 chars); ASCII ~1 token per 4 chars.
   */
  estimateTokens(text: string): number {
    if (!text) return 0;
    let cjk = 0;
    let ascii = 0;
    for (const ch of text) {
      if (ch.codePointAt(0)! > 0x2e7f) cjk += 1;
      else ascii += 1;
    }
    return Math.ceil(cjk / 1.5 + ascii / 4);
  }

  /**
   * Truncates text at Unicode code-point boundaries to fit within `maxTokens`.
   */
  truncateToTokens(text: string, maxTokens: number): string {
    if (!text || maxTokens <= 0) return '';
    if (this.estimateTokens(text) <= maxTokens) return text;
    let cjk = 0;
    let ascii = 0;
    let out = '';
    for (const ch of text) {
      const nextCjk = ch.codePointAt(0)! > 0x2e7f ? cjk + 1 : cjk;
      const nextAscii = ch.codePointAt(0)! > 0x2e7f ? ascii : ascii + 1;
      if (Math.ceil(nextCjk / 1.5 + nextAscii / 4) > maxTokens) {
        break;
      }
      cjk = nextCjk;
      ascii = nextAscii;
      out += ch;
    }
    return out.trimEnd();
  }

  plan(config: TokenBudgetConfig): TokenBudgetPlan {
    const safetyMarginTokens = config.safetyMarginTokens ?? 1024;
    const availableInputTokens = Math.max(
      1024,
      config.contextWindow -
        config.reservedOutputTokens -
        config.reasoningBudgetTokens -
        safetyMarginTokens,
    );
    const ratio = config.compactionThresholdRatio ?? 0.78;
    const compactionThresholdTokens = Math.floor(availableInputTokens * ratio);

    return {
      contextWindow: config.contextWindow,
      availableInputTokens,
      reservedOutputTokens: config.reservedOutputTokens,
      reasoningBudgetTokens: config.reasoningBudgetTokens,
      safetyMarginTokens,
      compactionThresholdTokens,
    };
  }
}
