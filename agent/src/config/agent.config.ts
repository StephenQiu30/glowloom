import {findPackageJSON} from 'node:module';
import path from 'node:path';
import {z} from 'zod';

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

function optionalAbsoluteFile(name: string) {
  return z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z
      .string()
      .trim()
      .refine(path.isAbsolute, `Use an absolute ${name} path`)
      .optional(),
  );
}

const envSchema = z.object({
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
  GLOWLOOM_AGENT_MILVUS_ORIGIN: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  GLOWLOOM_AGENT_MILVUS_TOKEN: z.string().optional(),
  GLOWLOOM_AGENT_HTTP_ADDR: z.string().default('0.0.0.0:4401'),
  GLOWLOOM_AGENT_GRPC_ADDR: z.string().default('0.0.0.0:4402'),
  GLOWLOOM_AGENT_DB_DSN: z.string().min(1, 'GLOWLOOM_AGENT_DB_DSN is required'),
  GLOWLOOM_AGENT_SERVICE_TOKEN: z
    .string()
    .min(32, 'GLOWLOOM_AGENT_SERVICE_TOKEN must be at least 32 chars'),
  GLOWLOOM_AGENT_BUSINESS_ORIGIN: z.string().url(),
  GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN: z.preprocess(
    value =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().url().optional(),
  ),
  GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR: z.string().trim().default(''),
  GLOWLOOM_AGENT_BUSINESS_TOKEN: z
    .string()
    .min(32, 'GLOWLOOM_AGENT_BUSINESS_TOKEN must be at least 32 chars'),
  GLOWLOOM_AGENT_TEMPORAL_ADDRESS: z.string().trim().default(''),
  GLOWLOOM_AGENT_TEMPORAL_NAMESPACE: z
    .string()
    .trim()
    .min(1)
    .default('default'),
  GLOWLOOM_AGENT_TEMPORAL_TASK_QUEUE: z
    .string()
    .trim()
    .min(1)
    .default('glowloom-agent'),
  GLOWLOOM_AGENT_TEMPORAL_TLS_CA_FILE: optionalAbsoluteFile(
    'Temporal CA certificate',
  ),
  GLOWLOOM_AGENT_TEMPORAL_TLS_CERT_FILE: optionalAbsoluteFile(
    'Temporal client certificate',
  ),
  GLOWLOOM_AGENT_TEMPORAL_TLS_KEY_FILE: optionalAbsoluteFile(
    'Temporal client key',
  ),
  GLOWLOOM_AGENT_TEMPORAL_TLS_SERVER_NAME: z.string().trim().default(''),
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
  GLOWLOOM_AGENT_DEFAULT_MODEL: z.string().default('gpt-4o-mini'),
  GLOWLOOM_AGENT_GATEWAY_PROTOCOL: z
    .enum([
      'openai-compatible',
      'openai',
      'openai-responses',
      'anthropic',
      'google',
    ])
    .default('openai-compatible'),
  GLOWLOOM_AGENT_STEP_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(600000)
    .default(120000),
  GLOWLOOM_AGENT_CHUNK_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(300000)
    .default(45000),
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

export interface AgentConfig {
  mcpRegistryFile?: string;
  reviewRegistryFile?: string;
  skillDirectories: string[];
  skillLocalOverride: boolean;
  pipelineDirectories: string[];
  milvus?: {
    origin: string;
    token?: string;
  };
  httpHost: string;
  httpPort: number;
  grpcAddr: string;
  dbDsn: string;
  serviceToken: string;
  businessOrigin: string;
  canvasMcpOrigin?: string;
  businessGrpcAddr?: string;
  businessToken: string;
  temporal?: {
    address: string;
    namespace: string;
    taskQueue: string;
    tls?: {
      caFile?: string;
      clientCertFile?: string;
      clientKeyFile?: string;
      serverNameOverride?: string;
    };
  };
  poolMax: number;
  leaseMs: number;
  recoveryPollMs: number;
  defaultModel: string;
  gatewayProtocol:
    | 'openai-compatible'
    | 'openai'
    | 'openai-responses'
    | 'anthropic'
    | 'google';
  stepTimeoutMs: number;
  chunkTimeoutMs: number;
  maxModelRequests: number;
  maxToolSteps: number;
  redisUrl?: string;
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

export function loadConfig(env: NodeJS.ProcessEnv): AgentConfig {
  const parsed = envSchema.parse(env);
  const clientCertificate = parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_CERT_FILE;
  const clientKey = parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_KEY_FILE;
  if (Boolean(clientCertificate) !== Boolean(clientKey))
    throw new Error(
      'Temporal TLS client certificate and key must be configured together',
    );
  const hasTemporalTlsSettings = Boolean(
    parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_CA_FILE ||
    clientCertificate ||
    clientKey ||
    parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_SERVER_NAME,
  );
  if (hasTemporalTlsSettings && !parsed.GLOWLOOM_AGENT_TEMPORAL_ADDRESS)
    throw new Error('Temporal TLS settings require a Temporal address');

  const {host: httpHost, port: httpPort} = parseHostPort(
    parsed.GLOWLOOM_AGENT_HTTP_ADDR,
  );
  const hasLangfuse =
    Boolean(parsed.LANGFUSE_BASE_URL) &&
    Boolean(parsed.LANGFUSE_PUBLIC_KEY) &&
    Boolean(parsed.LANGFUSE_SECRET_KEY);
  const temporalTls = {
    ...(parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_CA_FILE
      ? {caFile: parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_CA_FILE}
      : {}),
    ...(parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_CERT_FILE
      ? {clientCertFile: parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_CERT_FILE}
      : {}),
    ...(parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_KEY_FILE
      ? {clientKeyFile: parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_KEY_FILE}
      : {}),
    ...(parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_SERVER_NAME
      ? {serverNameOverride: parsed.GLOWLOOM_AGENT_TEMPORAL_TLS_SERVER_NAME}
      : {}),
  };
  const hasTemporalTls = Object.keys(temporalTls).length > 0;

  return {
    ...(parsed.GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE
      ? {reviewRegistryFile: parsed.GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE}
      : {}),
    ...(parsed.GLOWLOOM_AGENT_MCP_REGISTRY_FILE
      ? {mcpRegistryFile: parsed.GLOWLOOM_AGENT_MCP_REGISTRY_FILE}
      : {}),
    skillDirectories: parsed.GLOWLOOM_AGENT_SKILLS_DIRS,
    skillLocalOverride: parsed.GLOWLOOM_SKILL_LOCAL_OVERRIDE,
    pipelineDirectories: parsed.GLOWLOOM_AGENT_PIPELINES_DIRS,
    ...(parsed.GLOWLOOM_AGENT_MILVUS_ORIGIN
      ? {
          milvus: {
            origin: parsed.GLOWLOOM_AGENT_MILVUS_ORIGIN.replace(/\/+$/, ''),
            ...(parsed.GLOWLOOM_AGENT_MILVUS_TOKEN
              ? {token: parsed.GLOWLOOM_AGENT_MILVUS_TOKEN}
              : {}),
          },
        }
      : {}),
    httpHost,
    httpPort,
    grpcAddr: parsed.GLOWLOOM_AGENT_GRPC_ADDR,
    dbDsn: parsed.GLOWLOOM_AGENT_DB_DSN,
    serviceToken: parsed.GLOWLOOM_AGENT_SERVICE_TOKEN,
    businessOrigin: parsed.GLOWLOOM_AGENT_BUSINESS_ORIGIN.replace(/\/+$/, ''),
    ...(parsed.GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN
      ? {
          canvasMcpOrigin: parsed.GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN.replace(
            /\/+$/,
            '',
          ),
        }
      : {}),
    ...(parsed.GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR
      ? {businessGrpcAddr: parsed.GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR}
      : {}),
    businessToken: parsed.GLOWLOOM_AGENT_BUSINESS_TOKEN,
    ...(parsed.GLOWLOOM_AGENT_TEMPORAL_ADDRESS
      ? {
          temporal: {
            address: parsed.GLOWLOOM_AGENT_TEMPORAL_ADDRESS,
            namespace: parsed.GLOWLOOM_AGENT_TEMPORAL_NAMESPACE,
            taskQueue: parsed.GLOWLOOM_AGENT_TEMPORAL_TASK_QUEUE,
            ...(hasTemporalTls ? {tls: temporalTls} : {}),
          },
        }
      : {}),
    poolMax: parsed.GLOWLOOM_AGENT_POOL_MAX,
    leaseMs: parsed.GLOWLOOM_AGENT_LEASE_MS,
    recoveryPollMs: parsed.GLOWLOOM_AGENT_RECOVERY_POLL_MS,
    defaultModel: parsed.GLOWLOOM_AGENT_DEFAULT_MODEL,
    gatewayProtocol: parsed.GLOWLOOM_AGENT_GATEWAY_PROTOCOL,
    stepTimeoutMs: parsed.GLOWLOOM_AGENT_STEP_TIMEOUT_MS,
    chunkTimeoutMs: parsed.GLOWLOOM_AGENT_CHUNK_TIMEOUT_MS,
    maxModelRequests: parsed.GLOWLOOM_AGENT_MAX_MODEL_REQUESTS,
    maxToolSteps: parsed.GLOWLOOM_AGENT_MAX_TOOL_STEPS,
    ...(parsed.GLOWLOOM_REDIS_URL ? {redisUrl: parsed.GLOWLOOM_REDIS_URL} : {}),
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
