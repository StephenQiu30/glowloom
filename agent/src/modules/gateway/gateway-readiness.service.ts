import {
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {HealthCheckService, HealthIndicatorService} from '@nestjs/terminus';
import {
  AGENT_HEALTH_STATE_TOKEN,
  GATEWAY_READINESS_CHECK_TOKEN,
} from '@/common/injection.tokens.js';

type Probe = () => Promise<boolean> | boolean;
export type GatewayReadinessCheck = Probe | Record<string, Probe>;
export type ReadinessSnapshot = {
  ready: boolean;
  failed: string[];
  checkedAt: Date;
  validUntil: Date;
  checks: {dependency: string; ok: boolean; durationMs: number}[];
};

const ttl = 1000;

// One Terminus pass serves both load balancers and the authenticated
// diagnostic projection. Only fixed dependency names cross the boundary.
@Injectable()
export class GatewayReadinessService {
  private cached?: ReadinessSnapshot;
  private running: Promise<ReadinessSnapshot> | undefined;

  constructor(
    @Inject(AGENT_HEALTH_STATE_TOKEN)
    private readonly state: {draining: boolean},
    private readonly checks: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    @Optional()
    @Inject(GATEWAY_READINESS_CHECK_TOKEN)
    private readonly readinessCheck?: GatewayReadinessCheck,
  ) {}

  async sample(): Promise<ReadinessSnapshot> {
    if (this.state.draining) return this.drained();
    if (this.cached && this.cached.validUntil.getTime() > Date.now())
      return this.cached;
    this.running ??= this.probe()
      .then(snapshot => {
        this.cached = snapshot;
        return snapshot;
      })
      .finally(() => {
        this.running = undefined;
      });
    const result = await this.running;
    return this.state.draining ? this.drained() : result;
  }

  private drained(): ReadinessSnapshot {
    const now = new Date();
    return {
      ready: false,
      failed: ['draining'],
      checkedAt: now,
      validUntil: now,
      checks: [],
    };
  }

  private async probe(): Promise<ReadinessSnapshot> {
    const probes =
      typeof this.readinessCheck === 'function'
        ? {control: this.readinessCheck}
        : (this.readinessCheck ?? {});
    const failed: string[] = [];
    const durations = new Map<string, number>();
    const start = performance.now();
    let ready = false;
    try {
      const result = await this.checks.check(
        Object.entries(probes).map(([key, check]) =>
          this.indicators
            .check(key)
            .attempt(async () => {
              const before = performance.now();
              try {
                if (!(await check())) throw new Error('not ready');
              } finally {
                durations.set(
                  key,
                  Math.max(0, Math.round(performance.now() - before)),
                );
              }
            })
            .withTimeout(1500),
        ),
      );
      ready = result.status === 'ok';
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        const response = error.getResponse();
        if (
          typeof response === 'object' &&
          'error' in response &&
          response.error &&
          typeof response.error === 'object'
        ) {
          failed.push(
            ...Object.keys(response.error).filter(key =>
              Object.hasOwn(probes, key),
            ),
          );
        }
      }
      if (!failed.length) failed.push('control');
    }
    const checkedAt = new Date();
    return {
      ready,
      failed,
      checkedAt,
      validUntil: new Date(checkedAt.getTime() + ttl),
      checks: Object.keys(probes).map(dependency => ({
        dependency,
        ok:
          durations.has(dependency) &&
          !failed.includes(dependency) &&
          (ready || !failed.includes('control')),
        durationMs:
          durations.get(dependency) ?? Math.round(performance.now() - start),
      })),
    };
  }
}
