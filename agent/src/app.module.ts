import {Module, type DynamicModule} from '@nestjs/common';
import {HttpClientModule} from './infrastructure/http/http-client.module.js';
import {
  PrismaModule,
  type PrismaModuleOptions,
} from './infrastructure/prisma/prisma.module.js';
import {ContextModule} from './modules/context/context.module.js';
import {DeliveryModule} from './modules/delivery/delivery.module.js';
import type {PromptRegistry} from './infrastructure/observability/prompt-registry.service.js';
import {GatewayModule} from './modules/gateway/gateway.module.js';
import {GovernanceModule} from './modules/governance/governance.module.js';
import {HarnessModule} from './modules/harness/harness.module.js';
import {HitlModule} from './modules/hitl/hitl.module.js';
import {McpModule} from './modules/mcp/mcp.module.js';
import {SessionSummarizerService} from './modules/context/session-summarizer.service.js';
import {ReasoningModule} from './modules/reasoning/reasoning.module.js';
import {
  SkillModule,
  type SkillModuleOptions,
} from './modules/skill/skill.module.js';
import {ToolCallingModule} from './modules/tool-calling/tool-calling.module.js';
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
      options.gatewayModule ?? GatewayModule.register(options.gateway ?? {});
    return {
      module: AppModule,
      imports: [
        ...(options.prisma ? [PrismaModule.register(options.prisma)] : []),
        HttpClientModule,
        ReasoningModule,
        ContextModule,
        DeliveryModule,
        ToolCallingModule,
        McpModule,
        HarnessModule,
        HitlModule,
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
          ...(options.directCreation
            ? {directCreation: options.directCreation}
            : {}),
        }),
      ],
      providers: [SessionSummarizerService],
    };
  }
}
