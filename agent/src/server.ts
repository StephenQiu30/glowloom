import { BusinessApproval } from './business/approval.js';
import { connectTemporalRuns } from './temporal/runtime.js';
import { loadConfig } from './config.js';
import { createDatabaseBundle } from './database/connection.js';
import { PipelineRegistry } from './mastra/pipeline-engine.js';
import { createAgentTeam } from './pi/team.js';
import { PromptRegistry } from './observability/langfuse.js';
import { createAgentLogger } from './observability/logger.js';
import { createEventBus } from './sessions/event-bus.js';
import { SessionService } from './sessions/service.js';
import { SessionStore } from './sessions/store.js';
import { DomainRegistry } from './skills/domains.js';
import { SkillRegistry } from './skills/loader.js';
import {
  startAgentGrpcServer,
  type AgentGrpcServer,
} from './transport/grpc-server.js';
import {
  startHealthServer,
  type HealthServer,
} from './transport/health-server.js';

const config = loadConfig(process.env);
const logger = createAgentLogger(config.logLevel);
const prompts = new PromptRegistry(config.langfuse, logger);
let dbBundle: ReturnType<typeof createDatabaseBundle> | undefined;
let eventBus: ReturnType<typeof createEventBus> | undefined;
let temporal: Awaited<ReturnType<typeof connectTemporalRuns>> | undefined;
let service: SessionService | undefined;
let healthServer: HealthServer | undefined;
let grpcServer: AgentGrpcServer | undefined;
let closing: Promise<void> | undefined;

function close(): Promise<void> {
  closing ??= (async () => {
    logger.info('Shutting down Glowloom Agent service');
    healthServer?.markDraining();
    const deadline = setTimeout(() => {
      logger.error(
        { code: 'shutdown_timeout' },
        'Agent shutdown deadline exceeded',
      );
      process.exit(1);
    }, 30_000);
    try {
      // A listener bind or worker creation may still be in flight. Wait for it
      // to hand over its resource before closing any of the dependencies.
      await startup.catch(() => undefined);
      const shutdown = await Promise.allSettled([
        grpcServer?.close(),
        (async () => {
          try {
            await service?.stopRecovery();
          } finally {
            await temporal?.close();
          }
        })(),
      ]);
      const cleanup = await Promise.allSettled([
        healthServer?.close(),
        eventBus?.close(),
        prompts.shutdown(),
        dbBundle?.close(),
      ]);
      if (
        [...shutdown, ...cleanup].some((entry) => entry.status === 'rejected')
      ) {
        process.exitCode = 1;
      }
    } finally {
      clearTimeout(deadline);
    }
  })();
  return closing;
}

function onSignal(): void {
  void close().catch(() => {
    process.exitCode = 1;
  });
}

async function start(): Promise<void> {
  await prompts.validateLocal();
  const skills = new SkillRegistry(config.skillDirectories);
  await skills.reload();
  const domains = new DomainRegistry(config.domainDirectories);
  await domains.validate();
  const pipelines = new PipelineRegistry(config.pipelineDirectories);
  await pipelines.reload(skills);
  if (closing) return;

  dbBundle = createDatabaseBundle(config.dbDsn, config.poolMax);
  eventBus = createEventBus(config.redisUrl, logger);
  const agentTeam = createAgentTeam({
    storage: dbBundle.mastraStore,
    gatewayConfig: {
      businessOrigin: config.businessOrigin,
      businessToken: config.businessToken,
      defaultModel: config.defaultModel,
      protocol: config.gatewayProtocol,
    },
    prompts,
    skills,
    pipelines,
  });

  if (config.temporal) {
    temporal = await connectTemporalRuns(config.temporal);
    if (closing) return;
  }
  service = new SessionService({
    store: new SessionStore(dbBundle.db, {
      maxModelRequests: config.maxModelRequests,
      maxToolSteps: config.maxToolSteps,
    }),
    eventBus,
    agentTeam,
    ...(temporal
      ? { temporal: temporal.gateway, approval: new BusinessApproval(config) }
      : {}),
    ...(config.mcpRegistryFile
      ? { mcpRegistryFile: config.mcpRegistryFile }
      : {}),
    mcpConfig: {
      businessOrigin: config.businessOrigin,
      businessToken: config.businessToken,
    },
    skills,
    domains,
    logger,
    leaseMs: config.leaseMs,
    recoveryPollMs: config.recoveryPollMs,
    stepTimeoutMs: config.stepTimeoutMs,
    chunkTimeoutMs: config.chunkTimeoutMs,
  });

  if (temporal) {
    const worker = await temporal.startWorker(service);
    void worker.done.catch((error: unknown) => {
      logger.error(
        { err: error instanceof Error ? error.message : String(error) },
        'Temporal Worker stopped',
      );
      process.exitCode = 1;
      onSignal();
    });
    if (closing) return;
  }
  healthServer = await startHealthServer({
    host: config.httpHost,
    port: config.httpPort,
    service,
  });
  if (closing) {
    healthServer.markDraining();
    return;
  }
  grpcServer = await startAgentGrpcServer({
    service,
    address: config.grpcAddr,
    serviceToken: config.serviceToken,
  });
  if (closing) return;

  service.startRecovery();
  logger.info(
    {
      http: healthServer.address,
      grpc: grpcServer.address,
      skills: skills.list().map((s) => s.name),
      pipelines: pipelines.list().map((p) => p.id),
      langfuseEnabled: Boolean(config.langfuse),
      temporalEnabled: Boolean(temporal),
      redisEnabled: Boolean(config.redisUrl),
    },
    'Glowloom Agent service listening',
  );
}

const startup = Promise.resolve().then(start);
process.on('SIGTERM', onSignal);
process.on('SIGINT', onSignal);

try {
  await startup;
} catch (error: unknown) {
  logger.error(
    { err: error instanceof Error ? error.message : String(error) },
    'Agent startup failed',
  );
  await close();
  throw error;
}
if (closing) await closing;
