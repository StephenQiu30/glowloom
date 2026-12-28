import {Module, type DynamicModule, type Provider} from '@nestjs/common';
import {
  AGENT_HEALTH_STATE_TOKEN,
  AGENT_SERVICE_TOKEN,
  GATEWAY_READINESS_CHECK_TOKEN,
} from '@/common/injection.tokens.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '@/modules/gateway/gateway.module.js';
import {AiGatewayHttpController} from '@/modules/transport/http/ai-gateway.controller.js';
import {
  GatewayHealthController,
  type GatewayReadinessCheck,
} from '@/modules/transport/http/gateway-health.controller.js';
import type {HealthDrainState} from '@/modules/transport/http/health.controller.js';

export interface GatewayTransportModuleOptions {
  serviceToken: string;
  healthState: HealthDrainState;
  gateway?: GatewayModuleOptions;
  gatewayModule?: DynamicModule;
  readinessCheck?: GatewayReadinessCheck;
}

/**
 * Single-responsibility HTTP transport for the standalone AI Gateway role.
 * Exposes only /healthz, /readyz, and /internal/gateway/* without wiring
 * SessionService, AgentRuntimeHttpController, Skills, or Pi Harness.
 */
@Module({})
export class GatewayTransportModule {
  static register(options: GatewayTransportModuleOptions): DynamicModule {
    const providers: Provider[] = [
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
        options.gatewayModule ?? GatewayModule.register(options.gateway ?? {}),
      ],
      controllers: [GatewayHealthController, AiGatewayHttpController],
      providers,
    };
  }
}
