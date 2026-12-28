import {createHash} from 'node:crypto';
import {z} from 'zod';
import {HttpClientService} from '@/infrastructure/http/http-client.service.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';
import type {BusinessClientConfig} from '@/infrastructure/go-business/business-client.config.js';

export type OperationCheckpoint = {
  owner?: 'canvas';
  sceneDigest?: string;
  key: string;
  name: string;
  callId: string;
  inputHash: string;
  contractVersion: 'v1';
};
export type OperationJournal = (
  operation: OperationCheckpoint,
  receiptId?: string,
) => Promise<void>;

// The complete MCP arguments are private to Canvas. Keep one digest of only
// the visible projection that a replacement worker can independently inspect.
export function sceneProjectionDigest(nodes: unknown) {
  const parsed = z
    .array(
      z.object({
        ref: z.string().min(1),
        kind: z.string().min(1),
        title: z.string().trim().min(1),
        text: z.string().optional(),
      }),
    )
    .min(1)
    .max(60)
    .safeParse(nodes);
  if (
    !parsed.success ||
    new Set(parsed.data.map(n => n.ref)).size !== parsed.data.length
  )
    return;
  const tuples = parsed.data.map(n => [
    n.ref,
    n.kind,
    n.title,
    n.kind === 'text' ? (n.text?.trim() ?? '') : null,
  ]);
  return createHash('sha256').update(JSON.stringify(tuples)).digest('hex');
}

// Match domain.Hash: UTF-8 sorted object keys and encoding/json HTML escapes.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .map(k => canonical(k) + ':' + canonical(record[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

export function operationCheckpoint(
  runId: string,
  name: string,
  key: string,
  args: Record<string, unknown>,
): OperationCheckpoint {
  const explicit = [args.operationId, args.operation_id].find(
    x => typeof x === 'string' && x.trim(),
  );
  const id = typeof explicit === 'string' ? explicit.trim() : '';
  const callId = id
    ? z.uuid().safeParse(id).success
      ? id.toLowerCase()
      : runIdentifier(
          '6ba7b812-9dad-11d1-80b4-00c04fd430c8',
          'glowloom:mcp:op:' + id,
        )
    : runIdentifier(runId, `mcp:${name}:v1:${key}`);
  return {
    name,
    key,
    callId,
    contractVersion: 'v1',
    inputHash: createHash('sha256')
      .update(canonical(JSON.parse(JSON.stringify(args))))
      .digest('hex'),
  };
}

export async function lookupOperation(
  config: BusinessClientConfig,
  runId: string,
  op: OperationCheckpoint,
  signal?: AbortSignal,
) {
  const result = await readOperationReceipt(config, runId, op, signal);
  if (!result) throw new Error('plan_step_write_receipt_unconfirmed');
  return result;
}

export async function readOperationReceipt(
  config: BusinessClientConfig,
  runId: string,
  op: OperationCheckpoint,
  signal?: AbortSignal,
) {
  const segment = runIdentifier(runId, 'submission:initial');
  const query = new URLSearchParams({
    submission_id: segment,
    task_id: runId,
    checkpoint_id: segment,
    attempt: '1',
    contract_version: op.contractVersion,
    input_hash: op.inputHash,
  });
  const response = await new HttpClientService().requestJson({
    url:
      config.businessOrigin +
      '/internal/agent-business/runs/' +
      runId +
      '/calls/' +
      z.uuid().parse(op.callId) +
      '?' +
      query,
    headers: {
      Authorization: 'Bearer ' + config.businessToken,
      'X-Agent-Audience': 'agent-business',
    },
    ...(signal ? {signal} : {}),
    timeoutMs: config.timeoutMs ?? 15000,
    allowNotFound: true,
  });
  if (response === undefined) return;
  return z
    .object({
      kind: z.literal('tool'),
      name: z.literal(op.name),
      root_run_id: z.literal(runId),
      submission_id: z.literal(segment),
      receipt_id: z.uuid(),
      status: z.literal('completed'),
      result: z.record(z.string(), z.unknown()),
      call: z.object({
        call_id: z.literal(op.callId),
        input_hash: z.literal(op.inputHash),
        contract_version: z.literal(op.contractVersion),
        attempt: z.literal(1),
        task_id: z.literal(runId),
        checkpoint_id: z.literal(segment),
      }),
    })
    .parse(response);
}
