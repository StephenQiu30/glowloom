import {randomUUID} from 'node:crypto';
import {Injectable, Optional} from '@nestjs/common';
import {AgentError} from '@/common/errors/agent.errors.js';
import {z} from 'zod';
import {
  failureSample,
  publicCase,
  type CaptureAuthority,
} from '@/modules/evals/eval-case.helper.js';
import {Prisma} from '@/generated/prisma/client.js';
import {PrismaService} from '@/infrastructure/prisma/prisma.service.js';
import {
  createEvalCaseSchema,
  createEvalDatasetSchema,
  createEvalSuiteSchema,
  graderSpecSchema,
  judgeConfigSchema,
  updateEvalDatasetSchema,
  type UpdateEvalDatasetInput,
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
} from '@/modules/evals/eval.types.js';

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

  async captureFailure(
    datasetId: string,
    {runId, ...session}: CaptureAuthority,
  ): Promise<EvalCaseRecord> {
    if (!this.prisma) throw new AgentError('not_found', '运行不可用', 404);
    return this.prisma.client.$transaction(async tx => {
      // Serialize repeat submissions without copying any application data from Go.
      const locked = await tx.$queryRaw<unknown>(
        Prisma.sql`SELECT id FROM agent.eval_datasets WHERE id = ${datasetId}::uuid AND active FOR UPDATE`,
      );
      if (!z.array(z.object({id: z.uuid()})).parse(locked).length)
        throw new AgentError('not_found', '评测集不可用', 404);
      const source = await tx.serviceRun.findFirst({
        where: {
          id: runId,
          session: {...session, archivedAt: null},
          status: {in: ['failed', 'cancelled']},
        },
        select: {status: true, usedModelRequests: true, usedToolSteps: true},
      });
      if (!source) throw new AgentError('not_found', '运行不可用', 404);
      const previous = await tx.evalCase.findFirst({
        where: {datasetId, sourceType: 'captured_from_run', sourceRunId: runId},
      });
      if (previous) return publicCase(previous);
      const {input, title, tags, sourceType, active} = failureSample(source);
      const row = await tx.evalCase.create({
        data: {
          id: randomUUID(),
          datasetId,
          title,
          tags,
          sourceType,
          sourceRunId: runId,
          active,
          inputJson: toJsonValue(input),
        },
      });
      return publicCase(row);
    });
  }

  async createDataset(raw: CreateEvalDatasetInput): Promise<EvalDatasetRecord> {
    const input = createEvalDatasetSchema.parse(raw);
    const id = randomUUID();
    const now = new Date();
    if (!this.prisma) {
      if ([...this.memDatasets.values()].some(d => d.slug === input.slug)) {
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
        ...(input.createdBy ? {createdBy: input.createdBy} : {}),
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
      ...(row.createdBy ? {createdBy: row.createdBy} : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async updateDataset(
    id: string,
    raw: UpdateEvalDatasetInput,
  ): Promise<EvalDatasetRecord> {
    const {version, name, description, active} =
      updateEvalDatasetSchema.parse(raw);
    const fields = {
      ...(name !== undefined ? {name} : {}),
      ...(description !== undefined ? {description} : {}),
      ...(active !== undefined ? {active} : {}),
    };
    const updatedAt = new Date();
    if (!this.prisma) {
      const original = this.memDatasets.get(id);
      if (original?.version !== version)
        throw new AgentError('conflict', '评测集已变化，请刷新', 409);
      const updated = {
        ...original,
        ...fields,
        version: version + 1,
        updatedAt: updatedAt.toISOString(),
      };
      this.memDatasets.set(id, updated);
      return updated;
    }
    const [row] = await this.prisma.client.evalDataset.updateManyAndReturn({
      where: {id, version},
      data: {...fields, version: {increment: 1}, updatedAt},
    });
    if (!row) throw new AgentError('conflict', '评测集已变化，请刷新', 409);
    return {
      id: row.id,
      slug: row.slug,
      domain: row.domain as EvalDomain,
      active: row.active,
      name: row.name,
      description: row.description,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // Never cascade a configuration removal to cases, suites or prior results.
  async deleteDataset(id: string): Promise<boolean> {
    if (!this.prisma) {
      if (
        [...this.memCases.values(), ...this.memSuites.values()].some(
          item => item.datasetId === id,
        )
      )
        return false;
      return this.memDatasets.delete(id);
    }
    return this.prisma.client.$transaction(async tx => {
      // Lock the FK parent before checking dependencies to avoid a concurrent insert
      // being removed by the database's ON DELETE CASCADE.
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM agent.eval_datasets WHERE id=${id}::uuid FOR UPDATE`,
      );
      return (
        (
          await tx.evalDataset.deleteMany({
            where: {id, cases: {none: {}}, suites: {none: {}}},
          })
        ).count > 0
      );
    });
  }

  async deleteSuite(id: string): Promise<boolean> {
    if (!this.prisma) {
      if ([...this.memRuns.values()].some(item => item.suiteId === id))
        return false;
      return this.memSuites.delete(id);
    }
    return this.prisma.client.$transaction(async tx => {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM agent.eval_suites WHERE id=${id}::uuid FOR UPDATE`,
      );
      return (
        (await tx.evalSuite.deleteMany({where: {id, runs: {none: {}}}})).count >
        0
      );
    });
  }

  async getActiveDataset(id: string) {
    if (!this.prisma) {
      const dataset = this.memDatasets.get(id);
      return dataset?.active ? dataset : null;
    }
    return this.prisma.client.evalDataset.findUnique({
      where: {id, active: true},
      select: {id: true, version: true},
    });
  }

  async listDatasets(domain?: EvalDomain): Promise<EvalDatasetRecord[]> {
    if (!this.prisma) {
      return [...this.memDatasets.values()]
        .filter(d => (!domain ? true : d.domain === domain))
        .map(d => ({
          ...d,
          caseCount: [...this.memCases.values()].filter(
            c => c.datasetId === d.id && c.active,
          ).length,
        }))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }
    const rows = await this.prisma.client.evalDataset.findMany({
      where: domain ? {domain} : {},
      include: {
        _count: {
          select: {
            cases: {
              where: {active: true, sourceType: 'manual', sourceRunId: null},
            },
          },
        },
      },
      orderBy: {createdAt: 'desc'},
    });
    return rows.map(row => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      domain: row.domain as EvalDomain,
      active: row.active,
      version: row.version,
      caseCount: row._count.cases,
      ...(row.createdBy ? {createdBy: row.createdBy} : {}),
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
        inputJson: toJsonValue(input.input),
        expectationsJson: toJsonValue(input.expectations),
        rubricJson: toJsonValue(input.rubric),
        active: input.active,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
    });
    return publicCase(row);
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
      if (patch.version !== undefined && existing.version !== patch.version)
        throw new AgentError('conflict', '用例已变化，请刷新', 409);
      const updated: EvalCaseRecord = {
        ...existing,
        ...(patch.title !== undefined ? {title: patch.title} : {}),
        ...(patch.tags !== undefined ? {tags: patch.tags} : {}),
        ...(patch.input !== undefined ? {input: patch.input} : {}),
        ...(patch.expectations !== undefined
          ? {expectations: patch.expectations}
          : {}),
        ...(patch.rubric !== undefined ? {rubric: patch.rubric} : {}),
        ...(patch.active !== undefined ? {active: patch.active} : {}),
        version: existing.version + 1,
        updatedAt: now.toISOString(),
      };
      this.memCases.set(id, updated);
      return updated;
    }
    const existing = await this.prisma.client.evalCase.findUnique({
      where: {id},
    });
    if (!existing)
      throw new AgentError('not_found', `Eval case ${id} not found`, 404);
    if (patch.version !== undefined && existing.version !== patch.version)
      throw new AgentError('conflict', '用例已变化，请刷新', 409);
    if (existing.sourceType !== 'manual' || existing.sourceRunId)
      throw new AgentError(
        'conflict',
        '采集记录只读，请另建已审核的脱敏用例',
        409,
      );
    const [row] = await this.prisma.client.evalCase.updateManyAndReturn({
      where: {
        id,
        version: existing.version,
        sourceType: 'manual',
        sourceRunId: null,
      },
      data: {
        ...(patch.title !== undefined ? {title: patch.title} : {}),
        ...(patch.tags !== undefined ? {tags: toJsonValue(patch.tags)} : {}),
        ...(patch.input !== undefined
          ? {inputJson: toJsonValue(patch.input)}
          : {}),
        ...(patch.expectations !== undefined
          ? {expectationsJson: toJsonValue(patch.expectations)}
          : {}),
        ...(patch.rubric !== undefined
          ? {rubricJson: toJsonValue(patch.rubric)}
          : {}),
        ...(patch.active !== undefined ? {active: patch.active} : {}),
        version: existing.version + 1,
        updatedAt: now,
      },
    });
    if (!row) throw new AgentError('conflict', '用例已变化，请刷新', 409);
    return publicCase(row);
  }

  async deleteCase(id: string): Promise<boolean> {
    if (!this.prisma) {
      if (
        [...this.memResults.values()].some(rows =>
          rows.some(row => row.caseId === id),
        )
      )
        return false;
      return this.memCases.delete(id);
    }
    return this.prisma.client.$transaction(async tx => {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM agent.eval_cases WHERE id=${id}::uuid FOR UPDATE`,
      );
      const referenced = await tx.evalRun.findFirst({
        where: {targetSnapshotJson: {path: ['cases'], array_contains: [{id}]}},
        select: {id: true},
      });
      if (referenced) return false;
      return (
        (await tx.evalCase.deleteMany({where: {id, results: {none: {}}}}))
          .count > 0
      );
    });
  }

  async listCases(
    datasetId: string,
    activeOnly = false,
  ): Promise<EvalCaseRecord[]> {
    if (!this.prisma) {
      return [...this.memCases.values()]
        .filter(c => c.datasetId === datasetId && (!activeOnly || c.active))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    }
    const rows = await this.prisma.client.evalCase.findMany({
      where: {
        datasetId,
        ...(activeOnly
          ? {active: true, sourceType: 'manual', sourceRunId: null}
          : {}),
      },
      orderBy: {createdAt: 'desc'},
    });
    return rows.map(publicCase);
  }

  async createSuite(raw: CreateEvalSuiteInput): Promise<EvalSuiteRecord> {
    const input = createEvalSuiteSchema.parse(raw);
    const id = randomUUID();
    const now = new Date();
    if (!this.prisma) {
      if ([...this.memSuites.values()].some(s => s.slug === input.slug)) {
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
        ...(input.baselineRunId ? {baselineRunId: input.baselineRunId} : {}),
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
      if (
        patch.updatedAt !== undefined &&
        existing.updatedAt !== patch.updatedAt
      )
        throw new AgentError('conflict', '套件已变化，请刷新', 409);
      const updated: EvalSuiteRecord = {
        ...existing,
        ...(patch.name !== undefined ? {name: patch.name} : {}),
        ...(patch.description !== undefined
          ? {description: patch.description}
          : {}),
        ...(patch.datasetId !== undefined ? {datasetId: patch.datasetId} : {}),
        ...(patch.graders !== undefined ? {graders: patch.graders} : {}),
        ...(patch.thresholds !== undefined
          ? {thresholds: patch.thresholds}
          : {}),
        ...(patch.judgeConfig !== undefined
          ? {judgeConfig: patch.judgeConfig}
          : {}),
        ...(patch.baselineRunId ? {baselineRunId: patch.baselineRunId} : {}),
        ...(patch.active !== undefined ? {active: patch.active} : {}),
        updatedAt: now.toISOString(),
      };
      if (patch.baselineRunId === null) delete updated.baselineRunId;
      this.memSuites.set(id, updated);
      return updated;
    }
    const [row] = await this.prisma.client.evalSuite.updateManyAndReturn({
      where: {
        id,
        ...(patch.updatedAt ? {updatedAt: new Date(patch.updatedAt)} : {}),
      },
      data: {
        ...(patch.name !== undefined ? {name: patch.name} : {}),
        ...(patch.description !== undefined
          ? {description: patch.description}
          : {}),
        ...(patch.datasetId !== undefined ? {datasetId: patch.datasetId} : {}),
        ...(patch.graders !== undefined
          ? {gradersJson: toJsonValue(patch.graders)}
          : {}),
        ...(patch.thresholds !== undefined
          ? {thresholdsJson: toJsonValue(patch.thresholds)}
          : {}),
        ...(patch.judgeConfig !== undefined
          ? {judgeConfigJson: toJsonValue(patch.judgeConfig)}
          : {}),
        ...(patch.baselineRunId !== undefined
          ? {baselineRunId: patch.baselineRunId}
          : {}),
        ...(patch.active !== undefined ? {active: patch.active} : {}),
        updatedAt: now,
      },
    });
    if (!row) throw new AgentError('conflict', '套件已变化，请刷新', 409);
    return this.mapSuiteRow(row);
  }

  async findSuite(idOrSlug: string): Promise<EvalSuiteRecord | undefined> {
    if (!this.prisma) {
      return (
        this.memSuites.get(idOrSlug) ??
        [...this.memSuites.values()].find(s => s.slug === idOrSlug)
      );
    }
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        idOrSlug,
      );
    const row = isUuid
      ? await this.prisma.client.evalSuite.findUnique({
          where: {id: idOrSlug},
        })
      : await this.prisma.client.evalSuite.findUnique({
          where: {slug: idOrSlug},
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
      orderBy: {createdAt: 'desc'},
    });
    return rows.map(row => this.mapSuiteRow(row));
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
        ...(input.triggeredBy ? {triggeredBy: input.triggeredBy} : {}),
        status: 'running',
        targetSnapshot: input.targetSnapshot,
        ...(input.baselineRunId ? {baselineRunId: input.baselineRunId} : {}),
        summaryMetrics: {},
        gateResult: {passed: false, checks: []},
        ...(input.langfuseRunName
          ? {langfuseRunName: input.langfuseRunName}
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
      if (existing.status !== 'running')
        throw new AgentError('conflict', '评测已结束', 409);
      const savedResults: EvalResultRecord[] = input.results.map(r => ({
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
        ...(r.traceId ? {traceId: r.traceId} : {}),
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

    return this.prisma.client.$transaction(async tx => {
      if (input.results.length > 0) {
        await tx.evalResult.createMany({
          data: input.results.map(r => ({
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
      const row = await tx.evalRun.update({
        where: {id: runId, status: 'running'},
        data: {
          status: input.status,
          summaryMetricsJson: toJsonValue(input.summaryMetrics),
          gateResultJson: toJsonValue(input.gateResult),
          finishedAt,
        },
      });
      return this.mapRunRow(row);
    });
  }

  async listRuns(suiteId?: string, limit = 30): Promise<EvalRunRecord[]> {
    const safeLimit = Math.max(1, Math.min(100, limit));
    if (!this.prisma) {
      return [...this.memRuns.values()]
        .filter(r => (!suiteId ? true : r.suiteId === suiteId))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, safeLimit);
    }
    const rows = await this.prisma.client.evalRun.findMany({
      where: suiteId ? {suiteId} : {},
      orderBy: {createdAt: 'desc'},
      take: safeLimit,
    });
    return rows.map(row => this.mapRunRow(row));
  }

  async findRunWithResults(runId: string): Promise<{
    run: EvalRunRecord;
    results: EvalResultRecord[];
  } | null> {
    if (!this.prisma) {
      const run = this.memRuns.get(runId);
      if (!run) return null;
      return {run, results: this.memResults.get(runId) ?? []};
    }
    const row = await this.prisma.client.evalRun.findUnique({
      where: {id: runId},
      include: {results: {orderBy: {createdAt: 'asc'}}},
    });
    if (!row) return null;
    return {
      run: this.mapRunRow(row),
      results: row.results.map(item => ({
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
        ...(item.traceId ? {traceId: item.traceId} : {}),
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
    const graders = z
      .array(graderSpecSchema)
      .min(1)
      .max(16)
      .parse(row.gradersJson);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      datasetId: row.datasetId,
      graders,
      thresholds: z.record(z.string(), z.number()).parse(row.thresholdsJson),
      judgeConfig: judgeConfigSchema.parse(row.judgeConfigJson),
      ...(row.baselineRunId ? {baselineRunId: row.baselineRunId} : {}),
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
      ...(row.triggeredBy ? {triggeredBy: row.triggeredBy} : {}),
      status: row.status as EvalRunStatus,
      targetSnapshot: asObject(row.targetSnapshotJson),
      ...(row.baselineRunId ? {baselineRunId: row.baselineRunId} : {}),
      summaryMetrics: asNumberMap(row.summaryMetricsJson),
      gateResult: {
        passed: gateRaw.passed === true,
        checks: Array.isArray(gateRaw.checks)
          ? (gateRaw.checks as EvalRunRecord['gateResult']['checks'])
          : [],
        ...(Array.isArray(gateRaw.diff)
          ? {diff: gateRaw.diff as EvalCaseDiffItem[]}
          : {}),
        ...(typeof gateRaw.abortReason === 'string'
          ? {abortReason: gateRaw.abortReason}
          : {}),
      },
      ...(row.langfuseRunName ? {langfuseRunName: row.langfuseRunName} : {}),
      ...(row.startedAt ? {startedAt: row.startedAt.toISOString()} : {}),
      ...(row.finishedAt ? {finishedAt: row.finishedAt.toISOString()} : {}),
      createdAt: row.createdAt.toISOString(),
    };
  }
}
