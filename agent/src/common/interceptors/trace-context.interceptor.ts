import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type {FastifyRequest} from 'fastify';
import type * as grpc from '@grpc/grpc-js';
import {Observable} from 'rxjs';
import {runWithTraceContext} from '../../infrastructure/observability/trace-context.store.js';

@Injectable()
export class TraceContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    let traceparent: string | undefined;
    const type = context.getType();
    if (type === 'http') {
      const req = context.switchToHttp().getRequest<FastifyRequest>();
      const raw = req.headers['traceparent'];
      traceparent = typeof raw === 'string' ? raw : undefined;
    } else if (type === 'rpc') {
      const metadata = context.switchToRpc().getContext<grpc.Metadata>();
      const values = metadata?.get('traceparent') ?? [];
      traceparent = typeof values[0] === 'string' ? values[0] : undefined;
    }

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
