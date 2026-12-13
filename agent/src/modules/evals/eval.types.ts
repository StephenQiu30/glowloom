import {z} from 'zod';

// Existing datasets remain readable. Only active domains accept new cases through dataset creation.
export const evalDomainSchema = z.enum([
  'ingestion',
  'routing',
  'retrieval',
  'hitl',
  'e2e',
]);
export type EvalDomain = z.infer<typeof evalDomainSchema>;

export const evalTriggerSourceSchema = z.enum([
  'admin_manual',
  'ci_api',
  'scheduled',
]);
export type EvalTriggerSource = z.infer<typeof evalTriggerSourceSchema>;

export const evalRunStatusSchema = z.enum([
  'queued',
  'running',
  'passed',
  'failed',
  'error',
]);
export type EvalRunStatus = z.infer<typeof evalRunStatusSchema>;

export const graderSpecSchema = z.object({
  id: z.string().trim().min(1).max(100),
  weight: z.number().min(0).max(10).default(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type GraderSpec = z.infer<typeof graderSpecSchema>;

export const judgeConfigSchema = z.object({
  modelKey: z.string().trim().min(1).max(200).optional(),
  temperature: z.number().min(0).max(1).default(0),
  maxTokensBudget: z.number().int().min(1000).max(500_000).default(50_000),
  concurrency: z.number().int().min(1).max(8).default(3),
});
export type EvalJudgeConfig = z.infer<typeof judgeConfigSchema>;

export const createEvalDatasetSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).default(''),
  domain: evalDomainSchema.extract(['routing', 'hitl', 'e2e']),
  active: z.boolean().default(true),
  createdBy: z.uuid().optional(),
});
export type CreateEvalDatasetInput = z.infer<typeof createEvalDatasetSchema>;

export const createEvalCaseSchema = z.object({
  datasetId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  sourceType: z.enum(['manual', 'captured_from_run']).default('manual'),
  sourceRunId: z.uuid().optional(),
  input: z.record(z.string(), z.unknown()).default({}),
  expectations: z.record(z.string(), z.unknown()).default({}),
  rubric: z.record(z.string(), z.unknown()).default({}),
  active: z.boolean().default(true),
});
export type CreateEvalCaseInput = z.infer<typeof createEvalCaseSchema>;

export const updateEvalCaseSchema = createEvalCaseSchema
  .omit({datasetId: true})
  .partial();
export type UpdateEvalCaseInput = z.infer<typeof updateEvalCaseSchema>;

export const createEvalSuiteSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).default(''),
  datasetId: z.uuid(),
  graders: z.array(graderSpecSchema).min(1).max(16),
  thresholds: z.record(z.string(), z.number()).default({}),
  judgeConfig: judgeConfigSchema.default({
    temperature: 0,
    maxTokensBudget: 50_000,
    concurrency: 3,
  }),
  baselineRunId: z.uuid().optional(),
  active: z.boolean().default(true),
});
export type CreateEvalSuiteInput = z.infer<typeof createEvalSuiteSchema>;

export const updateEvalSuiteSchema = createEvalSuiteSchema
  .omit({slug: true})
  .partial();
export type UpdateEvalSuiteInput = z.infer<typeof updateEvalSuiteSchema>;

export interface EvalDatasetRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  domain: EvalDomain;
  active: boolean;
  version: number;
  caseCount?: number;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EvalCaseRecord {
  id: string;
  datasetId: string;
  title: string;
  tags: string[];
  sourceType: 'manual' | 'captured_from_run';
  sourceRunId?: string;
  input: Record<string, unknown>;
  expectations: Record<string, unknown>;
  rubric: Record<string, unknown>;
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface EvalSuiteRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  datasetId: string;
  graders: GraderSpec[];
  thresholds: Record<string, number>;
  judgeConfig: EvalJudgeConfig;
  baselineRunId?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GraderScoreDetail {
  graderId: string;
  score: number;
  passed: boolean;
  metrics: Record<string, number>;
  reason: string;
  tokensUsed?: number;
}

export interface EvalResultRecord {
  id: string;
  evalRunId: string;
  caseId: string;
  caseVersion: number;
  passed: boolean;
  overallScore: number;
  graderScores: Record<string, GraderScoreDetail>;
  actualOutput: Record<string, unknown>;
  latencyMs: number;
  totalTokens: number;
  traceId?: string;
  createdAt: string;
}

export interface EvalGateCheck {
  metric: string;
  actual: number;
  threshold: number;
  operator: '>=' | '<=';
  passed: boolean;
}

export interface EvalCaseDiffItem {
  caseId: string;
  baselineScore?: number;
  candidateScore: number;
  delta: number;
  status: 'improved' | 'regressed' | 'unchanged' | 'new';
}

export interface EvalRunRecord {
  id: string;
  suiteId: string;
  triggerSource: EvalTriggerSource;
  triggeredBy?: string;
  status: EvalRunStatus;
  targetSnapshot: Record<string, unknown>;
  baselineRunId?: string;
  summaryMetrics: Record<string, number>;
  gateResult: {
    passed: boolean;
    checks: EvalGateCheck[];
    diff?: EvalCaseDiffItem[];
    abortReason?: string;
  };
  langfuseRunName?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
}
