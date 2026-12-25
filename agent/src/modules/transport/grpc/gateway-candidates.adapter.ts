import * as grpc from '@grpc/grpc-js';
import {RpcException} from '@nestjs/microservices';
import {z} from 'zod';
import type {GatewayCandidateChannel as ProtoCandidateChannel} from '../../../generated/proto/glowloom/agent/runtime.js';
import type {
  GatewayCandidateChannel,
  GatewayProviderProtocol,
} from '../../gateway/gateway.types.js';

function normalizeProtocol(raw: string): GatewayProviderProtocol {
  switch (raw) {
    case 'openai':
    case 'openai-chat':
      return 'openai-chat';
    case 'openai-responses':
      return 'openai-responses';
    case 'anthropic':
      return 'anthropic';
    case 'google':
      return 'google';
    case 'ark-embedding':
    case 'ark_embedding':
      return 'ark-embedding';
    default:
      return 'openai-compatible';
  }
}

export function fromProtoCandidates(
  items: ProtoCandidateChannel[] | undefined,
): GatewayCandidateChannel[] {
  return (items ?? []).map((item): GatewayCandidateChannel => {
    const attempt = item.text_driver
      ? z.uuid().safeParse(item.authorized_attempt_id)
      : undefined;
    const driver = item.text_driver;
    const official =
      (driver === 'openai_chat_text_v1' &&
        item.protocol === 'openai-chat' &&
        item.base_url === 'https://api.openai.com/v1') ||
      (driver === 'ark_deepseek_text_v1' &&
        item.protocol === 'openai-compatible' &&
        item.upstream_model_id === 'deepseek-v4-1-flash-261214' &&
        item.base_url === 'https://ark.cn-beijing.volces.com/api/v3') ||
      (driver === 'deepseek_chat_text_v1' &&
        item.protocol === 'openai-compatible' &&
        item.base_url === 'https://api.deepseek.com/v1');
    if (
      driver &&
      (!official ||
        !attempt?.success ||
        items?.length !== 1 ||
        !item.quota_group_id ||
        item.max_concurrency <= 0 ||
        item.rpm_limit <= 0 ||
        item.allow_private_network ||
        Object.keys(item.extra_headers ?? {}).length > 0)
    ) {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'provider_pre_send_failed',
      });
    }
    return {
      channelId: item.channel_id,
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
      quotaGroupId: item.quota_group_id,
      ...(official && attempt?.success
        ? {
            textDriver: driver,
            authorizedAttemptId: attempt.data,
            requireSharedQuota: true,
          }
        : {}),
      maxConcurrency: item.max_concurrency ?? 0,
      rpmLimit: item.rpm_limit ?? 0,
      ...(item.extra_headers ? {extraHeaders: item.extra_headers} : {}),
      allowPrivateNetwork: item.allow_private_network,
      supportsStreaming: item.supports_streaming,
    };
  });
}
