import type {IncomingMessage} from 'node:http';
import {Controller, Inject, Post, Req, Res} from '@nestjs/common';
import type {FastifyReply, FastifyRequest} from 'fastify';
import {classifyRuntimeError} from '../../../common/errors/runtime.errors.js';
import {
  MAX_RUNTIME_MESSAGE_BYTES,
  type RuntimeAction,
  RuntimeService,
} from '../runtime.service.js';

export const RUNTIME_COMPUTE_PATHS = new Set([
  '/v1/initialize',
  '/v1/prepare',
  '/v1/rename',
  '/v1/commands',
]);

export function sendRuntimeJson(
  reply: FastifyReply,
  status: number,
  body: unknown,
): FastifyReply {
  return reply
    .header('Cache-Control', 'no-store')
    .type('application/json')
    .code(status)
    .send(body);
}

@Controller('v1')
export class RuntimeController {
  constructor(
    @Inject(RuntimeService) private readonly runtime: RuntimeService,
  ) {}

  @Post('initialize')
  initialize(
    @Req() request: FastifyRequest<{Body: IncomingMessage}>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.handleCompute('initialize', request, reply);
  }

  @Post('prepare')
  prepare(
    @Req() request: FastifyRequest<{Body: IncomingMessage}>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.handleCompute('prepare', request, reply);
  }

  @Post('rename')
  rename(
    @Req() request: FastifyRequest<{Body: IncomingMessage}>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.handleCompute('rename', request, reply);
  }

  @Post('commands')
  commands(
    @Req() request: FastifyRequest<{Body: IncomingMessage}>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    return this.handleCompute('commands', request, reply);
  }

  private async handleCompute(
    action: RuntimeAction,
    request: FastifyRequest<{Body: IncomingMessage}>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.body ?? request.raw) {
        const bytes: Buffer = chunk;
        size += bytes.length;
        if (size > MAX_RUNTIME_MESSAGE_BYTES) {
          sendRuntimeJson(reply, 413, {
            code: 'REQUEST_TOO_LARGE',
            definitive: false,
          });
          return;
        }
        chunks.push(bytes);
      }
      let input: unknown;
      try {
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        sendRuntimeJson(reply, 400, {code: 'INVALID_JSON', definitive: false});
        return;
      }
      sendRuntimeJson(reply, 200, await this.runtime.compute(action, input));
    } catch (error) {
      const {code, definitive} = classifyRuntimeError(error);
      sendRuntimeJson(reply, definitive ? 422 : 503, {code, definitive});
    }
  }
}
