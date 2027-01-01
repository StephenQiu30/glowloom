import {scriptResponseProfile} from '@/common/script-output.contracts.js';
import {reviewLabels} from '@/modules/gateway/text-driver-profile.helper.js';
import {
  Body,
  Controller,
  HttpCode,
  Optional,
  Post,
  Res,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type {FastifyReply} from 'fastify';
import {once} from 'node:events';
import {responseAbortSignal} from '@/modules/transport/http/gateway-response.helper.js';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {AgentHttpExceptionFilter} from '@/common/errors/http-exception.filter.js';
import {ServiceAuthGuard} from '@/common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '@/common/interceptors/trace-context.interceptor.js';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {GatewayOrchestratorService} from '@/modules/gateway/gateway-orchestrator.service.js';
import type {
  GatewayCandidateChannel,
  GatewayDispatchPlan,
  GatewayMediaDispatch,
  GatewayMediaRequest,
  GatewayMessage,
  GatewayTextInput,
  GatewayToolSpec,
} from '@/modules/gateway/gateway.types.js';
import {
  fromWireCandidates,
  gatewayTimeout,
} from '@/modules/gateway/gateway-candidates.adapter.js';
import type {WireCandidateChannel} from '@/infrastructure/go-business/business-http.client.js';
import {
  imageFailureHint,
  ImageResponseError,
} from '@/modules/gateway/image-gateway.service.js';
import {
  dispatchMedia,
  MediaNotSent,
  mediaIdentity,
} from '@/modules/gateway/media-dispatch.service.js';
import {RouteSelectorService} from '@/modules/gateway/route-selector.service.js';
import {GatewayCircuitService} from '@/modules/gateway/gateway-circuit.service.js';
import {estimateVideoTokens} from '@/modules/gateway/video-metering.service.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';

const gatewayIdentitySchema = z.object({
  actor_id: z.string().default(''),
  org_id: z.string().default(''),
  scope_id: z.string().default(''),
  project_id: z.string().optional(),
});

const gatewayTextBodySchema = z.object({
  approval: z
    .strictObject({
      integration_id: z.uuid(),
      snapshot_hash: z.string().regex(/^[0-9a-f]{64}$/),
      strategy: z.enum(['priority', 'capacity']),
      max_attempts: z.int().min(1).max(2),
    })
    .optional(),
  identity: gatewayIdentitySchema.optional(),
  session_id: z.string().optional(),
  run_id: z.string().optional(),
  request_id: z.string().default(''),
  idempotency_key: z.string().optional(),
  model_key: z.string().min(1),
  model_release_id: z.string().default(''),
  freeze_id: z.string().default(''),
  system_prompt: z.string().optional(),
  messages: z.array(z.unknown()).default([]),
  tools: z
    .array(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        input_schema: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
  max_output_tokens: z.number().int().optional(),
  temperature: z.number().optional(),
  response_profile: scriptResponseProfile.optional(),
  review_labels: reviewLabels.optional(),
  top_p: z.number().optional(),
  seed: z.number().int().optional(),
  presence_penalty: z.number().optional(),
  frequency_penalty: z.number().optional(),
  stop_sequences: z.array(z.string()).optional(),
  tool_choice: z.string().optional(),
  tool_name: z.string().optional(),
  parallel_tool_calls: z.boolean().optional(),
  reasoning_effort: z.string().default('none'),
  reasoning_budget_tokens: z.number().int().optional(),
  timeout_ms: z.number().int().default(120_000),
  candidates: z.array(z.unknown()).default([]),
});

const gatewayEmbeddingBodySchema = z.object({
  identity: gatewayIdentitySchema.optional(),
  request_id: z.string().default(''),
  idempotency_key: z.string().optional(),
  model_key: z.string().min(1),
  model_release_id: z.string().default(''),
  freeze_id: z.string().default(''),
  values: z.array(z.string()).default([]),
  timeout_ms: z.number().int().default(120_000),
  candidates: z.array(z.unknown()).default([]),
  embedding_instruction: z.string().optional(),
  max_input_tokens: z.number().int().optional(),
  embedding_dimensions: z.number().int().optional(),
});

const acknowledgeSettlementBodySchema = z.object({
  released_before_send: z.boolean().default(false),
  provider_failed: z.boolean().default(false),
  dispatch_id: z.string().default(''),
  attempt_id: z.string().default(''),
  request_id: z.string(),
  scope_id: z.string(),
  model_release_id: z.string(),
  provider_request_id: z.string().default(''),
});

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

function buildTextInput(
  parsed: z.infer<typeof gatewayTextBodySchema>,
  signal?: AbortSignal,
): GatewayTextInput {
  const sampling: NonNullable<GatewayTextInput['sampling']> = {};
  if (parsed.review_labels) {
    if (parsed.response_profile !== 'review_findings_v1')
      throw new AgentError('invalid_request', 'INVALID_RESPONSE_PROFILE', 400);
    sampling.reviewLabels = parsed.review_labels;
  }
  if (parsed.response_profile) {
    if (
      parsed.approval ||
      parsed.candidates.length ||
      parsed.freeze_id ||
      parsed.tools?.length ||
      parsed.tool_choice ||
      !parsed.run_id ||
      !parsed.session_id ||
      !parsed.identity?.project_id
    ) {
      throw new AgentError('invalid_request', 'INVALID_RESPONSE_PROFILE', 400);
    }
    sampling.responseProfile = parsed.response_profile;
  }
  if (parsed.top_p !== undefined) sampling.topP = parsed.top_p;
  if (parsed.seed !== undefined) sampling.seed = parsed.seed;
  if (parsed.presence_penalty !== undefined) {
    sampling.presencePenalty = parsed.presence_penalty;
  }
  if (parsed.frequency_penalty !== undefined) {
    sampling.frequencyPenalty = parsed.frequency_penalty;
  }
  if (parsed.stop_sequences?.length) {
    sampling.stopSequences = parsed.stop_sequences;
  }
  if (parsed.tool_choice === 'tool' && parsed.tool_name) {
    sampling.toolChoice = {type: 'tool', toolName: parsed.tool_name};
  } else if (
    parsed.tool_choice === 'auto' ||
    parsed.tool_choice === 'none' ||
    parsed.tool_choice === 'required'
  ) {
    sampling.toolChoice = parsed.tool_choice;
  } else if (parsed.tool_choice) {
    throw new AgentError('invalid_request', 'INVALID_TOOL_CHOICE', 400);
  }

  const tools: GatewayToolSpec[] = (parsed.tools ?? []).map(t => ({
    name: t.name,
    ...(t.description ? {description: t.description} : {}),
    inputSchema: t.input_schema ?? {type: 'object', properties: {}},
  }));

  const approval = parsed.approval;
  if (
    approval &&
    (parsed.run_id ||
      parsed.session_id ||
      !z.uuid().safeParse(parsed.request_id).success ||
      parsed.freeze_id !== parsed.request_id ||
      parsed.idempotency_key !== parsed.request_id ||
      !z.uuid().safeParse(parsed.model_release_id).success ||
      parsed.candidates.length < approval.max_attempts ||
      parsed.candidates.length > 32)
  ) {
    throw new AgentError(
      'invalid_request',
      'Invalid integration approval',
      400,
    );
  }
  const candidates: GatewayCandidateChannel[] = fromWireCandidates(
    parsed.candidates as WireCandidateChannel[],
    Boolean(approval),
  );
  const preResolvedPlan: GatewayDispatchPlan | undefined =
    candidates.length > 0
      ? {
          modelReleaseId: parsed.model_release_id,
          freezeId: parsed.freeze_id,
          ...(approval
            ? {
                grant: {
                  integrationId: approval.integration_id,
                  snapshotHash: approval.snapshot_hash,
                  strategy: approval.strategy,
                  maxAttempts: approval.max_attempts,
                },
              }
            : {}),
          candidates,
          ...(parsed.timeout_ms > 0
            ? {deadlineMs: gatewayTimeout(parsed.timeout_ms)}
            : {}),
        }
      : undefined;

  return {
    identity: {
      actorId: parsed.identity?.actor_id ?? '',
      orgId: parsed.identity?.org_id ?? '',
      scopeId: parsed.identity?.scope_id ?? '',
      ...(parsed.identity?.project_id
        ? {projectId: parsed.identity.project_id}
        : {}),
      ...(parsed.session_id ? {sessionId: parsed.session_id} : {}),
      ...(parsed.run_id ? {runId: parsed.run_id} : {}),
    },
    requestId: parsed.request_id,
    idempotencyKey: parsed.idempotency_key || parsed.request_id,
    modelKey: parsed.model_key,
    ...(parsed.system_prompt ? {systemPrompt: parsed.system_prompt} : {}),
    messages: parsed.messages as GatewayMessage[],
    ...(tools.length > 0 ? {tools} : {}),
    ...(parsed.max_output_tokens && parsed.max_output_tokens > 0
      ? {maxOutputTokens: parsed.max_output_tokens}
      : {}),
    ...(parsed.temperature !== undefined
      ? {temperature: parsed.temperature}
      : {}),
    sampling,
    ...(parsed.parallel_tool_calls !== undefined
      ? {parallelToolCalls: parsed.parallel_tool_calls}
      : {}),
    reasoningEffort: normalizeEffort(parsed.reasoning_effort),
    ...(parsed.reasoning_budget_tokens && parsed.reasoning_budget_tokens > 0
      ? {reasoningBudgetTokens: parsed.reasoning_budget_tokens}
      : {}),
    ...(parsed.timeout_ms > 0
      ? {timeoutMs: gatewayTimeout(parsed.timeout_ms)}
      : {}),
    ...(signal ? {signal} : {}),
    ...(preResolvedPlan ? {preResolvedPlan} : {}),
  };
}

/**
 * Native Fastify 5 HTTP + SSE controller for the Agent AI Runtime Gateway.
 * Exposes text, SSE streaming text, embeddings, media dispatch, channel
 * selection, settlement acknowledgement, and video metering over HTTP/SSE.
 */
@Controller('/internal/gateway')
@UseGuards(ServiceAuthGuard)
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentHttpExceptionFilter)
export class AiGatewayHttpController {
  // The service disables Nest's default console logger. Keep technical
  // diagnostics in the redacting application logger and the attempt ledger.
  private readonly receiptLogger = createAgentLogger('warn');
  constructor(
    @Optional() private readonly orchestrator?: GatewayOrchestratorService,
    @Optional() private readonly http?: HttpClientService,
    @Optional() private readonly selector?: RouteSelectorService,
    @Optional() private readonly dispatches?: GatewayDispatchRepository,
    @Optional() private readonly circuits?: GatewayCircuitService,
  ) {}

  @Post('/text')
  @HttpCode(200)
  async generateText(
    @Body() body: unknown,
    @Res({passthrough: true}) reply: FastifyReply,
  ) {
    if (!this.orchestrator) {
      throw new AgentError(
        'unavailable',
        'AI_GATEWAY_ORCHESTRATOR_UNAVAILABLE',
        503,
      );
    }
    const parsed = gatewayTextBodySchema.parse(body);
    const result = await this.orchestrator.generateText(
      buildTextInput(parsed, responseAbortSignal(reply)),
    );
    return {
      dispatch_id: result.dispatchId,
      attempt_id: result.attemptId,
      provider_request_id: result.providerRequestId ?? '',
      text: result.text,
      reasoning: result.reasoning,
      tool_calls: result.toolCalls.map(tc => ({
        tool_call_id: tc.toolCallId,
        tool_name: tc.toolName,
        input: tc.input,
      })),
      finish_reason: result.finishReason,
      usage: {
        input_tokens: result.usage.inputTokens,
        cached_input_tokens: result.usage.cachedInputTokens,
        cache_write_tokens: result.usage.cacheWriteTokens,
        output_tokens: result.usage.outputTokens,
        reasoning_tokens: result.usage.reasoningTokens,
        total_tokens: result.usage.totalTokens,
        source: result.usage.source,
      },
      raw_usage: result.rawUsage,
      settlement_status: result.settlementStatus,
    };
  }

  @Post('/text/stream')
  async streamText(
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!this.orchestrator) {
      throw new AgentError(
        'unavailable',
        'AI_GATEWAY_ORCHESTRATOR_UNAVAILABLE',
        503,
      );
    }
    const parsed = gatewayTextBodySchema.parse(body);
    const signal = responseAbortSignal(reply);
    if (signal.aborted) return;

    reply.hijack();
    const ingress = reply.getHeader('x-gateway-ingress-id');
    if (typeof ingress === 'string')
      reply.raw.setHeader('x-gateway-ingress-id', ingress);
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    try {
      for await (const frame of this.orchestrator.streamText(
        buildTextInput(parsed, signal),
      )) {
        if (reply.raw.writableEnded || signal.aborted) break;
        const payload = {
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
                  input: frame.toolCall.input,
                },
              }
            : {}),
          finish_reason: frame.finishReason ?? '',
          provider_request_id: frame.providerRequestId ?? '',
          ...(frame.usage
            ? {
                usage: {
                  input_tokens: frame.usage.inputTokens,
                  cached_input_tokens: frame.usage.cachedInputTokens,
                  cache_write_tokens: frame.usage.cacheWriteTokens,
                  output_tokens: frame.usage.outputTokens,
                  reasoning_tokens: frame.usage.reasoningTokens,
                  total_tokens: frame.usage.totalTokens,
                  source: frame.usage.source,
                },
              }
            : {}),
          ...(frame.rawUsage ? {raw_usage: frame.rawUsage} : {}),
          error_code: frame.errorCode ?? '',
          error_message: frame.errorMessage ?? '',
          settlement_status: frame.settlementStatus ?? '',
        };
        const ready = reply.raw.write(
          `event: ${frame.frameType}\ndata: ${JSON.stringify(payload)}\n\n`,
        );
        if (!ready) await once(reply.raw, 'drain', {signal});
      }
    } catch (error: unknown) {
      if (!reply.raw.writableEnded && !signal.aborted) {
        const errCode =
          error instanceof AgentError ? error.code : 'internal_error';
        const errMsg =
          error instanceof Error ? error.message : 'Internal stream error';
        reply.raw.write(
          `event: error\ndata: ${JSON.stringify({
            frame_type: 'error',
            error_code: errCode,
            error_message: errMsg,
          })}\n\n`,
        );
      }
    } finally {
      if (!reply.raw.writableEnded && !signal.aborted) {
        reply.raw.end();
      }
    }
  }

  @Post('/embeddings')
  @HttpCode(200)
  async generateEmbedding(
    @Body() body: unknown,
    @Res({passthrough: true}) reply: FastifyReply,
  ) {
    if (!this.orchestrator) {
      throw new AgentError(
        'unavailable',
        'AI_GATEWAY_ORCHESTRATOR_UNAVAILABLE',
        503,
      );
    }
    const parsed = gatewayEmbeddingBodySchema.parse(body);
    const candidates = fromWireCandidates(
      parsed.candidates as WireCandidateChannel[],
    );
    const preResolvedPlan: GatewayDispatchPlan | undefined =
      candidates.length > 0
        ? {
            modelReleaseId: parsed.model_release_id,
            freezeId: parsed.freeze_id,
            candidates,
            ...(parsed.timeout_ms > 0
              ? {deadlineMs: gatewayTimeout(parsed.timeout_ms)}
              : {}),
            ...(parsed.embedding_instruction &&
            parsed.max_input_tokens &&
            parsed.embedding_dimensions
              ? {
                  embeddingInstruction: parsed.embedding_instruction,
                  maxInputTokens: parsed.max_input_tokens,
                  embeddingDimensions: parsed.embedding_dimensions,
                }
              : {}),
          }
        : undefined;

    const result = await this.orchestrator.generateEmbedding({
      signal: responseAbortSignal(reply),
      identity: {
        actorId: parsed.identity?.actor_id ?? '',
        orgId: parsed.identity?.org_id ?? '',
        scopeId: parsed.identity?.scope_id ?? '',
        ...(parsed.identity?.project_id
          ? {projectId: parsed.identity.project_id}
          : {}),
      },
      requestId: parsed.request_id,
      idempotencyKey: parsed.idempotency_key || parsed.request_id,
      modelKey: parsed.model_key,
      values: parsed.values,
      ...(parsed.timeout_ms > 0
        ? {timeoutMs: gatewayTimeout(parsed.timeout_ms)}
        : {}),
      ...(preResolvedPlan ? {preResolvedPlan} : {}),
    });

    return {
      dispatch_id: result.dispatchId,
      attempt_id: result.attemptId,
      provider_request_id: result.providerRequestId ?? '',
      embeddings: result.embeddings.map(values => ({values})),
      usage: {
        input_tokens: result.usage.inputTokens,
        cached_input_tokens: result.usage.cachedInputTokens,
        cache_write_tokens: result.usage.cacheWriteTokens,
        output_tokens: result.usage.outputTokens,
        reasoning_tokens: result.usage.reasoningTokens,
        total_tokens: result.usage.totalTokens,
        source: result.usage.source,
      },
      settlement_status: result.settlementStatus,
    };
  }

  @Post('/channels/select')
  @HttpCode(200)
  async selectChannel(@Body() body: unknown) {
    const parsed = z
      .object({candidates: z.array(z.unknown()).min(1)})
      .parse(body);
    const rawCandidates = parsed.candidates as WireCandidateChannel[];
    if (!this.selector || rawCandidates.some(item => item.api_key)) {
      throw new AgentError('invalid_request', 'INVALID_SELECTION', 400);
    }
    const candidate = await this.selector.selectChannel(
      fromWireCandidates(rawCandidates),
    );
    if (!candidate) {
      throw new AgentError('unavailable', 'NO_HEALTHY_CHANNEL', 503);
    }
    return {channel_id: candidate.channelId};
  }

  @Post('/media')
  async generateMedia(@Body() body: unknown, @Res() reply: FastifyReply) {
    if (!this.http || !this.selector) {
      throw new AgentError('unavailable', 'MEDIA_GATEWAY_UNAVAILABLE', 503);
    }
    const req = body as GatewayMediaRequest & {payload_base64?: string};
    if (!req?.channel) {
      throw new AgentError('invalid_request', 'Missing media route', 400);
    }
    const mediaReq: GatewayMediaRequest = {
      ...req,
      payload: req.payload_base64
        ? Buffer.from(req.payload_base64, 'base64')
        : req.payload instanceof Uint8Array
          ? req.payload
          : Buffer.alloc(0),
    };
    const signal = responseAbortSignal(reply);
    const send = this.http.createControlledFetch({
      timeoutMs: gatewayTimeout(mediaReq.timeout_ms, 180_000),
    });
    const operation = mediaReq.task_id ? 'lookup' : mediaReq.operation;
    const controlled =
      this.circuits?.protect(
        mediaReq.base_url,
        'media:' + mediaReq.adapter + ':' + operation,
        send,
      ) ?? send;
    try {
      const {receipt, requestId, status, contentType} = await dispatchMedia(
        mediaReq,
        fromWireCandidates([mediaReq.channel!])[0]!,
        this.selector,
        this.dispatches,
        controlled,
        signal,
        gatewayTimeout(mediaReq.timeout_ms, 180_000),
      );
      reply
        .status(200)
        .header('Content-Type', contentType || 'application/octet-stream')
        .header('X-Upstream-Status', String(status))
        .header('X-Provider-Request-Id', requestId)
        .header('X-Dispatch-Id', mediaReq.dispatch?.request_id ?? '')
        .header('X-Attempt-Id', mediaReq.dispatch?.attempt_id ?? '');
      return reply.send(receipt);
    } catch (error: unknown) {
      if (error instanceof ImageResponseError) {
        this.receiptLogger.warn({
          event: 'image_receipt_unavailable',
          status: error.status,
          reason: error.reason,
          attemptId: z.uuid().safeParse(mediaReq.dispatch?.attempt_id).data,
        });
      }
      if (error instanceof MediaNotSent) {
        throw new AgentError(
          'provider_pre_send_failed',
          'provider_pre_send_failed',
          503,
        );
      }
      throw new AgentError('internal_error', 'MEDIA_DISPATCH_UNKNOWN', 502);
    }
  }

  @Post('/media/tasks/lookup')
  @HttpCode(200)
  async getMediaTask(@Body() body: unknown) {
    if (!this.dispatches) {
      throw new AgentError(
        'unavailable',
        'GATEWAY_REPOSITORY_UNAVAILABLE',
        503,
      );
    }
    let identity;
    try {
      identity = mediaIdentity(body as GatewayMediaDispatch);
    } catch {
      throw new AgentError('invalid_request', 'INVALID_MEDIA_IDENTITY', 400);
    }
    const operation = z
      .object({operation: z.literal('image.generate').optional()})
      .safeParse(body);
    if (!operation.success) {
      throw new AgentError('invalid_request', 'INVALID_MEDIA_OPERATION', 400);
    }
    if (operation.data.operation === 'image.generate') {
      const hint = imageFailureHint(
        await this.dispatches.unknownImageReason(identity),
      );
      return {failure_code: hint ?? ''};
    }
    return {task_id: (await this.dispatches.acceptedVideoTask(identity)) ?? ''};
  }

  @Post('/settlements/ack')
  @HttpCode(200)
  async acknowledgeSettlement(@Body() body: unknown) {
    if (!this.dispatches) {
      throw new AgentError(
        'unavailable',
        'GATEWAY_REPOSITORY_UNAVAILABLE',
        503,
      );
    }
    const parsed = acknowledgeSettlementBodySchema.parse(body);
    const ids = [parsed.request_id, parsed.scope_id, parsed.model_release_id];
    if (!parsed.released_before_send) {
      ids.push(parsed.dispatch_id, parsed.attempt_id);
    }
    const invalidReceipt = parsed.released_before_send
      ? Boolean(
          parsed.dispatch_id ||
          parsed.attempt_id ||
          parsed.provider_request_id ||
          parsed.provider_failed,
        )
      : !parsed.provider_request_id.trim();
    if (!ids.every(id => z.uuid().safeParse(id).success) || invalidReceipt) {
      throw new AgentError(
        'invalid_request',
        'INVALID_SETTLEMENT_ACKNOWLEDGEMENT',
        400,
      );
    }
    return {
      acknowledged: await this.dispatches.acknowledgeSettlement({
        releasedBeforeSend: parsed.released_before_send,
        providerFailed: parsed.provider_failed,
        dispatchId: parsed.dispatch_id,
        attemptId: parsed.attempt_id,
        requestId: parsed.request_id,
        scopeId: parsed.scope_id,
        modelReleaseId: parsed.model_release_id,
        providerRequestId: parsed.provider_request_id,
      }),
    };
  }

  @Post('/video/estimate-tokens')
  @HttpCode(200)
  estimateVideoTokens(@Body() body: unknown) {
    const tokens = estimateVideoTokens(
      body as Parameters<typeof estimateVideoTokens>[0],
    );
    if (tokens === undefined) {
      throw new AgentError('invalid_request', 'INVALID_VIDEO_METERING', 400);
    }
    return {tokens: Number(tokens)};
  }
}
