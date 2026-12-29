// Loaded only in the disposable study directory. Fastify inject never opens an HTTP listener.
import 'reflect-metadata';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  Controller,
  Get,
  Module,
  HttpException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  HealthCheckService,
  HealthIndicatorService,
  TerminusModule,
} from '@nestjs/terminus';
import rateLimit from '@fastify/rate-limit';
import circuitBreaker from '@fastify/circuit-breaker';
import Redis from 'ioredis';
import CircuitBreaker from 'opossum';

const profile = process.argv[2];
const socket = join(import.meta.dirname, 'redis.sock');
if (!process.send || process.argv[3] !== socket) {
  throw new Error('Use run.mjs with its private Redis socket');
}
const guarded = profile === 'throttler';
const shared = ['default', 'mapped', 'subject', 'health'].includes(profile);
const redis = shared
  ? new Redis({
      path: socket,
      retryStrategy: () => null,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
    })
  : undefined;
if (redis) await redis.ping();

// These measurements are test observations, never inputs to an admission decision.
let hits = 0,
  active = 0,
  peak = 0,
  optionalDown = false;
class Fixture {
  a() {
    hits++;
    return { ok: true };
  }
  b() {
    hits++;
    return { ok: true };
  }
  live() {
    return { ok: true };
  }
  ready() {
    const status = app.get(HealthIndicatorService);
    const route = status.check('optional-backend');
    return app.get(HealthCheckService).check([
      status
        .check('shared-limit')
        .attempt(async () => {
          await redis.ping();
        })
        .withTimeout(500),
      () => (optionalDown ? route.degraded() : route.up()),
    ]);
  }
}
Controller()(Fixture);
const paths =
  profile === 'health'
    ? { ready: 'readyz', live: 'healthz' }
    : { a: 'v1/a', b: 'v1/b' };
for (const [method, route] of Object.entries(paths))
  Get(route)(
    Fixture.prototype,
    method,
    Object.getOwnPropertyDescriptor(Fixture.prototype, method),
  );
class Study {}
Module({
  controllers: [Fixture],
  imports: [
    TerminusModule,
    ...(guarded ? [ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }])] : []),
  ],
  providers: guarded ? [{ provide: APP_GUARD, useClass: ThrottlerGuard }] : [],
})(Study);
const app = await NestFactory.create(Study, new FastifyAdapter(), {
  logger: false,
  abortOnError: false,
});
const fastify = app.getHttpAdapter().getInstance();

// Bind the plugin either before the controller or once after simulated authentication.
if (shared && profile !== 'health') {
  const postAuth = profile === 'subject';
  await fastify.register(rateLimit, {
    global: !postAuth,
    redis,
    nameSpace: profile + '-',
    timeWindow: 60000,
    max: 10,
    skipOnError: false,
    keyGenerator: (req) => (postAuth ? req.fixtureSubject : req.ip),
    ...(profile === 'mapped'
      ? {
          errorResponseBuilder: (_, ctx) =>
            new HttpException('caller-rate', ctx.statusCode),
        }
      : {}),
  });
  if (postAuth) {
    const check = fastify.createRateLimit();
    app.useGlobalGuards(
      {
        canActivate(ctx) {
          const req = ctx.switchToHttp().getRequest();
          if (req.query.unauth) throw new UnauthorizedException();
          // Only these two fixed, injected clients exist in the fixture.
          req.fixtureSubject =
            req.ip === '127.0.0.1' ? 'synthetic-A' : 'synthetic-B';
          return true;
        },
      },
      {
        async canActivate(ctx) {
          const http = ctx.switchToHttp();
          const state = await check(http.getRequest()).catch(() => {
            throw new ServiceUnavailableException('limiter-unavailable');
          });
          if (!state.isAllowed && state.isExceeded) {
            http
              .getResponse()
              .header('Retry-After', Math.ceil(state.ttl / 1000));
            throw new HttpException('caller-rate', 429);
          }
          return true;
        },
      },
    );
  }
}
if (profile === 'route') {
  await fastify.register(circuitBreaker, {
    threshold: 2,
    timeout: 5000,
    resetTimeout: 800,
  });
  fastify.get(
    '/invoke',
    { preHandler: fastify.circuitBreaker() },
    async (req, reply) => {
      hits++;
      if (req.query.slow) {
        active++;
        peak = Math.max(peak, active);
        await delay(250);
        active--;
      }
      return reply
        .code(Number(req.query.code || 200))
        .send({ target: req.query.target });
    },
  );
}
await app.init();
await fastify.ready();

const options = {
  timeout: false,
  resetTimeout: 1000,
  volumeThreshold: 2,
  errorThresholdPercentage: 50,
};
const primary =
  profile === 'outbound'
    ? new CircuitBreaker(async (fault) => {
        if (fault) throw new Error('synthetic failure');
        hits++;
        await delay(300);
        return 'A';
      }, options)
    : undefined;
const backup =
  profile === 'outbound'
    ? new CircuitBreaker(async () => 'H', options)
    : undefined;

async function observe({ path, count = 1, other = false }) {
  if (path === 'disconnect') {
    redis.disconnect();
    return { disconnected: true };
  }
  if (path === 'degrade') {
    optionalDown = true;
    return { optionalDown };
  }
  if (path === 'fail') {
    const faults = await Promise.allSettled([
      primary.fire(true),
      primary.fire(true),
    ]);
    const blocked = await primary.fire(false).catch((error) => error.code);
    return {
      failures: faults.filter((r) => r.status === 'rejected').length,
      blocked,
      backup: await backup.fire(),
    };
  }
  if (path === 'recover') {
    if (!primary.halfOpen) throw new Error('replica has not reached half-open');
    const batch = await Promise.allSettled(
      Array.from({ length: count }, () => primary.fire(false)),
    );
    return {
      entered: hits,
      succeeded: batch.filter(
        (r) => r.status === 'fulfilled' && r.value === 'A',
      ).length,
      blocked: batch.filter((r) => r.reason?.code === 'EOPENBREAKER').length,
      closed: primary.closed,
    };
  }
  const responses = await Promise.all(
    Array.from({ length: count }, () =>
      fastify.inject({
        url: path,
        method: 'GET',
        remoteAddress: other ? '127.0.0.2' : '127.0.0.1',
      }),
    ),
  );
  return {
    status: responses.map((r) => r.statusCode),
    hits,
    peak,
    retry: responses[0].headers['retry-after'],
    health: profile === 'health' ? responses[0].json().status : undefined,
  };
}

process.on('message', async (message) => {
  if (message.path === 'stop') {
    primary?.shutdown();
    backup?.shutdown();
    redis?.disconnect();
    await app.close();
    process.disconnect();
    return;
  }
  try {
    process.send(await observe(message));
  } catch (error) {
    process.send({ error: error.message });
  }
});
process.send({ version: fastify.version });
