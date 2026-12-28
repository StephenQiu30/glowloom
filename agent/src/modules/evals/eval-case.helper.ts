import {z} from 'zod';
import type {EvalCaseRecord} from '@/modules/evals/eval.types.js';

export const captureAuthoritySchema = z.strictObject({
  actorId: z.uuid(),
  orgId: z.uuid(),
  projectId: z.uuid(),
  scopeId: z.uuid(),
  runId: z.uuid(),
});
export type CaptureAuthority = z.infer<typeof captureAuthoritySchema>;

const observation = z.object({
  status: z.enum(['failed', 'cancelled']),
  usedModelRequests: z.number().int().nonnegative(),
  usedToolSteps: z.number().int().nonnegative(),
});

// Legacy captures may contain original prompts, messages, IDs or manifests. Never
// expose them or make them runnable through a list, update or duplicate capture.
export function failureSample(raw: unknown) {
  const parsed = observation.safeParse(raw);
  const status = parsed.success ? parsed.data.status : undefined;
  return {
    title:
      status === 'failed'
        ? '失败运行'
        : status === 'cancelled'
          ? '已取消运行'
          : '历史采集',
    sourceType: 'captured_from_run' as const,
    tags: ['captured'],
    input: parsed.success ? parsed.data : {},
    expectations: {},
    rubric: {},
    active: false,
  };
}

export function publicCase(row: {
  id: string;
  datasetId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  sourceType: string;
  sourceRunId: string | null;
  title: string;
  tags: unknown;
  inputJson: unknown;
  expectationsJson: unknown;
  rubricJson: unknown;
  active: boolean;
}): EvalCaseRecord {
  const version = {
    id: row.id,
    datasetId: row.datasetId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  if (row.sourceType !== 'manual' || row.sourceRunId !== null) {
    return {...version, ...failureSample(row.inputJson)};
  }
  return {
    ...version,
    title: row.title,
    sourceType: 'manual',
    tags: z.array(z.string()).parse(row.tags),
    input: z.record(z.string(), z.unknown()).parse(row.inputJson),
    expectations: z.record(z.string(), z.unknown()).parse(row.expectationsJson),
    rubric: z.record(z.string(), z.unknown()).parse(row.rubricJson),
    active: row.active,
  };
}
