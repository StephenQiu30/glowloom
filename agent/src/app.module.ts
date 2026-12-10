import { Module, type DynamicModule } from '@nestjs/common';
import { HttpClientModule } from './infrastructure/http/http-client.module.js';
import { MilvusModule } from './infrastructure/milvus/milvus.module.js';
import {
  PrismaModule,
  type PrismaModuleOptions,
} from './infrastructure/prisma/prisma.module.js';
import { ContextModule } from './modules/context/context.module.js';
import { DeliveryModule } from './modules/delivery/delivery.module.js';
import { EvalModule } from './modules/evals/eval.module.js';
import { GatewayModule } from './modules/gateway/gateway.module.js';
import { GovernanceModule } from './modules/governance/governance.module.js';
import { HitlModule } from './modules/hitl/hitl.module.js';
import { McpModule } from './modules/mcp/mcp.module.js';
import { RagModule, type RagModuleOptions } from './modules/rag/rag.module.js';
import { ReasoningModule } from './modules/reasoning/reasoning.module.js';
import {
  SkillModule,
  type SkillModuleOptions,
} from './modules/skill/skill.module.js';
import { ToolCallingModule } from './modules/tool-calling/tool-calling.module.js';
import {
  TransportModule,
  type TransportModuleOptions,
} from './modules/transport/transport.module.js';

export interface AppModuleOptions extends TransportModuleOptions {
  skills?: SkillModuleOptions;
  prisma?: PrismaModuleOptions;
  rag?: RagModuleOptions;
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
        MilvusModule,
        ReasoningModule,
        ContextModule,
        DeliveryModule,
        ToolCallingModule,
        McpModule,
        HitlModule,
        EvalModule,
        GovernanceModule.register({ serviceToken: options.serviceToken }),
        RagModule.register({
          ...(options.rag ?? {}),
          gatewayModule,
        }),
        ...(options.skills ? [SkillModule.register(options.skills)] : []),
        TransportModule.register({
          service: options.service,
          serviceToken: options.serviceToken,
          healthState: options.healthState,
          gatewayModule,
          ...(options.directCreation
            ? { directCreation: options.directCreation }
            : {}),
          ...(options.cleanupProjectEvidence
            ? { cleanupProjectEvidence: options.cleanupProjectEvidence }
            : {}),
          ...(options.runIndexPage
            ? { runIndexPage: options.runIndexPage }
            : {}),
        }),
      ],
    };
  }
}
