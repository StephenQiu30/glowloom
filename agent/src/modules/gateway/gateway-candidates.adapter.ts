import {z} from 'zod';
import {AgentError} from '../../common/errors/agent.errors.js';
import type {WireCandidateChannel} from '../../infrastructure/go-business/business-http.client.js';
import type {
  GatewayCandidateChannel,
  GatewayProviderProtocol,
} from './gateway.types.js';

function normalizeProtocol(raw: string): GatewayProviderProtocol {
  switch (raw) {
    case 'openai':
    case 'openai-chat':
    case 'openai_chat':
      return 'openai-chat';
    case 'openai-responses':
    case 'openai_responses':
      return 'openai-responses';
    case 'anthropic':
      return 'anthropic';
    case 'google':
    case 'gemini':
      return 'google';
    case 'ark-embedding':
    case 'ark_embedding':
      return 'ark-embedding';
    default:
      return 'openai-compatible';
  }
}

/**
 * Parses wire candidate channels into normalized runtime candidates.
 * Supports multi-key / multi-route candidate pools without artificially
 * restricting candidate count to 1, while preserving per-key identity and weight.
 */
export function fromWireCandidates(
  items: WireCandidateChannel[] | undefined,
): GatewayCandidateChannel[] {
  const seen = new Set<string>();
  return (items ?? []).map((item): GatewayCandidateChannel => {
    const driver = item.text_driver;
    const attempt = driver
      ? z.uuid().safeParse(item.authorized_attempt_id)
      : undefined;
    const validDriver =
      driver === 'openai_chat_text_v1' ||
      driver === 'deepseek_chat_text_v1' ||
      driver === 'ark_deepseek_text_v1'
        ? driver
        : undefined;
    const dedupKey = `${item.channel_id}:${item.credential_version}`;
    if (
      driver &&
      (!validDriver ||
        !attempt?.success ||
        seen.has(dedupKey) ||
        !item.quota_group_id ||
        item.max_concurrency <= 0 ||
        item.rpm_limit <= 0 ||
        item.allow_private_network ||
        Object.keys(item.extra_headers ?? {}).length > 0)
    ) {
      throw new AgentError(
        'provider_pre_send_failed',
        'Invalid published candidate contract',
        503,
      );
    }
    seen.add(dedupKey);

    const weight =
      typeof item.weight === 'number' &&
      Number.isFinite(item.weight) &&
      item.weight > 0
        ? Math.floor(item.weight)
        : 100;

    return {
      channelId: item.channel_id,
      ...(item.route_id ? {routeId: item.route_id} : {}),
      ...(item.credential_id ? {credentialId: item.credential_id} : {}),
      providerId: item.provider_id,
      protocol: normalizeProtocol(item.protocol),
      baseUrl: item.base_url,
      upstreamModelId: item.upstream_model_id,
      apiKey: item.api_key,
      credentialVersion: item.credential_version,
      purchaseRevision: item.purchase_revision,
      ...(item.upstream_provider
        ? {upstreamProvider: item.upstream_provider}
        : {}),
      priority: item.priority ?? 0,
      weight,
      quotaGroupId: item.quota_group_id,
      ...(validDriver && attempt?.success
        ? {
            textDriver: validDriver,
            authorizedAttemptId: attempt.data,
            requireSharedQuota: true,
          }
        : validDriver
          ? {
              textDriver: validDriver,
              requireSharedQuota: true,
            }
          : {}),
      maxConcurrency: item.max_concurrency ?? 0,
      rpmLimit: item.rpm_limit ?? 0,
      ...(item.extra_headers ? {extraHeaders: item.extra_headers} : {}),
      allowPrivateNetwork: Boolean(item.allow_private_network),
      supportsStreaming: Boolean(item.supports_streaming),
    };
  });
}

export function gatewayTimeout(
  requestedMs?: number | string,
  fallbackMs = 120_000,
): number {
  const num =
    typeof requestedMs === 'string' ? Number(requestedMs) : requestedMs;
  if (!num || !Number.isFinite(num) || num <= 0) {
    return fallbackMs;
  }
  return Math.max(1_000, Math.min(Math.floor(num), 300_000));
}
