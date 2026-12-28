import {Module, type DynamicModule, type Provider} from '@nestjs/common';
import {AGENT_SERVICE_TOKEN} from '@/common/injection.tokens.js';
import type {RedisQuotaClient} from '@/infrastructure/redis/redis-client.factory.js';
import type {PrismaClient} from '@/generated/prisma/client.js';
import {HttpClientModule} from '@/infrastructure/http/http-client.module.js';
import {ReasoningModule} from '@/modules/reasoning/reasoning.module.js';
import {GatewaySettlementRecovery} from '@/modules/gateway/gateway-settlement.service.js';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import {
  GATEWAY_BUSINESS_BRIDGE_TOKEN,
  GATEWAY_ORCHESTRATOR_TOKEN,
  GATEWAY_REDIS_TOKEN,
  type GatewayBusinessBridge,
} from '@/modules/gateway/gateway.types.js';
import {ProviderFactoryService} from '@/modules/gateway/provider-factory.service.js';
import {PiCatalogService} from '@/modules/gateway/pi-catalog.service.js';
import {PiGatewayInternalController} from '@/modules/gateway/pi-gateway-internal.controller.js';
import {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';
import {UsageNormalizerService} from '@/modules/gateway/usage-normalizer.service.js';

export interface GatewayModuleOptions {
  prisma?: PrismaClient;
  redis?: RedisQuotaClient;
  businessBridge?: GatewayBusinessBridge;
  serviceToken?: string;
}

@Module({})
export class GatewayModule {
  static register(options: GatewayModuleOptions = {}): DynamicModule {
    const providers: Provider[] = [
      PiCatalogService,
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
        PiCatalogService,
        GatewayOrchestratorService,
        GATEWAY_ORCHESTRATOR_TOKEN,
        ProviderFactoryService,
        RouteSelectorService,
        UsageNormalizerService,
        ...(options.prisma ? [GatewayDispatchRepository] : []),
      ],
    };
  }
}
