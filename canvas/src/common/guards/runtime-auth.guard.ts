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
import {ConfigService} from '../../config/config.service.js';

@Injectable()
export class RuntimeAuthGuard implements CanActivate {
  private readonly expectedAuth: Buffer;

  constructor(@Inject(ConfigService) config: ConfigService) {
    const serviceToken = config.token;
    if (
      typeof serviceToken !== 'string' ||
      Buffer.byteLength(serviceToken) < 32
    ) {
      throw new Error('RUNTIME_TOKEN_REQUIRED');
    }
    this.expectedAuth = Buffer.from(`Bearer ${serviceToken}`);
  }

  canActivate(context: ExecutionContext): boolean {
    const metadata = context.switchToRpc().getContext<Metadata>();
    const values = metadata.get('authorization');
    const [authorization] = values;
    const actual = Buffer.from(
      typeof authorization === 'string' ? authorization : '',
    );
    if (
      values.length !== 1 ||
      actual.length !== this.expectedAuth.length ||
      !timingSafeEqual(actual, this.expectedAuth)
    ) {
      throw new RpcException({
        code: status.UNAUTHENTICATED,
        message: 'UNAUTHORIZED',
      });
    }
    return true;
  }
}
