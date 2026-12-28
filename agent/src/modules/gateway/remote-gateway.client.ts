import type {
  AssistantMessage,
  AssistantMessageEvent,
  ToolCall,
} from '@earendil-works/pi-ai';
import {AgentError, type AgentErrorCode} from '@/common/errors/agent.errors.js';
import type {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import type {GatewaySettlementStatus} from '@/modules/gateway/dispatch-status.types.js';
import type {
  GatewayEmbeddingInput,
  GatewayEmbeddingResult,
  GatewayNormalizedUsage,
  GatewayOrchestratorLike,
  GatewayStreamFrameEvent,
  GatewayTextInput,
  GatewayTextResult,
  GatewayToolCallResult,
} from '@/modules/gateway/gateway.types.js';

export interface RemoteGatewayClientOptions {
  origin: string;
  serviceToken: string;
  httpClient: HttpClientService;
}

interface WireUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  total_tokens?: number;
  source?: string;
}

interface WireToolCall {
  tool_call_id: string;
  tool_name: string;
  input?: Record<string, unknown>;
}

interface WireTextResponse {
  dispatch_id: string;
  attempt_id: string;
  provider_request_id?: string;
  text: string;
  reasoning?: string;
  tool_calls?: WireToolCall[];
  finish_reason: string;
  usage?: WireUsage;
  raw_usage?: Record<string, unknown>;
  settlement_status: GatewaySettlementStatus;
}

interface WireStreamFrame {
  dispatch_id?: string;
  attempt_id?: string;
  frame_type:
    'text_delta' | 'reasoning_delta' | 'tool_call' | 'finish' | 'error';
  text_delta?: string;
  reasoning_delta?: string;
  tool_call?: WireToolCall;
  finish_reason?: string;
  provider_request_id?: string;
  usage?: WireUsage;
  raw_usage?: Record<string, unknown>;
  error_code?: string;
  error_message?: string;
  settlement_status?: GatewaySettlementStatus;
}

interface WireEmbeddingResponse {
  dispatch_id: string;
  attempt_id: string;
  provider_request_id?: string;
  embeddings: Array<{values: number[]}>;
  usage?: WireUsage;
  settlement_status: GatewaySettlementStatus;
}

function normalizeWireUsage(u?: WireUsage): GatewayNormalizedUsage {
  return {
    inputTokens: u?.input_tokens ?? 0,
    cachedInputTokens: u?.cached_input_tokens ?? 0,
    cacheWriteTokens: u?.cache_write_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    reasoningTokens: u?.reasoning_tokens ?? 0,
    totalTokens: u?.total_tokens ?? 0,
    source: u?.source === 'provider_usage' ? 'provider_usage' : 'missing',
  };
}

function mapFinishReasonToPiStopReason(
  finishReason: string,
): AssistantMessage['stopReason'] {
  if (finishReason === 'tool-calls' || finishReason === 'tool_calls') {
    return 'toolUse';
  }
  if (finishReason === 'length') return 'length';
  if (finishReason === 'aborted') return 'aborted';
  if (finishReason === 'error') return 'error';
  return 'stop';
}

function buildPiAssistantMessage(params: {
  modelKey: string;
  text: string;
  reasoning: string;
  toolCalls: GatewayToolCallResult[];
  finishReason: string;
  usage: GatewayNormalizedUsage;
  providerRequestId?: string;
}): AssistantMessage {
  const content: AssistantMessage['content'] = [];
  if (params.reasoning) {
    content.push({type: 'thinking', thinking: params.reasoning});
  }
  if (params.text) {
    content.push({type: 'text', text: params.text});
  }
  for (const tc of params.toolCalls) {
    content.push({
      type: 'toolCall',
      id: tc.toolCallId,
      name: tc.toolName,
      arguments: tc.input as ToolCall['arguments'],
    });
  }
  const nonCachedInput = Math.max(
    0,
    params.usage.inputTokens -
      params.usage.cachedInputTokens -
      params.usage.cacheWriteTokens,
  );
  return {
    role: 'assistant',
    api: 'glowloom-gateway',
    provider: 'glowloom-orchestrator',
    model: params.modelKey,
    ...(params.providerRequestId ? {responseId: params.providerRequestId} : {}),
    content,
    stopReason: mapFinishReasonToPiStopReason(params.finishReason),
    timestamp: Date.now(),
    usage: {
      input: nonCachedInput,
      output: params.usage.outputTokens,
      cacheRead: params.usage.cachedInputTokens,
      cacheWrite: params.usage.cacheWriteTokens,
      ...(params.usage.reasoningTokens > 0
        ? {reasoning: params.usage.reasoningTokens}
        : {}),
      totalTokens: params.usage.totalTokens,
      cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
    },
  };
}

function serializeTextRequestBody(
  input: GatewayTextInput,
): Record<string, unknown> {
  const sampling = input.sampling;
  let toolChoice: string | undefined;
  let toolName: string | undefined;
  if (sampling?.toolChoice) {
    if (typeof sampling.toolChoice === 'string') {
      toolChoice = sampling.toolChoice;
    } else {
      toolChoice = 'tool';
      toolName = sampling.toolChoice.toolName;
    }
  }
  return {
    identity: {
      actor_id: input.identity.actorId,
      org_id: input.identity.orgId,
      scope_id: input.identity.scopeId,
      ...(input.identity.projectId
        ? {project_id: input.identity.projectId}
        : {}),
    },
    ...(input.identity.sessionId ? {session_id: input.identity.sessionId} : {}),
    ...(input.identity.runId ? {run_id: input.identity.runId} : {}),
    request_id: input.requestId,
    idempotency_key: input.idempotencyKey,
    model_key: input.modelKey,
    ...(input.systemPrompt ? {system_prompt: input.systemPrompt} : {}),
    messages: input.messages,
    ...(input.tools?.length
      ? {
          tools: input.tools.map(t => ({
            name: t.name,
            ...(t.description ? {description: t.description} : {}),
            input_schema: t.inputSchema,
          })),
        }
      : {}),
    ...(input.maxOutputTokens !== undefined
      ? {max_output_tokens: input.maxOutputTokens}
      : {}),
    ...(input.temperature !== undefined
      ? {temperature: input.temperature}
      : {}),
    ...(sampling?.topP !== undefined ? {top_p: sampling.topP} : {}),
    ...(sampling?.seed !== undefined ? {seed: sampling.seed} : {}),
    ...(sampling?.presencePenalty !== undefined
      ? {presence_penalty: sampling.presencePenalty}
      : {}),
    ...(sampling?.frequencyPenalty !== undefined
      ? {frequency_penalty: sampling.frequencyPenalty}
      : {}),
    ...(sampling?.stopSequences?.length
      ? {stop_sequences: sampling.stopSequences}
      : {}),
    ...(toolChoice ? {tool_choice: toolChoice} : {}),
    ...(toolName ? {tool_name: toolName} : {}),
    ...(input.parallelToolCalls !== undefined
      ? {parallel_tool_calls: input.parallelToolCalls}
      : {}),
    reasoning_effort: input.reasoningEffort ?? 'none',
    ...(input.reasoningBudgetTokens !== undefined
      ? {reasoning_budget_tokens: input.reasoningBudgetTokens}
      : {}),
    ...(input.timeoutMs !== undefined ? {timeout_ms: input.timeoutMs} : {}),
  };
}

/**
 * Single-responsibility HTTP+SSE client allowing a decoupled conversational
 * Agent process (`GLOWLOOM_AGENT_ROLE=agent`) to delegate all LLM/embedding
 * execution to a standalone AI Gateway (`GLOWLOOM_AGENT_ROLE=gateway`) without
 * holding provider keys, Redis quota state, or upstream SDK logic in Agent.
 */
export class RemoteGatewayClient implements GatewayOrchestratorLike {
  private readonly baseUrl: string;
  private readonly authHeaders: Record<string, string>;

  constructor(private readonly options: RemoteGatewayClientOptions) {
    this.baseUrl = options.origin.replace(/\/+$/, '');
    this.authHeaders = {
      authorization: `Bearer ${options.serviceToken}`,
      'x-agent-audience': 'agent',
      'content-type': 'application/json',
    };
  }

  private async enforceModelRequestBudget(
    input: Pick<GatewayTextInput, 'reserveModelRequest'>,
  ): Promise<void> {
    if (!input.reserveModelRequest) return;
    const budget = await input.reserveModelRequest();
    if (!budget.allowed) {
      throw new AgentError(
        'unavailable',
        `Run exceeded model request limit (${budget.used}/${budget.max})`,
        429,
      );
    }
  }

  async generateText(input: GatewayTextInput): Promise<GatewayTextResult> {
    await this.enforceModelRequestBudget(input);
    const controlled = this.options.httpClient.createControlledFetch({
      allowPrivateNetwork: true,
      timeoutMs: input.timeoutMs ?? 120_000,
    });
    const resp = await controlled(`${this.baseUrl}/internal/gateway/text`, {
      method: 'POST',
      headers: this.authHeaders,
      body: JSON.stringify(serializeTextRequestBody(input)),
      ...(input.signal ? {signal: input.signal} : {}),
    });
    const textBody = await resp.text();
    if (!resp.ok) {
      throw this.toAgentError(resp.status, textBody);
    }
    const wire = JSON.parse(textBody) as WireTextResponse;
    const usage = normalizeWireUsage(wire.usage);
    const toolCalls: GatewayToolCallResult[] = (wire.tool_calls ?? []).map(
      tc => ({
        toolCallId: tc.tool_call_id,
        toolName: tc.tool_name,
        input: tc.input ?? {},
      }),
    );
    const assistant = buildPiAssistantMessage({
      modelKey: input.modelKey,
      text: wire.text ?? '',
      reasoning: wire.reasoning ?? '',
      toolCalls,
      finishReason: wire.finish_reason,
      usage,
      ...(wire.provider_request_id
        ? {providerRequestId: wire.provider_request_id}
        : {}),
    });
    input.onAssistantMessage?.(assistant);
    return {
      dispatchId: wire.dispatch_id,
      attemptId: wire.attempt_id,
      ...(wire.provider_request_id
        ? {providerRequestId: wire.provider_request_id}
        : {}),
      text: wire.text ?? '',
      reasoning: wire.reasoning ?? '',
      toolCalls,
      finishReason: wire.finish_reason,
      usage,
      rawUsage: wire.raw_usage ?? {},
      settlementStatus: wire.settlement_status,
    };
  }

  async *streamText(
    input: GatewayTextInput,
  ): AsyncGenerator<GatewayStreamFrameEvent> {
    await this.enforceModelRequestBudget(input);
    const controlled = this.options.httpClient.createControlledFetch({
      allowPrivateNetwork: true,
      timeoutMs: input.timeoutMs ?? 120_000,
    });
    const resp = await controlled(
      `${this.baseUrl}/internal/gateway/text/stream`,
      {
        method: 'POST',
        headers: {
          ...this.authHeaders,
          accept: 'text/event-stream',
        },
        body: JSON.stringify(serializeTextRequestBody(input)),
        ...(input.signal ? {signal: input.signal} : {}),
      },
    );
    if (!resp.ok || !resp.body) {
      const errText = await resp.text().catch(() => '');
      throw this.toAgentError(resp.status, errText);
    }

    const partial = buildPiAssistantMessage({
      modelKey: input.modelKey,
      text: '',
      reasoning: '',
      toolCalls: [],
      finishReason: 'stop',
      usage: normalizeWireUsage(),
    });
    const emitProgress = (
      event: Exclude<AssistantMessageEvent, {type: 'done' | 'error'}>,
    ) => {
      input.onPiProgress?.(event);
    };

    let started = false;
    let thinkingIdx = -1;
    let textIdx = -1;
    let accumulatedText = '';
    let accumulatedReasoning = '';
    const toolCalls: GatewayToolCallResult[] = [];

    const ensureStarted = () => {
      if (started) return;
      started = true;
      emitProgress({type: 'start', partial});
    };

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const processFrame = (
      rawLine: string,
    ): GatewayStreamFrameEvent | undefined => {
      if (!rawLine.startsWith('data: ')) return undefined;
      const wire = JSON.parse(rawLine.slice(6)) as WireStreamFrame;

      if (wire.frame_type === 'error') {
        return {
          dispatchId: wire.dispatch_id ?? '',
          attemptId: wire.attempt_id ?? '',
          frameType: 'error',
          errorCode: wire.error_code ?? 'internal_error',
          errorMessage: wire.error_message ?? 'Remote AI Gateway stream error',
          ...(wire.settlement_status
            ? {settlementStatus: wire.settlement_status}
            : {}),
        };
      }

      if (wire.frame_type === 'reasoning_delta' && wire.reasoning_delta) {
        ensureStarted();
        if (thinkingIdx === -1) {
          thinkingIdx = partial.content.length;
          partial.content.push({type: 'thinking', thinking: ''});
          emitProgress({
            type: 'thinking_start',
            contentIndex: thinkingIdx,
            partial,
          });
        }
        accumulatedReasoning += wire.reasoning_delta;
        const part = partial.content[thinkingIdx];
        if (part && part.type === 'thinking') {
          part.thinking = accumulatedReasoning;
        }
        emitProgress({
          type: 'thinking_delta',
          contentIndex: thinkingIdx,
          delta: wire.reasoning_delta,
          partial,
        });
        return {
          dispatchId: wire.dispatch_id ?? '',
          attemptId: wire.attempt_id ?? '',
          frameType: 'reasoning_delta',
          reasoningDelta: wire.reasoning_delta,
        };
      }

      if (wire.frame_type === 'text_delta' && wire.text_delta) {
        ensureStarted();
        if (textIdx === -1) {
          textIdx = partial.content.length;
          partial.content.push({type: 'text', text: ''});
          emitProgress({type: 'text_start', contentIndex: textIdx, partial});
        }
        accumulatedText += wire.text_delta;
        const part = partial.content[textIdx];
        if (part && part.type === 'text') {
          part.text = accumulatedText;
        }
        emitProgress({
          type: 'text_delta',
          contentIndex: textIdx,
          delta: wire.text_delta,
          partial,
        });
        return {
          dispatchId: wire.dispatch_id ?? '',
          attemptId: wire.attempt_id ?? '',
          frameType: 'text_delta',
          textDelta: wire.text_delta,
        };
      }

      if (wire.frame_type === 'tool_call' && wire.tool_call) {
        ensureStarted();
        const tc: GatewayToolCallResult = {
          toolCallId: wire.tool_call.tool_call_id,
          toolName: wire.tool_call.tool_name,
          input: wire.tool_call.input ?? {},
        };
        toolCalls.push(tc);
        const toolIndex = partial.content.length;
        const toolPart = {
          type: 'toolCall' as const,
          id: tc.toolCallId,
          name: tc.toolName,
          arguments: tc.input as ToolCall['arguments'],
        };
        partial.content.push(toolPart);
        emitProgress({
          type: 'toolcall_start',
          contentIndex: toolIndex,
          partial,
        });
        emitProgress({
          type: 'toolcall_end',
          contentIndex: toolIndex,
          toolCall: toolPart,
          partial,
        });
        return {
          dispatchId: wire.dispatch_id ?? '',
          attemptId: wire.attempt_id ?? '',
          frameType: 'tool_call',
          toolCall: tc,
        };
      }

      if (wire.frame_type === 'finish') {
        if (thinkingIdx !== -1) {
          emitProgress({
            type: 'thinking_end',
            contentIndex: thinkingIdx,
            content: accumulatedReasoning,
            partial,
          });
        }
        if (textIdx !== -1) {
          emitProgress({
            type: 'text_end',
            contentIndex: textIdx,
            content: accumulatedText,
            partial,
          });
        }
        const usage = normalizeWireUsage(wire.usage);
        const finishReason = wire.finish_reason ?? 'stop';
        const finalMessage = buildPiAssistantMessage({
          modelKey: input.modelKey,
          text: accumulatedText,
          reasoning: accumulatedReasoning,
          toolCalls,
          finishReason,
          usage,
          ...(wire.provider_request_id
            ? {providerRequestId: wire.provider_request_id}
            : {}),
        });
        input.onAssistantMessage?.(finalMessage);
        return {
          dispatchId: wire.dispatch_id ?? '',
          attemptId: wire.attempt_id ?? '',
          frameType: 'finish',
          finishReason,
          ...(wire.provider_request_id
            ? {providerRequestId: wire.provider_request_id}
            : {}),
          usage,
          ...(wire.raw_usage ? {rawUsage: wire.raw_usage} : {}),
          ...(wire.settlement_status
            ? {settlementStatus: wire.settlement_status}
            : {}),
        };
      }

      return undefined;
    };

    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, '');
          buffer = buffer.slice(newlineIdx + 1);
          const frame = processFrame(line);
          if (frame) yield frame;
          newlineIdx = buffer.indexOf('\n');
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const frame = processFrame(buffer.trim());
        if (frame) yield frame;
      }
    } finally {
      reader.releaseLock();
    }
  }

  async generateEmbedding(
    input: GatewayEmbeddingInput,
  ): Promise<GatewayEmbeddingResult> {
    const controlled = this.options.httpClient.createControlledFetch({
      allowPrivateNetwork: true,
      timeoutMs: input.timeoutMs ?? 60_000,
    });
    const resp = await controlled(
      `${this.baseUrl}/internal/gateway/embeddings`,
      {
        method: 'POST',
        headers: this.authHeaders,
        body: JSON.stringify({
          identity: {
            actor_id: input.identity.actorId,
            org_id: input.identity.orgId,
            scope_id: input.identity.scopeId,
            ...(input.identity.projectId
              ? {project_id: input.identity.projectId}
              : {}),
          },
          request_id: input.requestId,
          idempotency_key: input.idempotencyKey,
          model_key: input.modelKey,
          values: input.values,
          ...(input.timeoutMs !== undefined
            ? {timeout_ms: input.timeoutMs}
            : {}),
          ...(input.preResolvedPlan?.embeddingInstruction
            ? {
                embedding_instruction:
                  input.preResolvedPlan.embeddingInstruction,
              }
            : {}),
          ...(input.preResolvedPlan?.maxInputTokens !== undefined
            ? {max_input_tokens: input.preResolvedPlan.maxInputTokens}
            : {}),
          ...(input.preResolvedPlan?.embeddingDimensions !== undefined
            ? {embedding_dimensions: input.preResolvedPlan.embeddingDimensions}
            : {}),
        }),
        ...(input.signal ? {signal: input.signal} : {}),
      },
    );
    const textBody = await resp.text();
    if (!resp.ok) {
      throw this.toAgentError(resp.status, textBody);
    }
    const wire = JSON.parse(textBody) as WireEmbeddingResponse;
    return {
      dispatchId: wire.dispatch_id,
      attemptId: wire.attempt_id,
      ...(wire.provider_request_id
        ? {providerRequestId: wire.provider_request_id}
        : {}),
      embeddings: wire.embeddings.map(e => e.values),
      usage: normalizeWireUsage(wire.usage),
      settlementStatus: wire.settlement_status,
    };
  }

  private toAgentError(status: number, rawBody: string): AgentError {
    const knownCodes = new Set<AgentErrorCode>([
      'invalid_request',
      'no_healthy_channel',
      'provider_pre_send_failed',
      'unauthorized',
      'forbidden',
      'unavailable',
      'not_found',
      'conflict',
      'internal_error',
    ]);
    try {
      const parsed = JSON.parse(rawBody) as {
        error?: string;
        code?: string;
        message?: string;
      };
      const candidate = (parsed.error || parsed.code || '') as AgentErrorCode;
      const code: AgentErrorCode = knownCodes.has(candidate)
        ? candidate
        : status === 401
          ? 'unauthorized'
          : status === 403
            ? 'forbidden'
            : status === 400 || status === 422
              ? 'invalid_request'
              : status === 503
                ? 'unavailable'
                : 'internal_error';
      return new AgentError(
        code,
        parsed.message || `Remote AI Gateway returned HTTP ${status}`,
        status,
      );
    } catch {
      return new AgentError(
        status === 503 ? 'unavailable' : 'internal_error',
        rawBody || `Remote AI Gateway returned HTTP ${status}`,
        status,
      );
    }
  }
}
