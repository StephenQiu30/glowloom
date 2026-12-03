import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type * as grpc from '@grpc/grpc-js';
import { Observable } from 'rxjs';
import { runWithTraceContext } from '../../infrastructure/observability/trace-context.store.js';

@Injectable()
export class TraceContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'rpc') {
      return next.handle();
    }
    const metadata = context.switchToRpc().getContext<grpc.Metadata>();
    const values = metadata?.get('traceparent') ?? [];
    const traceparent = typeof values[0] === 'string' ? values[0] : undefined;

    if (!traceparent) {
      return next.handle();
    }
    return new Observable((subscriber) => {
      const subscription = runWithTraceContext({ traceparent }, () =>
        next.handle().subscribe(subscriber),
      );
      return () => subscription.unsubscribe();
    });
  }
}
