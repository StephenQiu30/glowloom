import {Controller, Get, HttpCode, Inject, Optional, Res} from '@nestjs/common';
import type {FastifyReply} from 'fastify';
import {
  AGENT_HEALTH_STATE_TOKEN,
  GATEWAY_READINESS_CHECK_TOKEN,
} from '@/common/injection.tokens.js';
import type {HealthDrainState} from '@/modules/transport/http/health.controller.js';

export type GatewayReadinessCheck = () => Promise<boolean> | boolean;

/**
 * Single-responsibility health controller for the standalone AI Gateway role.
 * Has zero dependency on conversational Agent SessionService or Harness state.
 */
@Controller()
export class GatewayHealthController {
  constructor(
    @Inject(AGENT_HEALTH_STATE_TOKEN)
    private readonly state: HealthDrainState,
    @Optional()
    @Inject(GATEWAY_READINESS_CHECK_TOKEN)
    private readonly readinessCheck?: GatewayReadinessCheck,
  ) {}

  @Get('/healthz')
  @HttpCode(200)
  healthz() {
    return {status: 'ok', service: 'ai-gateway'};
  }

  @Get('/readyz')
  async readyz(@Res() reply: FastifyReply) {
    if (this.state.draining) {
      return reply.code(503).send({ready: false, service: 'ai-gateway'});
    }
    const ready = this.readinessCheck ? await this.readinessCheck() : true;
    return reply.code(ready ? 200 : 503).send({ready, service: 'ai-gateway'});
  }
}
