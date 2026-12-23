import {createHash} from 'node:crypto';
import type {AgentTool} from '@earendil-works/pi-agent-core';
import type {JsonValue, Message} from '@earendil-works/pi-ai';
import {resolveJsonSchema} from '../../common/json-schema.helper.js';
import {InlineThinkingFilter} from '../reasoning/reasoning-sanitizer.service.js';
import {
  canReplayRead,
  resolveToolEffect,
} from '../tool-calling/tool-policy.service.js';
import {referenceResult} from './reference-content.helper.js';

export const MAX_TOOL_RESULT_CHARS = 24_000;

export interface SceneDeliveryState {
  required: boolean;
  confirmed?: {toolCallId: string; createdCount: number};
}

interface ExecutableTool {
  description?: string;
  inputSchema: unknown;
  requireApproval?: boolean;
  execute(
    input: unknown,
    context: {
      toolCallId: string;
      abortSignal?: AbortSignal;
      confirmScene?: (createdCount: number) => void;
    },
  ): Promise<unknown>;
}

export function truncateToolText(text: string, toolName: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  const headChars = Math.floor(MAX_TOOL_RESULT_CHARS * 0.78);
  const tailChars = Math.floor(MAX_TOOL_RESULT_CHARS * 0.14);
  const head = text.slice(0, headChars).trimEnd();
  const tail = text.slice(-tailChars).trimStart();
  return `${head}\n\n...[工具 ${toolName} 输出共 ${text.length} 字符，已安全截断中间部分；如需更多请缩小查询范围或分页读取]...\n\n${tail}`;
}

export function extractProviderOptions(
  modelSettings: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!modelSettings) return undefined;
  const options: Record<string, unknown> = {};
  for (const key of [
    'anthropic',
    'openai',
    'google',
    'openaiCompatible',
  ] as const) {
    const value = modelSettings[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      options[key] = value;
    }
  }
  return Object.keys(options).length > 0 ? options : undefined;
}

export function stableReadKey(name: string, args: unknown): string {
  const stable = JSON.stringify([name, args], (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map(k => [k, (v as Record<string, unknown>)[k]]),
        )
      : v,
  );
  return createHash('sha256').update(stable).digest('hex');
}

export function buildPiTools(
  toolset: Record<string, unknown>,
  onWriteUnknown?: () => void,
  scene?: SceneDeliveryState,
): AgentTool[] {
  const tools: AgentTool[] = [];
  for (const [name, resource] of Object.entries(toolset)) {
    if (
      !resource ||
      typeof resource !== 'object' ||
      !('execute' in resource) ||
      typeof resource.execute !== 'function'
    ) {
      continue;
    }
    if (!('inputSchema' in resource) || !resource.inputSchema) {
      throw new Error(`Missing schema for ${name}`);
    }
    const tool = resource as ExecutableTool;
    const parameters = resolveJsonSchema(tool.inputSchema);
    const effect = resolveToolEffect(resource);
    const executionMode = canReplayRead(name, resource)
      ? 'parallel'
      : 'sequential';

    tools.push({
      name,
      label: name,
      description: tool.description ?? name,
      parameters,
      executionMode,
      async execute(id, input, signal) {
        signal?.throwIfAborted();
        if (tool.requireApproval) {
          throw new Error('This tool requires a creator approval');
        }
        const result = await tool
          .execute(input, {
            toolCallId: id,
            ...(scene?.required &&
            /^(?:glowloom_)?canvas_(?:create_scene|patch_nodes)$/.test(name)
              ? {
                  confirmScene: (createdCount: number) => {
                    scene.confirmed = {toolCallId: id, createdCount};
                  },
                }
              : {}),
            ...(signal ? {abortSignal: signal} : {}),
          })
          .catch((error: unknown) => {
            // An execution exception is not a confirmed tool rejection. Stop the entire generation.
            if (effect === 'write') onWriteUnknown?.();
            throw error;
          });
        const reference = referenceResult(name, input, result);
        if (reference) return reference;
        const rawText =
          typeof result === 'string' ? result : (JSON.stringify(result) ?? '');
        const text = truncateToolText(rawText, name);
        const isError =
          !!result &&
          typeof result === 'object' &&
          'isError' in result &&
          result.isError === true;
        const structuredContent =
          result &&
          typeof result === 'object' &&
          'structuredContent' in result &&
          result.structuredContent !== undefined
            ? (result.structuredContent as JsonValue)
            : undefined;
        return {
          content: [{type: 'text', text}],
          details: structuredContent,
          ...(structuredContent !== undefined ? {structuredContent} : {}),
          isError,
        };
      },
    });
  }
  return tools;
}

export function collectAssistantText(messages: readonly Message[]): string {
  const last = messages.findLast(message => message.role === 'assistant');
  if (!last) return '';
  const filter = new InlineThinkingFilter();
  const visible = filter.push(
    last.content
      .flatMap(part => (part.type === 'text' ? [part.text] : []))
      .join(''),
  );
  return visible + filter.flush();
}

export function collectReasoning(messages: readonly Message[]): string {
  const chunks: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.content) {
      if (part.type === 'thinking' && part.thinking.trim().length > 0) {
        chunks.push(part.thinking.trim());
      }
    }
  }
  return chunks.join('\n\n');
}
