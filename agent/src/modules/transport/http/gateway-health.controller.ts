import {Controller, Get, HttpCode, Res} from '@nestjs/common';
import type {FastifyReply} from 'fastify';
import {GatewayReadinessService} from '@/modules/gateway/gateway-readiness.service.js';
export type {GatewayReadinessCheck} from '@/modules/gateway/gateway-readiness.service.js';

// Public probes disclose neither deployment details nor internal exceptions.
@Controller()
export class GatewayHealthController {
  constructor(private readonly readiness: GatewayReadinessService) {}

  @Get('/healthz')
  @HttpCode(200)
  healthz() {
    return {status: 'ok', service: 'ai-gateway'};
  }

  @Get('/readyz')
  async readyz(@Res() reply: FastifyReply) {
    const {ready} = await this.readiness.sample();
    return reply.code(ready ? 200 : 503).send({ready, service: 'ai-gateway'});
  }
}
