import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import {AgentHttpExceptionFilter} from '@/common/errors/http-exception.filter.js';
import {
  AllowBearerOnly,
  ServiceAuthGuard,
} from '@/common/guards/service-auth.guard.js';
import {TraceContextInterceptor} from '@/common/interceptors/trace-context.interceptor.js';
import {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {
  captureRunCaseSchema,
  EvalCaptureService,
} from '@/modules/evals/eval-capture.service.js';
import {EvalRepository} from '@/modules/evals/eval.repository.js';
import {EvalRunnerService} from '@/modules/evals/eval-runner.service.js';
import {
  createEvalCaseSchema,
  createEvalDatasetSchema,
  createEvalSuiteSchema,
  evalDomainSchema,
  evalTriggerSourceSchema,
  updateEvalCaseSchema,
  updateEvalDatasetSchema,
  type EvalRunRecord,
  updateEvalSuiteSchema,
} from '@/modules/evals/eval.types.js';
import {GraderRegistryService} from '@/modules/evals/grader-registry.service.js';
import {HitlCheckpointService} from '@/modules/hitl/hitl-checkpoint.service.js';
import {HitlPolicyEngineService} from '@/modules/hitl/hitl-policy.service.js';
import {
  interruptKindSchema,
  interruptStatusSchema,
  upsertHitlPolicySchema,
} from '@/modules/hitl/hitl.types.js';
import {GATEWAY_ORCHESTRATOR_TOKEN} from '@/modules/gateway/gateway.types.js';
import type {GatewayTextGenerator} from '@/modules/orchestration/orchestration.types.js';

const evalJudgeIdentitySchema = z.strictObject({
  actorId: z.uuid(),
  orgId: z.uuid(),
  scopeId: z.uuid(),
  projectId: z.uuid(),
});
const triggerEvalRunSchema = z.strictObject({
  triggerSource: evalTriggerSourceSchema.default('admin_manual'),
  identity: evalJudgeIdentitySchema.optional(),
});

function parseBoundedLimit(
  raw: string | undefined,
  fallback: number,
  max = 200,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = z.coerce.number().int().min(1).max(max).parse(raw);
  return parsed;
}

function runOverview({
  id,
  suiteId,
  triggerSource,
  status,
  summaryMetrics,
  gateResult,
  baselineRunId,
  createdAt,
  finishedAt,
}: EvalRunRecord) {
  return {
    id,
    suiteId,
    triggerSource,
    status,
    summaryMetrics,
    gateResult,
    baselineRunId,
    createdAt,
    finishedAt,
  };
}

/**
 * Agent-owned internal Admin Governance HTTP API (Design 58 §4.4).
 * Consumed via Go's thin `platform_admin`-authenticated proxy (`/api/platform/agent-governance/*`)
 * and dynamic CI CLI (`eval.cli.ts`).
 */
@Controller('/internal/admin/governance')
@UseGuards(ServiceAuthGuard)
@AllowBearerOnly()
@UseInterceptors(TraceContextInterceptor)
@UseFilters(AgentHttpExceptionFilter)
export class AdminGovernanceController {
  constructor(
    private readonly hitlCheckpoints: HitlCheckpointService,
    private readonly hitlPolicies: HitlPolicyEngineService,
    private readonly evalRepo: EvalRepository,
    private readonly evalGraders: GraderRegistryService,
    private readonly evalRunner: EvalRunnerService,
    private readonly evalCapture: EvalCaptureService,
    @Optional() private readonly contextMemory?: ContextMemoryRepository,
    @Optional()
    @Inject(GATEWAY_ORCHESTRATOR_TOKEN)
    private readonly judgeGateway?: GatewayTextGenerator,
  ) {}

  private auth(authorization?: string) {
    // Enforced natively by @UseGuards(ServiceAuthGuard) + @AllowBearerOnly().
    void authorization;
  }

  // ---- Memory & Context Health ----

  @Get('/memory/overview')
  async getMemoryOverview(
    @Headers('authorization') authorization: string | undefined,
    @Query('projectId') projectId?: string,
  ) {
    this.auth(authorization);
    if (!this.contextMemory) {
      return {
        activeSummaries: 0,
        invalidatedSummaries: 0,
        activePreferences: 0,
        projectScopedPreferences: 0,
        actorScopedPreferences: 0,
        recentManifests: 0,
        compactionRecommendedCount: 0,
        recentManifestSamples: [],
      };
    }
    return this.contextMemory.getMemoryHealthOverview(
      projectId ? z.uuid().parse(projectId) : undefined,
    );
  }

  // ---- 3. Dynamic Zero-Hardcoded Evals ----

  @Get('/evals/graders')
  listGraders(@Headers('authorization') authorization: string | undefined) {
    this.auth(authorization);
    return {items: this.evalGraders.listRegistered()};
  }

  @Get('/evals/datasets')
  async listEvalDatasets(
    @Headers('authorization') authorization: string | undefined,
    @Query('domain') domain?: string,
  ) {
    this.auth(authorization);
    const parsedDomain = domain ? evalDomainSchema.parse(domain) : undefined;
    const items = await this.evalRepo.listDatasets(parsedDomain);
    return {items};
  }

  @Post('/evals/datasets')
  async createEvalDataset(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-glowloom-admin-actor') adminActor: string | undefined,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = createEvalDatasetSchema.parse({
      ...(rawBody && typeof rawBody === 'object' ? rawBody : {}),
      createdBy: z.uuid().parse(adminActor),
    });
    return this.evalRepo.createDataset(parsed);
  }

  @Patch('/evals/datasets/:id')
  async updateEvalDataset(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() raw: unknown,
  ) {
    this.auth(authorization);
    return this.evalRepo.updateDataset(
      z.uuid().parse(id),
      updateEvalDatasetSchema.parse(raw),
    );
  }

  @Delete('/evals/datasets/:id')
  async deleteEvalDataset(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    return {deleted: await this.evalRepo.deleteDataset(z.uuid().parse(id))};
  }

  @Get('/evals/datasets/:datasetId/cases')
  async listEvalCases(
    @Headers('authorization') authorization: string | undefined,
    @Param('datasetId') datasetId: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    this.auth(authorization);
    const items = await this.evalRepo.listCases(
      z.uuid().parse(datasetId),
      activeOnly === 'true',
    );
    return {items};
  }

  @Post('/evals/cases')
  async createEvalCase(
    @Headers('authorization') authorization: string | undefined,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = createEvalCaseSchema.parse(rawBody);
    return this.evalRepo.createCase(parsed);
  }

  @Patch('/evals/cases/:id')
  async updateEvalCase(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = updateEvalCaseSchema.parse(rawBody);
    return this.evalRepo.updateCase(z.uuid().parse(id), parsed);
  }

  @Delete('/evals/cases/:id')
  async deleteEvalCase(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    const deleted = await this.evalRepo.deleteCase(z.uuid().parse(id));
    return {deleted};
  }

  @Post('/evals/capture-run/:runId')
  async captureEvalCaseFromRun(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-glowloom-admin-actor') actorId: string,
    @Headers('x-glowloom-eval-org') orgId: string,
    @Headers('x-glowloom-eval-project') projectId: string,
    @Headers('x-glowloom-eval-scope') scopeId: string,
    @Headers('x-glowloom-eval-run') sourceRunId: string,
    @Param('runId') runId: string,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = captureRunCaseSchema.parse(rawBody);
    return this.evalCapture.captureFromRun(z.uuid().parse(runId), parsed, {
      actorId: z.uuid().parse(actorId),
      orgId: z.uuid().parse(orgId),
      projectId: z.uuid().parse(projectId),
      scopeId: z.uuid().parse(scopeId),
      runId: z.uuid().parse(sourceRunId),
    });
  }

  @Get('/evals/suites')
  async listEvalSuites(
    @Headers('authorization') authorization: string | undefined,
  ) {
    this.auth(authorization);
    const items = await this.evalRepo.listSuites();
    return {items};
  }

  @Post('/evals/suites')
  async createEvalSuite(
    @Headers('authorization') authorization: string | undefined,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = createEvalSuiteSchema.parse(rawBody);
    return this.evalRepo.createSuite(parsed);
  }

  @Patch('/evals/suites/:id')
  async updateEvalSuite(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = updateEvalSuiteSchema.parse(rawBody);
    return this.evalRepo.updateSuite(z.uuid().parse(id), parsed);
  }

  @Delete('/evals/suites/:id')
  async deleteEvalSuite(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    return {deleted: await this.evalRepo.deleteSuite(z.uuid().parse(id))};
  }

  @Post('/evals/suites/:idOrSlug/run')
  async runEvalSuite(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-glowloom-admin-actor') adminActor: string | undefined,
    @Param('idOrSlug') idOrSlug: string,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = triggerEvalRunSchema.parse(rawBody ?? {});
    const triggeredBy = adminActor ? z.uuid().parse(adminActor) : undefined;
    if (!triggeredBy && parsed.triggerSource === 'admin_manual')
      throw new AgentError('unauthorized', '缺少操作人', 403);
    return runOverview(
      await this.evalRunner.runSuite({
        suiteIdOrSlug: idOrSlug,
        triggerSource: triggeredBy ? 'admin_manual' : parsed.triggerSource,
        ...(triggeredBy ? {triggeredBy} : {}),
        ...(this.judgeGateway ? {judgeGateway: this.judgeGateway} : {}),
        ...(parsed.identity ? {identity: parsed.identity} : {}),
      }),
    );
  }

  @Get('/evals/runs')
  async listEvalRuns(
    @Headers('authorization') authorization: string | undefined,
    @Query('suiteId') suiteId?: string,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const items = await this.evalRepo.listRuns(
      suiteId ? z.uuid().parse(suiteId) : undefined,
      parseBoundedLimit(limit, 30),
    );
    return {items: items.map(runOverview)};
  }

  @Get('/evals/runs/:id')
  async getEvalRun(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    const found = await this.evalRepo.findRunWithResults(z.uuid().parse(id));
    if (!found) {
      throw new AgentError('not_found', `Eval run ${id} not found`, 404);
    }
    return {
      run: runOverview(found.run),
      results: found.results.map(
        ({
          caseId,
          caseVersion,
          passed,
          overallScore,
          latencyMs,
          totalTokens,
          graderScores,
        }) => ({
          caseId,
          caseVersion,
          passed,
          overallScore,
          latencyMs,
          totalTokens,
          scores: Object.fromEntries(
            Object.entries(graderScores).flatMap(([id, score]) =>
              Number.isFinite(score?.score) ? [[id, score.score]] : [],
            ),
          ),
        }),
      ),
    };
  }

  // ---- 4. HITL Interrupts & Policies ----

  @Get('/hitl/metrics')
  async getHitlMetrics(
    @Headers('authorization') authorization: string | undefined,
    @Query('projectId') projectId?: string,
  ) {
    this.auth(authorization);
    return this.hitlCheckpoints.getMetrics(
      projectId ? {projectId: z.uuid().parse(projectId)} : undefined,
    );
  }

  @Get('/hitl/interrupts')
  async listHitlInterrupts(
    @Headers('authorization') authorization: string | undefined,
    @Query('projectId') projectId?: string,
    @Query('runId') runId?: string,
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const parsedStatus = interruptStatusSchema.optional().parse(status);
    const parsedKind = interruptKindSchema.optional().parse(kind);
    const items = await this.hitlCheckpoints.listInterrupts({
      ...(projectId ? {projectId: z.uuid().parse(projectId)} : {}),
      ...(runId ? {runId: z.uuid().parse(runId)} : {}),
      ...(parsedStatus ? {status: parsedStatus} : {}),
      ...(parsedKind ? {kind: parsedKind} : {}),
      ...(limit !== undefined ? {limit: parseBoundedLimit(limit, 50)} : {}),
    });
    const labels = {
      clarification: '补充信息',
      plan_review: '计划审核',
      action_approval: '操作确认',
      checkpoint_handoff: '阶段反馈',
    };
    return {
      items: items.map(item => ({
        id: item.id,
        runId: item.runId,
        sessionId: item.sessionId,
        projectId: item.projectId,
        kind: item.kind,
        status: item.status,
        title: labels[item.kind],
        summary: '',
        allowedActions: [],
        resolutionAction: item.resolutionAction,
        expiresAt: item.expiresAt,
        createdAt: item.createdAt,
      })),
    };
  }

  @Get('/hitl/effective-policy')
  async readHitlPolicy(
    @Headers('authorization') authorization: string | undefined,
    @Query('projectId') projectId?: string,
  ) {
    this.auth(authorization);
    return this.hitlPolicies.readPolicy(z.uuid().optional().parse(projectId));
  }
  @Get('/hitl/policies')
  async listHitlPolicies(
    @Headers('authorization') authorization: string | undefined,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const items = await this.hitlPolicies.listPolicies(
      parseBoundedLimit(limit, 50),
    );
    return {items};
  }

  @Put('/hitl/policies')
  async upsertHitlPolicy(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-glowloom-admin-actor') adminActor: string | undefined,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = upsertHitlPolicySchema.parse({
      ...(rawBody && typeof rawBody === 'object' ? rawBody : {}),
      updatedBy: z.uuid().parse(adminActor),
    });
    if (parsed.scopeType !== 'global') z.uuid().parse(parsed.scopeId);
    return this.hitlPolicies.savePolicy(parsed);
  }
}
