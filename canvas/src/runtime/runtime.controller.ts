import type {IncomingMessage} from 'node:http';
import {Controller, Post, Req, Res} from '@nestjs/common';
import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';
import {classifyRuntimeError} from './runtime.errors.js';
import type {RuntimeAuthGuard} from './runtime-auth.guard.js';
import {
  MAX_RUNTIME_MESSAGE_BYTES,
  RuntimeService,
  type RuntimeAction,
} from './runtime.service.js';

const COMPUTE_ROUTES = {
  '/v1/initialize': 'initialize',
  '/v1/prepare': 'prepare',
  '/v1/rename': 'rename',
  '/v1/commands': 'commands',
} as const satisfies Record<string, RuntimeAction>;

function isComputePath(path: string): path is keyof typeof COMPUTE_ROUTES {
  return Object.hasOwn(COMPUTE_ROUTES, path);
}

function send(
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

/** Admit authenticated requests before Fastify reads the request body. */
export function configureRuntimeHttp(
  server: FastifyInstance,
  runtime: RuntimeService,
  auth: RuntimeAuthGuard,
): void {
  server.removeAllContentTypeParsers();
  server.addContentTypeParser('*', (_request, payload, done) => {
    done(null, payload);
  });
  server.addHook('onRequest', async (request, reply) => {
    if (request.method === 'GET' && request.url === '/healthz') {
      return;
    }
    if (!auth.isAuthorized(request.headers.authorization)) {
      request.raw.resume();
      return send(reply, 401, {code: 'UNAUTHORIZED'});
    }
    if (request.method !== 'POST' || !isComputePath(request.url)) {
      request.raw.resume();
      return send(reply, 404, {code: 'NOT_FOUND'});
    }
    const release = runtime.tryAcquire();
    if (!release) {
      request.raw.resume();
      return send(reply, 503, {code: 'BUSY', definitive: false});
    }
    reply.raw.once('close', release);
  });
}

@Controller()
export class RuntimeController {
  constructor(private readonly runtime: RuntimeService) {}

  @Post(Object.keys(COMPUTE_ROUTES))
  async compute(
    @Req() request: FastifyRequest<{Body: IncomingMessage}>,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const path = request.url;
    if (!isComputePath(path)) {
      send(reply, 404, {code: 'NOT_FOUND'});
      return;
    }

    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.body ?? request.raw) {
        const bytes: Buffer = chunk;
        size += bytes.length;
        if (size > MAX_RUNTIME_MESSAGE_BYTES) {
          send(reply, 413, {code: 'REQUEST_TOO_LARGE', definitive: false});
          return;
        }
        chunks.push(bytes);
      }
      let input: unknown;
      try {
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        send(reply, 400, {code: 'INVALID_JSON', definitive: false});
        return;
      }
      send(reply, 200, await this.runtime.compute(COMPUTE_ROUTES[path], input));
    } catch (error) {
      const {code, definitive} = classifyRuntimeError(error);
      send(reply, definitive ? 422 : 503, {code, definitive});
    }
  }
}
