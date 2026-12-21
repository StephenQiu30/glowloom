import {
  Controller,
  Optional,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {z} from 'zod';
import {GatewayDispatchRepository} from '../../gateway/gateway-dispatch.repository.js';
import {RpcException} from '@nestjs/microservices';
import * as grpc from '@grpc/grpc-js';
import type {ModelMessage} from 'ai';
import {HttpClientService} from '../../../infrastructure/http/http-client.service.js';
import {RouteSelectorService} from '../../gateway/route-selector.service.js';
import {runGatewayMedia} from '../../gateway/media-gateway.service.js';
import {Observable, reduce, mergeMap} from 'rxjs';
import {estimateVideoTokens} from '../../gateway/video-metering.service.js';
import {
  AgentRpcExceptionFilter,
  mapAgentErrorToGrpcStatus,
} from '../../../common/errors/rpc-exception.filter.js';
import {ServiceAuthGuard} from '../../../common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '../../../common/interceptors/trace-context.interceptor.js';
import {
  AiRuntimeGatewayControllerMethods,
  type AiRuntimeGatewayController,
  type AcknowledgeSettlementRequest,
  type AcknowledgeSettlementResponse,
  type EstimateVideoTokensRequest,
  type EstimateVideoTokensResponse,
  type GatewayCandidateChannel as ProtoCandidateChannel,
  type GatewayMediaRequest,
  type GatewaySelectionRequest,
  type GatewaySelectionResponse,
  type GatewayMediaChunk,
  type GatewayEmbeddingRequest,
  type GatewayEmbeddingResponse,
  type GatewayNormalizedUsage as ProtoUsage,
  type GatewayStreamFrame,
  type GatewayTextRequest,
  type GatewayTextResponse,
} from '../../../generated/proto/glowloom/agent/runtime.js';
import {GatewayOrchestratorService} from '../../gateway/gateway-orchestrator.service.js';
import type {
  GatewayCandidateChannel,
  GatewayDispatchPlan,
  GatewayNormalizedUsage,
  GatewayProviderProtocol,
  GatewayToolSpec,
  GatewayTextInput,
} from '../../gateway/gateway.types.js';
import type {ReasoningEffort} from '../../reasoning/reasoning.types.js';

function textOptions(
  request: GatewayTextRequest,
): Pick<GatewayTextInput, 'sampling' | 'parallelToolCalls'> {
  const sampling: NonNullable<GatewayTextInput['sampling']> = {};
  if (request.top_p !== undefined && request.top_p !== null)
    sampling.topP = request.top_p;
  if (request.seed !== undefined && request.seed !== null)
    sampling.seed = Number(request.seed);
  if (
    request.presence_penalty !== undefined &&
    request.presence_penalty !== null
  )
    sampling.presencePenalty = request.presence_penalty;
  if (
    request.frequency_penalty !== undefined &&
    request.frequency_penalty !== null
  )
    sampling.frequencyPenalty = request.frequency_penalty;
  if (request.stop_sequences?.length)
    sampling.stopSequences = request.stop_sequences;
  const choice = request.tool_choice;
  if (choice === 'tool' && request.tool_name)
    sampling.toolChoice = {type: 'tool', toolName: request.tool_name};
  else if (choice === 'auto' || choice === 'none' || choice === 'required')
    sampling.toolChoice = choice;
  else if (choice)
    throw new RpcException({
      code: grpc.status.INVALID_ARGUMENT,
      message: 'INVALID_TOOL_CHOICE',
    });
  return {
    sampling,
    ...(request.parallel_tool_calls !== undefined &&
    request.parallel_tool_calls !== null
      ? {parallelToolCalls: request.parallel_tool_calls}
      : {}),
  };
}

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

function normalizeEffort(raw: string): ReasoningEffort {
  switch (raw) {
    case 'low':
    case 'medium':
    case 'high':
      return raw;
    default:
      return 'none';
  }
}

function fromProtoCandidates(
  items: ProtoCandidateChannel[] | undefined,
): GatewayCandidateChannel[] {
  for (const item of items ?? []) {
    if (
      item.text_driver &&
      (item.text_driver !== 'openai_chat_text_v1' ||
        item.protocol !== 'openai-chat' ||
        item.base_url !== 'https://api.openai.com/v1' ||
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
  }
  return (items ?? []).map(item => ({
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
    ...(item.text_driver === 'openai_chat_text_v1'
      ? {textDriver: item.text_driver, requireSharedQuota: true}
      : {}),
    maxConcurrency: item.max_concurrency ?? 0,
    rpmLimit: item.rpm_limit ?? 0,
    ...(item.extra_headers ? {extraHeaders: item.extra_headers} : {}),
    allowPrivateNetwork: item.allow_private_network,
    supportsStreaming: item.supports_streaming,
  }));
}

function toProtoUsage(usage: GatewayNormalizedUsage): ProtoUsage {
  return {
    input_tokens: usage.inputTokens,
    cached_input_tokens: usage.cachedInputTokens,
    cache_write_tokens: usage.cacheWriteTokens,
    output_tokens: usage.outputTokens,
    reasoning_tokens: usage.reasoningTokens,
    total_tokens: usage.totalTokens,
    source: usage.source,
  };
}

// The runtime proto loader decodes int64 as strings, even when generated types say number.
export function gatewayTimeout(
  value: number | string,
  defaultMs = 120_000,
): number {
  const ms = Number(value);
  return Number.isSafeInteger(ms) && ms > 0 ? Math.min(ms, 300_000) : defaultMs;
}

function parseJsonBytes<T>(raw: Uint8Array | undefined, fallback: T): T {
  if (!raw || raw.byteLength === 0) return fallback;
  return JSON.parse(Buffer.from(raw).toString('utf8')) as T;
}

@Controller()
@AiRuntimeGatewayControllerMethods()
@UseGuards(ServiceAuthGuard)
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentRpcExceptionFilter)
export class AiGatewayController implements AiRuntimeGatewayController {
  constructor(
    @Optional() private readonly orchestrator?: GatewayOrchestratorService,
    @Optional() private readonly http?: HttpClientService,
    @Optional() private readonly selector?: RouteSelectorService,
    @Optional() private readonly dispatches?: GatewayDispatchRepository,
  ) {}

  async acknowledgeSettlement(
    request: AcknowledgeSettlementRequest,
  ): Promise<AcknowledgeSettlementResponse> {
    if (!this.dispatches)
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'GATEWAY_REPOSITORY_UNAVAILABLE',
      });
    const ids = [
      request.request_id,
      request.scope_id,
      request.model_release_id,
    ];
    if (!request.released_before_send)
      ids.push(request.dispatch_id, request.attempt_id);
    const invalidReceipt = request.released_before_send
      ? Boolean(
          request.dispatch_id ||
          request.attempt_id ||
          request.provider_request_id,
        )
      : !request.provider_request_id?.trim();
    if (!ids.every(id => z.uuid().safeParse(id).success) || invalidReceipt) {
      throw new RpcException({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'INVALID_SETTLEMENT_ACKNOWLEDGEMENT',
      });
    }
    return {
      acknowledged: await this.dispatches.acknowledgeSettlement({
        releasedBeforeSend: request.released_before_send,
        dispatchId: request.dispatch_id,
        attemptId: request.attempt_id,
        requestId: request.request_id,
        scopeId: request.scope_id,
        modelReleaseId: request.model_release_id,
        providerRequestId: request.provider_request_id,
      }),
    };
  }

  async selectChannel(
    request: GatewaySelectionRequest,
  ): Promise<GatewaySelectionResponse> {
    if (
      !this.selector ||
      !request.candidates?.length ||
      request.candidates.some(item => item.api_key)
    )
      throw new RpcException({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'INVALID_SELECTION',
      });
    const candidate = await this.selector.selectChannel(
      fromProtoCandidates(request.candidates),
    );
    if (!candidate)
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'NO_HEALTHY_CHANNEL',
      });
    return {channel_id: candidate.channelId};
  }

  uploadMedia(
    chunks: Observable<GatewayMediaRequest>,
  ): Observable<GatewayMediaChunk> {
    type Upload = {
      first?: GatewayMediaRequest;
      size: number;
      parts: Uint8Array[];
    };
    return chunks.pipe(
      reduce(
        (upload: Upload, part: GatewayMediaRequest) => {
          const bytes = part.payload ?? new Uint8Array();
          if (
            bytes.length > 512 * 1024 ||
            upload.size + bytes.length > 64 * 1024 * 1024 ||
            upload.parts.length >= 128 ||
            (upload.first &&
              (!bytes.length ||
                part.api_key ||
                part.adapter ||
                part.channel ||
                part.native_path))
          )
            throw new RpcException({
              code: grpc.status.INVALID_ARGUMENT,
              message: 'INVALID_MEDIA_UPLOAD',
            });
          upload.first ??= part;
          upload.size += bytes.length;
          upload.parts.push(bytes);
          return upload;
        },
        {parts: [], size: 0} as Upload,
      ),
      mergeMap(upload => {
        if (!upload.first)
          throw new RpcException({
            code: grpc.status.INVALID_ARGUMENT,
            message: 'EMPTY_MEDIA_UPLOAD',
          });
        return this.generateMedia({
          ...upload.first,
          payload: Buffer.concat(upload.parts, upload.size),
        });
      }),
    );
  }

  generateMedia(request: GatewayMediaRequest): Observable<GatewayMediaChunk> {
    return new Observable(subscriber => {
      if (!this.http) {
        subscriber.error(
          new RpcException({
            code: grpc.status.UNAVAILABLE,
            message: 'MEDIA_GATEWAY_UNAVAILABLE',
          }),
        );
        return;
      }
      const abort = new AbortController();
      const controlled = this.http.createControlledFetch({
        timeoutMs: gatewayTimeout(request.timeout_ms, 180_000),
      });
      const execute = async () => {
        const channel = request.channel;
        if (!channel || !this.selector) throw new Error('Missing media route');
        // A status read must stay on the original task even if new orders are cooling down.
        if (request.task_id)
          return runGatewayMedia(request, controlled, abort.signal);
        const lease = await this.selector.acquireRoute(
          fromProtoCandidates([channel]),
          new Set(),
          gatewayTimeout(request.timeout_ms, 180000),
        );
        if (!lease) throw new Error('Media capacity unavailable');
        try {
          abort.signal.throwIfAborted();
          return await runGatewayMedia(request, controlled, abort.signal);
        } finally {
          await lease.release();
        }
      };
      void execute()
        .then(({receipt, requestId, status, contentType}) => {
          const size = 512 * 1024;
          for (let i = 0; i < receipt.length && !subscriber.closed; i += size) {
            subscriber.next({
              data: receipt.subarray(i, i + size),
              http_status: status,
              content_type: contentType,
              request_id: i === 0 ? requestId : '',
            });
          }
          subscriber.complete();
        })
        .catch(() =>
          subscriber.error(
            new RpcException({
              code: grpc.status.UNKNOWN,
              message: 'MEDIA_DISPATCH_UNKNOWN',
            }),
          ),
        );
      return () => abort.abort();
    });
  }

  estimateVideoTokens(
    request: EstimateVideoTokensRequest,
  ): EstimateVideoTokensResponse {
    const tokens = estimateVideoTokens(request);
    if (tokens === undefined) {
      throw new RpcException({
        code: grpc.status.INVALID_ARGUMENT,
        message: 'INVALID_VIDEO_METERING',
      });
    }
    return {tokens: Number(tokens)};
  }

  async generateText(
    request: GatewayTextRequest,
  ): Promise<GatewayTextResponse> {
    if (!this.orchestrator) {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'AI_GATEWAY_ORCHESTRATOR_UNAVAILABLE',
      });
    }
    const messages = parseJsonBytes<ModelMessage[]>(request.messages_json, []);
    const tools: GatewayToolSpec[] = (request.tools ?? []).map(t => ({
      name: t.name,
      ...(t.description ? {description: t.description} : {}),
      inputSchema: parseJsonBytes<Record<string, unknown>>(
        t.input_schema_json,
        {type: 'object', properties: {}},
      ),
    }));
    const candidates = fromProtoCandidates(request.candidates);
    const preResolvedPlan: GatewayDispatchPlan | undefined =
      candidates.length > 0
        ? {
            modelReleaseId: request.model_release_id,
            freezeId: request.freeze_id,
            candidates,
            ...(request.timeout_ms > 0
              ? {deadlineMs: gatewayTimeout(request.timeout_ms)}
              : {}),
          }
        : undefined;

    const result = await this.orchestrator.generateText({
      identity: {
        actorId: request.identity?.actor_id ?? '',
        orgId: request.identity?.org_id ?? '',
        scopeId: request.identity?.scope_id ?? '',
        ...(request.identity?.project_id
          ? {projectId: request.identity.project_id}
          : {}),
        ...(request.session_id ? {sessionId: request.session_id} : {}),
        ...(request.run_id ? {runId: request.run_id} : {}),
      },
      requestId: request.request_id,
      idempotencyKey: request.idempotency_key || request.request_id,
      modelKey: request.model_key,
      ...(request.system_prompt ? {systemPrompt: request.system_prompt} : {}),
      messages,
      ...(tools.length > 0 ? {tools} : {}),
      ...(request.max_output_tokens > 0
        ? {maxOutputTokens: request.max_output_tokens}
        : {}),
      ...(request.temperature !== undefined
        ? {temperature: request.temperature}
        : {}),
      ...textOptions(request),
      reasoningEffort: normalizeEffort(request.reasoning_effort),
      ...(request.reasoning_budget_tokens > 0
        ? {reasoningBudgetTokens: request.reasoning_budget_tokens}
        : {}),
      ...(request.timeout_ms > 0
        ? {timeoutMs: gatewayTimeout(request.timeout_ms)}
        : {}),
      ...(preResolvedPlan ? {preResolvedPlan} : {}),
    });

    return {
      dispatch_id: result.dispatchId,
      attempt_id: result.attemptId,
      provider_request_id: result.providerRequestId ?? '',
      text: result.text,
      reasoning: result.reasoning,
      tool_calls: result.toolCalls.map(tc => ({
        tool_call_id: tc.toolCallId,
        tool_name: tc.toolName,
        input_json: Buffer.from(JSON.stringify(tc.input), 'utf8'),
      })),
      finish_reason: result.finishReason,
      usage: toProtoUsage(result.usage),
      raw_usage_json: Buffer.from(JSON.stringify(result.rawUsage), 'utf8'),
      settlement_status: result.settlementStatus,
    };
  }

  streamText(request: GatewayTextRequest): Observable<GatewayStreamFrame> {
    if (!this.orchestrator) {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'AI_GATEWAY_ORCHESTRATOR_UNAVAILABLE',
      });
    }
    const orchestrator = this.orchestrator;
    const messages = parseJsonBytes<ModelMessage[]>(request.messages_json, []);
    const tools: GatewayToolSpec[] = (request.tools ?? []).map(t => ({
      name: t.name,
      ...(t.description ? {description: t.description} : {}),
      inputSchema: parseJsonBytes<Record<string, unknown>>(
        t.input_schema_json,
        {type: 'object', properties: {}},
      ),
    }));
    const candidates = fromProtoCandidates(request.candidates);
    const preResolvedPlan: GatewayDispatchPlan | undefined =
      candidates.length > 0
        ? {
            modelReleaseId: request.model_release_id,
            freezeId: request.freeze_id,
            candidates,
            ...(request.timeout_ms > 0
              ? {deadlineMs: gatewayTimeout(request.timeout_ms)}
              : {}),
          }
        : undefined;

    return new Observable<GatewayStreamFrame>(subscriber => {
      const controller = new AbortController();
      void (async () => {
        try {
          for await (const frame of orchestrator.streamText({
            identity: {
              actorId: request.identity?.actor_id ?? '',
              orgId: request.identity?.org_id ?? '',
              scopeId: request.identity?.scope_id ?? '',
              ...(request.identity?.project_id
                ? {projectId: request.identity.project_id}
                : {}),
              ...(request.session_id ? {sessionId: request.session_id} : {}),
              ...(request.run_id ? {runId: request.run_id} : {}),
            },
            requestId: request.request_id,
            idempotencyKey: request.idempotency_key || request.request_id,
            modelKey: request.model_key,
            ...(request.system_prompt
              ? {systemPrompt: request.system_prompt}
              : {}),
            messages,
            ...(tools.length > 0 ? {tools} : {}),
            ...(request.max_output_tokens > 0
              ? {maxOutputTokens: request.max_output_tokens}
              : {}),
            ...(request.temperature !== undefined
              ? {temperature: request.temperature}
              : {}),
            ...textOptions(request),
            reasoningEffort: normalizeEffort(request.reasoning_effort),
            ...(request.reasoning_budget_tokens > 0
              ? {reasoningBudgetTokens: request.reasoning_budget_tokens}
              : {}),
            ...(request.timeout_ms > 0
              ? {timeoutMs: gatewayTimeout(request.timeout_ms)}
              : {}),
            signal: controller.signal,
            ...(preResolvedPlan ? {preResolvedPlan} : {}),
          })) {
            subscriber.next({
              dispatch_id: frame.dispatchId,
              attempt_id: frame.attemptId,
              frame_type: frame.frameType,
              text_delta: frame.textDelta ?? '',
              reasoning_delta: frame.reasoningDelta ?? '',
              ...(frame.toolCall
                ? {
                    tool_call: {
                      tool_call_id: frame.toolCall.toolCallId,
                      tool_name: frame.toolCall.toolName,
                      input_json: Buffer.from(
                        JSON.stringify(frame.toolCall.input),
                        'utf8',
                      ),
                    },
                  }
                : {}),
              finish_reason: frame.finishReason ?? '',
              provider_request_id: frame.providerRequestId ?? '',
              ...(frame.usage ? {usage: toProtoUsage(frame.usage)} : {}),
              raw_usage_json: frame.rawUsage
                ? Buffer.from(JSON.stringify(frame.rawUsage), 'utf8')
                : Buffer.alloc(0),
              error_code: frame.errorCode ?? '',
              error_message: frame.errorMessage ?? '',
              settlement_status: frame.settlementStatus ?? '',
            });
          }
          subscriber.complete();
        } catch (error: unknown) {
          subscriber.error(
            error instanceof RpcException
              ? error
              : new RpcException(mapAgentErrorToGrpcStatus(error)),
          );
        }
      })();
      return () => {
        controller.abort();
      };
    });
  }

  async generateEmbedding(
    request: GatewayEmbeddingRequest,
  ): Promise<GatewayEmbeddingResponse> {
    if (!this.orchestrator) {
      throw new RpcException({
        code: grpc.status.UNAVAILABLE,
        message: 'AI_GATEWAY_ORCHESTRATOR_UNAVAILABLE',
      });
    }
    const candidates = fromProtoCandidates(request.candidates);
    const preResolvedPlan: GatewayDispatchPlan | undefined =
      candidates.length > 0
        ? {
            modelReleaseId: request.model_release_id,
            freezeId: request.freeze_id,
            candidates,
            ...(request.timeout_ms > 0
              ? {deadlineMs: gatewayTimeout(request.timeout_ms)}
              : {}),
          }
        : undefined;

    if (
      preResolvedPlan &&
      request.embedding_instruction &&
      request.max_input_tokens &&
      request.embedding_dimensions
    ) {
      preResolvedPlan.embeddingInstruction = request.embedding_instruction;
      preResolvedPlan.maxInputTokens = request.max_input_tokens;
      preResolvedPlan.embeddingDimensions = request.embedding_dimensions;
    }
    const result = await this.orchestrator.generateEmbedding({
      identity: {
        actorId: request.identity?.actor_id ?? '',
        orgId: request.identity?.org_id ?? '',
        scopeId: request.identity?.scope_id ?? '',
        ...(request.identity?.project_id
          ? {projectId: request.identity.project_id}
          : {}),
      },
      requestId: request.request_id,
      idempotencyKey: request.idempotency_key || request.request_id,
      modelKey: request.model_key,
      values: request.values ?? [],
      ...(request.timeout_ms > 0
        ? {timeoutMs: gatewayTimeout(request.timeout_ms)}
        : {}),
      ...(preResolvedPlan ? {preResolvedPlan} : {}),
    });

    return {
      dispatch_id: result.dispatchId,
      attempt_id: result.attemptId,
      provider_request_id: result.providerRequestId ?? '',
      embeddings: result.embeddings.map(values => ({values})),
      usage: toProtoUsage(result.usage),
      settlement_status: result.settlementStatus,
    };
  }
}
