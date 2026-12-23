/**
 * Centralized fallback defaults for the general-purpose Pi Harness runtime.
 * Every value here can be overridden via environment variables in
 * `agent.config.ts` or per-run options—no magic numbers scattered across modules.
 */
export const AGENT_RUNTIME_DEFAULTS = {
  stepTimeoutMs: 120_000,
  chunkTimeoutMs: 45_000,
  modelContextWindow: 128_000,
  modelMaxTokens: 8_192,
  approvalTtlMs: 24 * 60 * 60 * 1000,
  maxRepeatedReads: 3,
  maxTurnTextChars: 8_192,
} as const;
