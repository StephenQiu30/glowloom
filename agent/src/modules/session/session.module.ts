import {Module, type DynamicModule} from '@nestjs/common';
import {AGENT_APPLICATION_TOKEN} from '@/common/injection.tokens.js';
import {ContextModule} from '@/modules/context/context.module.js';
import {DeliveryModule} from '@/modules/delivery/delivery.module.js';
import {HarnessModule} from '@/modules/harness/harness.module.js';
import {HitlModule} from '@/modules/hitl/hitl.module.js';
import {McpModule} from '@/modules/mcp/mcp.module.js';
import {ReasoningModule} from '@/modules/reasoning/reasoning.module.js';
import {ToolCallingModule} from '@/modules/tool-calling/tool-calling.module.js';
import type {AgentApplication} from '@/modules/session/session.types.js';

export interface SessionModuleOptions {
  service: AgentApplication;
}

/**
 * NestJS feature module owning the Agent session application facade and
 * exporting `AGENT_APPLICATION_TOKEN` to Fastify/HTTP transport controllers.
 */
@Module({})
export class SessionModule {
  static register(options: SessionModuleOptions): DynamicModule {
    return {
      module: SessionModule,
      imports: [
        ReasoningModule,
        ContextModule,
        DeliveryModule,
        ToolCallingModule,
        McpModule,
        HarnessModule,
        HitlModule,
      ],
      providers: [
        {provide: AGENT_APPLICATION_TOKEN, useValue: options.service},
      ],
      exports: [AGENT_APPLICATION_TOKEN],
    };
  }
}
