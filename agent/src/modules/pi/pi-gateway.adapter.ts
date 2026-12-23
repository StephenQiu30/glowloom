import {createHash, randomUUID} from 'node:crypto';
import type {StreamFn} from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Api,
  type AssistantMessage,
  type JsonObject,
  type Model,
  type ToolCall,
} from '@earendil-works/pi-ai';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import type {GatewayOrchestratorService} from '../gateway/gateway-orchestrator.service.js';
import type {
  GatewayDispatchIdentity,
  GatewayProviderConfig,
  GatewayToolSpec,
} from '../gateway/gateway.types.js';
import {
  buildPiModelForCandidate,
  streamPiProvider,
} from '../gateway/pi-ai-model.adapter.js';
import type {ReasoningEffort} from '../reasoning/reasoning.types.js';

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

export function createDirectPiStreamFn(
  config: GatewayProviderConfig,
  modelKey: string,
  stepMs: number,
  extraHeaders?: Record<string, string>,
): {descriptor: Model<Api>; streamFn: StreamFn} {
  const protocol =
    config.protocol === 'anthropic'
      ? 'anthropic'
      : config.protocol === 'google'
        ? 'google'
        : config.protocol === 'openai-responses'
          ? 'openai-responses'
          : 'openai-compatible';
  const baseUrl = `${config.businessOrigin.replace(/\/+$/, '')}/api/ai`;
  const descriptor = buildPiModelForCandidate({
    channelId: 'direct',
    providerId: 'glowloom-business',
    protocol,
    baseUrl,
    upstreamModelId: modelKey,
    apiKey: config.businessToken,
    credentialVersion: 'direct',
    purchaseRevision: '0',
    priority: 1,
    quotaGroupId: 'direct',
    maxConcurrency: 1,
    rpmLimit: 0,
    allowPrivateNetwork: true,
    ...(extraHeaders ? {extraHeaders} : {}),
  });
  const streamFn: StreamFn = (model, transcript, options) => {
    const timeout = AbortSignal.timeout(stepMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    const rawStream = streamPiProvider(model, transcript, {
      ...options,
      apiKey: config.businessToken,
      maxRetries: 0,
      ...(extraHeaders ? {headers: extraHeaders} : {}),
      signal,
    });
    const out = createAssistantMessageEventStream();
    void (async () => {
      try {
        for await (const event of rawStream) {
          if (
            event.type === 'done' &&
            event.reason !== 'toolUse' &&
            event.message.content.some(part => part.type === 'toolCall')
          ) {
            pushOrchestratorError(
              out,
              model,
              new Error(
                `Model returned tool calls with finish reason "${event.reason}" — tool arguments are incomplete or ambiguous`,
              ),
              signal,
            );
            return;
          }
          out.push(event);
        }
      } catch (error: unknown) {
        pushOrchestratorError(out, model, error, signal);
      } finally {
        out.end();
      }
    })();
    return out;
  };
  return {descriptor, streamFn};
}

export interface PiGatewayBinding {
  identity: GatewayDispatchIdentity;
  modelKey: string;
  runId: string;
  delegationId?: string;
  stepMs: number;
  chunkMs?: number;
  streaming?: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningBudgetTokens?: number;
  reserveModelRequest?: () => Promise<{
    allowed: boolean;
    used: number;
    max: number;
  }>;
}

function mapFinishReason(raw: string): 'stop' | 'toolUse' | 'length' {
  if (raw === 'tool-calls' || raw === 'tool_calls') return 'toolUse';
  if (raw === 'length') return 'length';
  if (raw === 'stop') return 'stop';
  throw new Error('Unexpected model finish reason: ' + raw);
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
  message.errorMessage = error instanceof Error ? error.message : String(error);
  eventStream.push({
    type: 'error',
    reason: aborted ? 'aborted' : 'error',
    error: message,
  });
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function deriveStepRequestId(
  runId: string,
  stepSeq: number,
  scope: string,
): string {
  if (UUID_RE.test(runId)) {
    return runIdentifier(runId, `pi:${scope}step:${stepSeq}`);
  }
  return randomUUID();
}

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
  orchestrator: GatewayOrchestratorService,
  binding: PiGatewayBinding,
): StreamFn {
  let stepSeq = 0;
  const scope = binding.delegationId
    ? 'delegate:' +
      createHash('sha256')
        .update(binding.delegationId)
        .digest('hex')
        .slice(0, 32) +
      ':'
    : '';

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
    let commonInput: Parameters<GatewayOrchestratorService['generateText']>[0];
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
      const requestId = deriveStepRequestId(binding.runId, stepSeq, scope);
      const idempotencyKey = `pi-run/${binding.runId}/${scope}step/${stepSeq}`;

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

    if (binding.streaming) {
      void (async () => {
        const chunkController = new AbortController();
        const streamSignal = AbortSignal.any([signal, chunkController.signal]);
        let chunkTimer: ReturnType<typeof setTimeout> | undefined;
        const chunkMs =
          binding.chunkMs && binding.chunkMs > 0 ? binding.chunkMs : undefined;
        const armChunkTimer = () => {
          if (chunkTimer) clearTimeout(chunkTimer);
          if (!chunkMs) return;
          chunkTimer = setTimeout(() => {
            chunkController.abort(
              new Error(`Model stream chunk timeout after ${chunkMs}ms`),
            );
          }, chunkMs);
        };
        try {
          const message = assistantMessage(descriptor);
          eventStream.push({type: 'start', partial: message});
          let textIndex = -1;
          let thinkingIndex = -1;
          let finishReason: 'stop' | 'toolUse' | 'length' | undefined;

          armChunkTimer();
          for await (const frame of orchestrator.streamText({
            ...commonInput,
            signal: streamSignal,
          })) {
            armChunkTimer();
            streamSignal.throwIfAborted();
            if (frame.frameType === 'text_delta' && frame.textDelta) {
              if (textIndex < 0) {
                textIndex = message.content.length;
                message.content.push({type: 'text', text: ''});
              }
              const block = message.content[textIndex] as {
                type: 'text';
                text: string;
              };
              block.text += frame.textDelta;
              eventStream.push({
                type: 'text_delta',
                contentIndex: textIndex,
                delta: frame.textDelta,
                partial: message,
              });
            } else if (
              frame.frameType === 'reasoning_delta' &&
              frame.reasoningDelta
            ) {
              if (thinkingIndex < 0) {
                thinkingIndex = message.content.length;
                message.content.push({type: 'thinking', thinking: ''});
              }
              const block = message.content[thinkingIndex] as {
                type: 'thinking';
                thinking: string;
              };
              block.thinking += frame.reasoningDelta;
              eventStream.push({
                type: 'thinking_delta',
                contentIndex: thinkingIndex,
                delta: frame.reasoningDelta,
                partial: message,
              });
            } else if (frame.frameType === 'tool_call' && frame.toolCall) {
              const call: ToolCall = {
                type: 'toolCall',
                id: frame.toolCall.toolCallId,
                name: frame.toolCall.toolName,
                arguments: frame.toolCall.input as JsonObject,
              };
              message.content.push(call);
            } else if (frame.frameType === 'finish') {
              finishReason = mapFinishReason(frame.finishReason ?? 'stop');
              if (frame.usage) {
                message.usage.input = frame.usage.inputTokens;
                message.usage.output = frame.usage.outputTokens;
                message.usage.cacheRead = frame.usage.cachedInputTokens;
                message.usage.cacheWrite = frame.usage.cacheWriteTokens;
                message.usage.totalTokens = frame.usage.totalTokens;
              }
            } else if (frame.frameType === 'error') {
              throw new Error(
                frame.errorMessage || frame.errorCode || 'Gateway stream error',
              );
            }
          }

          if (!finishReason) throw new Error('missing_gateway_finish');
          const finalMessage = nativeMessage ?? message;
          if (
            finishReason === 'stop' &&
            finalMessage.content.some(part => part.type === 'toolCall')
          ) {
            finishReason = 'toolUse';
          }
          finalMessage.stopReason = finishReason;
          eventStream.push({
            type: 'done',
            reason: finalMessage.stopReason,
            message: finalMessage,
          });
        } catch (error: unknown) {
          pushOrchestratorError(eventStream, descriptor, error, streamSignal);
        } finally {
          if (chunkTimer) clearTimeout(chunkTimer);
        }
      })();
      return eventStream;
    }

    try {
      const result = await orchestrator.generateText(commonInput);
      signal.throwIfAborted();
      const message = assistantMessage(descriptor);
      if (result.reasoning) {
        message.content.push({type: 'thinking', thinking: result.reasoning});
      }
      if (result.text) {
        message.content.push({type: 'text', text: result.text});
      }
      for (const tc of result.toolCalls) {
        message.content.push({
          type: 'toolCall',
          id: tc.toolCallId,
          name: tc.toolName,
          arguments: tc.input as JsonObject,
        });
      }
      message.usage.input = result.usage.inputTokens;
      message.usage.output = result.usage.outputTokens;
      message.usage.cacheRead = result.usage.cachedInputTokens;
      message.usage.cacheWrite = result.usage.cacheWriteTokens;
      message.usage.totalTokens = result.usage.totalTokens;
      const finalMessage = nativeMessage ?? message;
      const finish = mapFinishReason(result.finishReason);
      finalMessage.stopReason =
        finish === 'stop' && result.toolCalls.length ? 'toolUse' : finish;
      eventStream.push({
        type: 'done',
        reason: finalMessage.stopReason,
        message: finalMessage,
      });
    } catch (error: unknown) {
      pushOrchestratorError(eventStream, descriptor, error, signal);
    }
    return eventStream;
  };
}
