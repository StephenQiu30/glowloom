import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {z} from 'zod';
import {AgentHttpExceptionFilter} from '../../common/errors/http-exception.filter.js';
import {
  AllowBearerOnly,
  ServiceAuthGuard,
} from '../../common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '../../common/interceptors/trace-context.interceptor.js';
import {ZodValidationPipe} from '../../common/pipes/zod-validation.pipe.js';
import {PiCatalogService} from './pi-catalog.service.js';

const smokeTestSchema = z.object({
  provider: z.string().default(''),
  api_format: z.string().default('openai'),
  protocol: z.string().default('openai_chat'),
  base_url: z.string().min(1),
  upstream_model_id: z.string().min(1),
  api_key: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  allow_private_network: z.boolean().optional(),
});

type SmokeTestInput = z.infer<typeof smokeTestSchema>;

@Controller('internal/gateway')
@UseGuards(ServiceAuthGuard)
@AllowBearerOnly()
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentHttpExceptionFilter)
export class PiGatewayInternalController {
  constructor(private readonly piCatalog: PiCatalogService) {}

  @Get('pi-catalog')
  getPiCatalog(@Query('provider') provider?: string) {
    return {
      providers: this.piCatalog.listProviders(),
      models: this.piCatalog.listModels(provider),
    };
  }

  @Post('smoke-test')
  async smokeTest(
    @Body(new ZodValidationPipe(smokeTestSchema)) input: SmokeTestInput,
  ) {
    return this.piCatalog.smokeTest(input);
  }
}
