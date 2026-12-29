import {
  Controller,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import type {FastifyReply, FastifyRequest} from 'fastify';
import {Readable} from 'node:stream';
import type {ReadableStream} from 'node:stream/web';
import {AgentError} from '@/common/errors/agent.errors.js';
import {AgentHttpExceptionFilter} from '@/common/errors/http-exception.filter.js';
import type {GatewayConsumerRequest} from '@/modules/gateway/gateway-admission.service.js';
import {responseAbortSignal} from '@/modules/transport/http/gateway-response.helper.js';

export const GATEWAY_CONSUMER = Symbol('GATEWAY_CONSUMER');

// The public model protocol belongs to the standalone role only. The
// business bridge can receive the integration token, never a supplier URL.
@Controller('v1')
@UseFilters(AgentHttpExceptionFilter)
export class GatewayConsumerController {
  constructor(
    @Inject(GATEWAY_CONSUMER) private readonly call: GatewayConsumerRequest,
  ) {}

  @Get('models')
  models(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    return this.forward(req, reply, 'models');
  }

  @Post('chat/completions')
  chat(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    return this.forward(req, reply, 'chat/completions');
  }

  private async forward(
    req: FastifyRequest,
    reply: FastifyReply,
    op: 'models' | 'chat/completions',
  ) {
    let response: Response;
    try {
      response = await this.call(req, reply, op, responseAbortSignal(reply));
    } catch (error) {
      if (error instanceof AgentError) throw error;
      throw new AgentError('unavailable', 'Model service unavailable', 503);
    }
    const type = response.headers.get('content-type')?.split(';')[0]?.trim();
    if (
      !response.body ||
      (type !== 'application/json' && type !== 'text/event-stream')
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new AgentError('unavailable', 'Unexpected model response', 503);
    }
    for (const name of ['x-glowloom-request-id', 'retry-after']) {
      const value = response.headers.get(name);
      if (value) reply.header(name, value);
    }
    if (type === 'text/event-stream') reply.header('x-accel-buffering', 'no');
    reply.code(response.status).type(type);
    // Fastify pipes Readable with backpressure and destroys it on disconnect.
    return reply.send(
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
    );
  }
}
