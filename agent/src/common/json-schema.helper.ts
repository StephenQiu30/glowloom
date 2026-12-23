import {z} from 'zod';

/**
 * Normalizes a tool's `inputSchema` (plain JSON Schema object, legacy `{jsonSchema}`
 * wrapper, or Zod v4 schema) into a plain JSON Schema object for Pi `AgentTool`.
 */
export function resolveJsonSchema(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid tool input schema');
  }
  if (input instanceof z.ZodType) {
    return z.toJSONSchema(input) as Record<string, unknown>;
  }
  if (
    'jsonSchema' in input &&
    input.jsonSchema &&
    typeof input.jsonSchema === 'object' &&
    !Array.isArray(input.jsonSchema)
  ) {
    return input.jsonSchema as Record<string, unknown>;
  }
  return input as Record<string, unknown>;
}
