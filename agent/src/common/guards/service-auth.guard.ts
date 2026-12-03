import { timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import { AGENT_SERVICE_TOKEN } from '../tokens.js';

export type IdentityFailure = 'unauthorized' | 'invalid_audience' | null;

export function verifyServiceIdentity(
  authorization: string | undefined,
  audience: string | undefined,
  expectedAuthorization: Buffer,
): IdentityFailure {
  if (!authorization) {
    return 'unauthorized';
  }
  const actual = Buffer.from(authorization);
  if (
    actual.length !== expectedAuthorization.length ||
    !timingSafeEqual(actual, expectedAuthorization)
  ) {
    return 'unauthorized';
  }
  if (audience !== 'agent') {
    return 'invalid_audience';
  }
  return null;
}

@Injectable()
export class ServiceAuthGuard implements CanActivate {
  private readonly expectedAuth: Buffer;

  constructor(@Inject(AGENT_SERVICE_TOKEN) serviceToken: string) {
    this.expectedAuth = Buffer.from(`Bearer ${serviceToken}`);
  }

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'rpc') {
      return true;
    }
    const metadata = context.switchToRpc().getContext<grpc.Metadata>();
    const authValues = metadata?.get('authorization') ?? [];
    const rawAuth =
      typeof authValues[0] === 'string' ? authValues[0] : undefined;
    const audValues = metadata?.get('x-agent-audience') ?? [];
    const aud = typeof audValues[0] === 'string' ? audValues[0] : undefined;

    const failure = verifyServiceIdentity(rawAuth, aud, this.expectedAuth);
    if (failure === 'unauthorized') {
      throw new RpcException({
        code: grpc.status.UNAUTHENTICATED,
        message: 'UNAUTHORIZED',
      });
    }
    if (failure === 'invalid_audience') {
      throw new RpcException({
        code: grpc.status.PERMISSION_DENIED,
        message: 'INVALID_AUDIENCE',
      });
    }
    return true;
  }
}
