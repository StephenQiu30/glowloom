import type {BusinessHttpClient} from '@/infrastructure/go-business/business-http.client.js';
import type {GatewayBusinessBridge} from '@/modules/gateway/gateway.types.js';
import {fromWireCandidates} from '@/modules/gateway/gateway-candidates.adapter.js';

export function createGatewayBusinessBridge(
  business: Pick<BusinessHttpClient, 'resolveDispatchPlan' | 'settleDispatch'>,
): GatewayBusinessBridge {
  return {
    async resolveDispatchPlan(req) {
      const resp = await business.resolveDispatchPlan({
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
      return {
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
        candidates: fromWireCandidates(resp.candidates),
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
