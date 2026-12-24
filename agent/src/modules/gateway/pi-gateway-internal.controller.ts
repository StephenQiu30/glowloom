import {timingSafeEqual} from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Optional,
  Post,
  Query,
  UseFilters,
} from '@nestjs/common';
import {z} from 'zod';
import {AgentError} from '../../common/errors/agent.errors.js';
import {AgentHttpExceptionFilter} from '../../common/errors/http-exception.filter.js';
import {AGENT_SERVICE_TOKEN} from '../../common/tokens.js';
import {PiCatalogService} from './pi-catalog.service.js';

const smokeTestSchema = z.object({
  provider: z.string().default(''),
  api_format: z.string().default('openai'),
  protocol: z.string().default('openai_chat'),
  base_url: z.string().min(1),
  upstream_model_id: z.string().min(1),
  api_key: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
});

@Controller('internal/gateway')
@UseFilters(AgentHttpExceptionFilter)
export class PiGatewayInternalController {
  constructor(
    private readonly piCatalog: PiCatalogService,
    @Optional()
    @Inject(AGENT_SERVICE_TOKEN)
    private readonly serviceToken?: string,
  ) {}

  private assertAuthorized(authorization?: string): void {
    const expected = this.serviceToken?.trim() ?? '';
    if (!expected) return;
    const raw = authorization?.trim() ?? '';
    const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : '';
    const a = Buffer.from(token);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AgentError('unauthorized', 'invalid internal token', 401);
    }
  }

  @Get('pi-catalog')
  getPiCatalog(
    @Headers('authorization') authorization: string | undefined,
    @Query('provider') provider?: string,
  ) {
    this.assertAuthorized(authorization);
    return {
      providers: this.piCatalog.listProviders(),
      models: this.piCatalog.listModels(provider),
    };
  }

  @Post('smoke-test')
  async smokeTest(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ) {
    this.assertAuthorized(authorization);
    const parsed = smokeTestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AgentError('invalid_request', parsed.error.message, 400);
    }
    return this.piCatalog.smokeTest(parsed.data);
  }
}
