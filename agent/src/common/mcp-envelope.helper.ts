import {z} from 'zod';

export type UnknownRecord = Record<string, unknown>;

export const mcpTextContentPartSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
});

export const mcpToolEnvelopeSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  content: z
    .array(
      z.object({
        type: z.string().optional(),
        text: z.string().optional(),
      }),
    )
    .optional(),
});

export const mcpStrictTextEnvelopeSchema = z.object({
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
  content: z.array(mcpTextContentPartSchema).length(1),
});

export type McpToolEnvelope = z.infer<typeof mcpToolEnvelopeSchema>;

export function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

/**
 * Returns true when an arbitrary tool execution output is an MCP error envelope
 * (`{ isError: true }`).
 */
export function isMcpToolError(result: unknown): boolean {
  const record = asRecord(result);
  return record?.isError === true;
}

/**
 * Extracts `structuredContent` from an MCP tool result envelope when present.
 */
export function readMcpStructuredContent(result: unknown): unknown {
  const record = asRecord(result);
  return record && record.structuredContent !== undefined
    ? record.structuredContent
    : undefined;
}

/**
 * Extracts the first text content block from an MCP tool result envelope.
 */
export function readMcpFirstText(result: unknown): string | undefined {
  const record = asRecord(result);
  if (!record || !Array.isArray(record.content)) return undefined;
  for (const part of record.content) {
    const entry = asRecord(part);
    if (!entry) continue;
    if (
      (entry.type === undefined || entry.type === 'text') &&
      typeof entry.text === 'string'
    ) {
      return entry.text;
    }
  }
  return undefined;
}

/**
 * Extracts a parsed JSON payload from an MCP tool result:
 * prefers `structuredContent`, otherwise parses the first `type: "text"` block.
 * Returns `result` unchanged when the input is not an MCP envelope.
 */
export function unwrapMcpToolPayload(result: unknown): unknown {
  const record = asRecord(result);
  if (!record) return result;
  if (record.structuredContent !== undefined) return record.structuredContent;
  const text = readMcpFirstText(record);
  if (text !== undefined) {
    return JSON.parse(text) as unknown;
  }
  return result;
}

/**
 * Extracts a completed Go MCP JSON receipt `{ status: "completed", result: {...} }`
 * from the first text part of an MCP envelope.
 */
export function parseMcpCompletedReceipt(
  result: unknown,
): UnknownRecord | undefined {
  const text = readMcpFirstText(result);
  if (!text) return undefined;
  try {
    const receipt = asRecord(JSON.parse(text));
    return receipt?.status === 'completed'
      ? asRecord(receipt.result)
      : undefined;
  } catch {
    return undefined;
  }
}
