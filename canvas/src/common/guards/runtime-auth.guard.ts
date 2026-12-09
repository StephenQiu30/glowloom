import {timingSafeEqual} from 'node:crypto';
import type {Metadata} from '@grpc/grpc-js';
import {status} from '@grpc/grpc-js';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {RpcException} from '@nestjs/microservices';
import type {FastifyRequest} from 'fastify';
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

  isAuthorized(authorization: string | undefined): boolean {
    const actual = Buffer.from(authorization ?? '');
    return (
      actual.length === this.expectedAuth.length &&
      timingSafeEqual(actual, this.expectedAuth)
    );
  }

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() === 'http') {
      const request = context.switchToHttp().getRequest<FastifyRequest>();
      if (!this.isAuthorized(request.headers.authorization)) {
        throw new UnauthorizedException({code: 'UNAUTHORIZED'});
      }
      return true;
    }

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
