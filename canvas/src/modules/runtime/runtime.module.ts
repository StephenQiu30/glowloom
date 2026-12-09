import {Inject, Module, type OnModuleInit} from '@nestjs/common';
import {HttpAdapterHost} from '@nestjs/core';
import type {FastifyInstance} from 'fastify';
import {RuntimeAuthGuard} from '../../common/guards/runtime-auth.guard.js';
import {CanvasRuntimeController} from './grpc/canvas-runtime.controller.js';
import {
  RUNTIME_COMPUTE_PATHS,
  RuntimeController,
  sendRuntimeJson,
} from './http/runtime.controller.js';
import {RuntimeService} from './runtime.service.js';

@Module({
  controllers: [RuntimeController, CanvasRuntimeController],
  providers: [RuntimeService, RuntimeAuthGuard],
})
export class RuntimeModule implements OnModuleInit {
  constructor(
    @Inject(HttpAdapterHost) private readonly httpAdapterHost: HttpAdapterHost,
    @Inject(RuntimeService) private readonly runtime: RuntimeService,
    @Inject(RuntimeAuthGuard) private readonly auth: RuntimeAuthGuard,
  ) {}

  onModuleInit(): void {
    const adapter = this.httpAdapterHost.httpAdapter;
    if (!adapter || adapter.getType() !== 'fastify') return;
    const server = adapter.getInstance<FastifyInstance>();
    server.removeAllContentTypeParsers();
    server.addContentTypeParser('*', (_request, payload, done) => {
      done(null, payload);
    });
    server.addHook('onRequest', async (request, reply) => {
      if (request.method === 'GET' && request.url === '/healthz') {
        return;
      }
      if (!this.auth.isAuthorized(request.headers.authorization)) {
        request.raw.resume();
        return sendRuntimeJson(reply, 401, {code: 'UNAUTHORIZED'});
      }
      if (
        request.method !== 'POST' ||
        !RUNTIME_COMPUTE_PATHS.has(request.url)
      ) {
        request.raw.resume();
        return sendRuntimeJson(reply, 404, {code: 'NOT_FOUND'});
      }
      const release = this.runtime.tryAcquire();
      if (!release) {
        request.raw.resume();
        return sendRuntimeJson(reply, 503, {code: 'BUSY', definitive: false});
      }
      reply.raw.once('close', release);
    });
  }
}
