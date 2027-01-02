import {AgentError} from '@/common/errors/agent.errors.js';
import type {ScriptResponseProfile} from '@/common/script-output.contracts.js';
import {randomUUID} from 'node:crypto';
import type {StreamFn} from '@/modules/pi/pi-runtime.types.js';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import {
  piStepIdentity,
  runIdentifier,
} from '@/infrastructure/identity/run-identifier.helper.js';
import {gatewayFailureMessage} from '@/modules/gateway/gateway-failure.helper.js';
import {piAnswerUsage} from '@/modules/gateway/usage-normalizer.service.js';
import type {
  GatewayDispatchIdentity,
  GatewayNormalizedUsage,
  GatewayOrchestratorLike,
  GatewayToolSpec,
} from '@/modules/gateway/gateway.types.js';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';

export function assistantMessage(model: Model<string>): AssistantMessage {
  return {
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    content: [],
    stopReason: 'stop',
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
    },
  };
}

export interface PiGatewayBinding {
  responseProfile?: ScriptResponseProfile;
  reviewLabels?: () => string[];
  identity: GatewayDispatchIdentity;
  modelKey: string;
  runId: string;
  delegationId?: string;
  resumeId?: string;
  stepMs: number;
  chunkMs?: number;
  streaming?: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
  maxOutputTokens?: number;
  reserveModelRequest?: () => Promise<{
    allowed: boolean;
    used: number;
    max: number;
  }>;
}

function pushOrchestratorError(
  eventStream: ReturnType<typeof createAssistantMessageEventStream>,
  descriptor: Model<string>,
  error: unknown,
  signal?: AbortSignal,
): void {
  const aborted =
    Boolean(signal?.aborted) ||
    (error instanceof Error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError'));
  const message = assistantMessage(descriptor);
  message.stopReason = aborted ? 'aborted' : 'error';
  message.errorMessage = gatewayFailureMessage(error);
  eventStream.push({
    type: 'error',
    reason: aborted ? 'aborted' : 'error',
    error: message,
  });
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function piModelFromKey(modelKey: string): Model<'glowloom-gateway'> {
  return {
    id: modelKey,
    name: modelKey,
    api: 'glowloom-gateway',
    provider: 'glowloom-orchestrator',
    baseUrl: '',
    reasoning: true,
    input: ['text'],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 0,
    maxTokens: 0,
  };
}

/**
 * Bridges the standalone Agent `GatewayOrchestratorService` directly into Pi's
 * `StreamFn` contract (Design 48 §4.4 & Design 54).
 *
 * Ensures every Pi reasoning step flows through durable Prisma idempotency,
 * unified route selection / failover (`maxRetries: 0`), reasoning policy
 * mapping, and exact `SettleDispatch` usage metering.
 */
export function createOrchestratorStreamFn(
  orchestrator: Pick<GatewayOrchestratorLike, 'generateText' | 'streamText'>,
  binding: PiGatewayBinding,
): StreamFn {
  let stepSeq = 0;

  return async (descriptor, transcript, options) => {
    const eventStream = createAssistantMessageEventStream();
    const timeout = AbortSignal.timeout(binding.stepMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;

    if (signal.aborted) {
      pushOrchestratorError(
        eventStream,
        descriptor,
        signal.reason ?? new Error('Aborted'),
        signal,
      );
      return eventStream;
    }

    stepSeq += 1;
    let nativeMessage: AssistantMessage | undefined;
    let commonInput: Parameters<GatewayOrchestratorLike['generateText']>[0];
    try {
      const systemPrompt = getCurrentSystemPrompt(transcript.messages);
      const tools: GatewayToolSpec[] = getCurrentTools(transcript.messages).map(
        tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters as Record<string, unknown>,
        }),
      );
      const messages = transcript.messages.filter(m => m.role !== 'system');
      const {requestLabel, idempotencyKey} = piStepIdentity(
        binding.runId,
        stepSeq,
        binding,
      );
      const requestId = UUID_RE.test(binding.runId)
        ? runIdentifier(binding.runId, requestLabel)
        : randomUUID();

      const labels =
        !tools.length && binding.responseProfile === 'review_findings_v1'
          ? binding.reviewLabels?.()
          : undefined;
      commonInput = {
        onAssistantMessage: message => {
          nativeMessage = message;
        },
        identity: binding.identity,
        requestId,
        idempotencyKey,
        modelKey: binding.modelKey,
        ...(systemPrompt ? {systemPrompt} : {}),
        messages,
        ...(tools.length > 0 ? {tools} : {}),
        ...(!tools.length && binding.responseProfile
          ? {
              sampling: {
                responseProfile: binding.responseProfile,
                ...(labels?.length ? {reviewLabels: labels} : {}),
              },
            }
          : {}),
        ...(binding.maxOutputTokens !== undefined
          ? {maxOutputTokens: binding.maxOutputTokens}
          : {}),
        ...(binding.reasoningEffort
          ? {reasoningEffort: binding.reasoningEffort}
          : {}),
        ...(binding.reasoningBudgetTokens !== undefined
          ? {reasoningBudgetTokens: binding.reasoningBudgetTokens}
          : {}),
        timeoutMs: binding.stepMs,
        signal,
        ...(binding.reserveModelRequest
          ? {reserveModelRequest: binding.reserveModelRequest}
          : {}),
      };
    } catch (error: unknown) {
      pushOrchestratorError(eventStream, descriptor, error, signal);
      return eventStream;
    }

    const idle = new AbortController();
    const requestSignal = AbortSignal.any([signal, idle.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimer = () => {
      if (!binding.streaming || !binding.chunkMs || binding.chunkMs < 1) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => idle.abort(new Error('Model stream chunk timeout')),
        binding.chunkMs,
      );
    };
    void (async () => {
      try {
        let finish: string | undefined;
        let receipt: GatewayNormalizedUsage | undefined;
        if (binding.streaming) {
          armTimer();
          for await (const frame of orchestrator.streamText({
            ...commonInput,
            signal: requestSignal,
            onPiProgress: event => {
              if (requestSignal.aborted) return;
              armTimer();
              eventStream.push(event);
            },
          })) {
            if (frame.frameType === 'error') {
              if (frame.errorCode === 'provider_pre_send_failed')
                throw new AgentError(frame.errorCode, 'Model request not sent');
              throw new Error(
                frame.errorMessage || frame.errorCode || 'Gateway stream error',
              );
            }
            if (frame.frameType === 'finish') {
              finish = frame.finishReason;
              receipt = frame.usage;
            }
          }
        } else {
          const result = await orchestrator.generateText(commonInput);
          finish = result.finishReason;
          receipt = result.usage;
        }
        requestSignal.throwIfAborted();
        const message = nativeMessage;
        if (!message || !finish) throw new Error('missing_gateway_finish');
        const reason = message.stopReason;
        if (
          reason === 'pending' ||
          reason === 'error' ||
          reason === 'aborted' ||
          finish !== (reason === 'toolUse' ? 'tool-calls' : reason)
        )
          throw new Error('invalid_gateway_finish');
        const calls = message.content.filter(part => part.type === 'toolCall');
        // Never promote "stop" to a write. Pi rejects every truncated tool
        // batch itself and returns a length receipt without executing it.
        if (
          (reason === 'stop' && calls.length) ||
          (reason === 'toolUse' &&
            (!calls.length ||
              calls.some(
                call =>
                  !call.id ||
                  !call.name ||
                  !call.arguments ||
                  typeof call.arguments !== 'object' ||
                  Array.isArray(call.arguments),
              ) ||
              new Set(calls.map(call => call.id)).size !== calls.length))
        )
          throw new Error('Model tool arguments are incomplete or ambiguous');
        eventStream.push({
          type: 'done',
          reason,
          message: {
            ...message,
            usage: piAnswerUsage(receipt, message.usage.cost),
          },
        });
      } catch (error: unknown) {
        pushOrchestratorError(eventStream, descriptor, error, requestSignal);
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    return eventStream;
  };
}
