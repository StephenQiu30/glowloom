import {Module, type DynamicModule} from '@nestjs/common';
import {AGENT_APPLICATION_TOKEN} from '../../common/injection.tokens.js';
import {ContextModule} from '../context/context.module.js';
import {DeliveryModule} from '../delivery/delivery.module.js';
import {HarnessModule} from '../harness/harness.module.js';
import {HitlModule} from '../hitl/hitl.module.js';
import {McpModule} from '../mcp/mcp.module.js';
import {ReasoningModule} from '../reasoning/reasoning.module.js';
import {ToolCallingModule} from '../tool-calling/tool-calling.module.js';
import type {AgentApplication} from './session.types.js';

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
