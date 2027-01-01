import {Module, type DynamicModule, type Provider} from '@nestjs/common';
import {HttpClientModule} from '@/infrastructure/http/http-client.module.js';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {
  PrismaModule,
  type PrismaModuleOptions,
} from '@/infrastructure/prisma/prisma.module.js';
import type {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {GatewayModule} from '@/modules/gateway/gateway.module.js';
import {
  GATEWAY_ORCHESTRATOR_TOKEN,
  type GatewayOrchestratorLike,
} from '@/modules/gateway/gateway.types.js';
import {RemoteGatewayClient} from '@/modules/gateway/remote-gateway.client.js';
import {GovernanceModule} from '@/modules/governance/governance.module.js';
import {SessionSummarizerService} from '@/modules/context/session-summarizer.service.js';
import {SessionModule} from '@/modules/session/session.module.js';
import {
  SkillModule,
  type SkillModuleOptions,
} from '@/modules/skill/skill.module.js';
import {
  TransportModule,
  type TransportModuleOptions,
} from '@/modules/transport/transport.module.js';

export interface RemoteGatewayConfig {
  origin: string;
  serviceToken: string;
}

export interface AppModuleOptions extends TransportModuleOptions {
  skills?: SkillModuleOptions;
  prompts?: PromptRegistry;
  prisma?: PrismaModuleOptions;
  /**
   * When configured, the Agent delegates all LLM/embedding traffic over HTTP+SSE
   * to a standalone AI Gateway instead of executing upstream providers locally.
   */
  remoteGateway?: RemoteGatewayConfig;
}

@Module({})
export class AppModule {
  static register(options: AppModuleOptions): DynamicModule {
    const includeGateway =
      !options.remoteGateway && (options.includeGateway ?? true);
    if (!includeGateway && !options.remoteGateway)
      throw new Error('Remote gateway required for Agent-only role');

    const gatewayModule = includeGateway
      ? (options.gatewayModule ??
        GatewayModule.register({
          ...(options.gateway ?? {}),
          serviceToken: options.serviceToken,
        }))
      : undefined;

    const remoteGatewayProvider: Provider | undefined = options.remoteGateway
      ? {
          provide: GATEWAY_ORCHESTRATOR_TOKEN,
          inject: [HttpClientService],
          useFactory: (
            httpClient: HttpClientService,
          ): GatewayOrchestratorLike =>
            new RemoteGatewayClient({
              origin: options.remoteGateway!.origin,
              serviceToken: options.remoteGateway!.serviceToken,
              httpClient,
            }),
        }
      : undefined;

    const providers: Provider[] = [
      SessionSummarizerService,
      ...(remoteGatewayProvider ? [remoteGatewayProvider] : []),
    ];

    return {
      module: AppModule,
      imports: [
        ...(options.prisma ? [PrismaModule.register(options.prisma)] : []),
        HttpClientModule,
        SessionModule.register({service: options.service}),
        GovernanceModule.register({
          serviceToken: options.serviceToken,
          ...(options.prompts ? {prompts: options.prompts} : {}),
          ...(gatewayModule ? {extraImports: [gatewayModule]} : {}),
          ...(remoteGatewayProvider
            ? {extraProviders: [remoteGatewayProvider]}
            : {}),
        }),
        ...(gatewayModule ? [gatewayModule] : []),
        ...(options.skills ? [SkillModule.register(options.skills)] : []),
        TransportModule.register({
          service: options.service,
          serviceToken: options.serviceToken,
          healthState: options.healthState,
          includeGateway,
          ...(gatewayModule ? {gatewayModule} : {}),
          ...(options.directCreation
            ? {directCreation: options.directCreation}
            : {}),
        }),
      ],
      providers,
    };
  }
}
