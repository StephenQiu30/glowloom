import {createHash} from 'node:crypto';
import type {AgentTool} from '@earendil-works/pi-agent-core';
import type {JsonValue, Message} from '@earendil-works/pi-ai';
import {resolveJsonSchema} from '../../common/json-schema.helper.js';
import {InlineThinkingFilter} from '../reasoning/reasoning-sanitizer.service.js';
import {
  canReplayRead,
  resolveToolEffect,
} from '../tool-calling/tool-policy.service.js';
import {referenceResult} from '../tool-calling/reference-content.helper.js';
import type {ToolDelivery} from '../tool-calling/tool-delivery.helper.js';

export const MAX_TOOL_RESULT_CHARS = 24_000;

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
  delivery?: Pick<ToolDelivery, 'instructionsFor' | 'executionContext'>,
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
      description: [tool.description ?? name, delivery?.instructionsFor(name)]
        .filter(Boolean)
        .map(text => truncateToolText(text!, name))
        .join('\n'),
      parameters,
      executionMode,
      async execute(id, input, signal, onUpdate) {
        signal?.throwIfAborted();
        if (tool.requireApproval) {
          throw new Error('This tool requires a creator approval');
        }
        onUpdate?.({content: [], details: {stage: 'executing'}});
        let result: unknown;
        try {
          result = await tool.execute(input, {
            toolCallId: id,
            ...delivery?.executionContext(name, id),
            ...(signal ? {abortSignal: signal} : {}),
          });
        } catch {
          if (effect === 'write') onWriteUnknown?.();
          signal?.throwIfAborted();
          throw new Error(
            effect === 'write'
              ? '写入结果待核实，请勿重试。'
              : '无法完成工具调用。',
          );
        }
        onUpdate?.({content: [], details: {stage: 'checking'}});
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
