import {findPackageJSON} from 'node:module';
import path from 'node:path';
import {z} from 'zod';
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

export type AgentProcessRole = 'all' | 'agent' | 'gateway';

const roleSchema = z.enum(['all', 'agent', 'gateway']).default('all');

const gatewayEnvSchema = z.object({
  GLOWLOOM_AGENT_ROLE: roleSchema,
  GLOWLOOM_AI_GATEWAY_HTTP_ADDR: z.string().optional(),
  GLOWLOOM_AGENT_HTTP_ADDR: z.string().default('0.0.0.0:4401'),
  GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN: z.string().optional(),
  GLOWLOOM_AGENT_SERVICE_TOKEN: z.string().optional(),
  GLOWLOOM_AGENT_DB_DSN: z.string().optional(),
  GLOWLOOM_AGENT_POOL_MAX: z.coerce.number().int().min(1).max(64).default(12),
  GLOWLOOM_AGENT_BUSINESS_ORIGIN: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  GLOWLOOM_AGENT_BUSINESS_TOKEN: z.string().optional(),
  GLOWLOOM_REDIS_URL: z.string().optional(),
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
  GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN: z.preprocess(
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
  dbDsn?: string;
  poolMax: number;
  businessOrigin?: string;
  businessToken?: string;
  redisUrl?: string;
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
  aiGatewayOrigin?: string;
  aiGatewayServiceToken?: string;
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
  const parsed = gatewayEnvSchema.parse(env);
  const serviceToken = (
    parsed.GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN ||
    parsed.GLOWLOOM_AGENT_SERVICE_TOKEN ||
    ''
  ).trim();
  if (serviceToken.length < 32) {
    throw new Error(
      'GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN or GLOWLOOM_AGENT_SERVICE_TOKEN must be at least 32 chars',
    );
  }
  const listenAddr =
    parsed.GLOWLOOM_AI_GATEWAY_HTTP_ADDR?.trim() ||
    parsed.GLOWLOOM_AGENT_HTTP_ADDR;
  const {host: httpHost, port: httpPort} = parseHostPort(listenAddr);
  return {
    role: 'gateway',
    httpHost,
    httpPort,
    serviceToken,
    ...(parsed.GLOWLOOM_AGENT_DB_DSN?.trim()
      ? {dbDsn: parsed.GLOWLOOM_AGENT_DB_DSN.trim()}
      : {}),
    poolMax: parsed.GLOWLOOM_AGENT_POOL_MAX,
    ...(parsed.GLOWLOOM_AGENT_BUSINESS_ORIGIN
      ? {
          businessOrigin: parsed.GLOWLOOM_AGENT_BUSINESS_ORIGIN.replace(
            /\/+$/,
            '',
          ),
        }
      : {}),
    ...(parsed.GLOWLOOM_AGENT_BUSINESS_TOKEN?.trim()
      ? {businessToken: parsed.GLOWLOOM_AGENT_BUSINESS_TOKEN.trim()}
      : {}),
    ...(parsed.GLOWLOOM_REDIS_URL?.trim()
      ? {redisUrl: parsed.GLOWLOOM_REDIS_URL.trim()}
      : {}),
    logLevel: parsed.GLOWLOOM_LOG_LEVEL,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv): AgentConfig {
  const parsed = envSchema.parse(env);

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
    ...(parsed.GLOWLOOM_AI_GATEWAY_ORIGIN
      ? {
          aiGatewayOrigin: parsed.GLOWLOOM_AI_GATEWAY_ORIGIN.replace(
            /\/+$/,
            '',
          ),
        }
      : {}),
    ...(parsed.GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN
      ? {aiGatewayServiceToken: parsed.GLOWLOOM_AI_GATEWAY_SERVICE_TOKEN}
      : {}),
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
