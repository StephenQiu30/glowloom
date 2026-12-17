import type {StreamFn} from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type JsonObject,
  type Message,
  type Model,
  type ToolCall,
} from '@earendil-works/pi-ai';
import type {createGatewayModel} from '../gateway/business-gateway.provider.js';

export type GatewayModel = ReturnType<typeof createGatewayModel>;
type GatewayRequest = Parameters<GatewayModel['doGenerate']>[0];
type GatewayPrompt = GatewayRequest['prompt'];
type GatewayAssistantContent = Extract<
  GatewayPrompt[number],
  {role: 'assistant'}
>['content'];
export type GatewayProviderOptions = GatewayRequest['providerOptions'];

export function piModel(model: GatewayModel): Model<'glowloom-gateway'> {
  // Pi uses this identity for the transcript. The Go model catalog controls
  // limits, prices and routing. The adapter never passes these defaults to it.
  return {
    id: model.modelId,
    name: model.modelId,
    api: 'glowloom-gateway',
    provider: model.provider,
    baseUrl: '',
    reasoning: false,
    input: ['text'],
    cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: 0,
    maxTokens: 0,
  };
}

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

function isAbortLikeError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}

function pushTerminalError(
  stream: ReturnType<typeof createAssistantMessageEventStream>,
  descriptor: Model<string>,
  error: unknown,
  signal?: AbortSignal,
): void {
  const aborted = isAbortLikeError(error, signal);
  const message = assistantMessage(descriptor);
  message.stopReason = aborted ? 'aborted' : 'error';
  message.errorMessage = error instanceof Error ? error.message : String(error);
  stream.push({
    type: 'error',
    reason: aborted ? 'aborted' : 'error',
    error: message,
  });
}

function toolArguments(toolName: string, text: string): JsonObject {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`Invalid tool input for ${toolName}`);
  return value as JsonObject;
}

export function gatewayPrompt(
  messages: Message[],
  native: WeakMap<AssistantMessage, GatewayAssistantContent>,
): GatewayPrompt {
  const prompt: GatewayPrompt = [];
  const system = getCurrentSystemPrompt(messages);
  if (system) prompt.push({role: 'system', content: system});
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      const parts =
        typeof message.content === 'string'
          ? [{type: 'text' as const, text: message.content}]
          : message.content.map(part =>
              part.type === 'text'
                ? part
                : {
                    type: 'file' as const,
                    mediaType: part.mimeType,
                    data: {type: 'data' as const, data: part.data},
                  },
            );
      prompt.push({role: 'user', content: parts});
    } else if (message.role === 'assistant') {
      // Keep provider-specific signatures and reasoning metadata across tool
      // rounds. Persisted public history contains only the final text.
      const fallbackParts: GatewayAssistantContent = [];
      if (!native.has(message)) {
        for (const part of message.content) {
          if (part.type === 'text') {
            fallbackParts.push(part);
          } else if (part.type === 'thinking') {
            fallbackParts.push({type: 'reasoning', text: part.thinking});
          } else if (part.type === 'toolCall') {
            fallbackParts.push({
              type: 'tool-call',
              toolCallId: part.id,
              toolName: part.name,
              input: part.arguments,
            });
          }
        }
      }
      const content = native.get(message) ?? fallbackParts;
      prompt.push({role: 'assistant', content});
    } else {
      const text = message.content
        .map(part => {
          if (part.type !== 'text')
            throw new Error('Unsupported binary tool result');
          return part.text;
        })
        .join('\n');
      prompt.push({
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
  return prompt;
}

export interface GatewayStreamOptions {
  /** Enable real-time token & reasoning streaming via `model.doStream()` on verified routes. */
  streaming?: boolean;
  /** Per-chunk idle timeout for streaming reads in milliseconds. */
  chunkMs?: number;
  /** Provider-specific reasoning / CoT options resolved by `ReasoningPolicyService`. */
  providerOptions?: GatewayProviderOptions;
}

/**
 * Bridges a wrapped Vercel AI SDK LanguageModel into Pi's `StreamFn`.
 *
 * Enforces the `pi-agent-core` `StreamFn` contract:
 * - Never throws or returns a rejected promise for request/model/runtime errors;
 *   all failures are encoded into the returned `AssistantMessageEventStream`
 *   with `stopReason: 'error' | 'aborted'`.
 * - Forwards `providerOptions` (CoT / reasoning budgets) and enforces both
 *   `stepMs` total timeout and `chunkMs` stream idle timeout.
 * - Supports both buffered `doGenerate()` and real-time `doStream()`.
 */
export function gatewayStream(
  model: GatewayModel,
  stepMs: number,
  streamOptions: GatewayStreamOptions = {},
): StreamFn {
  const native = new WeakMap<AssistantMessage, GatewayAssistantContent>();
  return async (descriptor, transcript, options) => {
    const eventStream = createAssistantMessageEventStream();
    const timeout = AbortSignal.timeout(stepMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;

    if (signal.aborted) {
      pushTerminalError(
        eventStream,
        descriptor,
        signal.reason ?? new Error('Aborted'),
        signal,
      );
      return eventStream;
    }

    let requestPayload: GatewayRequest;
    try {
      const tools = getCurrentTools(transcript.messages);
      requestPayload = {
        prompt: gatewayPrompt(transcript.messages, native),
        abortSignal: signal,
        ...(streamOptions.providerOptions &&
        Object.keys(streamOptions.providerOptions).length > 0
          ? {providerOptions: streamOptions.providerOptions}
          : {}),
        ...(tools.length
          ? {
              tools: tools.map(tool => ({
                type: 'function' as const,
                name: tool.name,
                description: tool.description,
                inputSchema: tool.parameters,
              })),
            }
          : {}),
      };
    } catch (error: unknown) {
      pushTerminalError(eventStream, descriptor, error, signal);
      return eventStream;
    }

    if (streamOptions.streaming && typeof model.doStream === 'function') {
      void (async () => {
        const chunkMs =
          streamOptions.chunkMs && streamOptions.chunkMs > 0
            ? streamOptions.chunkMs
            : Math.min(stepMs, 60_000);
        let chunkController: AbortController | undefined;
        let chunkTimer: NodeJS.Timeout | undefined;
        const resetChunkWatchdog = () => {
          if (chunkTimer) clearTimeout(chunkTimer);
          chunkTimer = setTimeout(() => {
            chunkController?.abort(
              new Error(`Model stream chunk timed out after ${chunkMs}ms`),
            );
          }, chunkMs);
          chunkTimer.unref();
        };

        let streamSignal: AbortSignal = signal;
        try {
          chunkController = new AbortController();
          streamSignal = AbortSignal.any([signal, chunkController.signal]);
          const {stream: modelStream} = await model.doStream({
            ...requestPayload,
            abortSignal: streamSignal,
          });
          const message = assistantMessage(descriptor);
          eventStream.push({type: 'start', partial: message});
          const nativeParts: GatewayAssistantContent = [];
          const toolCallIds = new Set<string>();
          let textIndex = -1;
          let thinkingIndex = -1;
          let finishReason: 'stop' | 'tool-calls' | 'length' | undefined;

          const reader = modelStream.getReader();
          resetChunkWatchdog();
          try {
            while (true) {
              const {value: part, done} = await reader.read();
              if (done) break;
              resetChunkWatchdog();
              streamSignal.throwIfAborted();
              if (part.type === 'text-delta') {
                if (textIndex < 0) {
                  textIndex = message.content.length;
                  message.content.push({type: 'text', text: ''});
                  nativeParts.push({type: 'text', text: ''});
                }
                const block = message.content[textIndex] as {
                  type: 'text';
                  text: string;
                };
                block.text += part.delta;
                const nativeBlock = nativeParts[textIndex] as {
                  type: 'text';
                  text: string;
                };
                nativeBlock.text += part.delta;
                eventStream.push({
                  type: 'text_delta',
                  contentIndex: textIndex,
                  delta: part.delta,
                  partial: message,
                });
              } else if (part.type === 'reasoning-delta') {
                if (thinkingIndex < 0) {
                  thinkingIndex = message.content.length;
                  message.content.push({type: 'thinking', thinking: ''});
                  nativeParts.push({type: 'reasoning', text: ''});
                }
                const block = message.content[thinkingIndex] as {
                  type: 'thinking';
                  thinking: string;
                };
                block.thinking += part.delta;
                const nativeBlock = nativeParts[thinkingIndex] as {
                  type: 'reasoning';
                  text: string;
                  providerOptions?: unknown;
                };
                nativeBlock.text += part.delta;
                if (part.providerMetadata) {
                  nativeBlock.providerOptions = part.providerMetadata;
                }
                eventStream.push({
                  type: 'thinking_delta',
                  contentIndex: thinkingIndex,
                  delta: part.delta,
                  partial: message,
                });
              } else if (part.type === 'tool-call') {
                if (!part.toolCallId || toolCallIds.has(part.toolCallId)) {
                  throw new Error(
                    'Gateway returned incomplete or ambiguous tool calls',
                  );
                }
                toolCallIds.add(part.toolCallId);
                if (part.providerExecuted) {
                  throw new Error('Unexpected provider-executed tool');
                }
                const args = toolArguments(part.toolName, part.input);
                const call: ToolCall = {
                  type: 'toolCall',
                  id: part.toolCallId,
                  name: part.toolName,
                  arguments: args,
                };
                nativeParts.push({
                  type: 'tool-call',
                  toolCallId: call.id,
                  toolName: call.name,
                  input: args,
                  ...(part.providerMetadata
                    ? {providerOptions: part.providerMetadata}
                    : {}),
                });
                message.content.push(call);
              } else if (part.type === 'finish') {
                const unified = part.finishReason.unified;
                if (
                  unified !== 'stop' &&
                  unified !== 'tool-calls' &&
                  unified !== 'length'
                ) {
                  throw new Error(`Gateway generation ended with ${unified}`);
                }
                finishReason = unified;
                const {inputTokens, outputTokens} = part.usage;
                message.usage.input =
                  inputTokens.noCache ??
                  Math.max(
                    0,
                    (inputTokens.total ?? 0) -
                      (inputTokens.cacheRead ?? 0) -
                      (inputTokens.cacheWrite ?? 0),
                  );
                message.usage.output = outputTokens.total ?? 0;
                message.usage.cacheRead = inputTokens.cacheRead ?? 0;
                message.usage.cacheWrite = inputTokens.cacheWrite ?? 0;
                message.usage.totalTokens =
                  (inputTokens.total ?? 0) + message.usage.output;
              } else if (part.type === 'error') {
                throw part.error instanceof Error
                  ? part.error
                  : new Error(String(part.error));
              }
            }
          } finally {
            reader.releaseLock();
          }

          if (!finishReason) {
            throw new Error('missing_gateway_finish');
          }
          if (finishReason === 'tool-calls' && !toolCallIds.size) {
            throw new Error('Gateway returned an empty tool turn');
          }
          native.set(message, nativeParts);
          message.stopReason =
            finishReason === 'tool-calls' ? 'toolUse' : finishReason;
          eventStream.push({
            type: 'done',
            reason: message.stopReason,
            message,
          });
        } catch (error: unknown) {
          pushTerminalError(eventStream, descriptor, error, streamSignal);
        } finally {
          if (chunkTimer) clearTimeout(chunkTimer);
        }
      })();
      return eventStream;
    }

    try {
      const result = await model.doGenerate(requestPayload);
      signal.throwIfAborted();
      const reason = result.finishReason.unified;
      if (reason !== 'stop' && reason !== 'tool-calls' && reason !== 'length') {
        throw new Error(`Gateway generation ended with ${reason}`);
      }
      const message = assistantMessage(descriptor);
      const nativeParts: GatewayAssistantContent = [];
      const toolCallIds = new Set<string>();
      for (const part of result.content) {
        const providerOptions = part.providerMetadata
          ? {providerOptions: part.providerMetadata}
          : {};
        if (part.type === 'text' || part.type === 'reasoning') {
          nativeParts.push({
            type: part.type,
            text: part.text,
            ...providerOptions,
          });
          message.content.push(
            part.type === 'text'
              ? {type: 'text', text: part.text}
              : {type: 'thinking', thinking: part.text},
          );
        } else if (part.type === 'tool-call') {
          if (
            reason !== 'tool-calls' ||
            !part.toolCallId ||
            toolCallIds.has(part.toolCallId)
          ) {
            throw new Error(
              'Gateway returned incomplete or ambiguous tool calls',
            );
          }
          toolCallIds.add(part.toolCallId);
          if (part.providerExecuted) {
            throw new Error('Unexpected provider-executed tool');
          }
          const args = toolArguments(part.toolName, part.input);
          const call: ToolCall = {
            type: 'toolCall',
            id: part.toolCallId,
            name: part.toolName,
            arguments: args,
          };
          nativeParts.push({
            type: 'tool-call',
            toolCallId: call.id,
            toolName: call.name,
            input: args,
            ...providerOptions,
          });
          message.content.push(call);
        }
      }
      if (reason === 'tool-calls' && !toolCallIds.size) {
        throw new Error('Gateway returned an empty tool turn');
      }
      native.set(message, nativeParts);
      const {inputTokens, outputTokens} = result.usage;
      message.usage.input =
        inputTokens.noCache ??
        Math.max(
          0,
          (inputTokens.total ?? 0) -
            (inputTokens.cacheRead ?? 0) -
            (inputTokens.cacheWrite ?? 0),
        );
      message.usage.output = outputTokens.total ?? 0;
      message.usage.cacheRead = inputTokens.cacheRead ?? 0;
      message.usage.cacheWrite = inputTokens.cacheWrite ?? 0;
      message.usage.totalTokens =
        (inputTokens.total ?? 0) + message.usage.output;
      message.stopReason = reason === 'tool-calls' ? 'toolUse' : reason;
      eventStream.push({type: 'done', reason: message.stopReason, message});
    } catch (error: unknown) {
      pushTerminalError(eventStream, descriptor, error, signal);
    }
    return eventStream;
  };
}
