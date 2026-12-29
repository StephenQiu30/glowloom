import {Module, type DynamicModule, type Provider} from '@nestjs/common';
import {TerminusModule} from '@nestjs/terminus';
import {GatewayInspectionController} from '@/modules/gateway/gateway-inspection.controller.js';
import {GatewayReadinessService} from '@/modules/gateway/gateway-readiness.service.js';
import {
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
  GATEWAY_READINESS_CHECK_TOKEN,
} from '@/common/injection.tokens.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '@/modules/gateway/gateway.module.js';
import type {GatewayConsumerRequest} from '@/modules/gateway/gateway-admission.service.js';
import {
  GatewayConsumerController,
  GATEWAY_CONSUMER,
} from '@/modules/transport/http/gateway-consumer.controller.js';
import {AiGatewayHttpController} from '@/modules/transport/http/ai-gateway.controller.js';
import {
  GatewayHealthController,
  type GatewayReadinessCheck,
} from '@/modules/transport/http/gateway-health.controller.js';
import type {HealthDrainState} from '@/modules/transport/http/health.controller.js';

export interface GatewayTransportModuleOptions {
  consumer?: GatewayConsumerRequest;
  serviceToken: string;
  healthState: HealthDrainState;
  gateway?: GatewayModuleOptions;
  gatewayModule?: DynamicModule;
  readinessCheck?: GatewayReadinessCheck;
}

/**
 * Single-responsibility HTTP transport for the standalone AI Gateway role.
 * Exposes health, internal execution and registered model clients without wiring
 * SessionService, AgentRuntimeHttpController, Skills, or Pi Harness.
 */
@Module({})
export class GatewayTransportModule {
  static register(options: GatewayTransportModuleOptions): DynamicModule {
    const providers: Provider[] = [
      GatewayReadinessService,
      ...(options.consumer
        ? [{provide: GATEWAY_CONSUMER, useValue: options.consumer}]
        : []),
      {provide: AGENT_SERVICE_TOKEN, useValue: options.serviceToken},
      {provide: AGENT_HEALTH_STATE_TOKEN, useValue: options.healthState},
      ...(options.readinessCheck
        ? [
            {
              provide: GATEWAY_READINESS_CHECK_TOKEN,
              useValue: options.readinessCheck,
            },
          ]
        : []),
    ];
    return {
      module: GatewayTransportModule,
      imports: [
        TerminusModule.forRoot({logger: false}),
        options.gatewayModule ?? GatewayModule.register(options.gateway ?? {}),
      ],
      controllers: [
        GatewayHealthController,
        GatewayInspectionController,
        AiGatewayHttpController,
        ...(options.consumer ? [GatewayConsumerController] : []),
      ],
      providers,
    };
  }
}
