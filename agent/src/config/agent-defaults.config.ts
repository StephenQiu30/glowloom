export const MAX_RUN_TOOL_STEPS = 200;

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
  a2aRequestTimeoutMs: 5_000,
  a2aCancelTimeoutMs: 2_500,
  a2aPollIntervalMs: 350,
  canvasAgentTimeoutMs: 15_000,
  mcpDiscoveryTimeoutMs: 15_000,
  assetReadReconnectDelaysMs: [250, 500, 1_000, 2_000, 4_000, 8_000],
  canvasWriteMaxAttempts: 3,
  canvasWriteRetryBaseMs: 150,
  hitlPolicyCacheTtlMs: 30_000,
  hitlPolicyCacheMaxEntries: 512,
  planMaxSteps: 6,
  evalJudgeTimeoutMs: 30_000,
  evalCliTimeoutMs: 120_000,
  recoveryReconcileTimeoutMs: 5_000,
  skillContextMaxChars: 16_384,
} as const;
