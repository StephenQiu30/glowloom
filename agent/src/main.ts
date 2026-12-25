import 'reflect-metadata';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {NestFactory} from '@nestjs/core';
import {Transport, type MicroserviceOptions} from '@nestjs/microservices';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {AppModule} from './app.module.js';
import {BusinessApproval} from './infrastructure/go-business/approval.client.js';
import {loadConfig} from './config/agent.config.js';
import {createPrismaDatabaseBundle} from './infrastructure/prisma/prisma.service.js';
import {protobufPackage} from './generated/proto/glowloom/agent/runtime.js';
import {
  BusinessGrpcClient,
  maxGrpcMessageBytes,
} from './infrastructure/go-business/business-grpc.client.js';
import type {PrismaModuleOptions} from './infrastructure/prisma/prisma.module.js';
import type {GatewayModuleOptions} from './modules/gateway/gateway.module.js';
import {createGatewayBusinessBridge} from './modules/transport/grpc/gateway-business-bridge.factory.js';
import {PipelineRegistry} from './modules/orchestration/pipelines/pipeline-engine.service.js';
import {SessionSummarizerService} from './modules/context/session-summarizer.service.js';
import {DbSkillProvider} from './modules/skill/providers/db-skill.provider.js';
import {FsSkillProvider} from './modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from './modules/skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from './modules/skill/skill-registry.service.js';
import type {SkillModuleOptions} from './modules/skill/skill.module.js';
import type {HealthDrainState} from './modules/transport/http/health.controller.js';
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
import {GatewayOrchestratorService} from './modules/gateway/gateway-orchestrator.service.js';
import {createModels} from '@earendil-works/pi-ai/models';
import {createGlowloomModelsProvider} from './modules/harness/gateway-models.adapter.js';
import {createSubagentExtension} from './modules/harness/glowloom-extensions.factory.js';
import {PiHarnessPoolService} from './modules/harness/pi-harness-pool.service.js';
import {PiHarnessService} from './modules/harness/pi-harness.service.js';
import {
  openPrismaHarnessStorage,
  PrismaHarnessStorageRepository,
} from './modules/harness/prisma-harness-storage.repository.js';
import {ToolPolicyService} from './modules/tool-calling/tool-policy.service.js';
import type {DirectCreationAdmission} from './modules/transport/grpc/agent-runtime.controller.js';

export function resolveRuntimeProtoPath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../proto/runtime.proto'),
    path.resolve(currentDir, '../proto/runtime.proto'),
    path.resolve(
      currentDir,
      '../../../backend/api/proto/glowloom/agent/runtime.proto',
    ),
    path.resolve(
      currentDir,
      '../../backend/api/proto/glowloom/agent/runtime.proto',
    ),
  ];
  const found = candidates.find(candidate => existsSync(candidate));
  if (!found) {
    throw new Error('AGENT_PROTO_NOT_FOUND');
  }
  return found;
}

export interface AgentHybridServer {
  app: NestFastifyApplication;
  httpAddress: string;
  grpcAddress: string;
  markDraining(): void;
  close(): Promise<void>;
}

/**
 * Boots the NestJS 12 Hybrid Agent Server:
 * - Fastify 5 HTTP listener (health probes `/healthz`, `/readyz`)
 * - `@nestjs/microservices` gRPC listener (`ts-proto` strongly-typed services)
 */
export async function startAgentHybridServer(options: {
  service: AgentApplication;
  serviceToken: string;
  httpHost: string;
  prompts?: PromptRegistry;
  httpPort: number;
  grpcAddr?: string;
  skills?: SkillModuleOptions;
  prisma?: PrismaModuleOptions;
  gateway?: GatewayModuleOptions;
  directCreation?: DirectCreationAdmission;
  startupSignal?: AbortSignal;
  configureApplication?: (app: NestFastifyApplication) => Promise<void> | void;
}): Promise<AgentHybridServer> {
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

    if (options.grpcAddr) {
      app.connectMicroservice<MicroserviceOptions>({
        transport: Transport.GRPC,
        options: {
          package: protobufPackage,
          protoPath: resolveRuntimeProtoPath(),
          url: options.grpcAddr,
          maxReceiveMessageLength: maxGrpcMessageBytes,
          maxSendMessageLength: maxGrpcMessageBytes,
          loader: {
            keepCase: true,
            longs: String,
            enums: String,
            defaults: false,
            oneofs: true,
          },
        },
      });
      await app.startAllMicroservices();
    }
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
    grpcAddress: options.grpcAddr ?? '',
    markDraining() {
      healthState.draining = true;
    },
    async close() {
      await app.close();
    },
  };
}

/**
 * Production process entrypoint for Glowloom Agent (NestJS 12 + Fastify 5 + gRPC Hybrid).
 */
export async function bootstrapAgentProcess(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const startupController = new AbortController();
  const startupSignal = startupController.signal;
  const config = loadConfig(env);
  const logger = createAgentLogger(config.logLevel);
  const prompts = new PromptRegistry(config.langfuse, logger);
  let dbBundle: ReturnType<typeof createPrismaDatabaseBundle> | undefined;
  let quotaRedis: ReturnType<typeof createRedisClient> | undefined;
  let eventBus: ReturnType<typeof createEventBus> | undefined;
  let businessGrpc: BusinessGrpcClient | undefined;
  let service: SessionService | undefined;
  let hybridServer: AgentHybridServer | undefined;
  let closing: Promise<void> | undefined;

  const start = async (): Promise<void> => {
    await prompts.validateLocal();
    const skills = new SkillRegistry(config.skillDirectories);
    await skills.reload();

    const skillParser = new SkillParserService();
    let dbProvider: DbSkillProvider | undefined;
    if (config.businessGrpcAddr) {
      businessGrpc = new BusinessGrpcClient(
        config.businessGrpcAddr,
        config.businessToken,
      );
      const catalogClient = businessGrpc;
      dbProvider = new DbSkillProvider(
        projectId => catalogClient.listProjectSkills(projectId),
        skillParser,
        logger,
      );
    }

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
      ...(dbProvider ? {dbProvider} : {}),
      localOverride: config.skillLocalOverride,
    });

    const pipelines = new PipelineRegistry(config.pipelineDirectories);
    await pipelines.reload(skills);
    if (closing) return;

    dbBundle = createPrismaDatabaseBundle(config.dbDsn, config.poolMax);
    if (config.redisUrl) {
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
    const gatewayBusinessBridge = businessGrpc
      ? createGatewayBusinessBridge(businessGrpc)
      : undefined;
    hybridServer = await startAgentHybridServer({
      prompts,
      service,
      serviceToken: config.serviceToken,
      ...(businessGrpc
        ? {
            directCreation:
              businessGrpc.executeDirectCreation.bind(businessGrpc),
          }
        : {}),
      httpHost: config.httpHost,
      httpPort: config.httpPort,
      grpcAddr: config.grpcAddr,
      prisma: {bundle: dbBundle, ownsBundle: false},
      gateway: {
        ...(quotaRedis ? {redis: quotaRedis} : {}),
        prisma: dbBundle.db,
        ...(gatewayBusinessBridge
          ? {businessBridge: gatewayBusinessBridge}
          : {}),
      },
      startupSignal,
      configureApplication: async nestApp => {
        if (businessGrpc) {
          const gatewayOrchestrator = nestApp.get(GatewayOrchestratorService);
          agentTeam.attachGatewayOrchestrator?.(gatewayOrchestrator);
          session.attachGatewayOrchestrator(gatewayOrchestrator);

          const prismaStorage = nestApp.get(PrismaHarnessStorageRepository);
          if (prismaStorage.available) {
            agentTeam.attachStorageFactory?.(partitionKey =>
              prismaStorage.open(partitionKey),
            );
          }
          const piHarness = nestApp.get(PiHarnessService);
          const piHarnessPool = nestApp.get(PiHarnessPoolService);
          if (!piHarness.isOpen) {
            const models = createModels();
            const gatewayProvider = createGlowloomModelsProvider(
              gatewayOrchestrator,
              (_modelId, sessionId) => {
                const bound =
                  piHarnessPool.resolveSessionContext(sessionId) ??
                  piHarness.resolveSessionContext(sessionId);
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
            await piHarness.open({
              models,
              registerModel,
              ...(dbBundle
                ? {
                    storageConfig: {
                      kind: 'factory',
                      open: () =>
                        openPrismaHarnessStorage(dbBundle!.db, 'global'),
                    },
                  }
                : {}),
              extensions: baseExtensions,
              onReport,
            });
          }
          session.attachPiHarness(piHarness);
          session.attachPiHarnessPool(piHarnessPool);
        }
        if (dbBundle) {
          session.attachContextMemory(new ContextMemoryRepository(dbBundle.db));
        }
        session.attachSessionSummarizer(nestApp.get(SessionSummarizerService));
      },
    });
    if (closing) {
      hybridServer.markDraining();
      return;
    }

    service.startRecovery();
    logger.info(
      {
        http: hybridServer.httpAddress,
        grpc: hybridServer.grpcAddress,
        businessGrpcEnabled: Boolean(businessGrpc),
        skillLocalOverride: config.skillLocalOverride,
        pipelines: pipelines.list().map(p => p.id),
        langfuseEnabled: Boolean(config.langfuse),
        redisEnabled: Boolean(config.redisUrl),
      },
      'Glowloom Agent NestJS hybrid service listening',
    );
  };

  const close = (): Promise<void> => {
    closing ??= (async () => {
      startupController.abort();
      logger.info('Shutting down Glowloom Agent NestJS hybrid service');
      hybridServer?.markDraining();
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
          hybridServer?.close(),
          service?.stopRecovery(),
        ]);
        quotaRedis?.disconnect();
        businessGrpc?.close();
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
