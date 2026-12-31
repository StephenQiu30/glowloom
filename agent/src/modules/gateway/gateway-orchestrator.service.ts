import {
  authorizeRoute,
  failedMember,
  type PreviousFailure,
} from '@/modules/gateway/attempt-authorization.helper.js';
import {
  classifyFailure,
  type UpstreamHttpFailure,
} from '@/modules/gateway/gateway-failure.adapter.js';
import {Inject, Injectable, Optional} from '@nestjs/common';
import type {AssistantMessage, Usage as PiUsage} from '@earendil-works/pi-ai';
import {createHash, randomUUID} from 'node:crypto';
import {gatewayFailureMessage} from '@/modules/gateway/gateway-failure.helper.js';
import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';
import type {
  GatewayAttemptStatus,
  GatewaySettlementStatus,
} from '@/modules/gateway/dispatch-status.types.js';
import {AgentError} from '@/common/errors/agent.errors.js';
import {ReasoningPolicyService} from '@/modules/reasoning/reasoning-policy.service.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';
import {
  reportDispatch,
  unroutedReport,
} from '@/modules/gateway/gateway-settlement.service.js';
import {GatewayDispatchRepository} from '@/modules/gateway/gateway-dispatch.repository.js';
import {
  GATEWAY_BUSINESS_BRIDGE_TOKEN,
  type GatewayBusinessBridge,
  type GatewayCandidateChannel,
  type GatewayDispatchPlan,
  type GatewayEmbeddingInput,
  type GatewayEmbeddingResult,
  type GatewayNormalizedUsage,
  type GatewayStreamFrameEvent,
  type GatewayTextInput,
  type GatewayTextResult,
  type GatewayToolCallResult,
} from '@/modules/gateway/gateway.types.js';
import {ProviderFactoryService} from '@/modules/gateway/provider-factory.service.js';
import {
  candidateExclusionKey,
  type RouteLease,
  RouteSelectorService,
} from '@/modules/gateway/route-selector.service.js';
import {
  OpenAIChatReceipt,
  UsageNormalizerService,
} from '@/modules/gateway/usage-normalizer.service.js';
import {getTextDriverProfile} from '@/modules/gateway/text-driver-profile.helper.js';

const MAX_SAFE_FALLBACK_ATTEMPTS = 2;

function mapPiStopReasonToFinishReason(
  stopReason: AssistantMessage['stopReason'],
): string {
  if (stopReason === 'toolUse') return 'tool-calls';
  return stopReason;
}

function normalizePiUsage(
  usage: PiUsage | undefined,
  normalizer: UsageNormalizerService,
): {normalized: GatewayNormalizedUsage; rawRecord: Record<string, unknown>} {
  if (!usage) {
    return {normalized: normalizer.missingUsage(), rawRecord: {}};
  }
  const inputTokens =
    (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  const outputTokens = usage.output ?? 0;
  const totalTokens = usage.totalTokens || inputTokens + outputTokens;
  if (totalTokens <= 0 && inputTokens <= 0 && outputTokens <= 0) {
    return {normalized: normalizer.missingUsage(), rawRecord: {}};
  }
  return {
    normalized: {
      inputTokens,
      cachedInputTokens: usage.cacheRead ?? 0,
      cacheWriteTokens: usage.cacheWrite ?? 0,
      outputTokens,
      reasoningTokens: usage.reasoning ?? 0,
      totalTokens,
      source: 'provider_usage',
    },
    rawRecord: {
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      ...(usage.reasoning !== undefined ? {reasoning: usage.reasoning} : {}),
      totalTokens,
    },
  };
}

function extractHeaderRequestId(
  headers: Record<string, string | string[] | undefined> | undefined,
): string | undefined {
  if (!headers) return undefined;
  for (const key of ['x-request-id', 'request-id', 'x-tt-logid']) {
    const val = headers[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (Array.isArray(val) && val[0]?.trim()) return val[0].trim();
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validArguments(
  input: unknown,
  invalid?: boolean,
): input is Record<string, unknown> {
  return (
    !invalid && !!input && typeof input === 'object' && !Array.isArray(input)
  );
}

/**
 * Unified Pi-Native Runtime Gateway Orchestrator.
 *
 * Enforces:
 * - Durable Prisma idempotency (`agent.gateway_dispatches`) & immutable attempts
 *   (`agent.gateway_attempts`) without holding DB transactions during network I/O;
 * - Strict `maxRetries: 0` on all upstream provider calls (single retry authority);
 * - Safe pre-send fallback across healthy keys/routes; post-send timeouts/mid-stream
 *   errors become `unknown` + `reconciliation_required`;
 * - Cross-provider CoT parameters via `ReasoningPolicyService`;
 * - Exact usage normalization & idempotent Go settlement over HTTP.
 */
@Injectable()
export class GatewayOrchestratorService {
  constructor(
    private readonly providerFactory: ProviderFactoryService,
    private readonly routeSelector: RouteSelectorService,
    private readonly usageNormalizer: UsageNormalizerService,
    private readonly reasoningPolicy: ReasoningPolicyService,
    @Optional() private readonly repository?: GatewayDispatchRepository,
    @Optional()
    @Inject(GATEWAY_BUSINESS_BRIDGE_TOKEN)
    private readonly businessBridge?: GatewayBusinessBridge,
  ) {}

  async generateText(input: GatewayTextInput): Promise<GatewayTextResult> {
    const {dispatch, plan, deadlineMs} = await this.beginText(input, false);
    const excluded = new Set<string>();
    let previous: PreviousFailure | undefined;
    const maxAttempts = plan.grant?.maxAttempts ?? MAX_SAFE_FALLBACK_ATTEMPTS;
    const deadlineAt = Date.now() + deadlineMs;
    const effort: ReasoningEffort = input.reasoningEffort ?? 'none';

    for (let attemptNo = 1; attemptNo <= maxAttempts; attemptNo += 1) {
      const {lease, candidate, attemptId, remainingMs} =
        await this.openTextAttempt(
          input,
          dispatch.id,
          plan,
          excluded,
          attemptNo,
          deadlineAt,
          previous,
        );
      const deadlineSignal = AbortSignal.timeout(remainingMs);
      let dispatchedToNetwork = false;
      let finalizing = false;
      let observedHttpFailure: UpstreamHttpFailure | undefined;
      try {
        if (candidate.protocol === 'ark-embedding') {
          throw new AgentError(
            'invalid_request',
            'Ark embedding channels cannot serve text generation',
            400,
          );
        }
        const maxOutputTokens = plan.maxOutputTokens ?? input.maxOutputTokens;
        const driverProfile = getTextDriverProfile(candidate.textDriver);
        const receipt = driverProfile
          ? new OpenAIChatReceipt(
              driverProfile.isDeepSeekChatReceipt,
              driverProfile.isArkDeepSeekReceipt,
            )
          : undefined;
        if (receipt && !maxOutputTokens) {
          throw new AgentError(
            'provider_pre_send_failed',
            'Missing completion limit',
            503,
          );
        }
        let headerRequestId: string | undefined;
        let streamEventId: string | undefined;
        let transportError: unknown;

        await this.markDispatched(attemptId);
        deadlineSignal.throwIfAborted();
        input.signal?.throwIfAborted();
        dispatchedToNetwork = true;
        const eventStream = await this.providerFactory.streamText({
          candidate,
          identity: input.identity,
          ...(input.systemPrompt ? {systemPrompt: input.systemPrompt} : {}),
          messages: input.messages,
          ...(input.tools ? {tools: input.tools} : {}),
          ...(maxOutputTokens !== undefined ? {maxOutputTokens} : {}),
          ...(input.temperature !== undefined
            ? {temperature: input.temperature}
            : {}),
          ...(input.sampling ? {sampling: input.sampling} : {}),
          ...(input.parallelToolCalls !== undefined
            ? {parallelToolCalls: input.parallelToolCalls}
            : {}),
          reasoningEffort: effort,
          ...(input.reasoningBudgetTokens !== undefined
            ? {reasoningBudgetTokens: input.reasoningBudgetTokens}
            : {}),
          timeoutMs: remainingMs,
          signal: input.signal
            ? AbortSignal.any([input.signal, deadlineSignal])
            : deadlineSignal,
          ...(input.reserveModelRequest
            ? {reserveModelRequest: input.reserveModelRequest}
            : {}),
          onResponse: resp => {
            headerRequestId ??= extractHeaderRequestId(resp.headers);
          },
          onProviderStreamEvent: raw => {
            receipt?.observe(raw);
            if (!streamEventId && isRecord(raw) && typeof raw.id === 'string') {
              streamEventId = raw.id;
            }
          },
          onTransportError: err => {
            transportError ??= err;
          },
          onHttpFailure: failure => {
            observedHttpFailure ??= failure;
          },
        });

        const finalMessage = await eventStream.result();
        if (
          finalMessage.stopReason === 'error' ||
          finalMessage.stopReason === 'aborted'
        ) {
          if (transportError) throw transportError;
          throw new Error(
            finalMessage.errorMessage ||
              `Model ended with ${finalMessage.stopReason}`,
          );
        }

        const providerRequestId =
          finalMessage.responseId || streamEventId || headerRequestId;
        const {normalized, rawRecord} = receipt
          ? receipt.read(providerRequestId, this.usageNormalizer)
          : normalizePiUsage(finalMessage.usage, this.usageNormalizer);

        const finishReason = mapPiStopReasonToFinishReason(
          finalMessage.stopReason,
        );
        finalizing = true;
        const settlementStatus = await this.settleAndFinalize({
          identity: input.identity,
          dispatchId: dispatch.id,
          attemptId,
          freezeId: plan.freezeId,
          candidate,
          attemptStatus: 'succeeded',
          dispatchStatus: 'succeeded',
          ...(providerRequestId ? {providerRequestId} : {}),
          finishReason,
          usage: normalized,
          rawUsage: rawRecord,
          terminalDispatch: true,
          skipBridgeSettlement: Boolean(input.preResolvedPlan),
        });

        input.onAssistantMessage?.(finalMessage);
        const text = finalMessage.content
          .flatMap(part => (part.type === 'text' ? [part.text] : []))
          .join('');
        const reasoningText = finalMessage.content
          .flatMap(part => (part.type === 'thinking' ? [part.thinking] : []))
          .join('');
        const toolCalls: GatewayToolCallResult[] = [];
        let invalidCall = false;
        for (const part of finalMessage.content) {
          if (part.type !== 'toolCall') continue;
          if (!validArguments(part.arguments)) {
            invalidCall = true;
            break;
          }
          toolCalls.push({
            toolCallId: part.id,
            toolName: part.name,
            input: part.arguments,
          });
        }

        return {
          dispatchId: dispatch.id,
          attemptId,
          ...(providerRequestId ? {providerRequestId} : {}),
          text,
          reasoning: reasoningText,
          toolCalls: invalidCall ? [] : toolCalls,
          finishReason: invalidCall ? 'error' : finishReason,
          usage: normalized,
          rawUsage: rawRecord,
          settlementStatus,
        };
      } catch (error: unknown) {
        if (finalizing) throw error;
        const failure = classifyFailure(
          error,
          observedHttpFailure,
          input.signal,
        );
        // A caller deadline is not evidence of an unhealthy provider.
        if (!(
          failure.errorCode === 'provider_outcome_unknown' &&
          (input.signal?.aborted ||
            deadlineSignal.aborted ||
            Date.now() >= deadlineAt)
        ))
          await this.routeSelector.recordFailure(
            candidate,
            failure.category,
            failure.retryAfterMs,
          );

        const hasAlternateCandidate = plan.candidates.length > excluded.size;
        const canSafeRetry =
          failure.definitelyPreSend &&
          !input.signal?.aborted &&
          hasAlternateCandidate &&
          attemptNo < maxAttempts &&
          Date.now() < deadlineAt;

        const attemptStatus: GatewayAttemptStatus = canSafeRetry
          ? 'failed'
          : dispatchedToNetwork && failure.errorCode === 'request_cancelled'
            ? 'unknown'
            : failure.category === 'cancelled'
              ? 'cancelled'
              : failure.definitelyPreSend || failure.category === 'bad_request'
                ? 'failed'
                : dispatchedToNetwork
                  ? 'unknown'
                  : 'failed';

        await this.settleAndFinalize({
          identity: input.identity,
          dispatchId: dispatch.id,
          attemptId,
          freezeId: plan.freezeId,
          candidate,
          attemptStatus,
          dispatchStatus: canSafeRetry
            ? 'dispatching'
            : attemptStatus === 'unknown'
              ? 'unknown'
              : attemptStatus === 'cancelled'
                ? 'cancelled'
                : 'failed',
          errorCode: failure.errorCode,
          usage: this.usageNormalizer.missingUsage(),
          rawUsage: {},
          terminalDispatch: !canSafeRetry,
          skipBridgeSettlement: Boolean(input.preResolvedPlan),
          provenPreSendFailure: failure.definitelyPreSend,
        });

        if (canSafeRetry) {
          previous = failedMember(attemptId, failure.errorCode, candidate);
          continue;
        }
        if (failure.definitelyPreSend) {
          throw new AgentError(
            'provider_pre_send_failed',
            `Upstream pre-send failure (${failure.errorCode})`,
            503,
            {cause: error},
          );
        }
        throw error;
      } finally {
        await lease.release();
      }
    }

    throw new AgentError(
      'no_healthy_channel',
      `All candidate channels exhausted for ${input.modelKey}`,
      503,
    );
  }

  async *streamText(
    input: GatewayTextInput,
  ): AsyncGenerator<GatewayStreamFrameEvent> {
    const {dispatch, plan, deadlineMs} = await this.beginText(input, true);
    const excluded = new Set<string>();
    let previous: PreviousFailure | undefined;
    const maxAttempts = plan.grant?.maxAttempts ?? MAX_SAFE_FALLBACK_ATTEMPTS;
    const deadlineAt = Date.now() + deadlineMs;

    for (let attemptNo = 1; attemptNo <= maxAttempts; attemptNo += 1) {
      const {lease, candidate, attemptId, remainingMs} =
        await this.openTextAttempt(
          input,
          dispatch.id,
          plan,
          excluded,
          attemptNo,
          deadlineAt,
          previous,
        );
      const deadlineSignal = AbortSignal.timeout(remainingMs);
      const reader = new AbortController();
      const signal = AbortSignal.any([
        deadlineSignal,
        reader.signal,
        ...(input.signal ? [input.signal] : []),
      ]);
      let dispatchedToNetwork = false;
      let emittedAnyChunk = false;
      let firstContentMs: number | undefined;
      let finalizing = false;
      let observedHttpFailure: UpstreamHttpFailure | undefined;

      try {
        if (candidate.protocol === 'ark-embedding') {
          throw new AgentError(
            'invalid_request',
            'Ark embedding channels cannot serve text generation',
            400,
          );
        }
        const maxOutputTokens = plan.maxOutputTokens ?? input.maxOutputTokens;
        const driverProfile = getTextDriverProfile(candidate.textDriver);
        const receipt = driverProfile
          ? new OpenAIChatReceipt(
              driverProfile.isDeepSeekChatReceipt,
              driverProfile.isArkDeepSeekReceipt,
            )
          : undefined;
        if (receipt && !maxOutputTokens) {
          throw new AgentError(
            'provider_pre_send_failed',
            'Missing completion limit',
            503,
          );
        }
        let headerRequestId: string | undefined;
        let streamEventId: string | undefined;
        let transportError: unknown;

        await this.markDispatched(attemptId);
        deadlineSignal.throwIfAborted();
        input.signal?.throwIfAborted();
        const started = performance.now();
        dispatchedToNetwork = true;
        const eventStream = await this.providerFactory.streamText({
          candidate,
          identity: input.identity,
          ...(input.systemPrompt ? {systemPrompt: input.systemPrompt} : {}),
          messages: input.messages,
          ...(input.tools ? {tools: input.tools} : {}),
          ...(maxOutputTokens !== undefined ? {maxOutputTokens} : {}),
          ...(input.temperature !== undefined
            ? {temperature: input.temperature}
            : {}),
          ...(input.sampling ? {sampling: input.sampling} : {}),
          ...(input.parallelToolCalls !== undefined
            ? {parallelToolCalls: input.parallelToolCalls}
            : {}),
          reasoningEffort: input.reasoningEffort ?? 'none',
          ...(input.reasoningBudgetTokens !== undefined
            ? {reasoningBudgetTokens: input.reasoningBudgetTokens}
            : {}),
          timeoutMs: remainingMs,
          signal,
          ...(input.reserveModelRequest
            ? {reserveModelRequest: input.reserveModelRequest}
            : {}),
          onResponse: resp => {
            headerRequestId ??= extractHeaderRequestId(resp.headers);
          },
          onProviderStreamEvent: raw => {
            receipt?.observe(raw);
            if (!streamEventId && isRecord(raw) && typeof raw.id === 'string') {
              streamEventId = raw.id;
            }
          },
          onTransportError: err => {
            transportError ??= err;
          },
          onHttpFailure: failure => {
            observedHttpFailure ??= failure;
          },
        });

        let invalidCall = false;
        let finalMessage: AssistantMessage | undefined;
        for await (const event of eventStream) {
          // Measure from this specific upstream invocation. Start markers,
          // HTTP headers and finish/usage-only events are not model content.
          if (
            firstContentMs === undefined &&
            (((event.type === 'text_delta' ||
              event.type === 'thinking_delta' ||
              event.type === 'toolcall_delta') &&
              event.delta.length > 0) ||
              (event.type === 'toolcall_end' &&
                validArguments(event.toolCall.arguments)))
          )
            firstContentMs = Math.round(performance.now() - started);
          if (
            input.onPiProgress &&
            event.type !== 'done' &&
            event.type !== 'error'
          ) {
            if (event.type !== 'start') emittedAnyChunk = true;
            input.onPiProgress(event);
            continue;
          }
          if (event.type === 'text_delta' && event.delta) {
            emittedAnyChunk = true;
            yield {
              dispatchId: dispatch.id,
              attemptId,
              frameType: 'text_delta',
              textDelta: event.delta,
            };
          } else if (event.type === 'thinking_delta' && event.delta) {
            emittedAnyChunk = true;
            yield {
              dispatchId: dispatch.id,
              attemptId,
              frameType: 'reasoning_delta',
              reasoningDelta: event.delta,
            };
          } else if (event.type === 'toolcall_end') {
            if (!validArguments(event.toolCall.arguments)) {
              invalidCall = true;
              continue;
            }
            emittedAnyChunk = true;
            yield {
              dispatchId: dispatch.id,
              attemptId,
              frameType: 'tool_call',
              toolCall: {
                toolCallId: event.toolCall.id,
                toolName: event.toolCall.name,
                input: event.toolCall.arguments,
              },
            };
          } else if (event.type === 'done') {
            finalMessage = event.message;
          } else if (event.type === 'error') {
            if (transportError) throw transportError;
            throw new Error(
              event.error.errorMessage ||
                `Model stream ended with ${event.reason}`,
            );
          }
        }

        if (!finalMessage) {
          throw new Error('Model stream ended without a final message');
        }
        const providerRequestId =
          finalMessage.responseId || streamEventId || headerRequestId;
        const {normalized, rawRecord} = receipt
          ? receipt.read(providerRequestId, this.usageNormalizer)
          : normalizePiUsage(finalMessage.usage, this.usageNormalizer);
        const finishReason = mapPiStopReasonToFinishReason(
          finalMessage.stopReason,
        );
        finalizing = true;
        const settlementStatus = await this.settleAndFinalize({
          ...(firstContentMs === undefined ? {} : {firstContentMs}),
          identity: input.identity,
          dispatchId: dispatch.id,
          attemptId,
          freezeId: plan.freezeId,
          candidate,
          attemptStatus: 'succeeded',
          dispatchStatus: 'succeeded',
          ...(providerRequestId ? {providerRequestId} : {}),
          finishReason,
          usage: normalized,
          rawUsage: rawRecord,
          terminalDispatch: true,
          skipBridgeSettlement: Boolean(input.preResolvedPlan),
        });

        input.onAssistantMessage?.(finalMessage);
        yield {
          dispatchId: dispatch.id,
          attemptId,
          frameType: 'finish',
          finishReason: invalidCall ? 'error' : finishReason,
          ...(providerRequestId ? {providerRequestId} : {}),
          usage: normalized,
          rawUsage: rawRecord,
          settlementStatus,
        };
        return;
      } catch (error: unknown) {
        if (finalizing) throw error;
        const failure = classifyFailure(
          error,
          observedHttpFailure,
          input.signal,
        );
        if (!(
          failure.errorCode === 'provider_outcome_unknown' &&
          (input.signal?.aborted ||
            deadlineSignal.aborted ||
            Date.now() >= deadlineAt)
        )) {
          await this.routeSelector.recordFailure(
            candidate,
            failure.category,
            failure.retryAfterMs,
          );
        }

        const hasAlternateCandidate = plan.candidates.length > excluded.size;
        const canSafeRetry =
          !emittedAnyChunk &&
          failure.definitelyPreSend &&
          !input.signal?.aborted &&
          hasAlternateCandidate &&
          attemptNo < maxAttempts &&
          Date.now() < deadlineAt;

        const attemptStatus: GatewayAttemptStatus = canSafeRetry
          ? 'failed'
          : emittedAnyChunk ||
              (dispatchedToNetwork && failure.errorCode === 'request_cancelled')
            ? 'unknown'
            : failure.category === 'cancelled'
              ? 'cancelled'
              : failure.definitelyPreSend
                ? 'failed'
                : 'unknown';

        finalizing = true;
        const settlementStatus = await this.settleAndFinalize({
          ...(firstContentMs === undefined ? {} : {firstContentMs}),
          identity: input.identity,
          dispatchId: dispatch.id,
          attemptId,
          freezeId: plan.freezeId,
          candidate,
          attemptStatus,
          dispatchStatus: canSafeRetry
            ? 'dispatching'
            : attemptStatus === 'unknown'
              ? 'unknown'
              : attemptStatus === 'cancelled'
                ? 'cancelled'
                : 'failed',
          errorCode: failure.errorCode,
          usage: this.usageNormalizer.missingUsage(),
          rawUsage: {},
          terminalDispatch: !canSafeRetry,
          skipBridgeSettlement: Boolean(input.preResolvedPlan),
          provenPreSendFailure: !emittedAnyChunk && failure.definitelyPreSend,
        });

        if (canSafeRetry) {
          previous = failedMember(attemptId, failure.errorCode, candidate);
          continue;
        }

        yield {
          dispatchId: dispatch.id,
          attemptId,
          frameType: 'error',
          errorCode:
            !emittedAnyChunk && failure.definitelyPreSend
              ? 'provider_pre_send_failed'
              : failure.errorCode,
          errorMessage: error instanceof Error ? error.message : String(error),
          settlementStatus,
        };
        return;
      } finally {
        try {
          // Returning from a suspended yield bypasses catch. Stop the producer
          // and preserve this attempt for reconciliation without making a new call.
          if (emittedAnyChunk && !finalizing) {
            reader.abort();
            await this.settleAndFinalize({
              ...(firstContentMs === undefined ? {} : {firstContentMs}),
              identity: input.identity,
              dispatchId: dispatch.id,
              attemptId,
              freezeId: plan.freezeId,
              candidate,
              attemptStatus: 'unknown',
              dispatchStatus: 'unknown',
              errorCode: 'request_cancelled',
              usage: this.usageNormalizer.missingUsage(),
              rawUsage: {},
              terminalDispatch: true,
              skipBridgeSettlement: Boolean(input.preResolvedPlan),
            });
          }
        } finally {
          await lease.release();
        }
      }
    }
  }

  async generateEmbedding(
    input: GatewayEmbeddingInput,
  ): Promise<GatewayEmbeddingResult> {
    const inputHash = sha256Json({
      kind: 'embedding',
      modelKey: input.modelKey,
      values: input.values,
    });
    const dispatch = await this.claimDispatch(
      input.identity,
      input.requestId,
      input.idempotencyKey,
      inputHash,
      input.modelKey,
      'embedding',
    );
    const plan = await this.resolvePlan({
      identity: input.identity,
      dispatchId: dispatch.id,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      inputHash,
      modelKey: input.modelKey,
      capability: 'embedding',
      ...(input.preResolvedPlan
        ? {preResolvedPlan: input.preResolvedPlan}
        : {}),
    });

    const deadlineMs = input.timeoutMs ?? plan.deadlineMs ?? 60_000;
    const lease = await this.routeSelector.acquireRoute(
      plan.candidates,
      new Set(),
      deadlineMs,
    );
    if (!lease) {
      await this.closeUnroutedText(
        {
          identity: input.identity,
          modelKey: input.modelKey,
          ...(input.preResolvedPlan
            ? {preResolvedPlan: input.preResolvedPlan}
            : {}),
        } as GatewayTextInput,
        dispatch.id,
        plan,
      );
      throw new AgentError(
        'no_healthy_channel',
        `No eligible embedding channel available for ${input.modelKey}`,
        503,
      );
    }

    const candidate = lease.candidate;
    const attemptId = await this.prepareAttempt(
      dispatch.id,
      1,
      candidate,
    ).catch(async (error: unknown) => {
      await lease.release();
      throw error;
    });

    let finalizing = false;
    try {
      await this.markDispatched(attemptId);
      const result = await this.providerFactory.embedValues({
        candidate,
        values: input.values,
        timeoutMs: deadlineMs,
        ...(plan.embeddingDimensions !== undefined
          ? {embeddingDimensions: plan.embeddingDimensions}
          : {}),
        ...(plan.maxInputTokens !== undefined
          ? {maxInputTokens: plan.maxInputTokens}
          : {}),
        ...(plan.embeddingInstruction
          ? {embeddingInstruction: plan.embeddingInstruction}
          : {}),
        abortSignal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(deadlineMs)])
          : AbortSignal.timeout(deadlineMs),
      });

      const {normalized, rawRecord} =
        this.usageNormalizer.normalizeEmbeddingUsage(result.usage);
      const arkResponseBody =
        candidate.protocol === 'ark-embedding'
          ? result.responses?.[0]?.body
          : undefined;
      const arkResponse = isRecord(arkResponseBody)
        ? arkResponseBody
        : undefined;
      const providerRequestId =
        typeof arkResponse?.id === 'string' ? arkResponse.id : undefined;
      const providerUsage = isRecord(arkResponse?.usage)
        ? arkResponse.usage
        : undefined;
      const settlementRawUsage = providerUsage
        ? {...rawRecord, providerUsage}
        : rawRecord;
      finalizing = true;
      const settlementStatus = await this.settleAndFinalize({
        identity: input.identity,
        dispatchId: dispatch.id,
        attemptId,
        freezeId: plan.freezeId,
        candidate,
        attemptStatus: 'succeeded',
        dispatchStatus: 'succeeded',
        ...(providerRequestId ? {providerRequestId} : {}),
        finishReason: 'stop',
        usage: normalized,
        rawUsage: settlementRawUsage,
        terminalDispatch: true,
        skipBridgeSettlement: Boolean(input.preResolvedPlan),
      });

      return {
        dispatchId: dispatch.id,
        attemptId,
        ...(providerRequestId ? {providerRequestId} : {}),
        embeddings: result.embeddings,
        usage: normalized,
        settlementStatus,
      };
    } catch (error: unknown) {
      if (finalizing) throw error;
      const failure = classifyFailure(error, undefined, input.signal);
      const provenPreSendFailure = failure.definitelyPreSend;
      await this.routeSelector.recordFailure(
        candidate,
        failure.category,
        failure.retryAfterMs,
      );
      await this.settleAndFinalize({
        identity: input.identity,
        dispatchId: dispatch.id,
        attemptId,
        freezeId: plan.freezeId,
        candidate,
        attemptStatus: provenPreSendFailure ? 'failed' : 'unknown',
        dispatchStatus: provenPreSendFailure ? 'failed' : 'unknown',
        errorCode: failure.errorCode,
        usage: this.usageNormalizer.missingUsage(),
        rawUsage: {},
        terminalDispatch: true,
        skipBridgeSettlement: Boolean(input.preResolvedPlan),
        provenPreSendFailure,
      });
      if (provenPreSendFailure) {
        throw new AgentError(
          'provider_pre_send_failed',
          `Upstream embedding pre-send failure (${failure.errorCode})`,
          503,
          {cause: error},
        );
      }
      throw error;
    } finally {
      await lease.release();
    }
  }

  private async openTextAttempt(
    input: GatewayTextInput,
    dispatchId: string,
    plan: GatewayDispatchPlan,
    excluded: Set<string>,
    attemptNo: number,
    deadlineAt: number,
    previous: PreviousFailure | undefined,
  ) {
    const budget = deadlineAt - Date.now();
    let lease: RouteLease | undefined;
    if (budget > 0 && !input.signal?.aborted) {
      if (plan.grant) {
        const acquired = await this.routeSelector.acquireApproved(
          plan.candidates,
          {
            strategy: plan.grant.strategy,
            seed: JSON.stringify([
              dispatchId,
              attemptNo,
              plan.grant.snapshotHash,
            ]),
            // Without a verified service-time sample, assume the full call window.
            expectedBusyMs: plan.deadlineMs ?? budget,
          },
          excluded,
          deadlineAt,
        );
        lease = acquired.lease;
        try {
          await this.repository?.recordDecision(
            dispatchId,
            attemptNo,
            acquired.decision,
          );
        } catch (error) {
          await lease?.release();
          throw error;
        }
      } else {
        lease = await this.routeSelector.acquireRoute(
          plan.candidates,
          excluded,
          budget,
        );
      }
    }
    if (!lease) {
      await this.closeUnroutedText(input, dispatchId, plan, previous);
      throw new AgentError(
        'no_healthy_channel',
        'No eligible model channel available',
        503,
      );
    }
    try {
      const approved = await authorizeRoute({
        identity: input.identity,
        dispatchId,
        plan,
        lease,
        attemptNo,
        deadlineAt,
        previous,
        bridge: this.businessBridge,
      });
      const {candidate} = approved;
      excluded.add(candidateExclusionKey(candidate));
      const attemptId = await this.prepareAttempt(
        dispatchId,
        attemptNo,
        candidate,
      );
      const remainingMs = approved.deadlineAt - Date.now();
      if (remainingMs <= 0) {
        await this.settleAndFinalize({
          identity: input.identity,
          dispatchId,
          attemptId,
          freezeId: plan.freezeId,
          candidate,
          attemptStatus: 'failed',
          dispatchStatus: 'failed',
          terminalDispatch: true,
          skipBridgeSettlement: Boolean(input.preResolvedPlan),
          provenPreSendFailure: true,
          errorCode: 'gateway_deadline_before_send',
          usage: this.usageNormalizer.missingUsage(),
          rawUsage: {},
        });
        throw new AgentError(
          'provider_pre_send_failed',
          'Gateway deadline elapsed',
          503,
        );
      }
      return {lease, candidate, attemptId, remainingMs};
    } catch (error: unknown) {
      await lease.release();
      // A transport timeout can hide a committed approval. Only Go may
      // close a grant, and only when no matching send could have occurred.
      if (
        plan.grant &&
        error instanceof BusinessHttpError &&
        [400, 403, 409].includes(error.status)
      ) {
        await this.closeUnroutedText(input, dispatchId, plan, previous);
      }
      throw error;
    }
  }

  private async closeUnroutedText(
    input: GatewayTextInput,
    dispatchId: string,
    plan: GatewayDispatchPlan,
    previous?: PreviousFailure,
  ) {
    // No route was acquired. Previous fallback attempts, if any, were proven pre-send.
    const bridge = input.preResolvedPlan ? undefined : this.businessBridge;
    await this.repository?.failUnrouted(
      dispatchId,
      bridge ? 'reconciliation_required' : 'pending',
      Boolean(bridge),
      ...(previous && plan.grant ? [previous] : []),
    );
    if (bridge && previous && plan.grant) {
      await reportDispatch(bridge, this.repository, {
        ...previous.candidate,
        identity: input.identity,
        dispatchId,
        attemptId: previous.attemptId,
        freezeId: plan.freezeId,
        errorCode: previous.reason,
        status: 'failed_pre_send',
        usage: this.usageNormalizer.missingUsage(),
        rawUsage: {},
      });
      return;
    }
    if (bridge)
      await reportDispatch(
        bridge,
        this.repository,
        unroutedReport(
          input.identity,
          dispatchId,
          plan.freezeId,
          this.usageNormalizer,
        ),
      );
  }

  private async claimDispatch(
    identity: GatewayTextInput['identity'],
    requestId: string,
    idempotencyKey: string,
    inputHash: string,
    modelKey: string,
    protocol: string,
    dispatchId?: string,
  ): Promise<{id: string}> {
    if (!this.repository) {
      return {id: randomUUID()};
    }
    const {record, deduplicated} = await this.repository.claimOrGetDispatch({
      ...(dispatchId ? {dispatchId} : {}),
      identity,
      requestId,
      idempotencyKey,
      inputHash,
      modelKey,
      protocol,
    });
    if (deduplicated)
      throw new AgentError(
        'idempotency_conflict',
        'Dispatch already claimed',
        409,
      );
    return {id: record.id};
  }

  private async beginText(input: GatewayTextInput, stream: boolean) {
    const payload = JSON.stringify({
      kind: stream ? 'stream_text' : 'text',
      modelKey: input.modelKey,
      systemPrompt: input.systemPrompt ?? '',
      messages: input.messages,
      tools: input.tools ?? [],
      maxOutputTokens: input.maxOutputTokens ?? null,
      temperature: input.temperature ?? null,
      sampling: input.sampling,
      parallelToolCalls: input.parallelToolCalls,
      reasoningEffort: input.reasoningEffort ?? 'none',
      ...(input.reasoningBudgetTokens !== undefined
        ? {reasoningBudgetTokens: input.reasoningBudgetTokens}
        : {}),
    });

    const inputHash = createHash('sha256').update(payload).digest('hex');
    const published = input.preResolvedPlan?.candidates.some(c => c.textDriver);
    if (published && input.preResolvedPlan?.freezeId !== input.requestId) {
      throw new AgentError(
        'idempotency_conflict',
        'Mismatched text authorization',
        409,
      );
    }
    const dispatch = await this.claimDispatch(
      input.identity,
      input.requestId,
      input.idempotencyKey,
      inputHash,
      input.modelKey,
      stream ? 'stream_text' : 'text',
      published ? input.requestId : undefined,
    );
    const plan = await this.resolvePlan({
      identity: input.identity,
      dispatchId: dispatch.id,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      inputHash,
      modelKey: input.modelKey,
      capability: 'text',
      inputBytes: Buffer.byteLength(payload),
      usesTools: Boolean(input.tools?.length),
      stream,
      hasMedia: input.messages.some(
        message =>
          Array.isArray(message.content) &&
          message.content.some(
            part =>
              (part as {type?: string}).type === 'image' ||
              (part as {type?: string}).type === 'file',
          ),
      ),
      ...(input.maxOutputTokens !== undefined
        ? {maxOutputTokens: input.maxOutputTokens}
        : {}),
      ...(input.preResolvedPlan
        ? {preResolvedPlan: input.preResolvedPlan}
        : {}),
    });

    const deadlineMs = Math.min(
      input.timeoutMs ?? Number.MAX_SAFE_INTEGER,
      plan.deadlineMs ?? 120_000,
    );
    return {dispatch, plan, deadlineMs};
  }

  private async resolvePlan(
    input: Parameters<GatewayBusinessBridge['resolveDispatchPlan']>[0] & {
      preResolvedPlan?: GatewayDispatchPlan;
    },
  ): Promise<GatewayDispatchPlan> {
    let plan = input.preResolvedPlan;
    if (!this.repository && plan?.candidates.some(c => c.textDriver)) {
      throw new AgentError(
        'provider_pre_send_failed',
        'Durable dispatch repository unavailable',
        503,
      );
    }
    if (!plan && this.businessBridge) {
      try {
        plan = await this.businessBridge.resolveDispatchPlan(input);
      } catch (error) {
        // A lost response may hide a committed hold. Only close a text
        // reservation on a definitive denial from the business service.
        if (input.capability === 'text' && error instanceof BusinessHttpError) {
          if (error.status === 403) {
            await this.repository?.rejectBeforeDispatch(
              input.dispatchId,
              'dispatch_forbidden',
            );
          } else if (
            error.status === 402 &&
            error.problemCode === 'insufficient_funds'
          ) {
            await this.repository?.rejectBeforeDispatch(
              input.dispatchId,
              'insufficient_funds',
            );
            throw new AgentError(
              'insufficient_funds',
              gatewayFailureMessage(error),
            );
          }
        }
        throw error;
      }
    }

    if (!plan || plan.candidates.length === 0) {
      throw new AgentError(
        'no_healthy_channel',
        `No dispatch plan candidates resolved for ${input.modelKey}`,
        503,
      );
    }
    if (
      plan.candidates.some(c => c.textDriver) &&
      (!this.repository || plan.freezeId !== input.dispatchId)
    ) {
      throw new AgentError(
        'idempotency_conflict',
        'Mismatched dispatch plan',
        409,
      );
    }
    if (this.repository) {
      await this.repository.attachDispatchPlan(input.dispatchId, {
        modelReleaseId: plan.modelReleaseId,
        freezeId: plan.freezeId,
        ...(plan.grant ? {grant: plan.grant} : {}),
      });
    }
    return plan;
  }

  private async prepareAttempt(
    dispatchId: string,
    attemptNo: number,
    candidate: GatewayCandidateChannel,
  ): Promise<string> {
    if (!this.repository) {
      return randomUUID();
    }
    const attempt = await this.repository.createPreparedAttempt({
      ...((attemptNo === 1 || candidate.memberReleaseId) &&
      candidate.authorizedAttemptId
        ? {attemptId: candidate.authorizedAttemptId}
        : {}),
      dispatchId,
      attemptNo,
      candidate,
    });
    return attempt.id;
  }

  private async markDispatched(attemptId: string): Promise<void> {
    if (!this.repository) return;
    if (!(await this.repository.markAttemptDispatched(attemptId))) {
      throw new AgentError(
        'idempotency_conflict',
        'The attempt is no longer prepared',
        409,
      );
    }
  }

  private async settleAndFinalize(input: {
    firstContentMs?: number;
    identity: GatewayTextInput['identity'];
    dispatchId: string;
    attemptId: string;
    freezeId: string;
    candidate: GatewayCandidateChannel;
    attemptStatus: GatewayAttemptStatus;
    dispatchStatus:
      'dispatching' | 'succeeded' | 'failed' | 'unknown' | 'cancelled';
    providerRequestId?: string;
    finishReason?: string;
    errorCode?: string;
    usage: GatewayNormalizedUsage;
    rawUsage: Record<string, unknown>;
    terminalDispatch: boolean;
    skipBridgeSettlement?: boolean;
    provenPreSendFailure?: boolean;
  }): Promise<GatewaySettlementStatus> {
    const needsReconciliation =
      input.attemptStatus === 'unknown' ||
      (input.attemptStatus === 'succeeded' && input.usage.source === 'missing');

    const bridge =
      input.terminalDispatch && !input.skipBridgeSettlement
        ? this.businessBridge
        : undefined;
    const status = input.provenPreSendFailure
      ? 'failed_pre_send'
      : input.attemptStatus;
    const settlementStatus: GatewaySettlementStatus = needsReconciliation
      ? 'reconciliation_required'
      : 'pending';

    if (this.repository) {
      await this.repository.finalizeAttempt({
        ...(input.firstContentMs === undefined
          ? {}
          : {firstContentMs: input.firstContentMs}),
        dispatchId: input.dispatchId,
        attemptId: input.attemptId,
        attemptStatus: input.attemptStatus,
        dispatchStatus: input.dispatchStatus,
        settlementStatus,
        ...(input.providerRequestId
          ? {providerRequestId: input.providerRequestId}
          : {}),
        ...(input.finishReason ? {finishReason: input.finishReason} : {}),
        rawUsage: input.rawUsage,
        normalizedUsage: input.usage,
        ...(input.errorCode ? {errorCode: input.errorCode} : {}),
        terminalDispatch: input.terminalDispatch,
        ...(bridge ? {pendingReport: status} : {}),
      });
    }

    if (!bridge) return settlementStatus;
    return reportDispatch(bridge, this.repository, {
      identity: input.identity,
      dispatchId: input.dispatchId,
      attemptId: input.attemptId,
      freezeId: input.freezeId,
      channelId: input.candidate.channelId,
      ...(input.candidate.memberReleaseId &&
      input.candidate.routeId &&
      input.candidate.purchaseVersionId
        ? {
            routeId: input.candidate.routeId,
            purchaseVersionId: input.candidate.purchaseVersionId,
          }
        : {}),
      credentialVersion: input.candidate.credentialVersion,
      purchaseRevision: input.candidate.purchaseRevision,
      ...(input.providerRequestId
        ? {providerRequestId: input.providerRequestId}
        : {}),
      status,
      ...(input.finishReason ? {finishReason: input.finishReason} : {}),
      ...(input.errorCode ? {errorCode: input.errorCode} : {}),
      usage: input.usage,
      rawUsage: input.rawUsage,
    });
  }
}
