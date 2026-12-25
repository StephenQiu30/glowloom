import 'reflect-metadata';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {NestFactory} from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {AppModule, type RemoteGatewayConfig} from './app.module.js';
import {GatewayAppModule} from './gateway-app.module.js';
import {BusinessApproval} from './infrastructure/go-business/approval.client.js';
import {loadConfig, loadGatewayConfig} from './config/agent.config.js';
import {createPrismaDatabaseBundle} from './infrastructure/prisma/prisma.service.js';
import {
  BusinessHttpClient,
  type DirectCreationAdmission,
} from './infrastructure/go-business/business-http.client.js';
import type {PrismaModuleOptions} from './infrastructure/prisma/prisma.module.js';
import type {GatewayModuleOptions} from './modules/gateway/gateway.module.js';
import {createGatewayBusinessBridge} from './modules/gateway/gateway-business-bridge.factory.js';
import {PipelineRegistry} from './modules/orchestration/pipelines/pipeline-engine.service.js';
import {SessionSummarizerService} from './modules/context/session-summarizer.service.js';
import {DbSkillProvider} from './modules/skill/providers/db-skill.provider.js';
import {FsSkillProvider} from './modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from './modules/skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from './modules/skill/skill-registry.service.js';
import type {SkillModuleOptions} from './modules/skill/skill.module.js';
import type {HealthDrainState} from './modules/transport/http/health.controller.js';
import type {GatewayReadinessCheck} from './modules/transport/http/gateway-health.controller.js';
import {PromptRegistry} from './infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from './infrastructure/observability/agent-logger.factory.js';
import {createAgentTeam} from './modules/pi/pi-team.service.js';
import {createRedisClient} from './infrastructure/redis/redis-client.factory.js';
import {createEventBus} from './modules/session/session-event-bus.service.js';
import {SessionService} from './modules/session/session.service.js';
import {SessionStore} from './modules/session/session.repository.js';
import type {AgentApplication} from './modules/session/session.types.js';
import {SkillRegistry} from './modules/skill/skill-definition.loader.js';
import {ContextMemoryRepository} from './modules/context/context-memory.repository.js';
import {ContextCompactorService} from './modules/context/context-compactor.service.js';
import {TokenBudgetService} from './modules/context/token-budget.service.js';
import {
  GATEWAY_ORCHESTRATOR_TOKEN,
  type GatewayOrchestratorLike,
} from './modules/gateway/gateway.types.js';
import {createModels} from '@earendil-works/pi-ai/models';
import {createGlowloomModelsProvider} from './modules/harness/gateway-models.adapter.js';
import {createSubagentExtension} from './modules/harness/glowloom-extensions.factory.js';
import {PiHarnessPoolService} from './modules/harness/pi-harness-pool.service.js';
import {PrismaHarnessStorageRepository} from './modules/harness/prisma-harness-storage.repository.js';
import {ToolPolicyService} from './modules/tool-calling/tool-policy.service.js';

export interface AgentHttpServer {
  app: NestFastifyApplication;
  httpAddress: string;
  markDraining(): void;
  close(): Promise<void>;
}

export type GatewayHttpServer = AgentHttpServer;

/** @deprecated Alias kept for callers migrating from hybrid naming. */
export type AgentHybridServer = AgentHttpServer;

/**
 * Boots the standalone single-responsibility NestJS 12 Fastify 5 AI Gateway Server.
 * Loads only GatewayModule + GatewayTransportModule with zero dependency on
 * SessionService, Skills, Governance, MCP, or Pi Harness.
 */
export async function startGatewayHttpServer(options: {
  serviceToken: string;
  httpHost: string;
  httpPort: number;
  prisma?: PrismaModuleOptions;
  gateway?: GatewayModuleOptions;
  readinessCheck?: GatewayReadinessCheck;
  startupSignal?: AbortSignal;
}): Promise<GatewayHttpServer> {
  const healthState: HealthDrainState = {draining: false};
  const app = await NestFactory.create<NestFastifyApplication>(
    GatewayAppModule.register({
      serviceToken: options.serviceToken,
      healthState,
      ...(options.prisma ? {prisma: options.prisma} : {}),
      ...(options.gateway ? {gateway: options.gateway} : {}),
      ...(options.readinessCheck
        ? {readinessCheck: options.readinessCheck}
        : {}),
    }),
    new FastifyAdapter({
      logger: false,
      bodyLimit: 64 * 1024 * 1024,
      trustProxy: true,
    }),
    {logger: false},
  );
  app.enableShutdownHooks?.();
  try {
    options.startupSignal?.throwIfAborted();
    await app.listen(options.httpPort, options.httpHost);
  } catch (error) {
    await app.close();
    throw error;
  }
  const addressInfo = app.getHttpServer().address();
  const httpAddress =
    typeof addressInfo === 'object' && addressInfo
      ? `${addressInfo.address}:${addressInfo.port}`
      : `${options.httpHost}:${options.httpPort}`;

  return {
    app,
    httpAddress,
    markDraining() {
      healthState.draining = true;
    },
    async close() {
      await app.close();
    },
  };
}

/**
 * Production process entrypoint for the standalone AI Gateway role
 * (GLOWLOOM_AGENT_ROLE=gateway). Isolated from Agent sessions, skills, and MCP.
 */
export async function bootstrapGatewayProcess(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const startupController = new AbortController();
  const startupSignal = startupController.signal;
  const config = loadGatewayConfig(env);
  const logger = createAgentLogger(config.logLevel);
  let dbBundle: ReturnType<typeof createPrismaDatabaseBundle> | undefined;
  let quotaRedis: ReturnType<typeof createRedisClient> | undefined;
  let httpServer: GatewayHttpServer | undefined;
  let closing: Promise<void> | undefined;

  const start = async (): Promise<void> => {
    if (config.dbDsn) {
      dbBundle = createPrismaDatabaseBundle(config.dbDsn, config.poolMax);
    }
    if (config.redisUrl) {
      quotaRedis = createRedisClient(config.redisUrl);
      quotaRedis.on('error', err => {
        logger.warn({err: err.message}, 'gateway quota redis error');
      });
    }
    const businessBridge =
      config.businessOrigin && config.businessToken
        ? createGatewayBusinessBridge(
            new BusinessHttpClient(config.businessOrigin, config.businessToken),
          )
        : undefined;
    if (closing) return;

    httpServer = await startGatewayHttpServer({
      serviceToken: config.serviceToken,
      httpHost: config.httpHost,
      httpPort: config.httpPort,
      ...(dbBundle ? {prisma: {bundle: dbBundle, ownsBundle: false}} : {}),
      gateway: {
        ...(quotaRedis ? {redis: quotaRedis} : {}),
        ...(dbBundle ? {prisma: dbBundle.db} : {}),
        ...(businessBridge ? {businessBridge} : {}),
      },
      readinessCheck: async () => {
        if (!dbBundle) return true;
        try {
          await dbBundle.db.$queryRaw`SELECT 1`;
          return true;
        } catch {
          return false;
        }
      },
      startupSignal,
    });
    if (closing) {
      httpServer.markDraining();
      return;
    }
    logger.info(
      {
        role: 'gateway',
        http: httpServer.httpAddress,
        redisEnabled: Boolean(config.redisUrl),
        dbEnabled: Boolean(config.dbDsn),
        businessBridgeEnabled: Boolean(businessBridge),
      },
      'Glowloom standalone AI Gateway NestJS HTTP service listening',
    );
  };

  const close = (): Promise<void> => {
    closing ??= (async () => {
      startupController.abort();
      logger.info('Shutting down Glowloom standalone AI Gateway HTTP service');
      httpServer?.markDraining();
      const deadline = setTimeout(() => {
        logger.error(
          {code: 'shutdown_timeout'},
          'AI Gateway shutdown deadline exceeded',
        );
        process.exit(1);
      }, 30_000);
      try {
        await startup.catch(() => undefined);
        const shutdown = await Promise.allSettled([httpServer?.close()]);
        quotaRedis?.disconnect();
        const cleanup = await Promise.allSettled([dbBundle?.close()]);
        if (
          [...shutdown, ...cleanup].some(entry => entry.status === 'rejected')
        ) {
          process.exitCode = 1;
        }
      } finally {
        clearTimeout(deadline);
      }
    })();
    return closing;
  };

  const onSignal = (): void => {
    void close().catch(() => {
      process.exitCode = 1;
    });
  };

  const startup = Promise.resolve().then(start);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  try {
    await startup;
  } catch (error: unknown) {
    if (closing && startupSignal.aborted && error === startupSignal.reason) {
      await closing;
      return;
    }
    logger.error(
      {err: error instanceof Error ? error.message : String(error)},
      'Standalone AI Gateway startup failed',
    );
    await close();
    throw error;
  }
  if (closing) await closing;
}

/**
 * Boots the NestJS 12 Fastify 5 HTTP+SSE Agent Server.
 */
export async function startAgentHttpServer(options: {
  service: AgentApplication;
  serviceToken: string;
  httpHost: string;
  prompts?: PromptRegistry;
  httpPort: number;
  skills?: SkillModuleOptions;
  prisma?: PrismaModuleOptions;
  gateway?: GatewayModuleOptions;
  remoteGateway?: RemoteGatewayConfig;
  includeGateway?: boolean;
  directCreation?: DirectCreationAdmission;
  startupSignal?: AbortSignal;
  configureApplication?: (app: NestFastifyApplication) => Promise<void> | void;
}): Promise<AgentHttpServer> {
  const healthState: HealthDrainState = {draining: false};
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register({
      ...(options.prompts ? {prompts: options.prompts} : {}),
      service: options.service,
      serviceToken: options.serviceToken,
      healthState,
      ...(options.skills ? {skills: options.skills} : {}),
      ...(options.prisma ? {prisma: options.prisma} : {}),
      ...(options.gateway ? {gateway: options.gateway} : {}),
      ...(options.remoteGateway ? {remoteGateway: options.remoteGateway} : {}),
      ...(options.includeGateway !== undefined
        ? {includeGateway: options.includeGateway}
        : {}),
      ...(options.directCreation
        ? {directCreation: options.directCreation}
        : {}),
    }),
    new FastifyAdapter({
      logger: false,
      bodyLimit: 64 * 1024 * 1024,
      trustProxy: true,
    }),
    {logger: false},
  );
  app.enableShutdownHooks?.();
  try {
    options.startupSignal?.throwIfAborted();
    await options.configureApplication?.(app);
    options.startupSignal?.throwIfAborted();
    await app.listen(options.httpPort, options.httpHost);
  } catch (error) {
    await app.close();
    throw error;
  }
  const addressInfo = app.getHttpServer().address();
  const httpAddress =
    typeof addressInfo === 'object' && addressInfo
      ? `${addressInfo.address}:${addressInfo.port}`
      : `${options.httpHost}:${options.httpPort}`;

  return {
    app,
    httpAddress,
    markDraining() {
      healthState.draining = true;
    },
    async close() {
      await app.close();
    },
  };
}

/** @deprecated Use startAgentHttpServer. */
export const startAgentHybridServer = startAgentHttpServer;

/**
 * Production process entrypoint for Glowloom Agent (NestJS 12 + Fastify 5 HTTP+SSE).
 */
export async function bootstrapAgentProcess(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if ((env.GLOWLOOM_AGENT_ROLE ?? 'all').trim() === 'gateway') {
    await bootstrapGatewayProcess(env);
    return;
  }
  const startupController = new AbortController();
  const startupSignal = startupController.signal;
  const config = loadConfig(env);
  const logger = createAgentLogger(config.logLevel);
  const prompts = new PromptRegistry(config.langfuse, logger);
  let dbBundle: ReturnType<typeof createPrismaDatabaseBundle> | undefined;
  let quotaRedis: ReturnType<typeof createRedisClient> | undefined;
  let eventBus: ReturnType<typeof createEventBus> | undefined;
  let service: SessionService | undefined;
  let httpServer: AgentHttpServer | undefined;
  let closing: Promise<void> | undefined;

  const start = async (): Promise<void> => {
    await prompts.validateLocal();
    const skills = new SkillRegistry(config.skillDirectories);
    await skills.reload();

    const skillParser = new SkillParserService();
    const businessHttp = new BusinessHttpClient(
      config.businessOrigin,
      config.businessToken,
    );
    const dbProvider = new DbSkillProvider(
      projectId => businessHttp.listProjectSkills(projectId),
      skillParser,
      logger,
    );

    const dynamicSkills = new DynamicSkillRegistryService({
      localProvider: new FsSkillProvider(
        config.skillDirectories.slice(0, 1),
        'builtin',
        skillParser,
        logger,
      ),
      mountedProvider: new FsSkillProvider(
        config.skillDirectories.slice(1),
        'mounted',
        skillParser,
        logger,
      ),
      dbProvider,
      localOverride: config.skillLocalOverride,
    });

    const pipelines = new PipelineRegistry(config.pipelineDirectories);
    await pipelines.reload(skills);
    if (closing) return;

    dbBundle = createPrismaDatabaseBundle(config.dbDsn, config.poolMax);
    const includeLocalGateway = config.role !== 'agent';
    const remoteGateway: RemoteGatewayConfig | undefined =
      config.aiGatewayOrigin
        ? {
            origin: config.aiGatewayOrigin,
            serviceToken: config.aiGatewayServiceToken ?? config.serviceToken,
          }
        : undefined;
    const needsLocalGateway = includeLocalGateway || !remoteGateway;
    if (config.redisUrl && needsLocalGateway) {
      quotaRedis = createRedisClient(config.redisUrl);
      quotaRedis.on('error', err => {
        logger.warn({err: err.message}, 'gateway quota redis error');
      });
    }
    eventBus = createEventBus(config.redisUrl, logger);
    const agentTeam = createAgentTeam({
      defaultModel: config.defaultModel,
      prompts,
      skills,
      pipelines,
      toolPolicy: new ToolPolicyService(),
      contextCompactor: new ContextCompactorService(new TokenBudgetService()),
    });

    const session = new SessionService({
      store: new SessionStore(dbBundle.db, {
        maxModelRequests: config.maxModelRequests,
        maxToolSteps: config.maxToolSteps,
      }),
      eventBus,
      agentTeam,
      approval: new BusinessApproval(config),
      ...(config.reviewRegistryFile
        ? {reviewRegistryFile: config.reviewRegistryFile}
        : {}),
      ...(config.mcpRegistryFile
        ? {mcpRegistryFile: config.mcpRegistryFile}
        : {}),
      mcpConfig: {
        businessOrigin: config.businessOrigin,
        ...(config.canvasMcpOrigin
          ? {canvasMcpOrigin: config.canvasMcpOrigin}
          : {}),
        businessToken: config.businessToken,
      },
      skills,
      dynamicSkills,
      pipelines,
      prompts,
      logger,
      leaseMs: config.leaseMs,
      recoveryPollMs: config.recoveryPollMs,
      stepTimeoutMs: config.stepTimeoutMs,
      chunkTimeoutMs: config.chunkTimeoutMs,
    });

    service = session;
    const gatewayBusinessBridge = needsLocalGateway
      ? createGatewayBusinessBridge(businessHttp)
      : undefined;
    httpServer = await startAgentHttpServer({
      prompts,
      service,
      serviceToken: config.serviceToken,
      directCreation: businessHttp.executeDirectCreation.bind(businessHttp),
      httpHost: config.httpHost,
      httpPort: config.httpPort,
      includeGateway: includeLocalGateway,
      ...(remoteGateway ? {remoteGateway} : {}),
      prisma: {bundle: dbBundle, ownsBundle: false},
      ...(needsLocalGateway
        ? {
            gateway: {
              ...(quotaRedis ? {redis: quotaRedis} : {}),
              prisma: dbBundle.db,
              ...(gatewayBusinessBridge
                ? {businessBridge: gatewayBusinessBridge}
                : {}),
            },
          }
        : {}),
      startupSignal,
      configureApplication: async nestApp => {
        const gatewayOrchestrator = nestApp.get<GatewayOrchestratorLike>(
          GATEWAY_ORCHESTRATOR_TOKEN,
        );
        agentTeam.attachGatewayOrchestrator?.(gatewayOrchestrator);
        session.attachGatewayOrchestrator(gatewayOrchestrator);

        const prismaStorage = nestApp.get(PrismaHarnessStorageRepository);
        if (prismaStorage.available) {
          agentTeam.attachStorageFactory?.(partitionKey =>
            prismaStorage.open(partitionKey),
          );
        }
        // Configure the session-partitioned Harness pool lazily (zero eager DB
        // resume at startup; partitions open on demand with idle eviction).
        const piHarnessPool = nestApp.get(PiHarnessPoolService);
        if (!piHarnessPool.isConfigured) {
          const models = createModels();
          const gatewayProvider = createGlowloomModelsProvider(
            gatewayOrchestrator,
            (_modelId, sessionId) => {
              const bound = piHarnessPool.resolveSessionContext(sessionId);
              if (!bound) {
                throw new Error(
                  `Missing bound GatewayDispatchIdentity for Pi Harness session "${sessionId ?? 'unknown'}"`,
                );
              }
              return {
                ...bound,
                stepMs: bound.stepMs ?? config.stepTimeoutMs,
                chunkMs: bound.chunkMs ?? config.chunkTimeoutMs,
              };
            },
            {
              initialModelKeys: [config.defaultModel],
              defaultStepMs: config.stepTimeoutMs,
              defaultContextWindow: config.piHarnessDefaultContextWindow,
              defaultMaxTokens: config.piHarnessDefaultMaxTokens,
            },
          );
          models.setProvider(gatewayProvider);
          const registerModel = (key: string) => {
            gatewayProvider.registerModel(key);
          };
          const baseExtensions = [createSubagentExtension()];
          const onReport = (report: unknown) => {
            logger.warn({report}, 'Pi Durable Harness diagnostic report');
          };
          piHarnessPool.configure({
            models,
            registerModel,
            baseExtensions,
            onReport,
          });
        }
        session.attachPiHarnessPool(piHarnessPool);
        if (dbBundle) {
          session.attachContextMemory(new ContextMemoryRepository(dbBundle.db));
        }
        session.attachSessionSummarizer(nestApp.get(SessionSummarizerService));
      },
    });
    if (closing) {
      httpServer.markDraining();
      return;
    }

    service.startRecovery();
    logger.info(
      {
        role: config.role,
        http: httpServer.httpAddress,
        businessOrigin: config.businessOrigin,
        aiGatewayMode: remoteGateway ? 'remote' : 'embedded',
        ...(remoteGateway ? {aiGatewayOrigin: remoteGateway.origin} : {}),
        skillLocalOverride: config.skillLocalOverride,
        pipelines: pipelines.list().map(p => p.id),
        langfuseEnabled: Boolean(config.langfuse),
        redisEnabled: Boolean(config.redisUrl),
      },
      'Glowloom Agent NestJS HTTP service listening',
    );
  };

  const close = (): Promise<void> => {
    closing ??= (async () => {
      startupController.abort();
      logger.info('Shutting down Glowloom Agent NestJS HTTP service');
      httpServer?.markDraining();
      const deadline = setTimeout(() => {
        logger.error(
          {code: 'shutdown_timeout'},
          'Agent shutdown deadline exceeded',
        );
        process.exit(1);
      }, 30_000);
      try {
        await startup.catch(() => undefined);
        const shutdown = await Promise.allSettled([
          httpServer?.close(),
          service?.stopRecovery(),
        ]);
        quotaRedis?.disconnect();
        const cleanup = await Promise.allSettled([
          eventBus?.close(),
          prompts.shutdown(),
          dbBundle?.close(),
        ]);
        if (
          [...shutdown, ...cleanup].some(entry => entry.status === 'rejected')
        ) {
          process.exitCode = 1;
        }
      } finally {
        clearTimeout(deadline);
      }
    })();
    return closing;
  };

  const onSignal = (): void => {
    void close().catch(() => {
      process.exitCode = 1;
    });
  };

  const startup = Promise.resolve().then(start);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  try {
    await startup;
  } catch (error: unknown) {
    if (closing && startupSignal.aborted && error === startupSignal.reason) {
      await closing;
      return;
    }
    logger.error(
      {err: error instanceof Error ? error.message : String(error)},
      'Agent NestJS startup failed',
    );
    await close();
    throw error;
  }
  if (closing) await closing;
}

const entrypoint = process.argv[1];
const isDirectExecution =
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entrypoint)).href;

if (isDirectExecution) {
  await bootstrapAgentProcess();
}
