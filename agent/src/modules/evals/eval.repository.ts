import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { AgentError } from '../../common/errors/agent.errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import {
  createEvalCaseSchema,
  createEvalDatasetSchema,
  createEvalSuiteSchema,
  graderSpecSchema,
  judgeConfigSchema,
  updateEvalCaseSchema,
  updateEvalSuiteSchema,
  type CreateEvalCaseInput,
  type CreateEvalDatasetInput,
  type CreateEvalSuiteInput,
  type EvalCaseDiffItem,
  type EvalCaseRecord,
  type EvalDatasetRecord,
  type EvalDomain,
  type EvalResultRecord,
  type EvalRunRecord,
  type EvalRunStatus,
  type EvalSuiteRecord,
  type EvalTriggerSource,
  type GraderScoreDetail,
  type UpdateEvalCaseInput,
  type UpdateEvalSuiteInput,
} from './eval.types.js';

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNumberMap(value: unknown): Record<string, number> {
  const obj = asObject(value);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Prisma 7 repository owning all 5 dynamic zero-hardcoded Evals tables
 * (`eval_datasets`, `eval_cases`, `eval_suites`, `eval_runs`, `eval_results`)
 * per Design 58 §3.3, with deterministic in-memory fallback for isolated unit tests.
 */
@Injectable()
export class EvalRepository {
  private readonly memDatasets = new Map<string, EvalDatasetRecord>();
  private readonly memCases = new Map<string, EvalCaseRecord>();
  private readonly memSuites = new Map<string, EvalSuiteRecord>();
  private readonly memRuns = new Map<string, EvalRunRecord>();
  private readonly memResults = new Map<string, EvalResultRecord[]>();

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  // undefined identifies the standalone in-memory fixture; null means the DB has no such run.
  async findCaptureSource(runId: string) {
    if (!this.prisma) return undefined;
    return this.prisma.client.serviceRun.findUnique({
      where: { id: runId },
      select: {
        goal: true,
        contextManifest: { select: { manifest: true } },
        publicMessages: {
          where: { kind: 'assistant' },
          orderBy: { seq: 'desc' },
          take: 1,
          select: { content: true },
        },
      },
    });
  }

  async createDataset(raw: CreateEvalDatasetInput): Promise<EvalDatasetRecord> {
    const input = createEvalDatasetSchema.parse(raw);
    const id = randomUUID();
    const now = new Date();
    if (!this.prisma) {
      if ([...this.memDatasets.values()].some((d) => d.slug === input.slug)) {
        throw new AgentError(
          'conflict',
          `Eval dataset slug already exists: ${input.slug}`,
          409,
        );
      }
      const record: EvalDatasetRecord = {
        id,
        slug: input.slug,
        name: input.name,
        description: input.description,
        domain: input.domain,
        active: input.active,
        version: 1,
        caseCount: 0,
        ...(input.createdBy ? { createdBy: input.createdBy } : {}),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      this.memDatasets.set(id, record);
      return record;
    }
    const row = await this.prisma.client.evalDataset.create({
      data: {
        id,
        slug: input.slug,
        name: input.name,
        description: input.description,
        domain: input.domain,
        active: input.active,
        version: 1,
        createdBy: input.createdBy ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      domain: row.domain as EvalDomain,
      active: row.active,
      version: row.version,
      caseCount: 0,
      ...(row.createdBy ? { createdBy: row.createdBy } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listDatasets(domain?: EvalDomain): Promise<EvalDatasetRecord[]> {
    if (!this.prisma) {
      return [...this.memDatasets.values()]
        .filter((d) => (!domain ? true : d.domain === domain))
        .map((d) => ({
          ...d,
          caseCount: [...this.memCases.values()].filter(
            (c) => c.datasetId === d.id && c.active,
          ).length,
        }))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }
    const rows = await this.prisma.client.evalDataset.findMany({
      where: domain ? { domain } : {},
      include: { _count: { select: { cases: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      domain: row.domain as EvalDomain,
      active: row.active,
      version: row.version,
      caseCount: row._count.cases,
      ...(row.createdBy ? { createdBy: row.createdBy } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async createCase(raw: CreateEvalCaseInput): Promise<EvalCaseRecord> {
    const input = createEvalCaseSchema.parse(raw);
    const id = randomUUID();
    const now = new Date();
    if (!this.prisma) {
      if (!this.memDatasets.has(input.datasetId)) {
        throw new AgentError(
          'not_found',
          `Eval dataset ${input.datasetId} not found`,
          404,
        );
      }
      const record: EvalCaseRecord = {
        id,
        datasetId: input.datasetId,
        title: input.title,
        tags: input.tags,
        sourceType: input.sourceType,
        ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
        input: input.input,
        expectations: input.expectations,
        rubric: input.rubric,
        active: input.active,
        version: 1,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      this.memCases.set(id, record);
      return record;
    }
    const row = await this.prisma.client.evalCase.create({
      data: {
        id,
        datasetId: input.datasetId,
        title: input.title,
        tags: toJsonValue(input.tags),
        sourceType: input.sourceType,
        sourceRunId: input.sourceRunId ?? null,
        inputJson: toJsonValue(input.input),
        expectationsJson: toJsonValue(input.expectations),
        rubricJson: toJsonValue(input.rubric),
        active: input.active,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
    });
    return {
      id: row.id,
      datasetId: row.datasetId,
      title: row.title,
      tags: asStringArray(row.tags),
      sourceType: row.sourceType as 'manual' | 'captured_from_run',
      ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
      input: asObject(row.inputJson),
      expectations: asObject(row.expectationsJson),
      rubric: asObject(row.rubricJson),
      active: row.active,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async updateCase(
    id: string,
    raw: UpdateEvalCaseInput,
  ): Promise<EvalCaseRecord> {
    const patch = updateEvalCaseSchema.parse(raw);
    const now = new Date();
    if (!this.prisma) {
      const existing = this.memCases.get(id);
      if (!existing)
        throw new AgentError('not_found', `Eval case ${id} not found`, 404);
      const updated: EvalCaseRecord = {
        ...existing,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.input !== undefined ? { input: patch.input } : {}),
        ...(patch.expectations !== undefined
          ? { expectations: patch.expectations }
          : {}),
        ...(patch.rubric !== undefined ? { rubric: patch.rubric } : {}),
        ...(patch.active !== undefined ? { active: patch.active } : {}),
        version: existing.version + 1,
        updatedAt: now.toISOString(),
      };
      this.memCases.set(id, updated);
      return updated;
    }
    const existing = await this.prisma.client.evalCase.findUnique({
      where: { id },
    });
    if (!existing)
      throw new AgentError('not_found', `Eval case ${id} not found`, 404);
    const row = await this.prisma.client.evalCase.update({
      where: { id },
      data: {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.tags !== undefined ? { tags: toJsonValue(patch.tags) } : {}),
        ...(patch.input !== undefined
          ? { inputJson: toJsonValue(patch.input) }
          : {}),
        ...(patch.expectations !== undefined
          ? { expectationsJson: toJsonValue(patch.expectations) }
          : {}),
        ...(patch.rubric !== undefined
          ? { rubricJson: toJsonValue(patch.rubric) }
          : {}),
        ...(patch.active !== undefined ? { active: patch.active } : {}),
        version: existing.version + 1,
        updatedAt: now,
      },
    });
    return {
      id: row.id,
      datasetId: row.datasetId,
      title: row.title,
      tags: asStringArray(row.tags),
      sourceType: row.sourceType as 'manual' | 'captured_from_run',
      ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
      input: asObject(row.inputJson),
      expectations: asObject(row.expectationsJson),
      rubric: asObject(row.rubricJson),
      active: row.active,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async deleteCase(id: string): Promise<boolean> {
    if (!this.prisma) return this.memCases.delete(id);
    const res = await this.prisma.client.evalCase.deleteMany({ where: { id } });
    return res.count > 0;
  }

  async listCases(
    datasetId: string,
    activeOnly = false,
  ): Promise<EvalCaseRecord[]> {
    if (!this.prisma) {
      return [...this.memCases.values()]
        .filter((c) => c.datasetId === datasetId && (!activeOnly || c.active))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }
    const rows = await this.prisma.client.evalCase.findMany({
      where: {
        datasetId,
        ...(activeOnly ? { active: true } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      datasetId: row.datasetId,
      title: row.title,
      tags: asStringArray(row.tags),
      sourceType: row.sourceType as 'manual' | 'captured_from_run',
      ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
      input: asObject(row.inputJson),
      expectations: asObject(row.expectationsJson),
      rubric: asObject(row.rubricJson),
      active: row.active,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async createSuite(raw: CreateEvalSuiteInput): Promise<EvalSuiteRecord> {
    const input = createEvalSuiteSchema.parse(raw);
    const id = randomUUID();
    const now = new Date();
    if (!this.prisma) {
      if ([...this.memSuites.values()].some((s) => s.slug === input.slug)) {
        throw new AgentError(
          'conflict',
          `Eval suite slug already exists: ${input.slug}`,
          409,
        );
      }
      const record: EvalSuiteRecord = {
        id,
        slug: input.slug,
        name: input.name,
        description: input.description,
        datasetId: input.datasetId,
        graders: input.graders,
        thresholds: input.thresholds,
        judgeConfig: input.judgeConfig,
        ...(input.baselineRunId ? { baselineRunId: input.baselineRunId } : {}),
        active: input.active,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      this.memSuites.set(id, record);
      return record;
    }
    const row = await this.prisma.client.evalSuite.create({
      data: {
        id,
        slug: input.slug,
        name: input.name,
        description: input.description,
        datasetId: input.datasetId,
        gradersJson: toJsonValue(input.graders),
        thresholdsJson: toJsonValue(input.thresholds),
        judgeConfigJson: toJsonValue(input.judgeConfig),
        baselineRunId: input.baselineRunId ?? null,
        active: input.active,
        createdAt: now,
        updatedAt: now,
      },
    });
    return this.mapSuiteRow(row);
  }

  async updateSuite(
    id: string,
    raw: UpdateEvalSuiteInput,
  ): Promise<EvalSuiteRecord> {
    const patch = updateEvalSuiteSchema.parse(raw);
    const now = new Date();
    if (!this.prisma) {
      const existing = this.memSuites.get(id);
      if (!existing)
        throw new AgentError('not_found', `Eval suite ${id} not found`, 404);
      const updated: EvalSuiteRecord = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.datasetId !== undefined
          ? { datasetId: patch.datasetId }
          : {}),
        ...(patch.graders !== undefined ? { graders: patch.graders } : {}),
        ...(patch.thresholds !== undefined
          ? { thresholds: patch.thresholds }
          : {}),
        ...(patch.judgeConfig !== undefined
          ? { judgeConfig: patch.judgeConfig }
          : {}),
        ...(patch.baselineRunId !== undefined
          ? { baselineRunId: patch.baselineRunId }
          : {}),
        ...(patch.active !== undefined ? { active: patch.active } : {}),
        updatedAt: now.toISOString(),
      };
      this.memSuites.set(id, updated);
      return updated;
    }
    const row = await this.prisma.client.evalSuite.update({
      where: { id },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.datasetId !== undefined
          ? { datasetId: patch.datasetId }
          : {}),
        ...(patch.graders !== undefined
          ? { gradersJson: toJsonValue(patch.graders) }
          : {}),
        ...(patch.thresholds !== undefined
          ? { thresholdsJson: toJsonValue(patch.thresholds) }
          : {}),
        ...(patch.judgeConfig !== undefined
          ? { judgeConfigJson: toJsonValue(patch.judgeConfig) }
          : {}),
        ...(patch.baselineRunId !== undefined
          ? { baselineRunId: patch.baselineRunId }
          : {}),
        ...(patch.active !== undefined ? { active: patch.active } : {}),
        updatedAt: now,
      },
    });
    return this.mapSuiteRow(row);
  }

  async findSuite(idOrSlug: string): Promise<EvalSuiteRecord | undefined> {
    if (!this.prisma) {
      return (
        this.memSuites.get(idOrSlug) ??
        [...this.memSuites.values()].find((s) => s.slug === idOrSlug)
      );
    }
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        idOrSlug,
      );
    const row = isUuid
      ? await this.prisma.client.evalSuite.findUnique({
          where: { id: idOrSlug },
        })
      : await this.prisma.client.evalSuite.findUnique({
          where: { slug: idOrSlug },
        });
    return row ? this.mapSuiteRow(row) : undefined;
  }

  async listSuites(): Promise<EvalSuiteRecord[]> {
    if (!this.prisma) {
      return [...this.memSuites.values()].sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : -1,
      );
    }
    const rows = await this.prisma.client.evalSuite.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => this.mapSuiteRow(row));
  }

  async createRun(input: {
    suiteId: string;
    triggerSource: EvalTriggerSource;
    triggeredBy?: string;
    baselineRunId?: string;
    targetSnapshot: Record<string, unknown>;
    langfuseRunName?: string;
  }): Promise<EvalRunRecord> {
    const id = randomUUID();
    const now = new Date();
    if (!this.prisma) {
      const record: EvalRunRecord = {
        id,
        suiteId: input.suiteId,
        triggerSource: input.triggerSource,
        ...(input.triggeredBy ? { triggeredBy: input.triggeredBy } : {}),
        status: 'running',
        targetSnapshot: input.targetSnapshot,
        ...(input.baselineRunId ? { baselineRunId: input.baselineRunId } : {}),
        summaryMetrics: {},
        gateResult: { passed: false, checks: [] },
        ...(input.langfuseRunName
          ? { langfuseRunName: input.langfuseRunName }
          : {}),
        startedAt: now.toISOString(),
        createdAt: now.toISOString(),
      };
      this.memRuns.set(id, record);
      this.memResults.set(id, []);
      return record;
    }
    const row = await this.prisma.client.evalRun.create({
      data: {
        id,
        suiteId: input.suiteId,
        triggerSource: input.triggerSource,
        triggeredBy: input.triggeredBy ?? null,
        status: 'running',
        targetSnapshotJson: toJsonValue(input.targetSnapshot),
        baselineRunId: input.baselineRunId ?? null,
        langfuseRunName: input.langfuseRunName ?? null,
        startedAt: now,
        createdAt: now,
      },
    });
    return this.mapRunRow(row);
  }

  async recordResultsAndFinalizeRun(
    runId: string,
    input: {
      status: EvalRunStatus;
      summaryMetrics: Record<string, number>;
      gateResult: EvalRunRecord['gateResult'];
      results: Array<{
        caseId: string;
        caseVersion: number;
        passed: boolean;
        overallScore: number;
        graderScores: Record<string, GraderScoreDetail>;
        actualOutput: Record<string, unknown>;
        latencyMs: number;
        totalTokens: number;
        traceId?: string;
      }>;
    },
  ): Promise<EvalRunRecord> {
    const finishedAt = new Date();
    if (!this.prisma) {
      const existing = this.memRuns.get(runId);
      if (!existing)
        throw new AgentError('not_found', `Eval run ${runId} not found`, 404);
      const savedResults: EvalResultRecord[] = input.results.map((r) => ({
        id: randomUUID(),
        evalRunId: runId,
        caseId: r.caseId,
        caseVersion: r.caseVersion,
        passed: r.passed,
        overallScore: r.overallScore,
        graderScores: r.graderScores,
        actualOutput: r.actualOutput,
        latencyMs: r.latencyMs,
        totalTokens: r.totalTokens,
        ...(r.traceId ? { traceId: r.traceId } : {}),
        createdAt: finishedAt.toISOString(),
      }));
      this.memResults.set(runId, savedResults);
      const updated: EvalRunRecord = {
        ...existing,
        status: input.status,
        summaryMetrics: input.summaryMetrics,
        gateResult: input.gateResult,
        finishedAt: finishedAt.toISOString(),
      };
      this.memRuns.set(runId, updated);
      return updated;
    }

    if (input.results.length > 0) {
      await this.prisma.client.evalResult.createMany({
        data: input.results.map((r) => ({
          id: randomUUID(),
          evalRunId: runId,
          caseId: r.caseId,
          caseVersion: r.caseVersion,
          passed: r.passed,
          overallScore: r.overallScore,
          graderScoresJson: toJsonValue(r.graderScores),
          actualOutputJson: toJsonValue(r.actualOutput),
          latencyMs: r.latencyMs,
          totalTokens: r.totalTokens,
          traceId: r.traceId ?? null,
          createdAt: finishedAt,
        })),
      });
    }
    const row = await this.prisma.client.evalRun.update({
      where: { id: runId },
      data: {
        status: input.status,
        summaryMetricsJson: toJsonValue(input.summaryMetrics),
        gateResultJson: toJsonValue(input.gateResult),
        finishedAt,
      },
    });
    return this.mapRunRow(row);
  }

  async listRuns(suiteId?: string, limit = 30): Promise<EvalRunRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, limit));
    if (!this.prisma) {
      return [...this.memRuns.values()]
        .filter((r) => (!suiteId ? true : r.suiteId === suiteId))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, safeLimit);
    }
    const rows = await this.prisma.client.evalRun.findMany({
      where: suiteId ? { suiteId } : {},
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
    });
    return rows.map((row) => this.mapRunRow(row));
  }

  async findRunWithResults(runId: string): Promise<{
    run: EvalRunRecord;
    results: EvalResultRecord[];
  } | null> {
    if (!this.prisma) {
      const run = this.memRuns.get(runId);
      if (!run) return null;
      return { run, results: this.memResults.get(runId) ?? [] };
    }
    const row = await this.prisma.client.evalRun.findUnique({
      where: { id: runId },
      include: { results: { orderBy: { createdAt: 'asc' } } },
    });
    if (!row) return null;
    return {
      run: this.mapRunRow(row),
      results: row.results.map((item) => ({
        id: item.id,
        evalRunId: item.evalRunId,
        caseId: item.caseId,
        caseVersion: item.caseVersion,
        passed: item.passed,
        overallScore: item.overallScore,
        graderScores: asObject(item.graderScoresJson) as Record<
          string,
          GraderScoreDetail
        >,
        actualOutput: asObject(item.actualOutputJson),
        latencyMs: item.latencyMs,
        totalTokens: item.totalTokens,
        ...(item.traceId ? { traceId: item.traceId } : {}),
        createdAt: item.createdAt.toISOString(),
      })),
    };
  }

  private mapSuiteRow(row: {
    id: string;
    slug: string;
    name: string;
    description: string;
    datasetId: string;
    gradersJson: unknown;
    thresholdsJson: unknown;
    judgeConfigJson: unknown;
    baselineRunId: string | null;
    active: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): EvalSuiteRecord {
    const rawGraders = Array.isArray(row.gradersJson) ? row.gradersJson : [];
    const graders = rawGraders
      .map((item) => graderSpecSchema.safeParse(item))
      .filter((parsed) => parsed.success)
      .map((parsed) => parsed.data);
    const parsedJudge = judgeConfigSchema.safeParse(row.judgeConfigJson);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      datasetId: row.datasetId,
      graders,
      thresholds: asNumberMap(row.thresholdsJson),
      judgeConfig: parsedJudge.success
        ? parsedJudge.data
        : { temperature: 0, maxTokensBudget: 50_000, concurrency: 3 },
      ...(row.baselineRunId ? { baselineRunId: row.baselineRunId } : {}),
      active: row.active,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private mapRunRow(row: {
    id: string;
    suiteId: string;
    triggerSource: string;
    triggeredBy: string | null;
    status: string;
    targetSnapshotJson: unknown;
    baselineRunId: string | null;
    summaryMetricsJson: unknown;
    gateResultJson: unknown;
    langfuseRunName: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
  }): EvalRunRecord {
    const gateRaw = asObject(row.gateResultJson);
    return {
      id: row.id,
      suiteId: row.suiteId,
      triggerSource: row.triggerSource as EvalTriggerSource,
      ...(row.triggeredBy ? { triggeredBy: row.triggeredBy } : {}),
      status: row.status as EvalRunStatus,
      targetSnapshot: asObject(row.targetSnapshotJson),
      ...(row.baselineRunId ? { baselineRunId: row.baselineRunId } : {}),
      summaryMetrics: asNumberMap(row.summaryMetricsJson),
      gateResult: {
        passed: Boolean(gateRaw.passed),
        checks: Array.isArray(gateRaw.checks)
          ? (gateRaw.checks as EvalRunRecord['gateResult']['checks'])
          : [],
        ...(Array.isArray(gateRaw.diff)
          ? { diff: gateRaw.diff as EvalCaseDiffItem[] }
          : {}),
        ...(typeof gateRaw.abortReason === 'string'
          ? { abortReason: gateRaw.abortReason }
          : {}),
      },
      ...(row.langfuseRunName ? { langfuseRunName: row.langfuseRunName } : {}),
      ...(row.startedAt ? { startedAt: row.startedAt.toISOString() } : {}),
      ...(row.finishedAt ? { finishedAt: row.finishedAt.toISOString() } : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }
}
