import { Module, type DynamicModule } from '@nestjs/common';
import { AGENT_SERVICE_TOKEN } from '../../common/tokens.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import { ContextMemoryRepository } from '../context/context-memory.repository.js';
import { ContextModule } from '../context/context.module.js';
import { EvalModule } from '../evals/eval.module.js';
import { HitlModule } from '../hitl/hitl.module.js';
import { RagModule } from '../rag/rag.module.js';
import { AdminGovernanceController } from './admin-governance.controller.js';

export interface GovernanceModuleOptions {
  serviceToken: string;
}

@Module({})
export class GovernanceModule {
  static register(options: GovernanceModuleOptions): DynamicModule {
    return {
      module: GovernanceModule,
      imports: [ContextModule, HitlModule, EvalModule, RagModule.register()],
      controllers: [AdminGovernanceController],
      providers: [
        { provide: AGENT_SERVICE_TOKEN, useValue: options.serviceToken },
        {
          provide: ContextMemoryRepository,
          inject: [{ token: PrismaService, optional: true }],
          useFactory: (prisma?: PrismaService) =>
            prisma ? new ContextMemoryRepository(prisma.client) : undefined,
        },
      ],
    };
  }
}
