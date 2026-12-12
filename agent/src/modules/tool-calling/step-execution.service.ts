import { z } from 'zod';
import { resolveToolEffect } from './tool-policy.service.js';

const object = z.record(z.string(), z.unknown());
const envelope = z.object({
  isError: z.boolean().optional(),
  structuredContent: object.optional(),
  content: z.array(z.object({ text: z.string().optional() })).optional(),
});

function hasReceipt(toolName: string, result: unknown): boolean {
  const parsed = envelope.safeParse(result);
  if (!parsed.success || parsed.data.isError) return false;
  const { content, structuredContent } = parsed.data;
  const record = object.safeParse(result);
  if (!record.success) return false;
  const name = toolName.replace(/^glowloom_/, '');
  if (name === 'remember_user_preference') {
    return (
      record.data.status === 'saved' &&
      object.safeParse(record.data.preference).success
    );
  }
  if (name === 'forget_user_preference') {
    return (
      record.data.status === 'deleted' || record.data.status === 'not_found'
    );
  }
  if (name.startsWith('canvas_')) {
    if (!structuredContent) return false;
    const { canvas_id, revision, operation_id } = structuredContent;
    return (
      typeof canvas_id === 'string' &&
      canvas_id.trim().length > 0 &&
      ((typeof revision === 'number' &&
        Number.isSafeInteger(revision) &&
        revision >= 0) ||
        (typeof operation_id === 'string' && operation_id.trim().length > 0))
    );
  }
  const text = content?.[0]?.text;
  if (!text) return false;
  try {
    const receipt = object.safeParse(JSON.parse(text));
    return (
      receipt.success &&
      receipt.data.status === 'completed' &&
      object.safeParse(receipt.data.result).success
    );
  } catch {
    return false;
  }
}

/** Restricts completion claims to receipts returned by the current step's tools. */
export function observeStepToolExecution<T>(tools: Record<string, T>) {
  let attempted = 0;
  let confirmed = 0;
  let canWrite = false;
  const scoped: Record<string, unknown> = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (resolveToolEffect(tool) === 'read') {
      scoped[name] = tool;
      continue;
    }
    canWrite = true;
    if (
      !tool ||
      typeof tool !== 'object' ||
      !('execute' in tool) ||
      typeof tool.execute !== 'function'
    ) {
      scoped[name] = tool;
      continue;
    }
    const execute = tool.execute.bind(tool) as (
      input: unknown,
      context?: unknown,
    ) => Promise<unknown>;
    scoped[name] = {
      ...tool,
      async execute(input: unknown, context?: unknown) {
        attempted += 1;
        const result = await execute(input, context);
        if (hasReceipt(name, result)) confirmed += 1;
        return result;
      },
    };
  }
  return {
    tools: scoped,
    requireConfirmedWrites() {
      if (canWrite && (confirmed === 0 || confirmed !== attempted)) {
        throw new Error('plan_step_write_receipt_unconfirmed');
      }
    },
  };
}
