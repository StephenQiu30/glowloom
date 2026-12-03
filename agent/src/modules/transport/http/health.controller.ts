import { Controller, Get, HttpCode, Inject, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  AGENT_APPLICATION_TOKEN,
  AGENT_HEALTH_STATE_TOKEN,
} from '../../../common/tokens.js';
import type { AgentApplication } from '../../session/session.types.js';

export interface HealthDrainState {
  draining: boolean;
}

@Controller()
export class HealthController {
  constructor(
    @Inject(AGENT_APPLICATION_TOKEN)
    private readonly service: Pick<AgentApplication, 'ready'>,
    @Inject(AGENT_HEALTH_STATE_TOKEN)
    private readonly state: HealthDrainState,
  ) {}

  @Get('/healthz')
  @HttpCode(200)
  healthz() {
    return { status: 'ok', service: 'agent' };
  }

  @Get('/readyz')
  async readyz(@Res() reply: FastifyReply) {
    const ready = !this.state.draining && (await this.service.ready());
    return reply.code(ready ? 200 : 503).send({ ready });
  }
}
