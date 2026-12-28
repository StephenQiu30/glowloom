import {canvasRevision} from './canvas-receipt.helper.js';
import type {OperationJournal} from '../../infrastructure/go-business/operation-receipt.client.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {resolveToolEffect} from './tool-policy.service.js';

const object = z.record(z.string(), z.unknown());
const envelope = z.object({
  isError: z.boolean().optional(),
  structuredContent: object.optional(),
  content: z.array(z.object({text: z.string().optional()})).optional(),
});

function hasReceipt(toolName: string, result: unknown): boolean {
  const parsed = envelope.safeParse(result);
  if (!parsed.success || parsed.data.isError) return false;
  const {content, structuredContent} = parsed.data;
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
  if (
    toolName.startsWith('canvas_') ||
    (name.startsWith('canvas_') && structuredContent)
  ) {
    if (!structuredContent) return false;
    const {canvas_id, revision, operation_id} = structuredContent;
    return (
      typeof canvas_id === 'string' &&
      canvas_id.trim().length > 0 &&
      (canvasRevision(revision) !== undefined ||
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

const citation = z.string().regex(/^E[1-9]\d*$/);
function confirmedRead(name: string, result: unknown): string[] | undefined {
  const value = object.safeParse(result);
  if (!value.success || value.data.isError) return;
  const key = name.replace(/^glowloom_/, '');
  if (key === 'read_project_evidence')
    return value.data.status === 'ok' &&
      Array.isArray(value.data.items) &&
      value.data.items.length === 1 &&
      typeof value.data.citation === 'string' &&
      citation.safeParse(value.data.citation).success
      ? [value.data.citation]
      : undefined;
  if (key === 'search_project_evidence') return;
  if (
    key.startsWith('canvas_') &&
    Number.isSafeInteger(value.data.revision) &&
    Array.isArray(value.data.nodes)
  )
    return [];
  if (hasReceipt(name, result)) return [];
}

/** Restricts completion claims to receipts returned by the current step's tools. */
export function observeStepToolExecution<T>(
  tools: Record<string, T>,
  scope?: {
    planId: string;
    version: number;
    stepId: string;
    journal?: OperationJournal;
  },
) {
  let unconfirmed = false;
  let reads = 0;
  const evidence = new Set<string>();
  let attempted = 0;
  let confirmed = 0;
  let canWrite = false;
  const scoped: Record<string, unknown> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const read = resolveToolEffect(tool) === 'read';
    if (!read) canWrite = true;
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
    let invocation = 0;
    scoped[name] = {
      ...tool,
      async execute(input: unknown, context?: unknown) {
        if (read) {
          const result = await execute(input, context);
          const receipt = confirmedRead(name, result);
          if (receipt) reads++;
          receipt?.forEach(key => evidence.add(key));
          return result;
        }
        if (unconfirmed) throw new Error('plan_step_write_receipt_unconfirmed');
        attempted += 1;
        // Rebuilding the same frozen step must preserve identity even if Pi regenerates call IDs.
        // The owner compares argument hashes separately and rejects a changed payload.
        const result = await execute(
          input,
          scope
            ? {
                ...(context && typeof context === 'object' ? context : {}),
                ...(scope.journal ? {journal: scope.journal} : {}),
                operationKey: createHash('sha256')
                  .update(
                    JSON.stringify([
                      scope.planId,
                      scope.version,
                      scope.stepId,
                      name,
                      ++invocation,
                    ]),
                  )
                  .digest('hex'),
              }
            : context,
        ).catch((error: unknown) => {
          unconfirmed = true;
          throw error;
        });
        if (
          result &&
          typeof result === 'object' &&
          (result as Record<string, unknown>).isError === true &&
          (result as Record<string, unknown>).status === 'validation_error' &&
          (result as Record<string, unknown>).retryable === true
        ) {
          attempted -= 1;
          return result;
        }
        if (hasReceipt(name, result)) confirmed += 1;
        return result;
      },
    };
  }
  return {
    tools: scoped,
    requireEvidence(authorized: readonly string[]) {
      if (!authorized.some(key => evidence.has(key)))
        throw new Error('plan_step_evidence_unconfirmed');
    },
    requireToolResult() {
      if (!reads && !confirmed)
        throw new Error('plan_step_tool_result_unconfirmed');
    },
    requireConfirmedWrites(required = true) {
      if ((canWrite && required && !confirmed) || confirmed !== attempted) {
        throw new Error('plan_step_write_receipt_unconfirmed');
      }
    },
  };
}
