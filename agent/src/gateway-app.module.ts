import {Module, type DynamicModule} from '@nestjs/common';
import {HttpClientModule} from '@/infrastructure/http/http-client.module.js';
import {
  PrismaModule,
  type PrismaModuleOptions,
} from '@/infrastructure/prisma/prisma.module.js';
import {
  GatewayModule,
  type GatewayModuleOptions,
} from '@/modules/gateway/gateway.module.js';
import {
  GatewayTransportModule,
  type GatewayTransportModuleOptions,
} from '@/modules/transport/gateway-transport.module.js';

export interface GatewayAppModuleOptions extends Omit<
  GatewayTransportModuleOptions,
  'gatewayModule'
> {
  gateway?: GatewayModuleOptions;
  prisma?: PrismaModuleOptions;
}

/**
 * Standalone NestJS composition root for Glowloom AI Gateway.
 * Strictly isolated from conversational Agent runtime modules (Session, Skill,
 * Governance, Pi Harness, MCP) to preserve single responsibility and fault isolation.
 */
@Module({})
export class GatewayAppModule {
  static register(options: GatewayAppModuleOptions): DynamicModule {
    const gatewayModule = GatewayModule.register({
      ...(options.gateway ?? {}),
      serviceToken: options.serviceToken,
    });
    return {
      module: GatewayAppModule,
      imports: [
        ...(options.prisma ? [PrismaModule.register(options.prisma)] : []),
        HttpClientModule,
        gatewayModule,
        GatewayTransportModule.register({
          ...(options.consumer ? {consumer: options.consumer} : {}),
          serviceToken: options.serviceToken,
          healthState: options.healthState,
          gatewayModule,
          ...(options.readinessCheck
            ? {readinessCheck: options.readinessCheck}
            : {}),
        }),
      ],
    };
  }
}
