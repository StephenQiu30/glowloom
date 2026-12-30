import type {ExecutionLimits} from '@/modules/gateway/gateway-admission.service.js';
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Optional,
  Post,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {gatewayInstance} from '@/modules/gateway/gateway-instance.helper.js';
import {createRequire} from 'node:module';
import {GatewayReadinessService} from '@/modules/gateway/gateway-readiness.service.js';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {AgentHttpExceptionFilter} from '@/common/errors/http-exception.filter.js';
import {
  AllowBearerOnly,
  ServiceAuthGuard,
} from '@/common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '@/common/interceptors/trace-context.interceptor.js';
import {ZodValidationPipe} from '@/common/pipes/zod-validation.pipe.js';
import {GatewayIngressRepository} from '@/modules/gateway/gateway-ingress.repository.js';
import {GatewayCircuitService} from '@/modules/gateway/gateway-circuit.service.js';
import {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';
import {fromWireCandidates} from '@/modules/gateway/gateway-candidates.adapter.js';

// No credentials, arbitrary URLs to probe or private-network switches.
const previewSchema = z.strictObject({
  strategy: z.enum(['priority', 'capacity']),
  seed: z.uuid(),
  expected_busy_ms: z.number().int().positive().max(3_600_000),
  candidates: z
    .array(
      z.strictObject({
        channel_id: z.uuid(),
        provider_id: z.uuid(),
        route_id: z.uuid(),
        credential_id: z.uuid(),
        member_release_id: z.uuid(),
        purchase_version_id: z.uuid(),
        protocol: z.enum(['openai-chat', 'openai-compatible']),
        base_url: z.url({protocol: /^https$/}),
        upstream_model_id: z.string().min(1).max(256),
        credential_version: z.string().max(160),
        text_driver: z.string().max(80),
        purchase_revision: z.string().max(32),
        priority: z.number().int().min(0).max(10000).default(0),
        weight: z.number().int().min(1).max(1000),
        quota_group_id: z.string().min(1).max(512),
        max_concurrency: z.number().int().positive(),
        rpm_limit: z.number().int().positive(),
        supports_streaming: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(32),
});
const diagnosticsSchema = z.strictObject({request_id: z.uuid().optional()});
const readPackage = createRequire(import.meta.url);
function version(name: string): string {
  const manifest: unknown = readPackage(name + '/package.json');
  return z.object({version: z.string().min(1).max(64)}).parse(manifest).version;
}
const versions = {
  limiterVersion: version('@fastify/rate-limit'),
  breakerVersion: version('opossum'),
  probeVersion: version('@nestjs/terminus'),
};

const limitSchema = z.strictObject({rpm: z.int().min(1).max(1_000_000)});
export const GATEWAY_CALLER_LIMIT = Symbol('GATEWAY_CALLER_LIMIT');
@Controller('internal/gateway/v2')
@UseGuards(ServiceAuthGuard)
@AllowBearerOnly()
@UseFilters(AgentHttpExceptionFilter)
@UseInterceptors(TraceContextInterceptor)
export class GatewayInspectionController {
  constructor(
    private readonly selector: RouteSelectorService,
    private readonly circuits: GatewayCircuitService,
    private readonly readiness: GatewayReadinessService,
    @Optional() private readonly journal?: GatewayIngressRepository,
    @Optional()
    @Inject(GATEWAY_CALLER_LIMIT)
    private readonly limits?: ExecutionLimits,
  ) {}

  @Post('execution-limit')
  @HttpCode(200)
  saveLimit(
    @Body(new ZodValidationPipe(limitSchema)) body: z.infer<typeof limitSchema>,
  ) {
    if (!this.limits)
      throw new AgentError('unavailable', 'Limit store unavailable', 503);
    return this.limits.save(body.rpm);
  }

  @Post('preview')
  @HttpCode(200)
  async preview(
    @Body(new ZodValidationPipe(previewSchema))
    body: z.infer<typeof previewSchema>,
  ) {
    const candidates = fromWireCandidates(body.candidates, true);
    const decision = await this.selector.previewApproved(candidates, {
      strategy: body.strategy,
      seed: body.seed,
      expectedBusyMs: body.expected_busy_ms,
    });
    return {...decision, instance: gatewayInstance, observedAt: new Date()};
  }

  @Post('diagnostics')
  @HttpCode(200)
  async diagnostics(
    @Body(new ZodValidationPipe(diagnosticsSchema))
    body: z.infer<typeof diagnosticsSchema>,
  ) {
    const readiness = body.request_id
      ? undefined
      : await this.readiness.sample();
    const records = readiness?.failed.includes('database')
      ? undefined
      : await this.journal?.inspect(body.request_id).catch(() => undefined);
    if (!records && body.request_id)
      throw new AgentError(
        'unavailable',
        'Gateway diagnostics unavailable',
        503,
      );
    return {
      ...(records ?? {
        observedAt: new Date(),
        since: new Date(Date.now() - 300_000),
        counts: [],
        recent: [],
        dispatches: [],
      }),
      journalAvailable: Boolean(records),
      readiness,
      instance: gatewayInstance,
      protection: {
        ...this.circuits.protection(),
        ...versions,
        callerLimit: this.limits?.ceiling,
        executionLimit:
          body.request_id || readiness?.failed.includes('redis')
            ? undefined
            : await this.limits?.read().catch(() => undefined),
      },
      circuits: body.request_id ? [] : this.circuits.snapshot(),
    };
  }
}
