import type {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {Module, type DynamicModule, type Provider} from '@nestjs/common';
import {AGENT_SERVICE_TOKEN} from '@/common/injection.tokens.js';
import {PrismaService} from '@/infrastructure/prisma/prisma.service.js';
import {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {ContextModule} from '@/modules/context/context.module.js';
import {EvalModule} from '@/modules/evals/eval.module.js';
import {HitlModule} from '@/modules/hitl/hitl.module.js';
import {AdminGovernanceController} from '@/modules/governance/admin-governance.controller.js';

export interface GovernanceModuleOptions {
  serviceToken: string;
  prompts?: PromptRegistry;
  extraImports?: DynamicModule[];
  extraProviders?: Provider[];
}

@Module({})
export class GovernanceModule {
  static register(options: GovernanceModuleOptions): DynamicModule {
    return {
      module: GovernanceModule,
      imports: [
        ContextModule,
        HitlModule,
        EvalModule.register(options.prompts),
        ...(options.extraImports ?? []),
      ],
      controllers: [AdminGovernanceController],
      providers: [
        {provide: AGENT_SERVICE_TOKEN, useValue: options.serviceToken},
        {
          provide: ContextMemoryRepository,
          inject: [{token: PrismaService, optional: true}],
          useFactory: (prisma?: PrismaService) =>
            prisma ? new ContextMemoryRepository(prisma.client) : undefined,
        },
        ...(options.extraProviders ?? []),
      ],
    };
  }
}
