import {
  Body,
  Controller,
  Get,
  Post,
  HttpCode,
  Query,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  GatewayOperationService,
  gatewayReadSchema,
  type GatewayReadInput,
} from '@/modules/gateway/gateway-operation.service.js';
import {AgentHttpExceptionFilter} from '@/common/errors/http-exception.filter.js';
import {
  AllowBearerOnly,
  ServiceAuthGuard,
} from '@/common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '@/common/interceptors/trace-context.interceptor.js';
import {ZodValidationPipe} from '@/common/pipes/zod-validation.pipe.js';
import {PiCatalogService} from '@/modules/gateway/pi-catalog.service.js';

@Controller('internal/gateway')
@UseGuards(ServiceAuthGuard)
@AllowBearerOnly()
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentHttpExceptionFilter)
export class PiGatewayInternalController {
  constructor(
    private readonly piCatalog: PiCatalogService,
    private readonly operations: GatewayOperationService,
  ) {}

  @Get('pi-catalog')
  getPiCatalog(@Query('provider') provider?: string) {
    return {
      providers: this.piCatalog.listProviders(),
      models: this.piCatalog.listModels(provider),
    };
  }

  @Post('v2/operations')
  @HttpCode(200)
  async readOnly(
    @Body(new ZodValidationPipe(gatewayReadSchema)) input: GatewayReadInput,
  ) {
    return this.operations.read(input);
  }
}
