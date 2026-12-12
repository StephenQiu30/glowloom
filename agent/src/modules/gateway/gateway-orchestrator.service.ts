import { status as grpcStatus } from '@grpc/grpc-js';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  embedMany,
  generateText,
  jsonSchema,
  streamText,
  tool,
  type ToolSet,
} from 'ai';
import { createHash, randomUUID } from 'node:crypto';
import type {
  GatewayAttemptStatus,
  GatewaySettlementStatus,
} from './dispatch-status.types.js';
import { AgentError } from '../../common/errors/agent.errors.js';
import { ReasoningPolicyService } from '../reasoning/reasoning-policy.service.js';
import type { ReasoningEffort } from '../reasoning/reasoning.types.js';
import { GatewayDispatchRepository } from './gateway-dispatch.repository.js';
import {
  GATEWAY_BUSINESS_BRIDGE_TOKEN,
  type GatewayBusinessBridge,
  type GatewayCandidateChannel,
  type GatewayDispatchPlan,
  type GatewayEmbeddingInput,
  type GatewayEmbeddingResult,
  type GatewayProjectEmbeddingPlanInput,
  type GatewayNormalizedUsage,
  type GatewayProviderProtocol,
  type GatewayStreamFrameEvent,
  type GatewayTextInput,
  type GatewayTextResult,
  type GatewayToolCallResult,
  type GatewayToolSpec,
  type RouteFailureCategory,
} from './gateway.types.js';
import { ProviderFactoryService } from './provider-factory.service.js';
import { RouteSelectorService } from './route-selector.service.js';
import { UsageNormalizerService } from './usage-normalizer.service.js';

const MAX_SAFE_FALLBACK_ATTEMPTS = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function mapProtocolForReasoning(
  protocol: GatewayProviderProtocol,
):
  'openai' | 'openai-responses' | 'anthropic' | 'google' | 'openai-compatible' {
  if (protocol === 'openai-chat') return 'openai';
  if (protocol === 'ark-embedding') {
    throw new AgentError(
      'invalid_request',
      'Ark embedding channels cannot serve text generation',
      400,
    );
  }
  return protocol;
}

function buildAiSdkTools(
  specs: readonly GatewayToolSpec[] | undefined,
): ToolSet | undefined {
  if (!specs || specs.length === 0) return undefined;
  const tools: ToolSet = {};
  for (const spec of specs) {
    tools[spec.name] = tool({
      ...(spec.description ? { description: spec.description } : {}),
      inputSchema: jsonSchema(spec.inputSchema),
    });
  }
  return tools;
}

const PRE_SEND_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function isPreSendNetworkError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();
  let depth = 0;

  while (queue.length > 0 && depth < 12) {
    depth += 1;
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);

    const record = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    if (
      typeof record.code === 'string' &&
      PRE_SEND_ERROR_CODES.has(record.code)
    ) {
      return true;
    }
    if (typeof record.message === 'string') {
      const msg = record.message.toLowerCase();
      if (
        msg.includes('blocked private/reserved') ||
        msg.includes('blocked non-public') ||
        msg.includes('blocked dns resolution') ||
        msg.includes('must use https') ||
        msg.includes('econnrefused') ||
        msg.includes('enotfound')
      ) {
        return true;
      }
    }
    if (record.cause !== undefined) {
      queue.push(record.cause);
    }
    if (Array.isArray(record.errors)) {
      for (const nested of record.errors) {
        queue.push(nested);
      }
    }
  }
  return false;
}

function classifyFailure(error: unknown): {
  category: RouteFailureCategory;
  errorCode: string;
  retryAfterMs?: number;
  definitelyPreSend: boolean;
} {
  if (error instanceof Error && error.name === 'AbortError') {
    return {
      category: 'cancelled',
      errorCode: 'request_cancelled',
      definitelyPreSend: false,
    };
  }
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === 'number') {
    if (statusCode === 401 || statusCode === 403) {
      return {
        category: 'auth',
        errorCode: 'provider_auth_failed',
        definitelyPreSend: true,
      };
    }
    if (statusCode === 402) {
      return {
        category: 'quota_exhausted',
        errorCode: 'provider_quota_exhausted',
        definitelyPreSend: false,
      };
    }
    if (statusCode === 429) {
      return {
        category: 'rate_limit',
        errorCode: 'provider_rate_limited',
        definitelyPreSend: false,
      };
    }
    if (statusCode >= 400 && statusCode < 500) {
      return {
        category: 'bad_request',
        errorCode: `provider_http_${statusCode}`,
        definitelyPreSend: false,
      };
    }
    if (statusCode >= 500) {
      return {
        category: 'endpoint',
        errorCode: `provider_http_${statusCode}`,
        definitelyPreSend: false,
      };
    }
  }
  const preSend = isPreSendNetworkError(error);
  return {
    category: 'endpoint',
    errorCode: preSend ? 'provider_connect_failed' : 'provider_outcome_unknown',
    definitelyPreSend: preSend,
  };
}

/**
 * Unified Vercel AI SDK Runtime Gateway Orchestrator (Design 54).
 *
 * Enforces:
 * - Durable Prisma idempotency (`agent.gateway_dispatches`) & immutable attempts
 *   (`agent.gateway_attempts`) without holding DB transactions during network I/O;
 * - Strict `maxRetries: 0` on all Vercel AI SDK calls (single retry authority);
 * - At most 1 safe fallback attempt ONLY when pre-send failure is proven;
 *   post-send timeouts/mid-stream errors become `unknown` + `reconciliation_required`;
 * - Cross-provider CoT parameters via `ReasoningPolicyService`;
 * - Exact usage normalization & idempotent Go settlement (`SettleDispatch`).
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
    const inputHash = sha256Json({
      kind: 'text',
      modelKey: input.modelKey,
      systemPrompt: input.systemPrompt ?? '',
      messages: input.messages,
      tools: input.tools ?? [],
      maxOutputTokens: input.maxOutputTokens ?? null,
      temperature: input.temperature ?? null,
      reasoningEffort: input.reasoningEffort ?? 'none',
    });

    const dispatch = await this.claimDispatch(
      input.identity,
      input.requestId,
      input.idempotencyKey,
      inputHash,
      input.modelKey,
      'text',
    );
    const plan = await this.resolvePlan({
      identity: input.identity,
      dispatchId: dispatch.id,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      inputHash,
      modelKey: input.modelKey,
      capability: 'text',
      ...(input.maxOutputTokens !== undefined
        ? { maxOutputTokens: input.maxOutputTokens }
        : {}),
      ...(input.preResolvedPlan
        ? { preResolvedPlan: input.preResolvedPlan }
        : {}),
    });

    const excluded = new Set<string>();
    const deadlineMs = input.timeoutMs ?? plan.deadlineMs ?? 120_000;
    const deadlineAt = Date.now() + deadlineMs;
    const effort: ReasoningEffort = input.reasoningEffort ?? 'none';

    for (
      let attemptNo = 1;
      attemptNo <= MAX_SAFE_FALLBACK_ATTEMPTS;
      attemptNo += 1
    ) {
      const remainingMs = Math.max(1_000, deadlineAt - Date.now());
      const lease = await this.routeSelector.acquireRoute(
        plan.candidates,
        excluded,
        remainingMs,
      );
      if (!lease) {
        await this.closeUnroutedText(input, dispatch.id, plan);
        throw new AgentError(
          'no_healthy_channel',
          `No eligible model channel available for ${input.modelKey}`,
          503,
        );
      }

      const candidate = lease.candidate;
      excluded.add(candidate.channelId);
      const attemptId = await this.prepareAttempt(
        dispatch.id,
        attemptNo,
        candidate,
      );

      const deadlineSignal = AbortSignal.timeout(remainingMs);
      let dispatchedToNetwork = false;
      try {
        const model = this.providerFactory.createLanguageModel({
          candidate,
          identity: input.identity,
          timeoutMs: remainingMs,
          ...(input.reserveModelRequest
            ? { reserveModelRequest: input.reserveModelRequest }
            : {}),
        });
        const reasoning = this.reasoningPolicy.resolve({
          protocol: mapProtocolForReasoning(candidate.protocol),
          effort,
          ...(input.reasoningBudgetTokens !== undefined
            ? { budgetTokens: input.reasoningBudgetTokens }
            : {}),
        });
        const sdkTools = buildAiSdkTools(input.tools);

        await this.markDispatched(attemptId);
        dispatchedToNetwork = true;

        const maxOutputTokens = plan.maxOutputTokens ?? input.maxOutputTokens;
        const result = await generateText({
          model,
          ...(input.systemPrompt ? { system: input.systemPrompt } : {}),
          messages: input.messages,
          ...(sdkTools ? { tools: sdkTools } : {}),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
          ...(input.temperature !== undefined
            ? { temperature: input.temperature }
            : {}),
          ...(Object.keys(reasoning.providerOptions).length > 0
            ? {
                providerOptions: reasoning.providerOptions as NonNullable<
                  Parameters<typeof generateText>[0]['providerOptions']
                >,
              }
            : {}),
          maxRetries: 0,
          abortSignal: input.signal
            ? AbortSignal.any([input.signal, deadlineSignal])
            : deadlineSignal,
        });

        const { normalized, rawRecord } =
          this.usageNormalizer.normalizeLanguageUsage(
            result.totalUsage ?? result.usage,
            result.providerMetadata,
          );
        const providerRequestId = result.response?.id;
        const settlementStatus = await this.settleAndFinalize({
          identity: input.identity,
          dispatchId: dispatch.id,
          attemptId,
          freezeId: plan.freezeId,
          candidate,
          attemptStatus: 'succeeded',
          dispatchStatus: 'succeeded',
          ...(providerRequestId ? { providerRequestId } : {}),
          finishReason: String(result.finishReason ?? 'stop'),
          usage: normalized,
          rawUsage: rawRecord,
          terminalDispatch: true,
          skipBridgeSettlement: Boolean(input.preResolvedPlan),
        });

        const toolCalls: GatewayToolCallResult[] = (result.toolCalls ?? []).map(
          (tc) => ({
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            input:
              typeof tc.input === 'object' && tc.input !== null
                ? (tc.input as Record<string, unknown>)
                : {},
          }),
        );

        return {
          dispatchId: dispatch.id,
          attemptId,
          ...(providerRequestId ? { providerRequestId } : {}),
          text: result.text ?? '',
          reasoning: result.reasoningText ?? '',
          toolCalls,
          finishReason: String(result.finishReason ?? 'stop'),
          usage: normalized,
          rawUsage: rawRecord,
          settlementStatus,
        };
      } catch (error: unknown) {
        const failure = classifyFailure(error);
        // A local classification deadline is not evidence of an unhealthy provider.
        if (!(
          input.purpose === 'intent' &&
          failure.errorCode === 'provider_outcome_unknown' &&
          (deadlineSignal.aborted || Date.now() >= deadlineAt)
        ))
          await this.routeSelector.recordFailure(
            candidate,
            failure.category,
            failure.retryAfterMs,
          );

        const canSafeRetry =
          failure.definitelyPreSend &&
          attemptNo < MAX_SAFE_FALLBACK_ATTEMPTS &&
          Date.now() < deadlineAt;

        const attemptStatus: GatewayAttemptStatus = canSafeRetry
          ? 'failed'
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
          continue;
        }
        if (failure.definitelyPreSend) {
          throw new AgentError(
            'provider_pre_send_failed',
            `Upstream pre-send failure (${failure.errorCode})`,
            503,
            { cause: error },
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
    const inputHash = sha256Json({
      kind: 'stream_text',
      modelKey: input.modelKey,
      systemPrompt: input.systemPrompt ?? '',
      messages: input.messages,
      tools: input.tools ?? [],
      maxOutputTokens: input.maxOutputTokens ?? null,
      temperature: input.temperature ?? null,
      reasoningEffort: input.reasoningEffort ?? 'none',
    });

    const dispatch = await this.claimDispatch(
      input.identity,
      input.requestId,
      input.idempotencyKey,
      inputHash,
      input.modelKey,
      'stream_text',
    );
    const plan = await this.resolvePlan({
      identity: input.identity,
      dispatchId: dispatch.id,
      requestId: input.requestId,
      idempotencyKey: input.idempotencyKey,
      inputHash,
      modelKey: input.modelKey,
      capability: 'text',
      ...(input.maxOutputTokens !== undefined
        ? { maxOutputTokens: input.maxOutputTokens }
        : {}),
      ...(input.preResolvedPlan
        ? { preResolvedPlan: input.preResolvedPlan }
        : {}),
    });

    const deadlineMs = input.timeoutMs ?? plan.deadlineMs ?? 120_000;
    const lease = await this.routeSelector.acquireRoute(
      plan.candidates,
      new Set(),
      deadlineMs,
    );
    if (!lease) {
      await this.closeUnroutedText(input, dispatch.id, plan);
      throw new AgentError(
        'no_healthy_channel',
        `No eligible streaming channel available for ${input.modelKey}`,
        503,
      );
    }

    const candidate = lease.candidate;
    const attemptId = await this.prepareAttempt(dispatch.id, 1, candidate);
    let emittedAnyChunk = false;

    try {
      const model = this.providerFactory.createLanguageModel({
        candidate,
        identity: input.identity,
        timeoutMs: deadlineMs,
        ...(input.reserveModelRequest
          ? { reserveModelRequest: input.reserveModelRequest }
          : {}),
      });
      const reasoning = this.reasoningPolicy.resolve({
        protocol: mapProtocolForReasoning(candidate.protocol),
        effort: input.reasoningEffort ?? 'none',
        ...(input.reasoningBudgetTokens !== undefined
          ? { budgetTokens: input.reasoningBudgetTokens }
          : {}),
      });
      const sdkTools = buildAiSdkTools(input.tools);

      await this.markDispatched(attemptId);

      const maxOutputTokens = plan.maxOutputTokens ?? input.maxOutputTokens;
      const stream = streamText({
        model,
        ...(input.systemPrompt ? { system: input.systemPrompt } : {}),
        messages: input.messages,
        ...(sdkTools ? { tools: sdkTools } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(input.temperature !== undefined
          ? { temperature: input.temperature }
          : {}),
        ...(Object.keys(reasoning.providerOptions).length > 0
          ? {
              providerOptions: reasoning.providerOptions as NonNullable<
                Parameters<typeof streamText>[0]['providerOptions']
              >,
            }
          : {}),
        maxRetries: 0,
        abortSignal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(deadlineMs)])
          : AbortSignal.timeout(deadlineMs),
      });

      for await (const part of stream.fullStream) {
        if (part.type === 'text-delta') {
          emittedAnyChunk = true;
          yield {
            dispatchId: dispatch.id,
            attemptId,
            frameType: 'text_delta',
            textDelta: part.text,
          };
        } else if (part.type === 'reasoning-delta') {
          emittedAnyChunk = true;
          yield {
            dispatchId: dispatch.id,
            attemptId,
            frameType: 'reasoning_delta',
            reasoningDelta: part.text,
          };
        } else if (part.type === 'tool-call') {
          emittedAnyChunk = true;
          yield {
            dispatchId: dispatch.id,
            attemptId,
            frameType: 'tool_call',
            toolCall: {
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              input:
                typeof part.input === 'object' && part.input !== null
                  ? (part.input as Record<string, unknown>)
                  : {},
            },
          };
        } else if (part.type === 'error') {
          throw part.error instanceof Error
            ? part.error
            : new Error(String(part.error));
        }
      }

      const [usageRaw, responseMeta, finishReason, providerMetadata] =
        await Promise.all([
          stream.totalUsage,
          stream.response,
          stream.finishReason,
          stream.providerMetadata,
        ]);
      const { normalized, rawRecord } =
        this.usageNormalizer.normalizeLanguageUsage(usageRaw, providerMetadata);
      const providerRequestId = responseMeta?.id;
      const settlementStatus = await this.settleAndFinalize({
        identity: input.identity,
        dispatchId: dispatch.id,
        attemptId,
        freezeId: plan.freezeId,
        candidate,
        attemptStatus: 'succeeded',
        dispatchStatus: 'succeeded',
        ...(providerRequestId ? { providerRequestId } : {}),
        finishReason: String(finishReason ?? 'stop'),
        usage: normalized,
        rawUsage: rawRecord,
        terminalDispatch: true,
        skipBridgeSettlement: Boolean(input.preResolvedPlan),
      });

      yield {
        dispatchId: dispatch.id,
        attemptId,
        frameType: 'finish',
        finishReason: String(finishReason ?? 'stop'),
        ...(providerRequestId ? { providerRequestId } : {}),
        usage: normalized,
        rawUsage: rawRecord,
        settlementStatus,
      };
    } catch (error: unknown) {
      const failure = classifyFailure(error);
      await this.routeSelector.recordFailure(
        candidate,
        failure.category,
        failure.retryAfterMs,
      );
      const attemptStatus: GatewayAttemptStatus = emittedAnyChunk
        ? 'unknown'
        : failure.category === 'cancelled'
          ? 'cancelled'
          : failure.definitelyPreSend
            ? 'failed'
            : 'unknown';

      const settlementStatus = await this.settleAndFinalize({
        identity: input.identity,
        dispatchId: dispatch.id,
        attemptId,
        freezeId: plan.freezeId,
        candidate,
        attemptStatus,
        dispatchStatus:
          attemptStatus === 'unknown'
            ? 'unknown'
            : attemptStatus === 'cancelled'
              ? 'cancelled'
              : 'failed',
        errorCode: failure.errorCode,
        usage: this.usageNormalizer.missingUsage(),
        rawUsage: {},
        terminalDispatch: true,
        skipBridgeSettlement: Boolean(input.preResolvedPlan),
        provenPreSendFailure: !emittedAnyChunk && failure.definitelyPreSend,
      });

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
    } finally {
      await lease.release();
    }
  }

  async generateEmbedding(
    input: GatewayEmbeddingInput,
  ): Promise<GatewayEmbeddingResult> {
    const projectText = input.projectEvidence ? input.values[0] : undefined;
    if (input.projectEvidence) {
      if (
        input.preResolvedPlan ||
        input.values.length !== 1 ||
        !projectText?.trim() ||
        !input.identity.projectId
      ) {
        throw new AgentError(
          'invalid_request',
          'Project evidence embeddings require one value and a live project billing context',
          400,
        );
      }
      if (
        (input.projectEvidence.purpose === 'document' &&
          !input.projectEvidence.sourceReference) ||
        (input.projectEvidence.purpose === 'query' &&
          input.projectEvidence.sourceReference)
      ) {
        throw new AgentError(
          'invalid_request',
          'Project evidence source references must match the embedding purpose',
          400,
        );
      }
      if (
        !this.businessBridge?.resolveProjectEvidenceEmbeddingPlan ||
        !this.businessBridge.settleProjectEvidenceEmbedding
      ) {
        throw new AgentError(
          'no_healthy_channel',
          'Project evidence embedding requires the Go project budget bridge',
          503,
        );
      }
    }

    const inputHash = sha256Json({
      kind: 'embedding',
      modelKey: input.modelKey,
      values: input.values,
      ...(input.projectEvidence
        ? {
            project: [
              input.identity.projectId,
              input.identity.actorId,
              input.projectEvidence.modelReleaseId,
              input.projectEvidence.profile,
              input.projectEvidence.purpose,
              input.projectEvidence.sourceReference,
            ],
          }
        : {}),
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
        ? { preResolvedPlan: input.preResolvedPlan }
        : {}),
      ...(input.projectEvidence
        ? {
            projectEvidence: {
              identity: input.identity,
              dispatchId: dispatch.id,
              requestId: input.requestId,
              idempotencyKey: input.idempotencyKey,
              inputHash,
              modelKey: input.modelKey,
              text: projectText ?? '',
              projectEvidence: input.projectEvidence,
            },
          }
        : {}),
    });

    if (input.projectEvidence && plan.settledEmbedding) {
      return {
        dispatchId: plan.freezeId,
        attemptId: plan.projectAttemptId ?? '',
        embeddings: [plan.settledEmbedding.vector],
        usage: plan.settledEmbedding.usage,
        settlementStatus: 'settled',
      };
    }
    if (input.projectEvidence && !plan.projectAttemptId) {
      const saved = await this.repository?.readProjectEmbeddingOutcome(
        dispatch.id,
        plan.freezeId,
      );
      if (!saved || !this.businessBridge?.settleProjectEvidenceEmbedding) {
        throw new AgentError(
          'no_healthy_channel',
          'No replayable project embedding outcome',
          503,
        );
      }
      const settled = await this.businessBridge.settleProjectEvidenceEmbedding({
        ...saved,
        identity: input.identity,
        freezeId: plan.freezeId,
        dispatchId: plan.freezeId,
        rawUsage: {},
        status: 'succeeded',
      });
      await this.repository?.updateSettlementStatus(
        dispatch.id,
        settled.settlementStatus,
      );
      return {
        dispatchId: plan.freezeId,
        attemptId: saved.attemptId,
        providerRequestId: saved.providerRequestId,
        embeddings: [saved.vector],
        usage: saved.usage,
        settlementStatus: settled.settlementStatus,
      };
    }

    const deadlineMs = input.timeoutMs ?? plan.deadlineMs ?? 60_000;
    // Go already holds quota for the single frozen project route; do not
    // pick a second route or reserve an independent Agent quota slot.
    const frozenCandidate = plan.candidates[0];
    const lease = input.projectEvidence
      ? plan.candidates.length === 1 && frozenCandidate
        ? { candidate: frozenCandidate, release: async () => {} }
        : undefined
      : await this.routeSelector.acquireRoute(
          plan.candidates,
          new Set(),
          deadlineMs,
        );
    if (!lease) {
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
      plan.projectAttemptId,
    ).catch(async (error: unknown) => {
      await lease.release();
      throw error;
    });
    let enteredProvider = false;
    let knownOutcome = false;
    let claimLost = false;

    try {
      const model = this.providerFactory.createEmbeddingModel({
        candidate,
        timeoutMs: deadlineMs,
        ...(plan.embeddingDimensions !== undefined
          ? { embeddingDimensions: plan.embeddingDimensions }
          : {}),
        ...(plan.maxInputTokens !== undefined
          ? { maxInputTokens: plan.maxInputTokens }
          : {}),
        ...(plan.embeddingInstruction
          ? { embeddingInstruction: plan.embeddingInstruction }
          : {}),
      });
      if (input.projectEvidence && this.repository) {
        if (!(await this.repository.markAttemptDispatched(attemptId))) {
          claimLost = true; // Do not finalize a send owned by another execution.
          throw new AgentError(
            'no_healthy_channel',
            'Project embedding attempt no longer sendable',
            503,
          );
        }
      } else {
        await this.markDispatched(attemptId);
      }
      enteredProvider = true;
      const result = await embedMany({
        model,
        values: [...input.values],
        maxRetries: 0,
        abortSignal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(deadlineMs)])
          : AbortSignal.timeout(deadlineMs),
      });

      const { normalized, rawRecord } =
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
        ? { ...rawRecord, providerUsage }
        : rawRecord;
      knownOutcome = true;
      const settlementStatus = await this.settleAndFinalize({
        ...(input.projectEvidence && result.embeddings[0]
          ? { embeddingVector: result.embeddings[0] }
          : {}),
        identity: input.identity,
        dispatchId: dispatch.id,
        attemptId,
        freezeId: plan.freezeId,
        candidate,
        attemptStatus: 'succeeded',
        dispatchStatus: 'succeeded',
        ...(providerRequestId ? { providerRequestId } : {}),
        finishReason: 'stop',
        usage: normalized,
        rawUsage: settlementRawUsage,
        terminalDispatch: true,
        skipBridgeSettlement: Boolean(input.preResolvedPlan),
        ...(input.projectEvidence ? { projectEvidence: true } : {}),
      });

      return {
        dispatchId: dispatch.id,
        attemptId,
        ...(providerRequestId ? { providerRequestId } : {}),
        embeddings: result.embeddings,
        usage: normalized,
        settlementStatus,
      };
    } catch (error: unknown) {
      if (claimLost || (input.projectEvidence && knownOutcome)) throw error;
      const failure = classifyFailure(error);
      const provenPreSendFailure = input.projectEvidence
        ? !enteredProvider || isPreSendNetworkError(error)
        : failure.definitelyPreSend;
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
        ...(input.projectEvidence ? { projectEvidence: true } : {}),
        provenPreSendFailure,
      });
      if (provenPreSendFailure) {
        throw new AgentError(
          'provider_pre_send_failed',
          `Upstream embedding pre-send failure (${failure.errorCode})`,
          503,
          { cause: error },
        );
      }
      throw error;
    } finally {
      await lease.release();
    }
  }

  private async closeUnroutedText(
    input: GatewayTextInput,
    dispatchId: string,
    plan: GatewayDispatchPlan,
  ) {
    // No route was acquired. Previous fallback attempts, if any, were proven pre-send.
    const settlement =
      input.preResolvedPlan || !this.businessBridge
        ? 'pending'
        : 'reconciliation_required';
    await this.repository?.failUnrouted(dispatchId, settlement);
    if (input.preResolvedPlan || !this.businessBridge) return;
    const result = await this.businessBridge
      .settleDispatch({
        identity: input.identity,
        dispatchId,
        freezeId: plan.freezeId,
        attemptId: '',
        channelId: '',
        credentialVersion: '',
        purchaseRevision: '0',
        status: 'failed_pre_send',
        errorCode: 'no_healthy_channel',
        usage: this.usageNormalizer.missingUsage(),
        rawUsage: {},
      })
      .catch(() => undefined);
    if (result)
      await this.repository?.updateSettlementStatus(
        dispatchId,
        result.settlementStatus,
      );
  }

  private async claimDispatch(
    identity: GatewayTextInput['identity'],
    requestId: string,
    idempotencyKey: string,
    inputHash: string,
    modelKey: string,
    protocol: string,
  ): Promise<{ id: string }> {
    if (!this.repository) {
      return { id: randomUUID() };
    }
    const { record, deduplicated } = await this.repository.claimOrGetDispatch({
      identity,
      requestId,
      idempotencyKey,
      inputHash,
      modelKey,
      protocol,
    });
    if (deduplicated && protocol !== 'embedding')
      throw new AgentError(
        'idempotency_conflict',
        'Text dispatch already claimed',
        409,
      );
    return { id: record.id };
  }

  private async resolvePlan(input: {
    identity: GatewayTextInput['identity'];
    dispatchId: string;
    requestId: string;
    idempotencyKey: string;
    inputHash: string;
    modelKey: string;
    capability: 'text' | 'embedding';
    maxOutputTokens?: number;
    preResolvedPlan?: GatewayDispatchPlan;
    projectEvidence?: GatewayProjectEmbeddingPlanInput;
  }): Promise<GatewayDispatchPlan> {
    let plan = input.preResolvedPlan;
    if (!plan && input.projectEvidence) {
      const resolveProjectPlan =
        this.businessBridge?.resolveProjectEvidenceEmbeddingPlan;
      if (!resolveProjectPlan) {
        throw new AgentError(
          'no_healthy_channel',
          'Project evidence embedding requires the Go project policy bridge',
          503,
        );
      }
      plan = await resolveProjectPlan(input.projectEvidence);
    } else if (!plan && this.businessBridge) {
      try {
        plan = await this.businessBridge.resolveDispatchPlan({
          identity: input.identity,
          dispatchId: input.dispatchId,
          requestId: input.requestId,
          idempotencyKey: input.idempotencyKey,
          inputHash: input.inputHash,
          modelKey: input.modelKey,
          capability: input.capability,
          ...(input.maxOutputTokens !== undefined
            ? { maxOutputTokens: input.maxOutputTokens }
            : {}),
        });
      } catch (error) {
        // A transport failure may hide a committed hold. Only a definitive
        // authorization rejection can close the local dispatch here.
        if (
          input.capability === 'text' &&
          isRecord(error) &&
          error.code === grpcStatus.PERMISSION_DENIED
        ) {
          await this.repository?.rejectBeforeDispatch(input.dispatchId);
        }
        throw error;
      }
    }

    if (
      input.projectEvidence &&
      plan?.modelReleaseId !==
        input.projectEvidence.projectEvidence.modelReleaseId
    ) {
      throw new AgentError(
        'invalid_request',
        'Project embedding plan does not match the authorized model release',
        409,
      );
    }
    if (
      !plan ||
      (plan.candidates.length === 0 &&
        !(input.projectEvidence && plan.projectState))
    ) {
      throw new AgentError(
        'no_healthy_channel',
        `No dispatch plan candidates resolved for ${input.modelKey}`,
        503,
      );
    }
    if (this.repository && (!input.projectEvidence || plan.projectAttemptId)) {
      await this.repository.attachDispatchPlan(input.dispatchId, {
        modelReleaseId: plan.modelReleaseId,
        freezeId: plan.freezeId,
      });
    }
    return plan;
  }

  private async prepareAttempt(
    dispatchId: string,
    attemptNo: number,
    candidate: GatewayCandidateChannel,
    attemptId?: string,
  ): Promise<string> {
    if (!this.repository) {
      return attemptId ?? randomUUID();
    }
    const attempt = await this.repository.createPreparedAttempt({
      dispatchId,
      attemptNo,
      candidate,
      ...(attemptId ? { attemptId } : {}),
    });
    return attempt.id;
  }

  private async markDispatched(attemptId: string): Promise<void> {
    if (!this.repository) return;
    await this.repository.markAttemptDispatched(attemptId);
  }

  private async settleAndFinalize(input: {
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
    projectEvidence?: boolean;
    embeddingVector?: number[];
    skipBridgeSettlement?: boolean;
    provenPreSendFailure?: boolean;
  }): Promise<GatewaySettlementStatus> {
    const needsReconciliation =
      input.attemptStatus === 'unknown' ||
      (input.attemptStatus === 'succeeded' && input.usage.source === 'missing');

    let settlementStatus: GatewaySettlementStatus = needsReconciliation
      ? 'reconciliation_required'
      : 'pending';

    if (this.repository) {
      await this.repository.finalizeAttempt({
        dispatchId: input.dispatchId,
        attemptId: input.attemptId,
        attemptStatus: input.attemptStatus,
        dispatchStatus: input.dispatchStatus,
        settlementStatus,
        ...(input.providerRequestId
          ? { providerRequestId: input.providerRequestId }
          : {}),
        ...(input.finishReason ? { finishReason: input.finishReason } : {}),
        rawUsage: input.rawUsage,
        normalizedUsage: input.usage,
        ...(input.embeddingVector
          ? { embeddingVector: input.embeddingVector }
          : {}),
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        terminalDispatch: input.terminalDispatch,
      });
    }

    if (
      this.businessBridge &&
      input.terminalDispatch &&
      !input.skipBridgeSettlement
    ) {
      try {
        const settlementInput = {
          identity: input.identity,
          dispatchId: input.dispatchId,
          attemptId: input.attemptId,
          freezeId: input.freezeId,
          channelId: input.candidate.channelId,
          credentialVersion: input.candidate.credentialVersion,
          purchaseRevision: input.candidate.purchaseRevision,
          ...(input.providerRequestId
            ? { providerRequestId: input.providerRequestId }
            : {}),
          status: input.provenPreSendFailure
            ? ('failed_pre_send' as const)
            : input.attemptStatus,
          ...(input.finishReason ? { finishReason: input.finishReason } : {}),
          ...(input.errorCode ? { errorCode: input.errorCode } : {}),
          usage: input.usage,
          rawUsage: input.rawUsage,
        };
        const settled = input.projectEvidence
          ? await this.businessBridge.settleProjectEvidenceEmbedding?.({
              ...settlementInput,
              ...(input.embeddingVector
                ? { vector: input.embeddingVector }
                : {}),
            })
          : await this.businessBridge.settleDispatch(settlementInput);
        if (!settled) {
          throw new Error('Project embedding settlement bridge unavailable');
        }
        settlementStatus = needsReconciliation
          ? 'reconciliation_required'
          : settled.settlementStatus;
        if (this.repository) {
          await this.repository.updateSettlementStatus(
            input.dispatchId,
            settlementStatus,
          );
        }
      } catch {
        settlementStatus = 'reconciliation_required';
        if (this.repository) {
          await this.repository.updateSettlementStatus(
            input.dispatchId,
            settlementStatus,
          );
        }
      }
    }

    return settlementStatus;
  }
}
