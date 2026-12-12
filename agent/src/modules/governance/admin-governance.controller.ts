import { timingSafeEqual } from 'node:crypto';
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
} from '@nestjs/common';
import { z } from 'zod';
import { AgentError } from '../../common/errors/agent.errors.js';
import { AGENT_SERVICE_TOKEN } from '../../common/tokens.js';
import { ContextMemoryRepository } from '../context/context-memory.repository.js';
import {
  captureRunCaseSchema,
  EvalCaptureService,
} from '../evals/eval-capture.service.js';
import { EvalRepository } from '../evals/eval.repository.js';
import { EvalRunnerService } from '../evals/eval-runner.service.js';
import {
  createEvalCaseSchema,
  createEvalDatasetSchema,
  createEvalSuiteSchema,
  evalDomainSchema,
  evalTriggerSourceSchema,
  updateEvalCaseSchema,
  updateEvalSuiteSchema,
} from '../evals/eval.types.js';
import { GraderRegistryService } from '../evals/grader-registry.service.js';
import { HitlCheckpointService } from '../hitl/hitl-checkpoint.service.js';
import { HitlPolicyEngineService } from '../hitl/hitl-policy.service.js';
import {
  interruptKindSchema,
  interruptStatusSchema,
  respondInterruptSchema,
  upsertHitlPolicySchema,
} from '../hitl/hitl.types.js';
import {
  KnowledgeAuditRepository,
  type KnowledgeAuditStatus,
  type KnowledgeSourceKind,
} from '../rag/knowledge-audit.repository.js';
import { StructureAwareChunkerService } from '../rag/structure-aware-chunker.service.js';

const auditPreviewSchema = z.object({
  orgId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  sourceId: z.uuid().optional(),
  sourceKind: z
    .enum(['script', 'text_document', 'canvas_note'])
    .default('text_document'),
  sourceTitle: z.string().trim().min(1).max(200),
  sourceVersion: z.string().trim().min(1).max(128).default('preview'),
  text: z.string().max(1_000_000),
  persist: z.boolean().default(false),
});

const triggerEvalRunSchema = z.object({
  triggerSource: evalTriggerSourceSchema.default('admin_manual'),
  triggeredBy: z.uuid().optional(),
  targetSnapshot: z.record(z.string(), z.unknown()).optional(),
});

function verifyBearerToken(header: string | undefined, expected: string): void {
  if (!expected) return;
  const prefix = 'Bearer ';
  if (!header || !header.startsWith(prefix)) {
    throw new AgentError(
      'unauthorized',
      'Missing governance service token',
      401,
    );
  }
  const supplied = Buffer.from(header.slice(prefix.length), 'utf8');
  const target = Buffer.from(expected, 'utf8');
  if (supplied.length !== target.length || !timingSafeEqual(supplied, target)) {
    throw new AgentError(
      'unauthorized',
      'Invalid governance service token',
      401,
    );
  }
}

/**
 * Agent-owned internal Admin Governance HTTP API (Design 58 §4.4).
 * Consumed via Go's thin `platform_admin`-authenticated proxy (`/api/platform/agent-governance/*`)
 * and dynamic CI CLI (`eval.cli.ts`).
 */
@Controller('/internal/admin/governance')
export class AdminGovernanceController {
  constructor(
    @Inject(AGENT_SERVICE_TOKEN)
    private readonly serviceToken: string,
    private readonly knowledgeAudits: KnowledgeAuditRepository,
    private readonly chunker: StructureAwareChunkerService,
    private readonly hitlCheckpoints: HitlCheckpointService,
    private readonly hitlPolicies: HitlPolicyEngineService,
    private readonly evalRepo: EvalRepository,
    private readonly evalGraders: GraderRegistryService,
    private readonly evalRunner: EvalRunnerService,
    private readonly evalCapture: EvalCaptureService,
    @Optional() private readonly contextMemory?: ContextMemoryRepository,
  ) {}

  private auth(authorization?: string) {
    verifyBearerToken(authorization, this.serviceToken);
  }

  // ---- 1. Knowledge Base Ingestion Quality & Audits ----

  @Get('/knowledge/projects')
  async listKnowledgeProjects(
    @Headers('authorization') authorization: string | undefined,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const items = await this.knowledgeAudits.getProjectSummaries(
      limit ? Number(limit) : 50,
    );
    return { items };
  }

  @Get('/knowledge/audits')
  async listKnowledgeAudits(
    @Headers('authorization') authorization: string | undefined,
    @Query('projectId') projectId?: string,
    @Query('status') status?: string,
    @Query('sourceKind') sourceKind?: string,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const validStatus =
      status === 'passed' ||
      status === 'warned' ||
      status === 'rejected' ||
      status === 'failed'
        ? (status as KnowledgeAuditStatus)
        : undefined;
    const validKind =
      sourceKind === 'script' ||
      sourceKind === 'text_document' ||
      sourceKind === 'canvas_note'
        ? (sourceKind as KnowledgeSourceKind)
        : undefined;
    const items = await this.knowledgeAudits.listAudits({
      ...(projectId ? { projectId } : {}),
      ...(validStatus ? { status: validStatus } : {}),
      ...(validKind ? { sourceKind: validKind } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
    });
    return { items };
  }

  @Get('/knowledge/audits/:id')
  async getKnowledgeAudit(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    const item = await this.knowledgeAudits.findAuditById(id);
    if (!item) {
      throw new AgentError('not_found', `Knowledge audit ${id} not found`, 404);
    }
    return item;
  }

  @Post('/knowledge/audit-preview')
  async previewKnowledgeAudit(
    @Headers('authorization') authorization: string | undefined,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const input = auditPreviewSchema.parse(rawBody);
    const started = Date.now();
    const report = this.chunker.analyzeAndChunk({
      sourceTitle: input.sourceTitle,
      text: input.text,
    });
    let audit;
    if (input.persist && input.orgId && input.projectId && input.sourceId) {
      audit = await this.knowledgeAudits.recordAudit({
        orgId: input.orgId,
        projectId: input.projectId,
        sourceId: input.sourceId,
        sourceKind: input.sourceKind,
        sourceTitle: input.sourceTitle,
        sourceVersion: input.sourceVersion,
        report,
        durationMs: Date.now() - started,
      });
    }
    return { report, ...(audit ? { audit } : {}) };
  }

  // ---- 2. Memory & Context Health ----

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
    return this.contextMemory.getMemoryHealthOverview(projectId || undefined);
  }

  // ---- 3. Dynamic Zero-Hardcoded Evals ----

  @Get('/evals/graders')
  listGraders(@Headers('authorization') authorization: string | undefined) {
    this.auth(authorization);
    return { items: this.evalGraders.listRegistered() };
  }

  @Get('/evals/datasets')
  async listEvalDatasets(
    @Headers('authorization') authorization: string | undefined,
    @Query('domain') domain?: string,
  ) {
    this.auth(authorization);
    const parsed = domain ? evalDomainSchema.safeParse(domain) : undefined;
    const items = await this.evalRepo.listDatasets(
      parsed?.success ? parsed.data : undefined,
    );
    return { items };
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
      ...(adminActor ? { createdBy: adminActor } : {}),
    });
    return this.evalRepo.createDataset(parsed);
  }

  @Get('/evals/datasets/:datasetId/cases')
  async listEvalCases(
    @Headers('authorization') authorization: string | undefined,
    @Param('datasetId') datasetId: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    this.auth(authorization);
    const items = await this.evalRepo.listCases(
      datasetId,
      activeOnly === 'true',
    );
    return { items };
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
    return this.evalRepo.updateCase(id, parsed);
  }

  @Delete('/evals/cases/:id')
  async deleteEvalCase(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    const deleted = await this.evalRepo.deleteCase(id);
    return { deleted };
  }

  @Post('/evals/capture-run/:runId')
  async captureEvalCaseFromRun(
    @Headers('authorization') authorization: string | undefined,
    @Param('runId') runId: string,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = captureRunCaseSchema.parse(rawBody);
    return this.evalCapture.captureFromRun(runId, parsed);
  }

  @Get('/evals/suites')
  async listEvalSuites(
    @Headers('authorization') authorization: string | undefined,
  ) {
    this.auth(authorization);
    const items = await this.evalRepo.listSuites();
    return { items };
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
    return this.evalRepo.updateSuite(id, parsed);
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
    const triggeredBy = parsed.triggeredBy ?? adminActor;
    return this.evalRunner.runSuite({
      suiteIdOrSlug: idOrSlug,
      triggerSource: parsed.triggerSource,
      ...(triggeredBy ? { triggeredBy } : {}),
      ...(parsed.targetSnapshot
        ? { targetSnapshot: parsed.targetSnapshot }
        : {}),
    });
  }

  @Get('/evals/runs')
  async listEvalRuns(
    @Headers('authorization') authorization: string | undefined,
    @Query('suiteId') suiteId?: string,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const items = await this.evalRepo.listRuns(
      suiteId || undefined,
      limit ? Number(limit) : 30,
    );
    return { items };
  }

  @Get('/evals/runs/:id')
  async getEvalRun(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    this.auth(authorization);
    const found = await this.evalRepo.findRunWithResults(id);
    if (!found) {
      throw new AgentError('not_found', `Eval run ${id} not found`, 404);
    }
    return found;
  }

  // ---- 4. HITL Interrupts & Policies ----

  @Get('/hitl/metrics')
  async getHitlMetrics(
    @Headers('authorization') authorization: string | undefined,
    @Query('projectId') projectId?: string,
  ) {
    this.auth(authorization);
    return this.hitlCheckpoints.getMetrics(
      projectId ? { projectId } : undefined,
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
    const parsedStatus = status
      ? interruptStatusSchema.safeParse(status)
      : undefined;
    const parsedKind = kind ? interruptKindSchema.safeParse(kind) : undefined;
    const items = await this.hitlCheckpoints.listInterrupts({
      ...(projectId ? { projectId } : {}),
      ...(runId ? { runId } : {}),
      ...(parsedStatus?.success ? { status: parsedStatus.data } : {}),
      ...(parsedKind?.success ? { kind: parsedKind.data } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
    });
    return { items };
  }

  @Post('/hitl/interrupts/:id/respond')
  async respondHitlInterrupt(
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-glowloom-admin-actor') adminActor: string | undefined,
    @Param('id') id: string,
    @Body() rawBody: unknown,
  ) {
    this.auth(authorization);
    const parsed = respondInterruptSchema.parse({
      ...(rawBody && typeof rawBody === 'object' ? rawBody : {}),
      ...(adminActor ? { actorId: adminActor } : {}),
    });
    return this.hitlCheckpoints.respondInterrupt(id, parsed);
  }

  @Get('/hitl/policies')
  async listHitlPolicies(
    @Headers('authorization') authorization: string | undefined,
    @Query('limit') limit?: string,
  ) {
    this.auth(authorization);
    const items = await this.hitlPolicies.listPolicies(
      limit ? Number(limit) : 50,
    );
    return { items };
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
      ...(adminActor ? { updatedBy: adminActor } : {}),
    });
    return this.hitlPolicies.savePolicy(parsed);
  }
}
