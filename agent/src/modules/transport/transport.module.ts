import {Module, type DynamicModule} from '@nestjs/common';
import {
  AGENT_APPLICATION_TOKEN,
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
} from '@/common/injection.tokens.js';
import type {DirectCreationAdmission} from '@/infrastructure/go-business/business-http.client.js';
import type {AgentApplication} from '@/modules/session/session.types.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '@/modules/gateway/gateway.module.js';
import {DIRECT_CREATION_ADMISSION} from '@/modules/gateway/gateway.types.js';
import {AgentRuntimeHttpController} from '@/modules/transport/http/agent-runtime.controller.js';
import {AiGatewayHttpController} from '@/modules/transport/http/ai-gateway.controller.js';
import {
  HealthController,
  type HealthDrainState,
} from '@/modules/transport/http/health.controller.js';

export interface TransportModuleOptions {
  service: AgentApplication;
  serviceToken: string;
  healthState: HealthDrainState;
  gateway?: GatewayModuleOptions;
  directCreation?: DirectCreationAdmission;
  gatewayModule?: DynamicModule;
  /** Mounts /internal/gateway/* routes when running in combined (all) mode. Defaults to true. */
  includeGateway?: boolean;
}

@Module({})
export class TransportModule {
  static register(options: TransportModuleOptions): DynamicModule {
    const includeGateway = options.includeGateway ?? true;
    return {
      module: TransportModule,
      imports: includeGateway
        ? [
            options.gatewayModule ??
              GatewayModule.register(options.gateway ?? {}),
          ]
        : [],
      controllers: [
        HealthController,
        AgentRuntimeHttpController,
        ...(includeGateway ? [AiGatewayHttpController] : []),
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
