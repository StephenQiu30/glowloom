import type {Logger} from 'pino';
import type {ExecutionLimits} from '@/modules/gateway/gateway-admission.service.js';
import type {CircuitOptions} from '@/config/gateway-protection.config.js';
import {Module, type DynamicModule, type Provider} from '@nestjs/common';
import {AGENT_SERVICE_TOKEN} from '@/common/injection.tokens.js';
import {
  GATEWAY_ADMISSION,
  type GatewayAdmission,
} from '@/common/guards/service-auth.guard.js';
import type {RedisQuotaClient} from '@/infrastructure/redis/redis-client.factory.js';
import type {PrismaClient} from '@/generated/prisma/client.js';
import {HttpClientModule} from '@/infrastructure/http/http-client.module.js';
import {ReasoningModule} from '@/modules/reasoning/reasoning.module.js';
import {GatewaySettlementRecovery} from '@/modules/gateway/gateway-settlement.service.js';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import {
  GatewayCircuitService,
  GATEWAY_CIRCUIT_OPTIONS,
} from '@/modules/gateway/gateway-circuit.service.js';
import {
  GATEWAY_BUSINESS_BRIDGE_TOKEN,
  GATEWAY_ORCHESTRATOR_TOKEN,
  GATEWAY_REDIS_TOKEN,
  type GatewayBusinessBridge,
} from '@/modules/gateway/gateway.types.js';
import {
  GATEWAY_LOGGER,
  ProviderFactoryService,
} from '@/modules/gateway/provider-factory.service.js';
import {GatewayIngressRepository} from '@/modules/gateway/gateway-ingress.repository.js';
import {GATEWAY_CALLER_LIMIT} from '@/modules/gateway/gateway-inspection.controller.js';
import {GatewayOperationService} from '@/modules/gateway/gateway-operation.service.js';
import {PiCatalogService} from '@/modules/gateway/pi-catalog.service.js';
import {PiGatewayInternalController} from '@/modules/gateway/pi-gateway-internal.controller.js';
import {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';
import {UsageNormalizerService} from '@/modules/gateway/usage-normalizer.service.js';

export interface GatewayModuleOptions {
  logger?: Pick<Logger, 'info'>;
  circuitOptions?: CircuitOptions;
  admission?: GatewayAdmission;
  callerLimit?: ExecutionLimits;
  prisma?: PrismaClient;
  redis?: RedisQuotaClient;
  businessBridge?: GatewayBusinessBridge;
  serviceToken?: string;
}

@Module({})
export class GatewayModule {
  static register(options: GatewayModuleOptions = {}): DynamicModule {
    const providers: Provider[] = [
      GatewayCircuitService,
      ...(options.logger
        ? [{provide: GATEWAY_LOGGER, useValue: options.logger}]
        : []),
      ...(options.callerLimit
        ? [{provide: GATEWAY_CALLER_LIMIT, useValue: options.callerLimit}]
        : []),
      ...(options.circuitOptions
        ? [{provide: GATEWAY_CIRCUIT_OPTIONS, useValue: options.circuitOptions}]
        : []),
      ...(options.admission
        ? [{provide: GATEWAY_ADMISSION, useValue: options.admission}]
        : []),
      PiCatalogService,
      GatewayOperationService,
      ProviderFactoryService,
      RouteSelectorService,
      UsageNormalizerService,
      GatewayOrchestratorService,
      {
        provide: GATEWAY_ORCHESTRATOR_TOKEN,
        useExisting: GatewayOrchestratorService,
      },
    ];

    if (options.serviceToken) {
      providers.push({
        provide: AGENT_SERVICE_TOKEN,
        useValue: options.serviceToken,
      });
    }

    if (options.prisma) {
      providers.push({
        provide: GatewayIngressRepository,
        useValue: new GatewayIngressRepository(options.prisma),
      });
      providers.push({
        provide: GatewayDispatchRepository,
        useValue: new GatewayDispatchRepository(options.prisma),
      });
    }
    if (options.redis) {
      providers.push({
        provide: GATEWAY_REDIS_TOKEN,
        useValue: options.redis,
      });
    }
    if (options.businessBridge && options.prisma)
      providers.push(GatewaySettlementRecovery);
    if (options.businessBridge) {
      providers.push({
        provide: GATEWAY_BUSINESS_BRIDGE_TOKEN,
        useValue: options.businessBridge,
      });
    }

    return {
      module: GatewayModule,
      imports: [HttpClientModule, ReasoningModule],
      controllers: [PiGatewayInternalController],
      providers,
      exports: [
        GatewayCircuitService,
        ...(options.admission ? [GATEWAY_ADMISSION] : []),
        PiCatalogService,
        GatewayOrchestratorService,
        GATEWAY_ORCHESTRATOR_TOKEN,
        ProviderFactoryService,
        RouteSelectorService,
        UsageNormalizerService,
        ...(options.prisma
          ? [GatewayDispatchRepository, GatewayIngressRepository]
          : []),
        ...(options.callerLimit ? [GATEWAY_CALLER_LIMIT] : []),
      ],
    };
  }
}
