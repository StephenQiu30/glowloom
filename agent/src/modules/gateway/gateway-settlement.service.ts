import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type {Logger as PinoLogger} from 'pino';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {GATEWAY_LOGGER} from '@/modules/gateway/provider-factory.service.js';
import {
  GATEWAY_BUSINESS_BRIDGE_TOKEN,
  VERIFY_GRANT_RELEASE,
  type GatewayBusinessBridge,
  type GatewayDispatchSettlementInput,
  type GatewayNormalizedUsage,
} from '@/modules/gateway/gateway.types.js';
import {UsageNormalizerService} from '@/modules/gateway/usage-normalizer.service.js';
import type {GatewaySettlementStatus} from '@/modules/gateway/dispatch-status.types.js';

// Only Go may close a hold. Persist the technical outcome first and let
// an acknowledgement clear the report, including when Go keeps it for review.
export async function reportDispatch(
  bridge: GatewayBusinessBridge,
  repository: GatewayDispatchRepository | undefined,
  report: GatewayDispatchSettlementInput,
): Promise<GatewaySettlementStatus> {
  let state: GatewaySettlementStatus = 'reconciliation_required';
  let acknowledged = false;
  try {
    const result = await bridge.settleDispatch(report);
    acknowledged = result.settlementStatus !== 'pending';
    if (
      report.status !== 'unknown' &&
      !(report.status === 'succeeded' && report.usage.source === 'missing')
    )
      state = result.settlementStatus;
  } catch {
    // The transaction may have committed. Retry only this same receipt.
  }
  try {
    await repository?.updateSettlementStatus(
      report.dispatchId,
      state,
      acknowledged,
    );
  } catch {
    // The durable marker remains set. Never overwrite a provider success.
    return 'reconciliation_required';
  }
  return state;
}

type PendingReport = Awaited<
  ReturnType<GatewayDispatchRepository['pendingReports']>
>[number];
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function isUsage(v: unknown): v is GatewayNormalizedUsage {
  return (
    isRecord(v) &&
    (v.source === 'provider_usage' || v.source === 'missing') &&
    [
      'inputTokens',
      'cachedInputTokens',
      'cacheWriteTokens',
      'outputTokens',
      'reasoningTokens',
      'totalTokens',
    ].every(k => Number.isSafeInteger(v[k]) && Number(v[k]) >= 0)
  );
}
function replay(
  row: PendingReport,
  normalizer: UsageNormalizerService,
): GatewayDispatchSettlementInput | undefined {
  const {
    id,
    actorId,
    orgId,
    scopeId,
    projectId,
    runId,
    freezeId,
    pendingReport: status,
  } = row;
  if (!runId || !projectId || id !== freezeId) return;
  const base = {
    identity: {actorId, orgId, scopeId, projectId, runId},
    freezeId,
    dispatchId: id,
  };
  if (
    status === 'failed_pre_send' &&
    !row.finalAttemptId &&
    row.errorCode === 'no_healthy_channel'
  ) {
    return unroutedReport(base.identity, id, freezeId, normalizer);
  }
  const attempt = row.attempts[0];
  if (
    !attempt ||
    row.finalAttemptId !== attempt.id ||
    !attempt.finishedAt ||
    !(
      status === 'succeeded' ||
      status === 'failed_pre_send' ||
      status === 'failed' ||
      status === 'unknown' ||
      status === 'cancelled'
    ) ||
    (status !== 'failed_pre_send' && attempt.status !== status) ||
    (status === 'failed_pre_send' &&
      attempt.status !== 'failed' &&
      attempt.status !== 'cancelled') ||
    !isUsage(attempt.normalizedUsage) ||
    !isRecord(attempt.rawUsage)
  )
    return;
  return {
    ...base,
    status,
    attemptId: attempt.id,
    channelId: attempt.channelId,
    ...(attempt.routeId ? {routeId: attempt.routeId} : {}),
    ...(attempt.purchaseVersionId
      ? {purchaseVersionId: attempt.purchaseVersionId}
      : {}),
    credentialVersion: attempt.credentialVersion,
    purchaseRevision: attempt.purchaseRevision.toString(),
    ...(attempt.providerRequestId
      ? {providerRequestId: attempt.providerRequestId}
      : {}),
    ...(attempt.errorCode ? {errorCode: attempt.errorCode} : {}),
    ...(attempt.finishReason ? {finishReason: attempt.finishReason} : {}),
    usage: attempt.normalizedUsage,
    rawUsage: attempt.rawUsage,
  };
}

export function unroutedReport(
  identity: GatewayDispatchSettlementInput['identity'],
  dispatchId: string,
  freezeId: string,
  normalizer: UsageNormalizerService,
): GatewayDispatchSettlementInput {
  return {
    identity,
    dispatchId,
    freezeId,
    attemptId: '',
    channelId: '',
    credentialVersion: '',
    purchaseRevision: '0',
    status: 'failed_pre_send',
    errorCode: 'no_healthy_channel',
    usage: normalizer.missingUsage(),
    rawUsage: {},
  };
}

@Injectable()
export class GatewaySettlementRecovery
  implements OnModuleInit, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private grantCursor: string | undefined;
  private running: Promise<void> | undefined;
  private readonly logger: PinoLogger;
  constructor(
    private readonly repository: GatewayDispatchRepository,
    @Inject(GATEWAY_BUSINESS_BRIDGE_TOKEN)
    private readonly bridge: GatewayBusinessBridge,
    private readonly normalizer: UsageNormalizerService,
    @Optional() @Inject(GATEWAY_LOGGER) logger?: PinoLogger,
  ) {
    this.logger = logger ?? createAgentLogger('warn');
  }
  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.drain(new Date(Date.now() - 60_000))
        .catch((error: unknown) => {
          this.logger.warn(
            {error: error instanceof Error ? error.message : String(error)},
            'Gateway receipt recovery unavailable',
          );
        })
        .finally(() => {
          this.running = undefined;
        });
    }, 15_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }
  async drain(before: Date) {
    const rows = await this.repository.pendingReports(before, 16);
    for (const row of rows) {
      const report = replay(row, this.normalizer);
      if (report) await reportDispatch(this.bridge, this.repository, report);
      else
        this.logger.warn(
          {dispatchId: row.id},
          'Invalid persisted gateway receipt',
        );
    }
    // A lost authorization response can leave no attempt to replay. Never
    // assume a timeout proves non-delivery or authorize a replacement here.
    const grants = await this.repository.unmatchedGrants(
      before,
      16,
      this.grantCursor,
    );
    this.grantCursor = grants.length === 16 ? grants.at(-1)?.id : undefined;
    for (const {
      id,
      freezeId,
      projectId,
      runId,
      actorId,
      orgId,
      scopeId,
    } of grants) {
      if (!runId || !projectId || id !== freezeId) continue;
      const identity = {actorId, orgId, scopeId, projectId, runId};
      try {
        const proof = await this.bridge.settleDispatch({
          ...unroutedReport(identity, id, freezeId, this.normalizer),
          errorCode: VERIFY_GRANT_RELEASE,
        });
        if (proof.settlementStatus === 'settled' && proof.receiptId === id)
          await this.repository.confirmGrantRelease(before, id, identity);
      } catch (error: unknown) {
        this.logger.warn(
          {
            grantId: id,
            error: error instanceof Error ? error.message : String(error),
          },
          'Gateway grant release could not be verified',
        );
      }
    }
  }
}
