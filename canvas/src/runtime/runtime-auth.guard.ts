import {timingSafeEqual} from 'node:crypto';
import type {Metadata} from '@grpc/grpc-js';
import {status} from '@grpc/grpc-js';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import {RpcException} from '@nestjs/microservices';
import {RUNTIME_SERVICE_TOKEN} from './runtime.tokens.js';

@Injectable()
export class RuntimeAuthGuard implements CanActivate {
  private readonly expectedAuth: Buffer;

  constructor(@Inject(RUNTIME_SERVICE_TOKEN) serviceToken: string) {
    if (
      typeof serviceToken !== 'string' ||
      Buffer.byteLength(serviceToken) < 32
    ) {
      throw new Error('RUNTIME_TOKEN_REQUIRED');
    }
    this.expectedAuth = Buffer.from(`Bearer ${serviceToken}`);
  }

  isAuthorized(authorization: string | undefined): boolean {
    const actual = Buffer.from(authorization ?? '');
    return (
      actual.length === this.expectedAuth.length &&
      timingSafeEqual(actual, this.expectedAuth)
    );
  }

  canActivate(context: ExecutionContext): boolean {
    const metadata = context.switchToRpc().getContext<Metadata>();
    const [authorization] = metadata.get('authorization');
    if (
      !this.isAuthorized(
        typeof authorization === 'string' ? authorization : undefined,
      )
    ) {
      throw new RpcException({
        code: status.UNAUTHENTICATED,
        message: 'UNAUTHORIZED',
      });
    }
    return true;
  }
}
