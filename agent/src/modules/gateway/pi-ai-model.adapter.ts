import {
  normalizeContext,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type JsonObject,
  type Message,
  type Model,
  type SimpleStreamOptions,
  type ThinkingLevel,
  type Tool,
  type ToolCall,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import {streamSimple as streamAnthropic} from '@earendil-works/pi-ai/api/anthropic-messages';
import {streamSimple as streamGoogle} from '@earendil-works/pi-ai/api/google-generative-ai';
import {streamSimple as streamOpenAICompletions} from '@earendil-works/pi-ai/api/openai-completions';
import {streamSimple as streamOpenAIResponses} from '@earendil-works/pi-ai/api/openai-responses';
import {
  getBuiltinModels,
  getBuiltinProviders,
  type BuiltinProvider,
} from '@earendil-works/pi-ai/providers/all';
import type {ReasoningEffort} from '@/modules/reasoning/reasoning.types.js';
import {getTextDriverProfile} from '@/modules/gateway/text-driver-profile.helper.js';
import type {
  GatewayCandidateChannel,
  GatewayMessage,
  GatewayToolSpec,
} from '@/modules/gateway/gateway.types.js';

export const BUILTIN_PROVIDER_ALIASES: Readonly<
  Record<string, BuiltinProvider>
> = {
  openai: 'openai',
  anthropic: 'anthropic',
  claude: 'anthropic',
  google: 'google',
  gemini: 'google',
  deepseek: 'deepseek',
  openrouter: 'openrouter',
  xai: 'xai',
  groq: 'groq',
  mistral: 'mistral',
  together: 'together',
  fireworks: 'fireworks',
  moonshot: 'moonshotai-cn',
  minimax: 'minimax-cn',
  qwen: 'qwen-token-plan-cn',
  azure: 'azure',
  cloudflare: 'cloudflare-ai-gateway',
};

export function resolveBuiltinProviders(
  providerId: string | undefined,
): BuiltinProvider[] {
  const allProviders = getBuiltinProviders();
  const normalizedProvider = providerId?.trim().toLowerCase() ?? '';
  if (!normalizedProvider) return [];
  const mapped = BUILTIN_PROVIDER_ALIASES[normalizedProvider];
  const ordered: BuiltinProvider[] = [];
  if (mapped && allProviders.includes(mapped)) {
    ordered.push(mapped);
  }
  const exact = allProviders.find(p => p.toLowerCase() === normalizedProvider);
  if (exact && !ordered.includes(exact)) {
    ordered.push(exact);
  }
  return ordered;
}

function findBuiltinPiModel(
  providerId: string | undefined,
  modelId: string,
): Model<Api> | undefined {
  for (const p of resolveBuiltinProviders(providerId)) {
    const match = getBuiltinModels(p).find(
      m => m.id.toLowerCase() === modelId.toLowerCase(),
    );
    if (match) return match as Model<Api>;
  }
  return undefined;
}

export function buildPiModelForCandidate(
  candidate: GatewayCandidateChannel,
): Model<Api> {
  const baseUrl = candidate.baseUrl.replace(/\/+$/, '');
  const builtin = findBuiltinPiModel(
    candidate.providerId,
    candidate.upstreamModelId,
  );
  const base = {
    id: candidate.upstreamModelId,
    name: builtin?.name || candidate.upstreamModelId,
    provider: candidate.providerId || builtin?.provider || candidate.protocol,
    baseUrl,
    reasoning: builtin?.reasoning ?? true,
    input: (builtin?.input ?? ['text', 'image']) as ('text' | 'image')[],
    cost: builtin?.cost ?? {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
    contextWindow: builtin?.contextWindow ?? 128_000,
    maxTokens: builtin?.maxTokens ?? 16_384,
    ...(builtin?.thinkingLevelMap
      ? {thinkingLevelMap: builtin.thinkingLevelMap}
      : {}),
  };

  switch (candidate.protocol) {
    case 'anthropic':
      return {...base, api: 'anthropic-messages'};
    case 'google':
      return {...base, api: 'google-generative-ai'};
    case 'openai-responses':
      return {...base, api: 'openai-responses'};
    case 'openai-chat':
      return {
        ...base,
        api: 'openai-completions',
        compat: {
          supportsStore: false,
          supportsDeveloperRole: false,
          supportsUsageInStreaming: true,
          maxTokensField: 'max_completion_tokens',
        },
      };
    case 'openai-compatible':
    default: {
      const driverProfile = getTextDriverProfile(candidate.textDriver);
      return {
        ...base,
        api: 'openai-completions',
        compat: {
          supportsStore: false,
          supportsDeveloperRole: false,
          supportsUsageInStreaming: true,
          maxTokensField: 'max_tokens',
          ...(driverProfile?.thinkingFormat
            ? {thinkingFormat: driverProfile.thinkingFormat}
            : {}),
        },
      };
    }
  }
}

export function mapReasoningEffortToPi(
  effort: ReasoningEffort | undefined,
): ThinkingLevel | undefined {
  if (!effort || effort === 'none') return undefined;
  return effort;
}

function isPiMessage(msg: GatewayMessage): msg is Message {
  return (
    'timestamp' in msg &&
    typeof msg.timestamp === 'number' &&
    (msg.role === 'user' ||
      msg.role === 'assistant' ||
      msg.role === 'toolResult' ||
      msg.role === 'system')
  );
}

function toBase64String(data: unknown): string {
  if (typeof data === 'string') return data;
  if (data instanceof Uint8Array) return Buffer.from(data).toString('base64');
  if (
    data &&
    typeof data === 'object' &&
    'data' in data &&
    typeof (data as {data: unknown}).data === 'string'
  ) {
    return (data as {data: string}).data;
  }
  return '';
}

function convertWireMessage(
  msg: GatewayMessage,
  model: Model<Api>,
  systemLines: string[],
): Message[] {
  if (isPiMessage(msg)) {
    if (msg.role === 'system') return [];
    return [msg];
  }
  const now = Date.now();
  if (msg.role === 'system') {
    if (typeof msg.content === 'string' && msg.content.trim()) {
      systemLines.push(msg.content);
    }
    return [];
  }
  if (msg.role === 'user') {
    if (typeof msg.content === 'string') {
      return [{role: 'user', content: msg.content, timestamp: now}];
    }
    const parts: Array<
      | {type: 'text'; text: string}
      | {type: 'image'; data: string; mimeType: string}
    > = [];
    for (const part of msg.content) {
      if (part.type === 'text' && typeof part.text === 'string') {
        parts.push({type: 'text', text: part.text});
      } else if (part.type === 'image' || part.type === 'file') {
        const mimeType =
          (typeof part.mediaType === 'string' && part.mediaType) ||
          (typeof part.mimeType === 'string' && part.mimeType) ||
          'image/png';
        const data = toBase64String(part.data ?? part.image);
        if (data) parts.push({type: 'image', data, mimeType});
      }
    }
    return [{role: 'user', content: parts, timestamp: now}];
  }
  if (msg.role === 'assistant') {
    const content: AssistantMessage['content'] = [];
    if (typeof msg.content === 'string') {
      if (msg.content) content.push({type: 'text', text: msg.content});
    } else {
      for (const part of msg.content) {
        if (part.type === 'text' && typeof part.text === 'string') {
          content.push({type: 'text', text: part.text});
        } else if (
          (part.type === 'reasoning' || part.type === 'thinking') &&
          typeof (part.text ?? part.thinking) === 'string'
        ) {
          content.push({
            type: 'thinking',
            thinking: String(part.text ?? part.thinking),
          });
        } else if (part.type === 'tool-call' || part.type === 'toolCall') {
          const call: ToolCall = {
            type: 'toolCall',
            id: String(part.toolCallId ?? part.id ?? ''),
            name: String(part.toolName ?? part.name ?? ''),
            arguments: (part.input ?? part.arguments ?? {}) as JsonObject,
          };
          content.push(call);
        }
      }
    }
    return [
      {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        content,
        stopReason: content.some(p => p.type === 'toolCall')
          ? 'toolUse'
          : 'stop',
        timestamp: now,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
        },
      },
    ];
  }
  if (msg.role === 'tool' && Array.isArray(msg.content)) {
    const results: Message[] = [];
    for (const part of msg.content) {
      if (part.type !== 'tool-result') continue;
      const output = part.output as
        {type?: string; value?: unknown} | undefined;
      const isError =
        output?.type === 'error-text' || output?.type === 'error-json';
      const text =
        typeof output?.value === 'string'
          ? output.value
          : output?.value !== undefined
            ? JSON.stringify(output.value)
            : typeof part.result === 'string'
              ? part.result
              : JSON.stringify(part.result ?? '');
      results.push({
        role: 'toolResult',
        toolCallId: String(part.toolCallId ?? ''),
        toolName: String(part.toolName ?? ''),
        content: [{type: 'text', text}],
        isError,
        timestamp: now,
      });
    }
    return results;
  }
  return [];
}

export function toPiTranscriptContext(input: {
  model: Model<Api>;
  systemPrompt?: string;
  messages: readonly GatewayMessage[];
  tools?: readonly GatewayToolSpec[];
}): TranscriptContext {
  const systemLines: string[] = [];
  if (input.systemPrompt?.trim()) systemLines.push(input.systemPrompt);
  const converted: Message[] = [];
  for (const msg of input.messages) {
    converted.push(...convertWireMessage(msg, input.model, systemLines));
  }
  const piTools: Tool[] = (input.tools ?? []).map(spec => ({
    name: spec.name,
    description: spec.description ?? spec.name,
    parameters: spec.inputSchema,
  }));
  const systemText = systemLines.join('\n\n');
  return normalizeContext({
    ...(systemText ? {systemPrompt: systemText} : {}),
    messages: converted,
    ...(piTools.length > 0 ? {tools: piTools} : {}),
  });
}

export function streamPiProvider(
  model: Model<Api>,
  context: TranscriptContext,
  options: SimpleStreamOptions,
): AssistantMessageEventStream {
  switch (model.api) {
    case 'anthropic-messages':
      return streamAnthropic(
        model as Model<'anthropic-messages'>,
        context,
        options,
      );
    case 'google-generative-ai':
      return streamGoogle(
        model as Model<'google-generative-ai'>,
        context,
        options,
      );
    case 'openai-responses':
      return streamOpenAIResponses(
        model as Model<'openai-responses'>,
        context,
        options,
      );
    case 'openai-completions':
    default:
      return streamOpenAICompletions(
        model as Model<'openai-completions'>,
        context,
        options,
      );
  }
}
