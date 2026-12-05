import { Module, type DynamicModule } from '@nestjs/common';
import {
  AGENT_APPLICATION_TOKEN,
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
} from '../../common/tokens.js';
import type { AgentApplication } from '../session/session.types.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '../gateway/gateway.module.js';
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
  gateway?: GatewayModuleOptions;
  gatewayModule?: DynamicModule;
}

@Module({})
export class TransportModule {
  static register(options: TransportModuleOptions): DynamicModule {
    return {
      module: TransportModule,
      imports: [
        options.gatewayModule ?? GatewayModule.register(options.gateway ?? {}),
      ],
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
