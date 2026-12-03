import { Module, type DynamicModule } from '@nestjs/common';
import {
  AGENT_APPLICATION_TOKEN,
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
} from '../../common/tokens.js';
import type { AgentApplication } from '../../sessions/types.js';
import { AgentRuntimeController } from './grpc/agent-runtime.controller.js';
import { AiGatewayController } from './grpc/ai-gateway.controller.js';
import {
  HealthController,
  type HealthDrainState,
} from './http/health.controller.js';

export interface TransportModuleOptions {
  service: AgentApplication;
  serviceToken: string;
  healthState: HealthDrainState;
}

@Module({})
export class TransportModule {
  static register(options: TransportModuleOptions): DynamicModule {
    return {
      module: TransportModule,
      controllers: [
        HealthController,
        AgentRuntimeController,
        AiGatewayController,
      ],
      providers: [
        { provide: AGENT_APPLICATION_TOKEN, useValue: options.service },
        { provide: AGENT_SERVICE_TOKEN, useValue: options.serviceToken },
        { provide: AGENT_HEALTH_STATE_TOKEN, useValue: options.healthState },
      ],
    };
  }
}
