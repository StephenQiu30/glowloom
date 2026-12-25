import {Module, type DynamicModule} from '@nestjs/common';
import {
  AGENT_APPLICATION_TOKEN,
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
} from '../../common/tokens.js';
import type {AgentApplication} from '../session/session.types.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '../gateway/gateway.module.js';
import {
  AgentRuntimeController,
  DIRECT_CREATION_ADMISSION,
  type DirectCreationAdmission,
} from './grpc/agent-runtime.controller.js';
import {AiGatewayController} from './grpc/ai-gateway.controller.js';
import {AgentRuntimeHttpController} from './http/agent-runtime.controller.js';
import {AiGatewayHttpController} from './http/ai-gateway.controller.js';
import {
  HealthController,
  type HealthDrainState,
} from './http/health.controller.js';

export interface TransportModuleOptions {
  service: AgentApplication;
  serviceToken: string;
  healthState: HealthDrainState;
  gateway?: GatewayModuleOptions;
  directCreation?: DirectCreationAdmission;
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
        AgentRuntimeHttpController,
        AiGatewayHttpController,
        AgentRuntimeController,
        AiGatewayController,
      ],
      providers: [
        ...(options.directCreation
          ? [
              {
                provide: DIRECT_CREATION_ADMISSION,
                useValue: options.directCreation,
              },
            ]
          : []),
        {provide: AGENT_APPLICATION_TOKEN, useValue: options.service},
        {provide: AGENT_SERVICE_TOKEN, useValue: options.serviceToken},
        {provide: AGENT_HEALTH_STATE_TOKEN, useValue: options.healthState},
      ],
    };
  }
}
