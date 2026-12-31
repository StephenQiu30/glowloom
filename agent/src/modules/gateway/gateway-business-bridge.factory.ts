import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {BusinessHttpClient} from '@/infrastructure/go-business/business-http.client.js';
import {
  VERIFY_GRANT_RELEASE,
  type GatewayBusinessBridge,
} from '@/modules/gateway/gateway.types.js';
import {fromWireCandidates} from '@/modules/gateway/gateway-candidates.adapter.js';

const grantSchema = z.object({
  snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  strategy: z.enum(['capacity', 'priority']),
  maxAttempts: z.int().min(1).max(2),
});

export function createGatewayBusinessBridge(
  business: Pick<BusinessHttpClient, 'resolveDispatchPlan' | 'settleDispatch'> &
    Partial<Pick<BusinessHttpClient, 'authorizeAttempt'>>,
  protocol: 'approved' | 'combined' = 'approved',
): GatewayBusinessBridge {
  const approve =
    protocol === 'approved'
      ? business.authorizeAttempt?.bind(business)
      : undefined;
  const authorizeAttempt: GatewayBusinessBridge['authorizeAttempt'] = approve
    ? async req => {
        const resp = await approve({
          identity: {
            actor_id: req.identity.actorId,
            org_id: req.identity.orgId,
            scope_id: req.identity.scopeId,
            project_id: req.identity.projectId ?? '',
          },
          run_id: req.identity.runId ?? '',
          dispatch_id: req.dispatchId,
          ...(req.integrationId ? {integration_id: req.integrationId} : {}),
          snapshot_hash: req.snapshotHash,
          member_release_id: req.memberReleaseId,
          attempt_no: req.attemptNo,
          lease_id: req.leaseId,
          ...(req.previous
            ? {
                previous_attempt_id: req.previous.attemptId,
                previous_reason: req.previous.reason,
              }
            : {}),
        });
        return {
          attemptId: resp.attempt_id,
          memberReleaseId: resp.member_release_id,
          credentialVersion: resp.credential_version,
          apiKey: resp.api_key,
          validForMs: resp.valid_for_ms,
        };
      }
    : undefined;
  return {
    ...(authorizeAttempt ? {authorizeAttempt} : {}),
    async resolveDispatchPlan(req) {
      const deferred = Boolean(authorizeAttempt && req.capability === 'text');
      const resp = await business.resolveDispatchPlan({
        ...(deferred ? {protocol_version: 2 as const} : {}),
        identity: {
          actor_id: req.identity.actorId,
          org_id: req.identity.orgId,
          scope_id: req.identity.scopeId,
          project_id: req.identity.projectId ?? '',
        },
        dispatch_id: req.dispatchId,
        request_id: req.requestId,
        idempotency_key: req.idempotencyKey,
        input_hash: req.inputHash,
        model_key: req.modelKey,
        capability: req.capability,
        run_id: req.identity.runId ?? '',
        ...(req.maxOutputTokens !== undefined
          ? {max_output_tokens: req.maxOutputTokens}
          : {}),
        ...(req.inputBytes !== undefined ? {input_bytes: req.inputBytes} : {}),
        ...(req.usesTools !== undefined ? {uses_tools: req.usesTools} : {}),
        ...(req.stream !== undefined ? {stream: req.stream} : {}),
        ...(req.hasMedia !== undefined ? {has_media: req.hasMedia} : {}),
      });
      const grant = grantSchema.safeParse({
        snapshotHash: resp.snapshot_hash,
        strategy: resp.strategy,
        maxAttempts: resp.max_attempts,
      });
      if (
        deferred &&
        (!grant.success ||
          !resp.candidates?.length ||
          resp.candidates.length > 32 ||
          grant.data.maxAttempts > resp.candidates.length ||
          !z.uuid().safeParse(resp.model_release_id).success ||
          resp.freeze_id !== req.dispatchId ||
          !Number.isSafeInteger(resp.deadline_ms) ||
          (resp.deadline_ms ?? 0) <= 0)
      ) {
        throw new AgentError(
          'provider_pre_send_failed',
          'Invalid gateway authorization',
          503,
        );
      }
      return {
        ...(deferred && grant.success ? {grant: grant.data} : {}),
        modelReleaseId: resp.model_release_id,
        freezeId: resp.freeze_id,
        ...(resp.deadline_ms && resp.deadline_ms > 0
          ? {deadlineMs: resp.deadline_ms}
          : {}),
        ...(resp.max_output_tokens && resp.max_output_tokens > 0
          ? {maxOutputTokens: resp.max_output_tokens}
          : {}),
        ...(resp.embedding_dimensions
          ? {embeddingDimensions: resp.embedding_dimensions}
          : {}),
        ...(resp.max_input_tokens
          ? {maxInputTokens: resp.max_input_tokens}
          : {}),
        ...(resp.embedding_instruction
          ? {embeddingInstruction: resp.embedding_instruction}
          : {}),
        candidates: fromWireCandidates(resp.candidates, deferred),
      };
    },
    async settleDispatch(req) {
      const resp = await business.settleDispatch({
        identity: {
          actor_id: req.identity.actorId,
          org_id: req.identity.orgId,
          scope_id: req.identity.scopeId,
          project_id: req.identity.projectId ?? '',
        },
        dispatch_id: req.dispatchId,
        attempt_id: req.attemptId,
        ...(req.identity.runId ? {run_id: req.identity.runId} : {}),
        freeze_id: req.freezeId,
        channel_id: req.channelId,
        ...(req.routeId ? {route_id: req.routeId} : {}),
        ...(req.purchaseVersionId
          ? {purchase_version_id: req.purchaseVersionId}
          : {}),
        credential_version: req.credentialVersion,
        purchase_revision: req.purchaseRevision,
        provider_request_id: req.providerRequestId ?? '',
        status: req.status,
        finish_reason: req.finishReason ?? '',
        error_code: req.errorCode ?? '',
        usage: {
          input_tokens: req.usage.inputTokens,
          cached_input_tokens: req.usage.cachedInputTokens,
          cache_write_tokens: req.usage.cacheWriteTokens,
          output_tokens: req.usage.outputTokens,
          reasoning_tokens: req.usage.reasoningTokens,
          total_tokens: req.usage.totalTokens,
          source: req.usage.source,
        },
        raw_usage: req.rawUsage,
      });
      if (req.errorCode === VERIFY_GRANT_RELEASE) {
        return resp.settlement_status === 'released' &&
          resp.receipt_id === req.dispatchId
          ? {settlementStatus: 'settled', receiptId: resp.receipt_id}
          : {settlementStatus: 'pending'};
      }
      return {
        settlementStatus:
          (req.status === 'failed_pre_send' &&
            resp.settlement_status === 'released') ||
          resp.settlement_status === 'settled'
            ? 'settled'
            : resp.settlement_status === 'pending'
              ? 'pending'
              : 'reconciliation_required',
        ...(resp.receipt_id ? {receiptId: resp.receipt_id} : {}),
      };
    },
  };
}
