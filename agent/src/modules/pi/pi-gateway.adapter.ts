import {createHash, randomUUID} from 'node:crypto';
import type {StreamFn} from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type JsonObject,
  type Message,
  type Model,
  type ToolCall,
} from '@earendil-works/pi-ai';
import type {AssistantModelMessage, ModelMessage} from 'ai';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import type {GatewayOrchestratorService} from '../gateway/gateway-orchestrator.service.js';
import type {
  GatewayDispatchIdentity,
  GatewayToolSpec,
} from '../gateway/gateway.types.js';
import type {ReasoningEffort} from '../reasoning/reasoning.types.js';
import {assistantMessage} from './pi-stream.adapter.js';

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

function toAiSdkMessages(
  messages: readonly Message[],
  native: WeakMap<Message, AssistantModelMessage>,
): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      if (typeof message.content === 'string') {
        out.push({role: 'user', content: message.content});
      } else {
        out.push({
          role: 'user',
          content: message.content.map(part =>
            part.type === 'text'
              ? {type: 'text' as const, text: part.text}
              : {
                  type: 'file' as const,
                  mediaType: part.mimeType,
                  data: part.data,
                },
          ),
        });
      }
    } else if (message.role === 'assistant') {
      const original = native.get(message);
      if (original) {
        out.push(original);
        continue;
      }
      const parts: Array<
        | {type: 'text'; text: string}
        | {type: 'reasoning'; text: string}
        | {
            type: 'tool-call';
            toolCallId: string;
            toolName: string;
            input: JsonObject;
          }
      > = [];
      for (const part of message.content) {
        if (part.type === 'text') {
          parts.push({type: 'text', text: part.text});
        } else if (part.type === 'thinking') {
          parts.push({type: 'reasoning', text: part.thinking});
        } else if (part.type === 'toolCall') {
          parts.push({
            type: 'tool-call',
            toolCallId: part.id,
            toolName: part.name,
            input: part.arguments,
          });
        }
      }
      out.push({role: 'assistant', content: parts});
    } else {
      const text = message.content
        .map(part => (part.type === 'text' ? part.text : ''))
        .join('\n');
      out.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: message.toolCallId,
            toolName: message.toolName,
            output: {
              type: message.isError ? 'error-text' : 'text',
              value: text,
            },
          },
        ],
      });
    }
  }
  return out;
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
  const native = new WeakMap<Message, AssistantModelMessage>();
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
    let original: AssistantModelMessage | undefined;
    const retain = (message: Message) => {
      if (original) native.set(message, original);
    };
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
      const messages = toAiSdkMessages(transcript.messages, native);
      const requestId = deriveStepRequestId(binding.runId, stepSeq, scope);
      const idempotencyKey = `pi-run/${binding.runId}/${scope}step/${stepSeq}`;

      commonInput = {
        onAssistantMessage: message => {
          original = message;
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
                message.usage.output =
                  frame.usage.outputTokens + frame.usage.reasoningTokens;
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
          retain(message);
          if (
            finishReason === 'stop' &&
            message.content.some(part => part.type === 'toolCall')
          ) {
            finishReason = 'toolUse';
          }
          message.stopReason = finishReason;
          eventStream.push({
            type: 'done',
            reason: message.stopReason,
            message,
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
      message.usage.output =
        result.usage.outputTokens + result.usage.reasoningTokens;
      message.usage.cacheRead = result.usage.cachedInputTokens;
      message.usage.cacheWrite = result.usage.cacheWriteTokens;
      message.usage.totalTokens = result.usage.totalTokens;
      retain(message);
      const finish = mapFinishReason(result.finishReason);
      message.stopReason =
        finish === 'stop' && result.toolCalls.length ? 'toolUse' : finish;
      eventStream.push({type: 'done', reason: message.stopReason, message});
    } catch (error: unknown) {
      pushOrchestratorError(eventStream, descriptor, error, signal);
    }
    return eventStream;
  };
}
