import {Module, type DynamicModule} from '@nestjs/common';
import {HttpClientModule} from './infrastructure/http/http-client.module.js';
import {
  PrismaModule,
  type PrismaModuleOptions,
} from './infrastructure/prisma/prisma.module.js';
import type {PromptRegistry} from './infrastructure/observability/prompt-registry.service.js';
import {GatewayModule} from './modules/gateway/gateway.module.js';
import {GovernanceModule} from './modules/governance/governance.module.js';
import {SessionSummarizerService} from './modules/context/session-summarizer.service.js';
import {SessionModule} from './modules/session/session.module.js';
import {
  SkillModule,
  type SkillModuleOptions,
} from './modules/skill/skill.module.js';
import {
  TransportModule,
  type TransportModuleOptions,
} from './modules/transport/transport.module.js';

export interface AppModuleOptions extends TransportModuleOptions {
  skills?: SkillModuleOptions;
  prompts?: PromptRegistry;
  prisma?: PrismaModuleOptions;
}

@Module({})
export class AppModule {
  static register(options: AppModuleOptions): DynamicModule {
    const gatewayModule =
      options.gatewayModule ??
      GatewayModule.register({
        ...(options.gateway ?? {}),
        serviceToken: options.serviceToken,
      });
    return {
      module: AppModule,
      imports: [
        ...(options.prisma ? [PrismaModule.register(options.prisma)] : []),
        HttpClientModule,
        SessionModule.register({service: options.service}),
        GovernanceModule.register({
          serviceToken: options.serviceToken,
          ...(options.prompts ? {prompts: options.prompts} : {}),
        }),
        gatewayModule,
        ...(options.skills ? [SkillModule.register(options.skills)] : []),
        TransportModule.register({
          service: options.service,
          serviceToken: options.serviceToken,
          healthState: options.healthState,
          gatewayModule,
          ...(options.includeGateway !== undefined
            ? {includeGateway: options.includeGateway}
            : {}),
          ...(options.directCreation
            ? {directCreation: options.directCreation}
            : {}),
        }),
      ],
      providers: [SessionSummarizerService],
    };
  }
}
