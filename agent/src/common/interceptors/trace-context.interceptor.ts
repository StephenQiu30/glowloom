import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type {FastifyRequest} from 'fastify';
import {Observable} from 'rxjs';
import {runWithTraceContext} from '../../infrastructure/observability/trace-context.store.js';

@Injectable()
export class TraceContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const raw = req.headers['traceparent'];
    const traceparent = typeof raw === 'string' ? raw : undefined;

    if (!traceparent) {
      return next.handle();
    }
    return new Observable(subscriber => {
      const subscription = runWithTraceContext({traceparent}, () =>
        next.handle().subscribe(subscriber),
      );
      return () => subscription.unsubscribe();
    });
  }
}
