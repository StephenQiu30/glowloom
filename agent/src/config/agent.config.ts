import {findPackageJSON} from 'node:module';
import path from 'node:path';
import {z} from 'zod';
import {
  type CircuitOptions,
  defaultCircuitOptions,
} from '@/config/gateway-protection.config.js';
import {AGENT_RUNTIME_DEFAULTS} from '@/config/agent-defaults.config.js';

export const BUILTIN_SKILL_DIRECTORY = 'resources/skills';

export function resourceDirectory(name: string): string {
  const manifest = findPackageJSON('.', import.meta.url);
  if (!manifest) throw new Error('Cannot locate Agent package');
  return path.join(path.dirname(manifest), name);
}

function directoryList(name?: string) {
  return z
    .string()
    .default('')
    .transform(value =>
      value
        .split(',')
        .map(directory => directory.trim())
        .filter(Boolean),
    )
    .pipe(
      z.array(
        z.string().refine(path.isAbsolute, 'Use an absolute directory path'),
      ),
    )
    .transform(directories => [
      ...(name ? [resourceDirectory(name)] : []),
      ...directories.map(directory => path.normalize(directory)),
    ]);
}

export type AgentProcessRole = 'agent' | 'gateway';

const roleSchema = z.literal('agent').default('agent');

function internalOrigin(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

const gatewayEnvSchema = z.object({
  GLOWLOOM_AGENT_ROLE: z.literal('gateway'),
  GLOWLOOM_AI_GATEWAY_HTTP_ADDR: z.string().default('0.0.0.0:4420'),
  GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN: z.string().trim().min(32),
  GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: z.string().trim().min(32),
  GLOWLOOM_AI_GATEWAY_DB_DSN: z.string().trim().min(1),
  GLOWLOOM_AI_GATEWAY_POOL_MAX: z.coerce
    .number()
    .int()
    .min(1)
    .max(64)
    .default(12),
  GLOWLOOM_AI_GATEWAY_BUSINESS_ORIGIN: z.string().refine(internalOrigin),
  GLOWLOOM_AI_GATEWAY_BUSINESS_TOKEN: z.string().trim().min(32),
  GLOWLOOM_AI_GATEWAY_BREAKER_MIN_SAMPLES: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000000)
    .default(defaultCircuitOptions.minimumSamples),
  GLOWLOOM_AI_GATEWAY_BREAKER_ERROR_PERCENT: z.coerce
    .number()
    .int()
    .min(1)
    .max(99)
    .default(defaultCircuitOptions.errorPercent),
  GLOWLOOM_AI_GATEWAY_BREAKER_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(3600000)
    .default(defaultCircuitOptions.windowMs),
  GLOWLOOM_AI_GATEWAY_BREAKER_RESET_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(3600000)
    .default(defaultCircuitOptions.resetMs),
  GLOWLOOM_AI_GATEWAY_RATE_PER_MINUTE: z.coerce
    .number()
    .int()
    .min(1)
    .max(1_000_000)
    .default(600),
  GLOWLOOM_REDIS_URL: z.string().trim().min(1),
  GLOWLOOM_LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])
    .default('info'),
});

const envSchema = z.object({
  GLOWLOOM_AGENT_ROLE: roleSchema,
  GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE: z
    .string()
    .refine(v => !v || path.isAbsolute(v), 'Use an absolute A2A registry path')
    .optional(),
  GLOWLOOM_AGENT_MCP_REGISTRY_FILE: z
    .string()
    .refine(v => !v || path.isAbsolute(v), 'Use an absolute MCP registry path')
    .optional(),
  GLOWLOOM_AGENT_SKILLS_DIRS: directoryList(BUILTIN_SKILL_DIRECTORY),
  GLOWLOOM_SKILL_LOCAL_OVERRIDE: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform(v => v === 'true' || v === '1'),
  GLOWLOOM_AGENT_PIPELINES_DIRS: directoryList(),
  GLOWLOOM_AGENT_HTTP_ADDR: z.string().default('0.0.0.0:4401'),
  GLOWLOOM_AGENT_DB_DSN: z.string().min(1, 'GLOWLOOM_AGENT_DB_DSN is required'),
  GLOWLOOM_AGENT_SERVICE_TOKEN: z
    .string()
    .min(32, 'GLOWLOOM_AGENT_SERVICE_TOKEN must be at least 32 chars'),
  GLOWLOOM_AGENT_BUSINESS_ORIGIN: z.string().url(),
  GLOWLOOM_AI_GATEWAY_ORIGIN: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  GLOWLOOM_AI_GATEWAY_AGENT_TOKEN: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().min(32).optional(),
  ),
  GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  GLOWLOOM_AGENT_BUSINESS_TOKEN: z
    .string()
    .min(32, 'GLOWLOOM_AGENT_BUSINESS_TOKEN must be at least 32 chars'),
  GLOWLOOM_AGENT_POOL_MAX: z.coerce.number().int().min(1).max(64).default(12),
  GLOWLOOM_AGENT_LEASE_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(300000)
    .default(30000),
  GLOWLOOM_AGENT_RECOVERY_POLL_MS: z.coerce
    .number()
    .int()
    .min(500)
    .max(60000)
    .default(5000),
  GLOWLOOM_AGENT_DEFAULT_MODEL: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
  GLOWLOOM_AGENT_STEP_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(600000)
    .default(AGENT_RUNTIME_DEFAULTS.stepTimeoutMs),
  GLOWLOOM_AGENT_CHUNK_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(300000)
    .default(AGENT_RUNTIME_DEFAULTS.chunkTimeoutMs),
  GLOWLOOM_AGENT_MAX_REPEATED_READS: z.coerce
    .number()
    .int()
    .min(1)
    .max(20)
    .default(AGENT_RUNTIME_DEFAULTS.maxRepeatedReads),
  GLOWLOOM_AGENT_MAX_MODEL_REQUESTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(24),
  GLOWLOOM_AGENT_MAX_TOOL_STEPS: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(32),
  GLOWLOOM_REDIS_URL: z.string().optional(),
  GLOWLOOM_PI_HARNESS_APPROVAL_TTL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(7 * 24 * 60 * 60 * 1000)
    .default(AGENT_RUNTIME_DEFAULTS.approvalTtlMs),
  GLOWLOOM_PI_HARNESS_DEFAULT_CONTEXT_WINDOW: z.coerce
    .number()
    .int()
    .min(1024)
    .max(4_000_000)
    .default(AGENT_RUNTIME_DEFAULTS.modelContextWindow),
  GLOWLOOM_PI_HARNESS_DEFAULT_MAX_TOKENS: z.coerce
    .number()
    .int()
    .min(256)
    .max(1_000_000)
    .default(AGENT_RUNTIME_DEFAULTS.modelMaxTokens),
  LANGFUSE_BASE_URL: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  GLOWLOOM_LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])
    .default('info'),
});

export interface GatewayProcessConfig {
  role: 'gateway';
  httpHost: string;
  httpPort: number;
  serviceToken: string;
  agentToken: string;
  ratePerMinute: number;
  circuitOptions: CircuitOptions;
  dbDsn: string;
  poolMax: number;
  businessOrigin: string;
  businessToken: string;
  redisUrl: string;
  logLevel: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
}

export interface AgentConfig {
  role: AgentProcessRole;
  mcpRegistryFile?: string;
  reviewRegistryFile?: string;
  skillDirectories: string[];
  skillLocalOverride: boolean;
  pipelineDirectories: string[];
  httpHost: string;
  httpPort: number;
  dbDsn: string;
  serviceToken: string;
  businessOrigin: string;
  aiGatewayOrigin: string;
  aiGatewayServiceToken: string;
  canvasMcpOrigin?: string;
  businessToken: string;
  poolMax: number;
  leaseMs: number;
  recoveryPollMs: number;
  defaultModel?: string;

  stepTimeoutMs: number;
  chunkTimeoutMs: number;
  maxRepeatedReads: number;
  maxModelRequests: number;
  maxToolSteps: number;
  redisUrl?: string;
  piHarnessApprovalTtlMs: number;
  piHarnessDefaultContextWindow: number;
  piHarnessDefaultMaxTokens: number;
  langfuse?: {
    baseUrl: string;
    publicKey: string;
    secretKey: string;
  };
  logLevel: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
}

function parseHostPort(addr: string): {host: string; port: number} {
  const idx = addr.lastIndexOf(':');
  if (idx <= 0) {
    throw new Error(`Invalid listen address: ${addr}`);
  }
  const host = addr.slice(0, idx);
  const port = Number.parseInt(addr.slice(idx + 1), 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid listen port in address: ${addr}`);
  }
  return {host, port};
}

export function loadGatewayConfig(
  env: NodeJS.ProcessEnv,
): GatewayProcessConfig {
  const parsed = gatewayEnvSchema.safeParse(env);
  if (!parsed.success)
    throw new Error(
      'Invalid standalone Gateway settings: ' +
        parsed.error.issues.map(i => i.path.join('.')).join(', '),
    );
  const config = parsed.data;
  const serviceToken = config.GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN;
  const agentToken = config.GLOWLOOM_AI_GATEWAY_AGENT_TOKEN;
  const businessToken = config.GLOWLOOM_AI_GATEWAY_BUSINESS_TOKEN;
  if (new Set([serviceToken, agentToken, businessToken]).size !== 3)
    throw new Error('Separate gateway service credentials are required');
  const {host: httpHost, port: httpPort} = parseHostPort(
    config.GLOWLOOM_AI_GATEWAY_HTTP_ADDR,
  );
  return {
    role: 'gateway',
    serviceToken,
    agentToken,
    businessToken,
    httpHost,
    httpPort,
    businessOrigin: config.GLOWLOOM_AI_GATEWAY_BUSINESS_ORIGIN.replace(
      /\/+$/,
      '',
    ),
    poolMax: config.GLOWLOOM_AI_GATEWAY_POOL_MAX,
    dbDsn: config.GLOWLOOM_AI_GATEWAY_DB_DSN,
    circuitOptions: {
      minimumSamples: config.GLOWLOOM_AI_GATEWAY_BREAKER_MIN_SAMPLES,
      errorPercent: config.GLOWLOOM_AI_GATEWAY_BREAKER_ERROR_PERCENT,
      windowMs: config.GLOWLOOM_AI_GATEWAY_BREAKER_WINDOW_MS,
      resetMs: config.GLOWLOOM_AI_GATEWAY_BREAKER_RESET_MS,
    },
    ratePerMinute: config.GLOWLOOM_AI_GATEWAY_RATE_PER_MINUTE,
    redisUrl: config.GLOWLOOM_REDIS_URL,
    logLevel: config.GLOWLOOM_LOG_LEVEL,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv): AgentConfig {
  const parsed = envSchema.parse(env);
  if (
    !parsed.GLOWLOOM_AI_GATEWAY_ORIGIN ||
    !internalOrigin(parsed.GLOWLOOM_AI_GATEWAY_ORIGIN) ||
    !parsed.GLOWLOOM_AI_GATEWAY_AGENT_TOKEN ||
    parsed.GLOWLOOM_AI_GATEWAY_AGENT_TOKEN.trim().length < 32 ||
    [
      parsed.GLOWLOOM_AGENT_SERVICE_TOKEN,
      parsed.GLOWLOOM_AGENT_BUSINESS_TOKEN,
    ].includes(parsed.GLOWLOOM_AI_GATEWAY_AGENT_TOKEN.trim())
  ) {
    throw new Error(
      'Agent requires a standalone gateway origin and a separate caller credential',
    );
  }

  const {host: httpHost, port: httpPort} = parseHostPort(
    parsed.GLOWLOOM_AGENT_HTTP_ADDR,
  );
  const hasLangfuse =
    Boolean(parsed.LANGFUSE_BASE_URL) &&
    Boolean(parsed.LANGFUSE_PUBLIC_KEY) &&
    Boolean(parsed.LANGFUSE_SECRET_KEY);

  return {
    role: parsed.GLOWLOOM_AGENT_ROLE,
    ...(parsed.GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE
      ? {reviewRegistryFile: parsed.GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE}
      : {}),
    ...(parsed.GLOWLOOM_AGENT_MCP_REGISTRY_FILE
      ? {mcpRegistryFile: parsed.GLOWLOOM_AGENT_MCP_REGISTRY_FILE}
      : {}),
    skillDirectories: parsed.GLOWLOOM_AGENT_SKILLS_DIRS,
    skillLocalOverride: parsed.GLOWLOOM_SKILL_LOCAL_OVERRIDE,
    pipelineDirectories: parsed.GLOWLOOM_AGENT_PIPELINES_DIRS,
    httpHost,
    httpPort,
    dbDsn: parsed.GLOWLOOM_AGENT_DB_DSN,
    serviceToken: parsed.GLOWLOOM_AGENT_SERVICE_TOKEN,
    businessOrigin: parsed.GLOWLOOM_AGENT_BUSINESS_ORIGIN.replace(/\/+$/, ''),
    aiGatewayOrigin: parsed.GLOWLOOM_AI_GATEWAY_ORIGIN.replace(/\/+$/, ''),
    aiGatewayServiceToken: parsed.GLOWLOOM_AI_GATEWAY_AGENT_TOKEN.trim(),
    ...(parsed.GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN
      ? {
          canvasMcpOrigin: parsed.GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN.replace(
            /\/+$/,
            '',
          ),
        }
      : {}),
    businessToken: parsed.GLOWLOOM_AGENT_BUSINESS_TOKEN,
    poolMax: parsed.GLOWLOOM_AGENT_POOL_MAX,
    leaseMs: parsed.GLOWLOOM_AGENT_LEASE_MS,
    recoveryPollMs: parsed.GLOWLOOM_AGENT_RECOVERY_POLL_MS,
    ...(parsed.GLOWLOOM_AGENT_DEFAULT_MODEL
      ? {defaultModel: parsed.GLOWLOOM_AGENT_DEFAULT_MODEL}
      : {}),
    stepTimeoutMs: parsed.GLOWLOOM_AGENT_STEP_TIMEOUT_MS,
    chunkTimeoutMs: parsed.GLOWLOOM_AGENT_CHUNK_TIMEOUT_MS,
    maxRepeatedReads: parsed.GLOWLOOM_AGENT_MAX_REPEATED_READS,
    maxModelRequests: parsed.GLOWLOOM_AGENT_MAX_MODEL_REQUESTS,
    maxToolSteps: parsed.GLOWLOOM_AGENT_MAX_TOOL_STEPS,
    ...(parsed.GLOWLOOM_REDIS_URL ? {redisUrl: parsed.GLOWLOOM_REDIS_URL} : {}),
    piHarnessApprovalTtlMs: parsed.GLOWLOOM_PI_HARNESS_APPROVAL_TTL_MS,
    piHarnessDefaultContextWindow:
      parsed.GLOWLOOM_PI_HARNESS_DEFAULT_CONTEXT_WINDOW,
    piHarnessDefaultMaxTokens: parsed.GLOWLOOM_PI_HARNESS_DEFAULT_MAX_TOKENS,
    ...(hasLangfuse
      ? {
          langfuse: {
            baseUrl: parsed.LANGFUSE_BASE_URL!,
            publicKey: parsed.LANGFUSE_PUBLIC_KEY!,
            secretKey: parsed.LANGFUSE_SECRET_KEY!,
          },
        }
      : {}),
    logLevel: parsed.GLOWLOOM_LOG_LEVEL,
  };
}
