import {timingSafeEqual} from 'node:crypto';
import {
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import {Reflector} from '@nestjs/core';
import type {FastifyRequest, FastifyReply} from 'fastify';
import {AgentError} from '@/common/errors/agent.errors.js';
import {AGENT_SERVICE_TOKEN} from '@/common/injection.tokens.js';

export const ALLOW_BEARER_ONLY_KEY = 'glowloom:allow_bearer_only';
export const GATEWAY_ADMISSION = Symbol('GATEWAY_ADMISSION');
export type GatewayAdmission = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<boolean>;
export const AllowBearerOnly = () => SetMetadata(ALLOW_BEARER_ONLY_KEY, true);

export type IdentityFailure = 'unauthorized' | 'invalid_audience' | null;

export function verifyServiceIdentity(
  authorization: string | undefined,
  audience: string | undefined,
  expectedAuthorization: Buffer,
  requireAudience = true,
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
  if (requireAudience && audience !== 'agent') {
    return 'invalid_audience';
  }
  return null;
}

@Injectable()
export class ServiceAuthGuard implements CanActivate {
  private readonly expectedAuth: Buffer;
  private readonly configured: boolean;

  constructor(
    @Optional() @Inject(AGENT_SERVICE_TOKEN) serviceToken = '',
    @Optional() private readonly reflector?: Reflector,
    @Optional()
    @Inject(GATEWAY_ADMISSION)
    private readonly gatewayAdmission?: GatewayAdmission,
  ) {
    this.configured = serviceToken.trim().length > 0;
    this.expectedAuth = Buffer.from(`Bearer ${serviceToken}`);
  }

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }
    const bearerOnly =
      this.reflector?.getAllAndOverride<boolean>(ALLOW_BEARER_ONLY_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    if (!this.configured) {
      throw new AgentError(
        'unauthorized',
        'Service token is not configured',
        401,
      );
    }
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    if (this.gatewayAdmission)
      return this.gatewayAdmission(
        req,
        context.switchToHttp().getResponse<FastifyReply>(),
      );
    const rawAuth =
      typeof req.headers.authorization === 'string'
        ? req.headers.authorization
        : undefined;
    const rawAud =
      typeof req.headers['x-agent-audience'] === 'string'
        ? req.headers['x-agent-audience']
        : undefined;
    const failure = verifyServiceIdentity(
      rawAuth,
      rawAud === 'ai-gateway' && req.url.startsWith('/internal/gateway/')
        ? 'agent'
        : rawAud,
      this.expectedAuth,
      !bearerOnly,
    );
    if (failure === 'unauthorized') {
      throw new AgentError('unauthorized', 'Unauthorized service request', 401);
    }
    if (failure === 'invalid_audience') {
      throw new AgentError('forbidden', 'Invalid service audience header', 403);
    }
    return true;
  }
}
