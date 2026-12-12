import {lookupOperation} from '../../infrastructure/go-business/operation-receipt.client.js';
import {
  ReviewAgentClient,
  type ReviewCheckpoint,
} from '../delegation/review-agent.client.js';
import {SessionPlanService} from './session-plan.service.js';
import type {
  StepDispatch,
  StartSessionPlan,
} from '../orchestration/temporal/temporal.contracts.js';
import {planProgress, planStepProgress} from './plan-progress.helper.js';
import {createDelegationRecorder} from './delegation-recorder.helper.js';
import {mediaPlanningContext} from './media-planning.helper.js';
import {ContextAssemblerService} from '../context/context-assembler.service.js';
import {ContextMemorySnapshotService} from '../context/context-memory-snapshot.service.js';
import {
  ContextCompactorService,
  ensureSha256Hex,
} from '../context/context-compactor.service.js';
import type {
  ContextMemoryRepository,
  UserPreferenceRecord,
} from '../context/context-memory.repository.js';
import {TokenBudgetService} from '../context/token-budget.service.js';
import {DeliveryRegistryService} from '../delivery/delivery-registry.service.js';
import {
  McpSessionManagerService,
  type ActiveMcpSession,
} from '../mcp/mcp-session.service.js';
import {canvasWorkflowSchema} from '../orchestration/pipelines/canvas-delivery.workflow.js';
import {CriticGateService} from '../orchestration/critic-gate.service.js';
import {IntentRouterService} from '../orchestration/intent-router.service.js';
import {
  resolveOrchestratorMode,
  type GatewayTextGenerator,
  type IntentClassification,
  type OrchestrationAuditSummary,
  type TaskPlanSnapshot,
} from '../orchestration/orchestration.types.js';
import {TaskOrchestratorService} from '../orchestration/task-orchestrator.service.js';
import {TaskPlannerService} from '../orchestration/task-planner.service.js';
import type {TaskPlanStep} from '../orchestration/orchestration.types.js';
import type {
  PiRuntimeEvent,
  PiSubAgentAssignment,
} from '../pi/pi-producer.service.js';
import {RunLoopBudget} from '../pi/run-loop-budget.service.js';
import {ReasoningPolicyService} from '../reasoning/reasoning-policy.service.js';
import {ReasoningSanitizerService} from '../reasoning/reasoning-sanitizer.service.js';
import {FsSkillProvider} from '../skill/providers/fs-skill.provider.js';
import {
  dynamicSkillToDomainSnapshot,
  hasRuntimeContract,
} from '../skill/skill-contract.adapter.js';
import {SkillParserService} from '../skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from '../skill/skill-registry.service.js';
import {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import {observeStepToolExecution} from '../tool-calling/step-execution.service.js';
import {
  resolveToolEffect,
  ToolPolicyService,
} from '../tool-calling/tool-policy.service.js';
import type {PipelineRegistry} from '../orchestration/pipelines/pipeline-engine.service.js';
import type {MCPClient} from '../../infrastructure/go-business/business-mcp.client.js';
import {McpServiceRegistry} from '../mcp/mcp-registry.loader.js';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import {
  RunEvidence,
  evidenceReviewInstructions,
  openPinnedEvidence,
} from '../rag/run-evidence.store.js';
import {
  type AgenticRagOrchestratorService,
  createMcpProjectEvidenceGateway,
} from '../rag/agentic-rag-orchestrator.service.js';
import {CitationVerifierService} from '../rag/citation-verifier.service.js';
import {RunPerceptionService} from '../rag/run-perception.service.js';
import type {GatewayRagIntelligenceProvider} from '../rag/gateway-rag-intelligence.provider.js';
import type {PromptRegistry} from '../../infrastructure/observability/prompt-registry.service.js';
import type {PrivateVectorIndexService} from '../rag/private-vector-index.service.js';
import type {
  MemoryIndexDocument,
  ProjectEvidenceIndexContext,
  ValidateProjectEvidenceCandidates,
} from '../rag/rag.types.js';
import {randomUUID} from 'node:crypto';
import type {Logger} from 'pino';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {
  checkDomainSelection,
  domainApprovalTools,
  domainSelectionSchema,
  domainToolInputSchema,
  domainToolName,
  studioContext,
  DomainError,
  domainTools,
  grantsDomainTool,
  validateDomainValue,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import {loadPrivateSkills} from '../skill/providers/run-skills.resolver.js';
import {resolveBuiltinSkills} from '../skill/skill-catalog.service.js';
import {
  type CanvasBridgeOptions,
  isBillableTool,
  wrapMcpToolsetWithHarness,
} from '../tool-calling/canvas-tool-harness.adapter.js';
import type {BusinessMcpConfig} from '../../infrastructure/go-business/business-mcp.client.js';
import type {GatewayProtocol} from '../gateway/business-gateway.provider.js';
import {
  ApprovalConfirmationDeclined,
  ApprovalProposalError,
  proposalToolInputs,
  type ApprovalConfirmation,
  type BusinessApproval,
} from '../../infrastructure/go-business/approval.client.js';
import {
  temporalWorkflowId,
  type DeclinedAction,
  type TemporalDecision,
  type TemporalRunGateway,
} from '../orchestration/temporal/session-workflow.contracts.js';
import {AgentError} from '../../common/errors/agent.errors.js';
import {
  draftInstructions,
  parseDraftResult,
  selectedDraftKinds,
  scriptExcerptPin,
  readScriptExcerpt,
  runEpisodeStoryboards,
  readCanvasSelection,
  proposeShotField,
  shotFieldName,
  writeCanvasDrafts,
} from './canvas-drafts.helper.js';
import {
  CanvasNodeExecutionError,
  type AgentTeam,
} from '../pi/pi-team.service.js';
import {
  filterToolsByAllowlist,
  skillWorkspace,
  type PinnedSkill,
  type SkillRegistry,
} from '../skill/skill-definition.loader.js';
import type {RunEventBus} from './session-event-bus.service.js';
import type {SessionStore, TemporalDispatch} from './session.repository.js';
import type {
  AgentApplication,
  ApplyDecisionInput,
  CreateSessionInput,
  Identity,
  PublicMessageView,
  RunEvent,
  RunView,
  SessionView,
  StartRunInput,
  UpdateSessionInput,
  UpsertUserPreferenceInput,
  UserPreferenceView,
} from './session.types.js';

export interface SessionServiceOptions {
  store: SessionStore;
  eventBus: RunEventBus;
  temporal?: TemporalRunGateway;
  startSessionPlan?: StartSessionPlan;
  approval?: Pick<
    BusinessApproval,
    'prepare' | 'confirm' | 'lookupConfirmation'
  >;
  agentTeam: AgentTeam;
  mcpConfig: BusinessMcpConfig;
  mcpRegistryFile?: string;
  reviewRegistryFile?: string;
  skills: SkillRegistry;
  dynamicSkills?: DynamicSkillRegistryService;
  pipelines?: PipelineRegistry;
  prompts?: PromptRegistry;
  deliveryRegistry?: DeliveryRegistryService;
  reasoningPolicy?: ReasoningPolicyService;
  reasoningSanitizer?: ReasoningSanitizerService;
  contextAssembler?: ContextAssemblerService;
  toolPolicy?: ToolPolicyService;
  mcpSessionManager?: McpSessionManagerService;
  logger: Logger;
  leaseMs: number;
  recoveryPollMs: number;
  stepTimeoutMs?: number;
  chunkTimeoutMs?: number;
  maxModelRequests?: number;
  maxToolSteps?: number;
}

interface ProjectEvidenceRagRuntime {
  validateCandidates: ValidateProjectEvidenceCandidates;
  orchestrator: AgenticRagOrchestratorService;
  readIndexContext(
    identity: Identity,
  ): Promise<ProjectEvidenceIndexContext | undefined>;
}

export class SessionService implements AgentApplication {
  private readonly ownerId = `agent-${randomUUID()}`;
  private readonly activeControllers = new Map<string, AbortController>();
  private recoveryTimer: NodeJS.Timeout | undefined;
  private stopping = false;
  private recovering = false;

  private readonly dynamicSkills: DynamicSkillRegistryService;
  private readonly deliveryRegistry: DeliveryRegistryService;
  private readonly reasoningPolicy: ReasoningPolicyService;
  private readonly reasoningSanitizer: ReasoningSanitizerService;
  private readonly tokenBudget: TokenBudgetService;
  private readonly contextAssembler: ContextAssemblerService;
  private readonly contextCompactor: ContextCompactorService;
  private readonly toolPolicy: ToolPolicyService;
  private readonly toolOrchestrator = new ToolOrchestratorService();
  private readonly mcpSessionManager: McpSessionManagerService;
  private readonly mcpServices: McpServiceRegistry;
  private readonly citationVerifier = new CitationVerifierService();
  private projectEvidenceRag: ProjectEvidenceRagRuntime | undefined;
  private ragIntelligence: GatewayRagIntelligenceProvider | undefined;
  private gatewayOrchestrator: GatewayTextGenerator | undefined;
  private contextMemory: ContextMemoryRepository | undefined;
  private privateVectorIndex: PrivateVectorIndexService | undefined;
  private readonly indexedSkillCatalogDigests = new Set<string>();

  attachProjectEvidenceRag(runtime: ProjectEvidenceRagRuntime): void {
    this.projectEvidenceRag = runtime;
  }

  attachRagIntelligence(provider: GatewayRagIntelligenceProvider): void {
    this.ragIntelligence = provider;
  }

  attachGatewayOrchestrator(gateway: GatewayTextGenerator): void {
    this.gatewayOrchestrator = gateway;
  }

  attachContextMemory(
    repository: ContextMemoryRepository,
    privateVectorIndex?: PrivateVectorIndexService,
  ): void {
    this.contextMemory = repository;
    this.privateVectorIndex = privateVectorIndex;
  }

  constructor(private readonly options: SessionServiceOptions) {
    this.mcpServices = new McpServiceRegistry(options.mcpRegistryFile);
    this.dynamicSkills =
      options.dynamicSkills ??
      new DynamicSkillRegistryService({
        localProvider: new FsSkillProvider(
          options.skills.directories(),
          'builtin',
          new SkillParserService(),
          options.logger,
        ),
        localOverride: true,
      });
    this.deliveryRegistry =
      options.deliveryRegistry ?? new DeliveryRegistryService();
    this.reasoningPolicy =
      options.reasoningPolicy ?? new ReasoningPolicyService();
    this.reasoningSanitizer =
      options.reasoningSanitizer ?? new ReasoningSanitizerService();
    this.tokenBudget = new TokenBudgetService();
    this.contextAssembler =
      options.contextAssembler ??
      new ContextAssemblerService(this.tokenBudget, this.reasoningSanitizer);
    this.contextCompactor = new ContextCompactorService(this.tokenBudget);
    this.toolPolicy = options.toolPolicy ?? new ToolPolicyService();
    this.mcpSessionManager =
      options.mcpSessionManager ?? new McpSessionManagerService();
  }

  private async selectDynamicSkillContract(
    manifest: Record<string, unknown>,
    projectId: string,
    goal: string,
    allowStudioMatch: boolean,
  ): Promise<
    | {
        domain: DomainSnapshot;
        skills: [PinnedSkill];
      }
    | undefined
  > {
    if (manifest.domain_package !== undefined) {
      const ref = domainSelectionSchema.safeParse(manifest.domain_package);
      if (!ref.success) {
        throw new DomainError(
          'domain_contract_mismatch',
          'Invalid Skill package reference',
        );
      }
      const packages = await this.dynamicSkills.discover(projectId);
      const found = packages.find(
        pkg =>
          pkg.name === ref.data.id && pkg.runtime.version === ref.data.version,
      );
      if (!found) {
        throw new DomainError(
          'domain_contract_mismatch',
          `Unknown Skill version: ${ref.data.id}@${ref.data.version}`,
        );
      }
      const domain = {
        ...dynamicSkillToDomainSnapshot(found),
        allowPartial: ref.data.allow_partial,
      };
      validateDomainValue(goal, domain.contract.input);
      return {domain, skills: [found]};
    }

    if (
      Array.isArray(manifest.builtin_skills) &&
      manifest.builtin_skills.length === 1
    ) {
      const pin = z
        .object({
          name: z.string().min(1),
          digest: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .safeParse(manifest.builtin_skills[0]);
      if (pin.success) {
        const packages = await this.dynamicSkills.discover(projectId);
        const found = packages.find(pkg => pkg.name === pin.data.name);
        if (found && hasRuntimeContract(found)) {
          if (found.digest !== pin.data.digest) {
            throw new DomainError(
              'domain_contract_mismatch',
              'Selected Skill changed or is unavailable',
            );
          }
          const domain = {
            ...dynamicSkillToDomainSnapshot(found),
            catalogDigest: found.digest,
          };
          validateDomainValue(goal, domain.contract.input);
          return {domain, skills: [found]};
        }
      }
    }

    if (allowStudioMatch) {
      const match = await this.dynamicSkills.matchStudioPhrase(goal, projectId);
      if (match.ambiguous && match.ambiguous.length > 1) {
        throw new DomainError(
          'domain_contract_mismatch',
          `匹配到多个审稿技能（${match.ambiguous.map(m => m.skill.runtime.title ?? m.skill.name).join('、')}），请显式选择。`,
        );
      }
      if (match.matched) {
        const domain = dynamicSkillToDomainSnapshot(match.matched.skill);
        validateDomainValue(goal, domain.contract.input);
        return {domain, skills: [match.matched.skill]};
      }
    }

    return undefined;
  }

  private async pinBusinessToolSchemas(
    domain: DomainSnapshot,
    input: StartRunInput,
    runId: string,
  ) {
    if (!domain.contract.tools.length) return;
    const identity = {
      actorId: input.identity.actorId,
      orgId: input.identity.orgId ?? input.identity.actorId,
      scopeId: input.identity.scopeId ?? input.identity.projectId,
      projectId: input.identity.projectId,
      runId,
    };
    const session = await this.mcpSessionManager
      .openGoSession(this.options.mcpConfig, identity)
      .catch((error: unknown) => {
        if (
          domain.allowPartial &&
          domain.contract.tools.every(tool => tool.optional)
        )
          return undefined;
        throw error;
      });
    try {
      for (const tool of domain.contract.tools) {
        const advertised =
          session?.tools[tool.name] ?? session?.tools['glowloom_' + tool.name];
        if (advertised) {
          tool.inputSchema = domainToolInputSchema.parse(
            await advertised.inputSchema.jsonSchema,
          );
          const advertisedEffect = resolveToolEffect(advertised);
          if (
            advertisedEffect === 'write' &&
            !domain.contract.studioPhrases?.length &&
            (!tool.server || tool.server === 'glowloom') &&
            !isBillableTool(tool.name) &&
            !domainApprovalTools.has(tool.name)
          ) {
            tool.effect = 'write';
          }
        }
      }
    } finally {
      await session?.close();
    }
  }

  private async reauthorizeDynamicSkill(
    previous: DomainSnapshot,
    projectId: string,
  ): Promise<DomainSnapshot['contract']> {
    const packages = await this.dynamicSkills.discover(projectId);
    const current = packages.find(pkg => pkg.name === previous.contract.id);
    if (
      !current ||
      current.digest !== previous.digest ||
      current.runtime.version !== previous.contract.version
    ) {
      throw new DomainError(
        'domain_contract_mismatch',
        `Skill ${previous.contract.id}@${previous.contract.version} is no longer authorized`,
      );
    }
    return previous.contract;
  }

  async ready(): Promise<boolean> {
    if (this.stopping) return false;
    return this.options.store.ready();
  }

  async listBuiltinSkills(projectId?: string) {
    const entries = await this.dynamicSkills.catalog(
      projectId ? {projectId} : undefined,
    );
    return entries.map(e => ({
      name: e.name,
      title: e.title,
      description: e.description,
      digest: e.digest,
      version: e.version,
      scope: e.scope,
      delivery_kind: e.deliveryKind,
      delivery_kinds: e.deliveryKinds,
      entries: e.entries,
      reasoning_effort: e.reasoningEffort,
      source_kind: e.sourceKind,
      ...(e.role ? {role: e.role} : {}),
      ...(e.previewImage ? {preview_image: e.previewImage} : {}),
      ...(e.generationKind ? {generation_kind: e.generationKind} : {}),
    }));
  }

  createSession(input: CreateSessionInput): Promise<SessionView> {
    return this.options.store.createSession(input);
  }

  listSessions(
    identity: Identity,
    limit?: number,
  ): Promise<{items: SessionView[]; next_cursor?: string}> {
    return this.options.store.listSessions(identity, limit);
  }

  async getSession(
    identity: Identity,
    sessionId: string,
  ): Promise<SessionView> {
    const session = await this.options.store.getSession(identity, sessionId);
    if (session.run)
      session.run = await this.reconcileRunView(identity, session.run);
    return session;
  }

  async updateSession(input: UpdateSessionInput): Promise<SessionView> {
    const updated = await this.options.store.updateSession(input);
    if (input.archived === true && this.contextMemory) {
      const orgId = input.identity.orgId ?? input.identity.actorId;
      void this.contextMemory
        .invalidateSessionSummaries(input.sessionId)
        .then(invalidatedIds => {
          if (invalidatedIds.length > 0 && this.privateVectorIndex) {
            return this.privateVectorIndex.deleteMemory({
              orgId,
              ids: invalidatedIds.map(id => `sum:${id}`),
            });
          }
          return undefined;
        })
        .catch(() => undefined);
    }
    return updated;
  }

  async startRun(input: StartRunInput): Promise<Record<string, unknown>> {
    if (
      input.contentHash !== undefined &&
      !/^[a-f0-9]{64}$/.test(input.contentHash)
    ) {
      throw new AgentError('invalid_request', 'Invalid run content hash');
    }
    const parsedWorkflow = canvasWorkflowSchema
      .optional()
      .safeParse(input.manifest.workflow);
    if (!parsedWorkflow.success)
      throw new AgentError(
        'invalid_request',
        parsedWorkflow.error.issues.map(issue => issue.message).join(', '),
      );
    const studio = studioContext
      .optional()
      .safeParse(input.manifest.studio_context);
    if (!studio.success)
      throw new AgentError('invalid_request', '无效的工作室上下文。');
    const graph = parsedWorkflow.data;
    if (
      input.manifest.builtin_skills !== undefined &&
      (graph || input.manifest.skill_names !== undefined)
    ) {
      throw new AgentError('invalid_request', 'Conflicting Skill selections');
    }
    const admitted = await this.options.store
      .admitRun(
        input,
        this.ownerId,
        this.options.leaseMs,
        async (runId, submissionId) => {
          checkDomainSelection(input.manifest);
          const allowStudioMatch = Boolean(
            studio.data &&
            !graph &&
            !input.manifest.requires_approval &&
            [
              'domain_package',
              'builtin_skills',
              'skill_names',
              'script_episode',
              'script_excerpt',
              'canvas_selection',
              'shot_field',
              'project_evidence',
              'approval_operation_id',
              'approval_batch_id',
            ].every(key => input.manifest[key] === undefined) &&
            (input.manifest.skills === undefined ||
              (Array.isArray(input.manifest.skills) &&
                input.manifest.skills.length === 0)),
          );
          const selectedDomain = await this.selectDynamicSkillContract(
            input.manifest,
            input.identity.projectId,
            input.goal,
            allowStudioMatch,
          );
          if (selectedDomain) {
            checkDomainSelection(input.manifest, selectedDomain.domain);
            await this.pinBusinessToolSchemas(
              selectedDomain.domain,
              input,
              runId,
            );
            const mcpBindings = await this.mcpServices.pin(
              selectedDomain.domain.contract,
              input.identity.projectId,
              selectedDomain.domain.allowPartial,
            );
            return {
              ...selectedDomain,
              domain: {
                ...selectedDomain.domain,
                ...(studio.data ? {studioContext: studio.data} : {}),
                ...(mcpBindings ? {mcpBindings} : {}),
              },
              prompts: await this.options.agentTeam.snapshotPrompts(),
            };
          }
          const names = graph
            ? [...new Set(graph.nodes.map(node => node.skill))]
            : z
                .array(z.string())
                .max(32)
                .optional()
                .parse(input.manifest.skill_names);
          const [all, privateSkills] = await Promise.all([
            this.dynamicSkills.discover(input.identity.projectId),
            loadPrivateSkills(
              this.options.mcpConfig,
              {
                actorId: input.identity.actorId,
                orgId: input.identity.orgId ?? input.identity.actorId,
                scopeId: input.identity.scopeId ?? input.identity.projectId,
                projectId: input.identity.projectId,
                sessionId: input.sessionId,
                runId,
                ...(input.traceparent ? {traceparent: input.traceparent} : {}),
              },
              runId,
              submissionId,
              this.options.leaseMs,
              input.manifest.skills,
            ),
          ]);
          const explicitBuiltin = resolveBuiltinSkills(
            all,
            input.manifest.builtin_skills,
          );
          if ('error' in explicitBuiltin) {
            throw new AgentError('invalid_request', explicitBuiltin.error);
          }
          const selected =
            names === undefined
              ? privateSkills.length === 0 &&
                input.manifest.builtin_skills === undefined
                ? all
                : explicitBuiltin.skills
              : [...new Set(names)].map(name => {
                  const skill =
                    privateSkills.find(pkg => pkg.name === name) ??
                    all.find(pkg => pkg.name === name);
                  if (!skill)
                    throw new AgentError(
                      'invalid_request',
                      `Unknown Skill: ${name}`,
                    );
                  return skill;
                });
          const packages = [
            ...selected,
            ...privateSkills.filter(pkg => !selected.includes(pkg)),
          ];
          if (new Set(packages.map(pkg => pkg.name)).size !== packages.length)
            throw new AgentError('invalid_request', 'Duplicate Skill in run');
          return {
            skills: packages,
            prompts: await this.options.agentTeam.snapshotPrompts(),
          };
        },
        Boolean(this.options.temporal && this.options.approval),
        async previous => {
          if (!previous && input.manifest.domain_package !== undefined)
            throw new DomainError(
              'domain_contract_mismatch',
              'A retry cannot add a domain to an older run',
            );
          checkDomainSelection(input.manifest, previous);
          if (previous) {
            if (previous.mcpBindings)
              await this.mcpServices.authorize(
                previous.mcpBindings,
                input.identity.projectId,
              );
            validateDomainValue(input.goal, previous.contract.input);
            await this.reauthorizeDynamicSkill(
              previous,
              input.identity.projectId,
            );
          }
        },
      )
      .catch((error: unknown) => {
        if (error instanceof DomainError)
          throw new AgentError('invalid_request', error.message);
        throw error;
      });

    if (admitted.acceptedEvent)
      await this.publishEvents([admitted.acceptedEvent]);
    if (admitted.workflowRunId === temporalWorkflowId(admitted.runId)) {
      await this.dispatchTemporal({
        kind: 'run',
        root_run_id: admitted.runId,
        subject_id: admitted.runId,
      });
    } else if (!admitted.deduplicated) {
      void this.executeRun(admitted.runId, input, admitted.domain);
    }

    return {
      root_run_id: admitted.runId,
      session_id: input.sessionId,
      submission_id: admitted.submissionId,
      accepted_revision: admitted.acceptedRevision,
      status: admitted.status,
    };
  }

  listRuns(
    identity: Identity,
    sessionId: string,
    limit?: number,
  ): Promise<{items: Array<Record<string, unknown>>; next_cursor?: string}> {
    return this.options.store.listRuns(identity, sessionId, limit);
  }

  private toPreferenceView(record: UserPreferenceRecord): UserPreferenceView {
    return {
      id: record.id,
      scope: record.scope,
      ...(record.projectId ? {project_id: record.projectId} : {}),
      pref_key: record.key,
      pref_value: record.value,
      ...(record.sourceRunId ? {source_run_id: record.sourceRunId} : {}),
      updated_at: record.updatedAt.toISOString(),
    };
  }

  async listUserPreferences(identity: Identity): Promise<{
    actor_preferences: UserPreferenceView[];
    project_preferences: UserPreferenceView[];
  }> {
    if (!this.contextMemory) {
      return {actor_preferences: [], project_preferences: []};
    }
    const orgId = identity.orgId ?? identity.actorId;
    const records = await this.contextMemory.listActivePreferences({
      actorId: identity.actorId,
      orgId,
      projectId: identity.projectId,
    });
    return {
      actor_preferences: records
        .filter(r => r.scope === 'actor')
        .map(r => this.toPreferenceView(r)),
      project_preferences: records
        .filter(r => r.scope === 'project')
        .map(r => this.toPreferenceView(r)),
    };
  }

  async upsertUserPreference(
    identity: Identity,
    input: UpsertUserPreferenceInput,
  ): Promise<{preference: UserPreferenceView}> {
    if (!this.contextMemory) {
      throw new AgentError(
        'internal_error',
        'Context memory repository is unavailable',
        503,
      );
    }
    const orgId = identity.orgId ?? identity.actorId;
    const sanitizedValue = this.reasoningSanitizer.redactForUi(
      input.pref_value.trim(),
    );
    const saved = await this.contextMemory.upsertPreference({
      actorId: identity.actorId,
      orgId,
      ...(input.scope === 'project' ? {projectId: identity.projectId} : {}),
      scope: input.scope,
      key: input.pref_key,
      value: sanitizedValue,
      ...(input.source_run_id ? {sourceRunId: input.source_run_id} : {}),
    });
    if (this.privateVectorIndex) {
      void this.privateVectorIndex
        .indexMemory({
          identity: {
            actorId: identity.actorId,
            orgId,
            scopeId: identity.scopeId ?? identity.projectId,
            projectId: identity.projectId,
          },
          embeddingVersion: 'v1',
          documents: [
            {
              id: `pref:${saved.id}`,
              orgId,
              actorId: identity.actorId,
              ...(saved.projectId ? {projectId: saved.projectId} : {}),
              kind: 'preference',
              text: `${saved.key}: ${saved.value}`,
              createdAt: saved.updatedAt,
            },
          ],
        })
        .catch(() => undefined);
    }
    return {preference: this.toPreferenceView(saved)};
  }

  async deleteUserPreference(
    identity: Identity,
    preferenceId: string,
  ): Promise<{deleted: boolean; id: string}> {
    if (!this.contextMemory) {
      throw new AgentError(
        'internal_error',
        'Context memory repository is unavailable',
        503,
      );
    }
    const orgId = identity.orgId ?? identity.actorId;
    const result = await this.contextMemory.softDeletePreference({
      id: preferenceId,
      actorId: identity.actorId,
      orgId,
    });
    if (result.deleted && this.privateVectorIndex) {
      void this.privateVectorIndex
        .deleteMemory({
          orgId,
          ids: [`pref:${preferenceId}`],
        })
        .catch(() => undefined);
    }
    return result;
  }

  async purgeActorMemory(input: {
    actorId: string;
    orgId: string;
    projectId?: string;
  }): Promise<{deletedPreferences: number; invalidatedSummaries: number}> {
    if (!this.contextMemory) {
      return {deletedPreferences: 0, invalidatedSummaries: 0};
    }
    const purged = await this.contextMemory.purgeActorMemory(input);
    const vectorIds = [
      ...purged.deletedPreferenceIds.map(id => `pref:${id}`),
      ...purged.invalidatedSummaryIds.map(id => `sum:${id}`),
    ];
    if (vectorIds.length > 0 && this.privateVectorIndex) {
      await this.privateVectorIndex
        .deleteMemory({orgId: input.orgId, ids: vectorIds})
        .catch(() => undefined);
    }
    return {
      deletedPreferences: purged.deletedPreferenceIds.length,
      invalidatedSummaries: purged.invalidatedSummaryIds.length,
    };
  }

  async purgeExpiredMemoryRecords(
    olderThanDays = 180,
  ): Promise<{deletedSummaries: number; deletedManifests: number}> {
    if (!this.contextMemory) {
      return {deletedSummaries: 0, deletedManifests: 0};
    }
    return this.contextMemory.purgeExpiredMemoryRecords(olderThanDays);
  }

  async getRun(identity: Identity, runId: string): Promise<RunView> {
    return this.reconcileRunView(
      identity,
      await this.options.store.getRun(identity, runId),
    );
  }

  // The caller's scoped read succeeded before any business receipt is looked up.
  private async reconcileRunView(
    identity: Identity,
    view: RunView,
  ): Promise<RunView> {
    const runId = view.root_run_id;
    if (
      !this.options.approval ||
      view.state.status !== 'failed' ||
      view.state.error_code !== 'execution_outcome_unknown' ||
      view.state.workflow_run_id !== temporalWorkflowId(runId)
    )
      return view;
    const run = await this.options.store.temporalApproval(runId);
    if (run.status !== 'failed')
      return this.options.store.getRun(identity, runId);
    const decisionId = run.uncertainDecisionId;
    if (
      !decisionId ||
      (run.acceptedDecisionId && run.acceptedDecisionId !== decisionId)
    )
      return view;
    if (
      !run.acceptedDecisionId &&
      (await this.resolveDecision(runId, decisionId)) !== 'approve'
    )
      return view;
    let confirmation: ApprovalConfirmation | undefined;
    try {
      confirmation = await this.options.approval.lookupConfirmation(
        runId,
        run.target,
        decisionId,
        run.canvasRevision,
      );
    } catch (error) {
      if (error instanceof ApprovalConfirmationDeclined) {
        await this.confirmationDeclined(runId, decisionId, true);
        return this.options.store.getRun(identity, runId);
      }
      this.options.logger.warn(
        {runId, decisionId},
        'Original confirmation receipt is unavailable or invalid',
      );
      return view;
    }
    if (!confirmation) return view;
    await this.publishConfirmation(runId, decisionId, confirmation, true);
    return this.options.store.getRun(identity, runId);
  }

  getCurrentSubmission(
    identity: Identity,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    return this.options.store.getCurrentSubmission(identity, sessionId);
  }

  getSubmission(
    identity: Identity,
    sessionId: string,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    return this.options.store.getSubmission(identity, sessionId, requestId);
  }

  listMessages(
    identity: Identity,
    runId: string,
    limit?: number,
    before?: string,
    through?: string,
  ): Promise<{
    items: PublicMessageView[];
    next_cursor?: string;
    through: string;
  }> {
    return this.options.store.listMessages(
      identity,
      runId,
      limit,
      before,
      through,
    );
  }

  getMessage(
    identity: Identity,
    runId: string,
    messageId: string,
  ): Promise<PublicMessageView> {
    return this.options.store.getMessage(identity, runId, messageId);
  }

  async applyDecision(
    input: ApplyDecisionInput,
  ): Promise<Record<string, unknown>> {
    const recorded = await this.options.store.recordDecision(input);
    if (recorded.superseded) return this.options.store.decisionReceipt(input);
    if (recorded.stopEvents) {
      this.activeControllers.get(input.runId)?.abort();
      await this.publishEvents(recorded.stopEvents);
      return this.options.store.decisionReceipt(input);
    }
    if (recorded.workflowRunId === temporalWorkflowId(input.runId)) {
      await this.dispatchTemporal({
        kind: 'control',
        root_run_id: input.runId,
        subject_id: input.decisionId,
      });
      if (input.action === 'stop' || input.action === 'cancel')
        await this.options.store.acknowledgeStoppedRun(
          input.runId,
          input.decisionId,
        );
      return this.options.store.decisionReceipt(input);
    }
    if (recorded.resumedEvents)
      await this.publishEvents(recorded.resumedEvents);
    return this.options.store.decisionReceipt(input);
  }

  listRunEventsAfter(
    identity: Identity,
    runId: string,
    lastEventId?: string,
  ): Promise<{events: RunEvent[]; terminal: boolean}> {
    return this.options.store.listRunEventsAfter(identity, runId, lastEventId);
  }

  subscribeRunEvents(
    runId: string,
    handler: (event: RunEvent) => void,
  ): () => void {
    return this.options.eventBus.subscribe(runId, handler);
  }

  startRecovery(): void {
    if (this.recoveryTimer) return;
    void this.runRecoverySweep();
    this.recoveryTimer = setInterval(() => {
      void this.runRecoverySweep();
    }, this.options.recoveryPollMs);
    this.recoveryTimer.unref();
  }

  async stopRecovery(): Promise<void> {
    this.stopping = true;
    if (this.recoveryTimer) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = undefined;
    }
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
  }

  pollSessionStep(input: StepDispatch) {
    return this.options.store.checkpoints.poll(input);
  }

  private async runRecoverySweep(): Promise<void> {
    if (this.stopping || this.recovering) return;
    this.recovering = true;
    try {
      if (this.options.temporal) {
        const tasks = await this.options.store.pendingTemporalDispatches(32);
        const results = await Promise.allSettled(
          tasks.map(task => this.dispatchTemporal(task)),
        );
        const failed = results.filter(
          result => result.status === 'rejected',
        ).length;
        if (failed)
          this.options.logger.warn(
            {failed},
            'Temporal dispatch storage failures',
          );
      }
      const expired = await this.options.store.claimExpiredRuns(10);
      for (const run of expired) {
        let code = 'lease_expired_recovered';
        if (
          this.options.startSessionPlan &&
          !run.workflow_run_id &&
          !this.activeControllers.has(run.id)
        ) {
          const recovered = await this.options.store.checkpoints.reclaim(
            run.id,
            this.ownerId,
            this.options.leaseMs,
          );
          if (recovered) {
            void this.executeRun(
              run.id,
              recovered.input,
              undefined,
              recovered.plan,
            );
            continue;
          }
          const signal = AbortSignal.timeout(5000);
          code = await this.options.store.checkpoints.reconcileInterrupted(
            run.id,
            async op =>
              (
                await lookupOperation(
                  this.options.mcpConfig,
                  run.id,
                  op,
                  signal,
                )
              ).receipt_id,
          );
        }
        if (run.workflow_run_id) {
          await this.publishEvents(
            await this.options.store.transitionRun(
              run.id,
              ['queued', 'running'],
              'waiting_approval',
              'run.recovered_waiting',
              {workflow_run_id: run.workflow_run_id},
              {expired: true},
            ),
          );
        } else {
          await this.publishEvents(
            await this.options.store.transitionRun(
              run.id,
              ['queued', 'running'],
              'failed',
              'run.failed',
              {code},
              {expired: true, errorCode: code},
            ),
          );
        }
      }
    } catch (error: unknown) {
      this.options.logger.warn(
        {err: error instanceof Error ? error.message : String(error)},
        'Recovery sweep failed',
      );
    } finally {
      this.recovering = false;
    }
  }

  private async dispatchTemporal(task: TemporalDispatch): Promise<void> {
    const gateway = this.options.temporal;
    if (!gateway) return;
    const attempt = await this.options.store.claimTemporalDispatch(task);
    if (attempt === undefined) return;
    try {
      if (task.kind === 'run') await gateway.start(task.root_run_id);
      else await gateway.signalDecision(task.root_run_id, task.subject_id);
    } catch (error: unknown) {
      this.options.logger.warn(
        {err: error, runId: task.root_run_id, kind: task.kind},
        'Temporal dispatch pending retry',
      );
      await this.options.store.recordTemporalDispatch(task, attempt, false);
      return;
    }
    await this.options.store.recordTemporalDispatch(task, attempt, true);
  }

  private async publishEvents(events: RunEvent[]): Promise<void> {
    for (const event of events) {
      try {
        await this.options.eventBus.publish(event);
      } catch (err) {
        this.options.logger.warn(
          {err, runId: event.runId},
          'Live event delivery failed; event is available for replay',
        );
      }
    }
  }

  async markWaiting(runId: string): Promise<'ready' | 'closed'> {
    const run = await this.options.store.temporalApproval(runId);
    if (run.status !== 'queued')
      return run.status === 'waiting_approval' ? 'ready' : 'closed';
    if (!this.options.approval)
      throw new Error('Missing business approval service');
    try {
      const proposal = await this.options.approval.prepare(
        runId,
        run.target,
        run.canvasRevision,
      );
      await this.publishEvents(
        await this.options.store.transitionRun(
          runId,
          ['queued'],
          'waiting_approval',
          'approval.required',
          {workflow_run_id: temporalWorkflowId(runId), ...proposal},
          {temporal: true},
        ),
      );
      return 'ready';
    } catch (error) {
      if (!(error instanceof ApprovalProposalError)) throw error;
      await this.publishEvents(
        await this.options.store.transitionRun(
          runId,
          ['queued'],
          'failed',
          'run.failed',
          {code: 'approval_proposal_declined', ...run.target},
          {temporal: true, errorCode: 'approval_proposal_declined'},
        ),
      );
      return 'closed';
    }
  }

  async resolveDecision(
    runId: string,
    decisionId: string,
  ): Promise<TemporalDecision> {
    const decision = await this.options.store.temporalDecision(
      runId,
      decisionId,
    );
    const action = decision?.action;
    return action === 'approve' ||
      action === 'reject' ||
      action === 'stop' ||
      action === 'cancel'
      ? action
      : 'ignore';
  }

  async finishDeclinedRun(
    runId: string,
    decisionId: string,
    action: DeclinedAction,
  ): Promise<boolean> {
    const events = await this.options.store.finishDeclinedRun(
      runId,
      decisionId,
      action,
    );
    if (!events) return false;
    await this.publishEvents(events);
    return true;
  }

  async executeApprovedRun(
    runId: string,
    decisionId: string,
    signal?: AbortSignal,
  ): Promise<'superseded' | void> {
    if (!this.options.approval)
      throw new Error('Missing business approval service');
    signal?.throwIfAborted();
    const {target, canvasRevision} =
      await this.options.store.temporalApproval(runId);
    const started = await this.options.store.transitionCurrentApproval(
      runId,
      decisionId,
      'running',
      'approval.accepted',
      {decision_id: decisionId, ...target},
    );
    if (!started) return 'superseded';
    if (!started.length) return;
    await this.publishEvents(started);
    signal?.throwIfAborted();
    let confirmation: ApprovalConfirmation;
    try {
      confirmation = await this.options.approval.confirm(
        runId,
        target,
        decisionId,
        canvasRevision,
      );
    } catch (error) {
      if (!(error instanceof ApprovalConfirmationDeclined)) throw error;
      await this.confirmationDeclined(runId, decisionId);
      return;
    }
    await this.publishConfirmation(runId, decisionId, confirmation);
  }

  private async confirmationDeclined(
    runId: string,
    decisionId: string,
    late = false,
  ): Promise<void> {
    await this.publishEvents(
      await this.options.store.transitionRun(
        runId,
        late ? ['failed'] : ['waiting_approval', 'running'],
        'failed',
        'run.failed',
        {decision_id: decisionId, code: 'approval_confirmation_declined'},
        {
          temporal: true,
          appliedDecisionId: decisionId,
          errorCode: 'approval_confirmation_declined',
          ...(late ? {expectedErrorCode: 'execution_outcome_unknown'} : {}),
        },
      ),
    );
  }

  private async publishConfirmation(
    runId: string,
    decisionId: string,
    confirmation: ApprovalConfirmation,
    late = false,
  ): Promise<void> {
    await this.publishEvents(
      await this.options.store.transitionRun(
        runId,
        late ? ['failed'] : ['waiting_approval', 'running'],
        'completed',
        'run.completed',
        {decision_id: decisionId, ...confirmation},
        {
          temporal: true,
          ...(late
            ? {
                expectedErrorCode: 'execution_outcome_unknown',
                errorCode: null,
              }
            : {}),
          appliedDecisionId: decisionId,
          assistantText:
            'batch_id' in confirmation
              ? `已按确认的报价提交 ${confirmation.confirmed_count} 项任务。可在任务中查看处理结果。`
              : `已按确认的报价提交操作 ${confirmation.operation_id}，业务预留编号 ${confirmation.reservation_id}。可在任务中查看处理结果。`,
        },
      ),
    );
  }

  async markExecutionUncertain(
    runId: string,
    decisionId: string,
    finalAttempt = true,
  ): Promise<'pending' | 'superseded' | void> {
    if (!this.options.approval)
      throw new Error('Missing business approval service');
    const run = await this.options.store.temporalApproval(runId);
    if (run.status === 'waiting_approval') {
      if ((await this.resolveDecision(runId, decisionId)) !== 'approve')
        return 'superseded';
      if (!finalAttempt) return 'pending';
      // Only a persisted approval.accepted event can precede a Go dispatch.
      const events = await this.options.store.transitionCurrentApproval(
        runId,
        decisionId,
        'failed',
        'run.failed',
        {
          decision_id: decisionId,
          ...run.target,
          code: 'approval_execution_not_started',
        },
        {
          appliedDecisionId: decisionId,
          errorCode: 'approval_execution_not_started',
        },
      );
      if (!events) return 'superseded';
      await this.publishEvents(events);
      return;
    }
    if (run.status !== 'running' || run.acceptedDecisionId !== decisionId)
      return;
    let confirmed: ApprovalConfirmation | undefined;
    try {
      confirmed = await this.options.approval.lookupConfirmation(
        runId,
        run.target,
        decisionId,
        run.canvasRevision,
      );
    } catch (error) {
      if (error instanceof ApprovalConfirmationDeclined) {
        await this.confirmationDeclined(runId, decisionId);
        return;
      }
      this.options.logger.warn(
        {runId, decisionId},
        'Original confirmation receipt is unavailable or invalid',
      );
    }
    if (confirmed) {
      await this.publishConfirmation(runId, decisionId, confirmed);
      return;
    }
    if (!finalAttempt) return 'pending';

    await this.publishEvents(
      await this.options.store.transitionRun(
        runId,
        ['running'],
        'failed',
        'run.failed',
        {
          decision_id: decisionId,
          ...run.target,
          code: 'execution_outcome_unknown',
        },
        {
          temporal: true,
          errorCode: 'execution_outcome_unknown',
          appliedDecisionId: decisionId,
        },
      ),
    );
  }

  private async executeRun(
    runId: string,
    input: StartRunInput,
    domain?: DomainSnapshot,
    resumedPlan?: TaskPlanSnapshot,
  ): Promise<void> {
    let lastTaskPlan: TaskPlanSnapshot | undefined;
    let failedPlan = false;
    let failedDomainTool: DomainError | undefined;
    let unconfirmedDraft: string | undefined;
    const controller = new AbortController();
    this.activeControllers.set(runId, controller);
    const leaseTimer = setInterval(
      () => {
        void this.options.store
          .renewLease(runId, this.ownerId, this.options.leaseMs)
          .then(
            renewed => {
              if (!renewed) controller.abort();
            },
            () => controller.abort(),
          );
      },
      Math.max(2000, Math.floor(this.options.leaseMs / 3)),
    );
    leaseTimer.unref();

    const externalClients: MCPClient[] = [];
    let goMcpSession: ActiveMcpSession | undefined;
    const mcpIdentity = {
      actorId: input.identity.actorId,
      orgId: input.identity.orgId ?? input.identity.actorId,
      scopeId: input.identity.scopeId ?? input.identity.projectId,
      projectId: input.identity.projectId,
      runId,
      ...(input.traceparent ? {traceparent: input.traceparent} : {}),
    };

    try {
      const [packages, prompts] = await Promise.all([
        this.options.store.skillsForRun(runId),
        this.options.store.promptsForRun(runId),
      ]);
      const workspace = await skillWorkspace(packages);
      const explicitlySelected =
        domain !== undefined ||
        input.manifest.skill_names !== undefined ||
        input.manifest.builtin_skills !== undefined ||
        (Array.isArray(input.manifest.skills) &&
          input.manifest.skills.length > 0);
      const skillInstructions = explicitlySelected
        ? packages.map(pkg => pkg.instructions).join('\n\n')
        : undefined;

      const graph = canvasWorkflowSchema
        .optional()
        .parse(input.manifest.workflow);
      const cardOutput =
        domain?.contract.output.type === 'canvas-cards'
          ? domain.contract.output
          : undefined;
      const draftKinds = domain
        ? new Set(cardOutput?.kinds ?? [])
        : selectedDraftKinds(input.manifest, packages);
      const draftTarget =
        !graph && draftKinds.size
          ? await this.options.store.canvasDraftTarget(runId)
          : undefined;
      if (cardOutput && !draftTarget)
        throw new DomainError(
          'domain_dependency_unavailable',
          '此交付需要先绑定可写画布。',
        );
      const modelKey =
        typeof input.manifest.model_key === 'string'
          ? input.manifest.model_key
          : undefined;
      const modelProtocol =
        typeof input.manifest.model_protocol === 'string'
          ? (input.manifest.model_protocol as GatewayProtocol)
          : undefined;
      const identity = {
        actorId: input.identity.actorId,
        orgId: input.identity.orgId ?? input.identity.actorId,
        scopeId: input.identity.scopeId ?? input.identity.projectId,
        projectId: input.identity.projectId,
        sessionId: input.sessionId,
        runId,
        ...(input.traceparent ? {traceparent: input.traceparent} : {}),
      };
      const authorize = async () => {
        if (failedDomainTool) throw failedDomainTool;
        if (domain?.mcpBindings)
          await this.mcpServices.authorize(
            domain.mcpBindings,
            input.identity.projectId,
          );
        return (
          domain &&
          this.reauthorizeDynamicSkill(domain, input.identity.projectId)
        );
      };
      const current = await authorize();
      const modelOptions = {
        ...(modelKey ? {modelKey} : {}),
        ...(modelProtocol ? {protocol: modelProtocol} : {}),
        reserveModelRequest: async () => {
          await authorize();
          return this.options.store.reserveModelRequest(runId, this.ownerId);
        },
      };
      const stepTimeoutMs = this.options.stepTimeoutMs ?? 120_000;
      const chunkTimeoutMs = this.options.chunkTimeoutMs ?? 45_000;
      const selectionRequired = domain?.contract.scope === 'canvas-selection';
      if (!!input.manifest.canvas_selection !== selectionRequired)
        throw new DomainError(
          'domain_contract_mismatch',
          '选区审阅需要明确的节点与画布修订。',
        );
      const hasCanvasReferences =
        input.manifest.canvas_references !== undefined;
      const internalTools =
        domain &&
        !cardOutput &&
        !selectionRequired &&
        !hasCanvasReferences &&
        !domain.contract.tools.some(
          tool =>
            !tool.server ||
            tool.server === 'glowloom' ||
            tool.server === 'canvas',
        )
          ? {}
          : await this.mcpSessionManager
              .openGoSession(this.options.mcpConfig, mcpIdentity)
              .then(session => {
                goMcpSession = session;
                return session.tools;
              })
              .catch(error => {
                this.options.logger.warn(
                  {
                    runId,
                    err: error instanceof Error ? error.message : String(error),
                  },
                  'Go MCP tool discovery unavailable',
                );
                return {};
              });
      const discoveredTools = {
        ...internalTools,
        ...(domain?.mcpBindings
          ? await this.mcpServices.discover(
              domain,
              input.identity.projectId,
              externalClients,
              this.options.mcpConfig.timeoutMs ?? 15_000,
            )
          : {}),
      };
      if (
        cardOutput &&
        !Object.keys(discoveredTools).some(
          name => name.replace(/^glowloom_/, '') === 'canvas_append_drafts',
        )
      )
        throw new DomainError(
          'domain_dependency_unavailable',
          '画布写回工具尚未就绪。',
        );
      let scopedTools = discoveredTools;
      let missing: string[] = [];
      if (domain && current) {
        const declaredSkillTools =
          packages.length && !domain.contract.experts.length
            ? packages.flatMap(pkg => pkg.allowedTools)
            : [];
        const producerAllowed = this.toolPolicy.filterTools(discoveredTools, {
          role: 'producer',
          ...(declaredSkillTools.length > 0
            ? {declaredTools: declaredSkillTools}
            : {}),
        });
        const expertAllowed = domain.contract.experts.reduce<
          Record<string, (typeof discoveredTools)[string]>
        >(
          (acc, expert) => ({
            ...acc,
            ...this.toolPolicy.filterTools(discoveredTools, {
              role: expert.role,
              ...(declaredSkillTools.length > 0
                ? {declaredTools: declaredSkillTools}
                : {}),
            }),
          }),
          {},
        );
        const available = {...producerAllowed, ...expertAllowed};
        const scoped = await domainTools(domain, current, available);
        scopedTools = scoped.tools;
        missing = scoped.missing;
        if (missing.length)
          await this.emitDurableEvent(runId, 'domain.partial', {
            missing_tools: missing,
          });
      }
      const isTextOnlyExplicitSkill = Boolean(
        explicitlySelected &&
        !domain &&
        packages.length > 0 &&
        packages.every(pkg => pkg.allowedTools.length === 0),
      );
      const evidence = new RunEvidence();
      const projectRagRuntime = this.projectEvidenceRag;
      const perception = projectRagRuntime
        ? new RunPerceptionService(
            projectRagRuntime.orchestrator,
            projectRagRuntime.validateCandidates,
            this.options.logger,
          )
        : undefined;
      const rawProjectEvidenceGateway = createMcpProjectEvidenceGateway(
        scopedTools,
        `session-${runId}`,
      );
      let projectEvidenceIndexContext: ProjectEvidenceIndexContext | undefined;
      if (
        !isTextOnlyExplicitSkill &&
        projectRagRuntime &&
        rawProjectEvidenceGateway &&
        input.manifest.project_evidence === undefined
      ) {
        try {
          projectEvidenceIndexContext =
            await projectRagRuntime.readIndexContext(input.identity);
        } catch {
          this.options.logger.warn(
            {runId, code: 'project_evidence_index_context_unavailable'},
            'Project RAG index context unavailable; retaining Go search fallback',
          );
        }
      }
      const projectRagEnabled = Boolean(
        !isTextOnlyExplicitSkill &&
        projectRagRuntime &&
        rawProjectEvidenceGateway &&
        !draftTarget &&
        !graph &&
        !selectionRequired &&
        input.manifest.project_evidence === undefined,
      );
      let streamEventCounter = 0;
      let persistedCanvasScene: Record<string, unknown> | undefined;
      const publishEphemeralEvent = (
        event: string,
        data: Record<string, unknown>,
      ) => {
        streamEventCounter += 1;
        void this.options.eventBus
          .publish({
            id: `ephemeral:${runId}:${streamEventCounter}`,
            seq: 0,
            runId,
            event,
            data: {root_run_id: runId, ...data},
          })
          .catch(() => undefined);
      };
      const harnessOptions: CanvasBridgeOptions = {
        runId,
        ...(domain
          ? {
              onToolFailure: async (name: string) => {
                const dependency = domain.contract.tools.find(
                  tool => domainToolName(tool) === name,
                );
                if (
                  !dependency?.optional ||
                  dependency.effect !== 'read' ||
                  !domain.allowPartial
                ) {
                  failedDomainTool = new DomainError(
                    'domain_dependency_unavailable',
                    `The domain tool did not return a completed receipt: ${name}`,
                  );
                  throw failedDomainTool;
                }
                if (!missing.includes(name)) {
                  missing.push(name);
                  await this.emitDurableEvent(runId, 'domain.partial', {
                    missing_tools: [...missing],
                    reason: 'tool_failed',
                  });
                }
              },
            }
          : {}),
        reserveToolStep: async toolName => {
          const latest = await authorize();
          if (domain && latest && toolName) {
            if (missing.includes(toolName))
              throw new DomainError(
                'domain_dependency_unavailable',
                'Domain tool unavailable for this run',
              );
            const required = domain.contract.tools.find(
              item => domainToolName(item) === toolName,
            );
            if (!required || !grantsDomainTool(latest, required))
              throw new DomainError(
                'domain_access_revoked',
                'Domain tool grant changed',
              );
          }
          return this.options.store.reserveToolStep(runId, this.ownerId);
        },
        signal: controller.signal,
        onTaskProgress: async progress => {
          await this.emitDurableEvent(runId, 'task.progress', {
            root_run_id: runId,
            ...progress,
          });
        },
        onCanvasSceneApplied: sceneEvent => {
          const payload: Record<string, unknown> = {
            canvas_id: sceneEvent.canvasId,
            ...(sceneEvent.focusNodeId
              ? {focus_node_id: sceneEvent.focusNodeId}
              : {}),
            created_node_ids: sceneEvent.createdNodeIds,
            created_count: sceneEvent.createdCount,
            ...(sceneEvent.revision !== undefined
              ? {revision: sceneEvent.revision}
              : {}),
            ...(sceneEvent.bounds ? {bounds: sceneEvent.bounds} : {}),
          };
          persistedCanvasScene = payload;
          publishEphemeralEvent('canvas.scene.applied', payload);
        },
      };
      const rawTools = wrapMcpToolsetWithHarness(scopedTools, {
        ...harnessOptions,
        observeResult: (name, result) => evidence.observe(name, result),
      });
      // Retrieval assigns citations only after the requested locator and version match.
      const projectEvidenceGateway = projectRagEnabled
        ? createMcpProjectEvidenceGateway(
            wrapMcpToolsetWithHarness(scopedTools, harnessOptions),
            `session-${runId}`,
          )
        : undefined;
      let approvalHandedOff = false;
      const toolsFor = (allowlist?: string[]) => {
        const allowed =
          allowlist !== undefined
            ? filterToolsByAllowlist(rawTools, allowlist)
            : rawTools;
        return Object.fromEntries(
          Object.entries(allowed).flatMap(([name, tool]) => {
            const canonical = name.replace(/^glowloom_/, '');
            if (
              canonical === 'operation_confirm' ||
              canonical === 'operation_batch_confirm' ||
              canonical === 'shot_delivery_propose' ||
              canonical === 'shot_delivery_create'
            )
              return [];
            if (
              canonical !== 'operation_propose' &&
              canonical !== 'operation_batch_propose'
            )
              return [[name, tool]];
            if (
              !tool ||
              typeof tool !== 'object' ||
              !('execute' in tool) ||
              typeof tool.execute !== 'function'
            )
              return [];
            return [
              [
                name,
                {
                  ...tool,
                  execute: async (args: unknown) => {
                    if (!this.options.temporal || !this.options.approval)
                      throw new AgentError(
                        'internal_error',
                        'Temporal is unavailable for approval workflows',
                        503,
                      );
                    controller.signal.throwIfAborted();
                    const {expected_canvas_revision, ...target} =
                      proposalToolInputs[canonical].parse(args);
                    const budget = await this.options.store.reserveToolStep(
                      runId,
                      this.ownerId,
                    );
                    if (!budget.allowed)
                      throw new Error('Tool step budget exhausted');
                    const events = await this.options.store.handOffApproval(
                      runId,
                      this.ownerId,
                      target,
                      expected_canvas_revision,
                    );
                    approvalHandedOff = true;
                    controller.abort();
                    await this.publishEvents(events);
                    await this.dispatchTemporal({
                      kind: 'run',
                      subject_id: runId,
                      root_run_id: runId,
                    });
                    return {
                      status: 'queued',
                      ...target,
                    };
                  },
                },
              ],
            ];
          }),
        );
      };
      const source =
        input.manifest.script_excerpt === undefined
          ? undefined
          : scriptExcerptPin.parse(input.manifest.script_excerpt);
      if (source && !cardOutput)
        throw new DomainError(
          'domain_contract_mismatch',
          '选段需要支持画布草稿的制作能力。',
        );
      const excerpt = source
        ? await readScriptExcerpt(
            discoveredTools,
            runId,
            source,
            controller.signal,
          )
        : undefined;
      const selected = selectionRequired
        ? await readCanvasSelection(
            discoveredTools,
            runId,
            input.manifest.canvas_selection,
            controller.signal,
          ).catch(() => {
            throw new DomainError(
              'domain_dependency_unavailable',
              '画布选区已变化或当前无权读取，请重新选择节点。',
            );
          })
        : undefined;
      const field =
        domain?.contract.output.type === 'shot-field'
          ? shotFieldName.parse(input.manifest.shot_field)
          : undefined;
      if (!field && input.manifest.shot_field !== undefined)
        throw new DomainError(
          'domain_contract_mismatch',
          '此运行未选择单镜字段。',
        );
      const shot = selected?.length === 1 ? selected[0] : undefined;
      const before = field && shot?.fields?.[field];
      if (field && (!before || !shot?.shot_id))
        throw new DomainError(
          'domain_contract_mismatch',
          '请选择一张含对应字段的正式分镜草稿。',
        );
      const storyboardTargets = input.input?.storyboard_targets;
      let userGoal =
        !domain && Array.isArray(storyboardTargets) && storyboardTargets.length
          ? `${input.goal}\n\n<storyboard_targets>${JSON.stringify(storyboardTargets)}</storyboard_targets>`
          : excerpt && source
            ? `${input.goal}\n\n以下是正式版本 ${source.version_id} 中选定的剧本文字。\n<source>\n${excerpt}\n</source>`
            : selected
              ? `${input.goal}\n\n本轮选择的画布节点：\n${JSON.stringify(selected)}${field ? '\n只返回新' + (field === 'framing' ? '景别' : '对白') + '的单行文字，等待创作者采用。' : ''}`
              : input.goal;
      if (hasCanvasReferences) {
        const referenced = await readCanvasSelection(
          internalTools,
          runId,
          input.manifest.canvas_references,
          controller.signal,
          'references',
        ).catch(() => {
          throw new DomainError(
            'domain_dependency_unavailable',
            '引用的画布节点已变化或无权读取，请重新选择。',
          );
        });
        userGoal +=
          '\n\n作者引用的画布节点（参考资料）：\n' + JSON.stringify(referenced);
      }
      const studio = domain?.studioContext;
      if (
        input.manifest.studio_context &&
        !domain &&
        !graph &&
        !field &&
        !cardOutput &&
        !(Array.isArray(storyboardTargets) && storyboardTargets.length)
      ) {
        userGoal +=
          '\n\n短剧助手回答要求：优先直接回答本轮问题，遵循用户指定的格式和篇幅。需要项目事实时先读取有权限的剧本或素材，无法读取就说明缺少什么，不编造原文、引用或任务结果。建议与已完成的操作要分开，只有收到成功回执才能声称已写入或生成。多段回复使用简短 Markdown 标题、列表和加粗，简短问题直接作答。不要暴露内部 ID 或工具参数。';
      }
      if (domain?.contract.studioPhrases && studio?.episode_id)
        userGoal += `\n工作室当前打开的分集 ID 为 ${studio.episode_id}。请按用户指定的集数检索正式原文。`;
      const modelTools = toolsFor(
        explicitlySelected && !domain
          ? packages.flatMap(pkg => pkg.allowedTools)
          : undefined,
      );
      const hasCanvasMcpTools = Object.keys(modelTools).some(name => {
        const canon = name.replace(/^glowloom_/, '');
        return (
          canon === 'canvas_get' ||
          canon === 'canvas_inspect' ||
          canon === 'canvas_create_scene'
        );
      });
      const currentCanvasId = hasCanvasMcpTools
        ? await this.options.store.canvasIdForRun(runId)
        : undefined;
      const memoryUpdates: Array<{
        action: 'saved' | 'deleted';
        preference: UserPreferenceView;
      }> = [];
      if (this.contextMemory && !domain) {
        modelTools.remember_user_preference = {
          description:
            '仅在创作者明确表达长期持久偏好（例如“以后都按……”“记住我喜欢……”“后续回复统一……”）时调用，用于保存个人偏好（不会修改团队项目约定）。一次性临时要求请勿调用。',
          inputSchema: z.object({
            scope: z
              .enum(['project', 'actor'])
              .default('project')
              .describe(
                'project 表示仅对当前项目生效的个人偏好；actor 表示跨项目全局偏好',
              ),
            pref_key: z
              .string()
              .trim()
              .min(1)
              .max(64)
              .describe('简短偏好主题键，例如 分镜比例、输出风格、对白节奏'),
            pref_value: z
              .string()
              .trim()
              .min(1)
              .max(500)
              .describe('偏好具体内容，禁止包含大段剧本原文或敏感凭据'),
          }),
          mcp: {
            _meta: {
              roles: ['producer'],
              effect: 'write' as const,
            },
          },
          execute: async (rawArgs: unknown) => {
            const parsed = z
              .object({
                scope: z.enum(['project', 'actor']).default('project'),
                pref_key: z.string().trim().min(1).max(64),
                pref_value: z.string().trim().min(1).max(500),
              })
              .parse(rawArgs);
            const {preference} = await this.upsertUserPreference(
              input.identity,
              {
                scope: parsed.scope,
                pref_key: parsed.pref_key,
                pref_value: parsed.pref_value,
                source_run_id: runId,
              },
            );
            const update = {action: 'saved' as const, preference};
            memoryUpdates.push(update);
            publishEphemeralEvent('memory.preference.updated', update);
            return {status: 'saved', preference};
          },
        };
        modelTools.forget_user_preference = {
          description:
            '当创作者明确要求忘掉或删除之前保存的某条个人偏好时调用。',
          inputSchema: z.object({
            pref_key: z
              .string()
              .trim()
              .min(1)
              .max(64)
              .describe('要删除的偏好主题键'),
            scope: z
              .enum(['project', 'actor'])
              .optional()
              .describe('可选，限定删除全局或当前项目偏好；省略则匹配全部'),
          }),
          mcp: {
            _meta: {
              roles: ['producer'],
              effect: 'write' as const,
            },
          },
          execute: async (rawArgs: unknown) => {
            const parsed = z
              .object({
                pref_key: z.string().trim().min(1).max(64),
                scope: z.enum(['project', 'actor']).optional(),
              })
              .parse(rawArgs);
            const listed = await this.listUserPreferences(input.identity);
            const candidates = [
              ...(parsed.scope !== 'actor' ? listed.project_preferences : []),
              ...(parsed.scope !== 'project' ? listed.actor_preferences : []),
            ].filter(
              item =>
                item.pref_key.toLowerCase() === parsed.pref_key.toLowerCase(),
            );
            const deletedItems: UserPreferenceView[] = [];
            for (const candidate of candidates) {
              const res = await this.deleteUserPreference(
                input.identity,
                candidate.id,
              );
              if (res.deleted) {
                deletedItems.push(candidate);
                const update = {
                  action: 'deleted' as const,
                  preference: candidate,
                };
                memoryUpdates.push(update);
                publishEphemeralEvent('memory.preference.updated', update);
              }
            }
            return {
              status: deletedItems.length > 0 ? 'deleted' : 'not_found',
              deleted: deletedItems,
            };
          },
        };
      }
      const mediaPlanning = mediaPlanningContext(
        input.manifest.media_preferences,
        Object.keys(modelTools),
      );
      if (mediaPlanning) userGoal += '\n\n' + mediaPlanning;
      if (input.manifest.project_evidence !== undefined) {
        if (graph || cardOutput || selectionRequired)
          throw new DomainError(
            'domain_contract_mismatch',
            '请在项目问答或项目审稿中使用原文引用。',
          );
        try {
          const original = await openPinnedEvidence(
            modelTools,
            input.manifest.project_evidence,
            runIdentifier(runId, 'project:read-citation'),
            controller.signal,
          );
          userGoal += '\n\n作者选定的项目来源（证据原文）：\n' + original;
        } catch (err) {
          throw new DomainError(
            'domain_dependency_unavailable',
            err instanceof Error ? err.message : '项目原文不可读取。',
          );
        }
      }
      // Keep the existing analytics keys. A method, an activation and a resource read
      // are different facts. None is an owner receipt for a delivered artifact.
      const skillUsage = {
        onSkillActivated: async (name: string) => {
          const skill = packages.find(item => item.name === name);
          if (skill)
            await this.emitDurableEvent(runId, 'skill.activated', {
              skill_digest: skill.digest,
            });
        },
        onSkillReferenceRead: async (name: string, path: string) => {
          const skill = packages.find(item => item.name === name);
          if (skill)
            await this.emitDurableEvent(runId, 'skill.reference_read', {
              skill_digest: skill.digest,
              resource_path: path,
            });
        },
      };
      let recordedAppliedSkills = false;
      const collectedReasoningParts: string[] = [];
      const handlePiRuntimeEvent = (event: PiRuntimeEvent) => {
        if (event.type === 'reasoning.start') {
          publishEphemeralEvent('assistant.reasoning.start', {
            role: event.role,
            ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
          });
        } else if (event.type === 'reasoning.delta') {
          const redacted = this.reasoningSanitizer.redactForUi(event.delta);
          if (redacted) {
            publishEphemeralEvent('assistant.reasoning.delta', {
              role: event.role,
              delta: redacted,
              ...(event.delegationId
                ? {delegation_id: event.delegationId}
                : {}),
            });
          }
        } else if (event.type === 'reasoning.end') {
          publishEphemeralEvent('assistant.reasoning.end', {
            role: event.role,
            ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
          });
        } else if (event.type === 'text.delta') {
          if (event.role === 'producer') {
            publishEphemeralEvent('assistant.text.delta', {
              delta: event.delta,
            });
          }
        } else if (event.type === 'tool.start') {
          publishEphemeralEvent('tool.started', {
            role: event.role,
            tool_call_id: event.toolCallId,
            tool_name: event.toolName,
            ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
          });
        } else if (event.type === 'tool.end') {
          publishEphemeralEvent('tool.completed', {
            role: event.role,
            tool_call_id: event.toolCallId,
            tool_name: event.toolName,
            is_error: event.isError,
            ...(event.durationMs !== undefined
              ? {duration_ms: event.durationMs}
              : {}),
            ...(event.delegationId ? {delegation_id: event.delegationId} : {}),
          });
        }
      };

      const recordDelegation = createDelegationRecorder(
        runId,
        this.options.store,
        this.options.eventBus,
        () => approvalHandedOff,
        this.ownerId,
      );

      const projectMemorySnapshot = this.extractProjectMemorySnapshot(
        input.input,
        input.manifest,
      );
      if (projectRagEnabled && projectEvidenceGateway && projectRagRuntime) {
        modelTools.search_and_verify_project_knowledge = {
          description:
            '高阶 Agentic RAG 检索工具：自动执行查询改写、多路并发召回、RRF 融合、语义精排与版本锁定回源，返回带 [E1] 编号的已授权原文证据与缺口说明。在首轮上下文证据不足或需追查反证时调用。',
          inputSchema: z.object({
            query: z
              .string()
              .trim()
              .min(1)
              .max(200)
              .describe('要检索的问题或实体线索'),
            episode_id: z.string().uuid().optional(),
            include_counter_query: z.boolean().optional(),
            max_sources: z.number().int().min(1).max(8).optional(),
          }),
          mcp: {
            _meta: {
              roles: [
                'producer',
                'scriptwriter',
                'asset_director',
                'production',
                'continuity_reviewer',
              ],
              effect: 'read' as const,
            },
          },
          execute: async (rawArgs: unknown) => {
            const parsed = z
              .object({
                query: z.string().trim().min(1).max(200),
                episode_id: z.string().uuid().optional(),
                include_counter_query: z.boolean().optional(),
                max_sources: z.number().int().min(1).max(8).optional(),
              })
              .parse(rawArgs);
            const ragOut = await projectRagRuntime.orchestrator.retrieve(
              projectEvidenceGateway,
              {
                question: parsed.query,
                ...(parsed.episode_id ? {episodeId: parsed.episode_id} : {}),
                maxSubQueries: 3,
                perQueryLimit: 6,
                maxOpenedSources: parsed.max_sources ?? 4,
                ...(parsed.include_counter_query !== undefined
                  ? {includeCounterQuery: parsed.include_counter_query}
                  : {}),
                identity: mcpIdentity,
                ...(modelKey ? {modelKey} : {}),
                ...(projectEvidenceIndexContext
                  ? {
                      projectEvidenceIndex: {
                        context: projectEvidenceIndexContext,
                        validateCandidates:
                          projectRagRuntime.validateCandidates,
                        requestId: runIdentifier(runId, 'project:rag:tool'),
                        idempotencyKeyPrefix: runIdentifier(
                          runId,
                          'project:rag:tool:query',
                        ),
                      },
                    }
                  : {}),
                signal: controller.signal,
              },
              evidence,
            );
            return {
              evidence: ragOut.evidence.map(e => ({
                citation: e.citation,
                title: e.title,
                version: e.version.slice(0, 8),
                excerpt: e.excerpt,
              })),
              gaps: ragOut.gaps,
              searched_queries: ragOut.searchedQueries,
            };
          },
        };
      }
      const runTracer = this.options.prompts?.startRunTrace({
        runId,
        sessionId: input.sessionId,
        actorId: input.identity.actorId,
        ...(input.identity.orgId ? {orgId: input.identity.orgId} : {}),
        projectId: input.identity.projectId,
        goal: input.goal,
        ...(modelKey ? {modelKey} : {}),
      });
      let lastCompactionRecommended = false;
      let lastIncludedEvidenceCitations: string[] = [];
      let lastIntentClassification: IntentClassification | undefined;

      let lastCriticAdjusted = false;
      const orchestratorMode = resolveOrchestratorMode();
      const memorySnapshots = new ContextMemorySnapshotService(
        this.contextMemory,
        this.privateVectorIndex,
        this.options.logger,
      );
      const runBudget = new RunLoopBudget(
        this.options.maxModelRequests ?? 24,
        this.options.maxToolSteps ?? 32,
      );
      const domainExpert =
        domain?.contract.experts.length === 1
          ? domain.contract.experts[0]
          : undefined;

      const generateText = async (
        goal: string,
        delegated?: PiSubAgentAssignment,
      ) => {
        const rawHistory = domain
          ? []
          : await this.options.store.conversationHistory(runId);
        const recentHistory = rawHistory.map(turn => ({
          role: turn.role,
          kind: turn.role,
          content: turn.content,
        }));
        const ragQuestion = input.goal.trim() || goal;
        const isEvidenceReview =
          domain?.contract.output.type === 'evidence-review';
        const preRetrieveStart = new Date();

        const discoveredSkills = !explicitlySelected
          ? await this.dynamicSkills
              .discover(input.identity.projectId)
              .catch(() => [])
          : [];
        const pinnedNames = new Set(packages.map(pkg => pkg.name));
        const routerSkillCandidates =
          discoveredSkills.length > 0
            ? discoveredSkills
                .filter(pkg => pinnedNames.has(pkg.name))
                .map(pkg => ({
                  skillId: pkg.name,
                  name: pkg.name,
                  title: pkg.runtime.title ?? pkg.catalogTitle ?? pkg.name,
                  description: pkg.description,
                  version: pkg.runtime.version,
                  deliveryKind: pkg.runtime.deliveryKind,
                  ...(pkg.runtime.studioPhrases.length > 0
                    ? {triggers: pkg.runtime.studioPhrases}
                    : {}),
                }))
            : packages.map(pkg => ({
                skillId: pkg.name,
                name: pkg.name,
                title: pkg.catalogTitle ?? pkg.name,
                description: pkg.description,
                version: pkg.digest.slice(0, 12),
              }));

        // L1 Two-tier Intent Recognition & Complexity Routing (Design 56 §4.1).
        const intentRouter = new IntentRouterService(
          this.gatewayOrchestrator,
          this.privateVectorIndex,
        );
        const intentClassification =
          resumedPlan || orchestratorMode === 'off'
            ? undefined
            : await intentRouter.classify({
                goal: ragQuestion,
                mode: orchestratorMode,
                ...(explicitlySelected
                  ? {explicitSkillNames: packages.map(p => p.name)}
                  : {}),
                hasDomainContract: Boolean(domain),
                hasSelectionContext: Boolean(
                  selected || hasCanvasReferences || source,
                ),
                hasMediaPins:
                  Array.isArray(input.input?.media_pins) &&
                  input.input.media_pins.length > 0,
                hasRecentHistory: rawHistory.length > 0,
                recentHistory: rawHistory.slice(-4).map(t => ({
                  role: t.role,
                  content: t.content,
                })),
                availableSkills: routerSkillCandidates,
                identity: mcpIdentity,
                ...(modelKey ? {modelKey} : {}),
                signal: controller.signal,
              });
        if (intentClassification) {
          lastIntentClassification = intentClassification;
          publishEphemeralEvent('intent.classified', {
            primary_domain: intentClassification.primaryDomain,
            secondary_domains: intentClassification.secondaryDomains,
            complexity: intentClassification.complexity,
            confidence: intentClassification.confidence,
            source: intentClassification.source,
            recommended_skills: intentClassification.recommendedSkills,
          });
          if (
            intentClassification.needsClarification &&
            intentClassification.clarificationQuestion &&
            !domain &&
            !draftTarget &&
            !field
          ) {
            return intentClassification.clarificationQuestion;
          }
        }

        const skipHeavyRag =
          intentClassification?.complexity === 'direct' &&
          intentClassification.primaryDomain === 'qa_chat';

        const [ragResult, memoryContext] = await Promise.all([
          !skipHeavyRag &&
          projectRagEnabled &&
          projectEvidenceGateway &&
          perception
            ? perception.observe({
                runId,
                question: ragQuestion,
                recentHistory: rawHistory,
                evidenceReview: isEvidenceReview,
                gateway: projectEvidenceGateway,
                evidence,
                identity: mcpIdentity,
                ...(modelKey ? {modelKey} : {}),
                ...(projectEvidenceIndexContext
                  ? {indexContext: projectEvidenceIndexContext}
                  : {}),
                signal: controller.signal,
              })
            : Promise.resolve(undefined),
          memorySnapshots.read(
            input.sessionId,
            mcpIdentity,
            ragQuestion,
            controller.signal,
            projectMemorySnapshot,
          ),
        ]);
        const preRetrieveEnd = new Date();
        runTracer?.recordSpan('context.rag_and_memory', {
          startTime: preRetrieveStart,
          endTime: preRetrieveEnd,
          output: {
            ragEvidenceCount: ragResult?.evidence.length ?? 0,
            ragStrategy: ragResult?.queryPlan?.strategy ?? 'none',
            ragGaps: ragResult?.gaps.length ?? 0,
            l1Summaries: memoryContext.summaries.length,
            l2Preferences: memoryContext.preferences.length,
            l2CrossSession: memoryContext.crossSessionMemories.length,
          },
        });

        const baseInstructions = draftTarget
          ? draftInstructions(draftKinds)
          : domain
            ? [
                isEvidenceReview ? evidenceReviewInstructions : undefined,
                `交付类型 ${domain.contract.output.type}。要求：${domain.contract.output.description}`,
                missing.length
                  ? `以下工具不可用，仅交付可完成的部分并指出证据缺口：${missing.join(', ')}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n\n')
            : '';
        const recommendedSkillHint =
          intentClassification?.recommendedSkills.length && !explicitlySelected
            ? `意图路由推荐参考技能：${intentClassification.recommendedSkills.join('、')}`
            : '';
        const retrievalGaps = [
          recommendedSkillHint,
          ragResult?.gaps.length
            ? `项目检索缺口：\n${ragResult.gaps.map(gap => `- ${gap}`).join('\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        const reasoningEffort =
          domain?.reasoningEffort ??
          (isEvidenceReview
            ? 'high'
            : domain?.contract.output.type === 'canvas-cards'
              ? 'medium'
              : 'low');
        const resolvedReasoning = this.reasoningPolicy.resolve({
          protocol: modelProtocol ?? 'openai-compatible',
          effort: reasoningEffort,
        });
        const budgetedSkillInventoryText =
          !explicitlySelected &&
          intentClassification?.complexity !== 'direct' &&
          routerSkillCandidates.length > 0
            ? (() => {
                const recommendedSet = new Set(
                  intentClassification?.recommendedSkills ?? [],
                );
                const ordered = [
                  ...routerSkillCandidates.filter(s =>
                    recommendedSet.has(s.name),
                  ),
                  ...routerSkillCandidates.filter(
                    s => !recommendedSet.has(s.name),
                  ),
                ].slice(0, 16);
                return [
                  '可用的固定版本 Skill（需要详细方法时按需调用 skill_activate / skill_read）：',
                  ...ordered.map(
                    s =>
                      `- ${s.name}: ${s.description.replace(/\s+/g, ' ').slice(0, 120)}`,
                  ),
                ].join('\n');
              })()
            : undefined;
        const sharedContext = this.contextAssembler.assemble({
          runId,
          modelKey: modelKey ?? 'default',
          budget: {
            contextWindow: this.tokenBudget.resolveContextWindow(modelKey),
            reservedOutputTokens: 8_192,
            reasoningBudgetTokens: resolvedReasoning.budgetTokens,
          },
          systemInstructions: retrievalGaps,
          ...(skillInstructions
            ? {activeSkillInstructions: skillInstructions}
            : {}),
          ...(budgetedSkillInventoryText
            ? {skillInventoryText: budgetedSkillInventoryText}
            : {}),
          currentGoal: goal,
          ...(projectMemorySnapshot.constraints.length > 0
            ? {confirmedConstraints: projectMemorySnapshot.constraints}
            : {}),
          ...(projectMemorySnapshot.version
            ? {projectMemoryVersion: projectMemorySnapshot.version}
            : {}),
          ...(projectMemorySnapshot.evidenceVersion
            ? {projectEvidenceVersion: projectMemorySnapshot.evidenceVersion}
            : {}),
          ...(ragResult ? {evidence: ragResult.evidence} : {}),
          ...(memoryContext.preferences.length > 0
            ? {
                preferences: memoryContext.preferences,
                preferenceKeys: memoryContext.preferenceKeys,
              }
            : {}),
          ...(memoryContext.summaries.length > 0
            ? {summaries: memoryContext.summaries}
            : {}),
          ...(memoryContext.crossSessionMemories.length > 0
            ? {crossSessionMemories: memoryContext.crossSessionMemories}
            : {}),
          recentHistory,
        });
        const context = this.contextAssembler.assemble({
          runId,
          modelKey: modelKey ?? 'default',
          budget: {
            contextWindow: this.tokenBudget.resolveContextWindow(modelKey),
            reservedOutputTokens: 8_192,
            reasoningBudgetTokens: resolvedReasoning.budgetTokens,
          },
          systemInstructions: [baseInstructions, retrievalGaps]
            .filter(Boolean)
            .join('\n\n'),
          ...(skillInstructions
            ? {activeSkillInstructions: skillInstructions}
            : {}),
          ...(budgetedSkillInventoryText
            ? {skillInventoryText: budgetedSkillInventoryText}
            : {}),
          currentGoal: goal,
          ...(projectMemorySnapshot.constraints.length > 0
            ? {confirmedConstraints: projectMemorySnapshot.constraints}
            : {}),
          ...(projectMemorySnapshot.version
            ? {projectMemoryVersion: projectMemorySnapshot.version}
            : {}),
          ...(projectMemorySnapshot.evidenceVersion
            ? {projectEvidenceVersion: projectMemorySnapshot.evidenceVersion}
            : {}),
          ...(ragResult ? {evidence: ragResult.evidence} : {}),
          ...(memoryContext.preferences.length > 0
            ? {
                preferences: memoryContext.preferences,
                preferenceKeys: memoryContext.preferenceKeys,
              }
            : {}),
          ...(memoryContext.summaries.length > 0
            ? {summaries: memoryContext.summaries}
            : {}),
          ...(memoryContext.crossSessionMemories.length > 0
            ? {crossSessionMemories: memoryContext.crossSessionMemories}
            : {}),
          recentHistory,
        });
        lastCompactionRecommended = context.manifest.compactionRecommended;
        lastIncludedEvidenceCitations =
          context.manifest.includedEvidenceCitations;
        // L2 Intent-Scoped Tool Pruning & Supervised Execution (Design 56 §4.2).
        const prunedToolset = intentClassification
          ? this.toolOrchestrator.pruneToolsForIntent(
              modelTools,
              intentClassification,
            )
          : {
              tools: modelTools,
              totalBefore: Object.keys(modelTools).length,
              totalAfter: Object.keys(modelTools).length,
              prunedCount: 0,
            };
        const supervisedTools = this.toolOrchestrator.superviseToolset(
          prunedToolset.tools,
          {
            onTelemetry: telemetry => {
              runTracer?.recordSpan(`tool.${telemetry.toolName}`, {
                metadata: {
                  effect: telemetry.effect,
                  durationMs: telemetry.durationMs,
                  retryCount: telemetry.retryCount,
                  ok: telemetry.ok,
                  ...(telemetry.errorCategory
                    ? {errorCategory: telemetry.errorCategory}
                    : {}),
                },
              });
            },
          },
        );
        const orchestrationAudit: OrchestrationAuditSummary | undefined =
          intentClassification
            ? {
                intent: {
                  primaryDomain: intentClassification.primaryDomain,
                  secondaryDomains: intentClassification.secondaryDomains,
                  complexity: intentClassification.complexity,
                  confidence: intentClassification.confidence,
                  source: intentClassification.source,
                  recommendedSkills: intentClassification.recommendedSkills,
                  needsClarification: intentClassification.needsClarification,
                },
                prunedToolCount: prunedToolset.prunedCount,
                exposedToolCount: prunedToolset.totalAfter,
              }
            : undefined;
        if (orchestrationAudit) {
          context.manifest.orchestration = orchestrationAudit;
        }
        const persistContextAudit = () => {
          if (!this.contextMemory) return;
          void this.contextMemory
            .recordContextManifest(
              input.sessionId,
              reasoningEffort,
              context.manifest,
            )
            .catch(() => undefined);
        };
        if (this.contextMemory) {
          if (
            context.manifest.compactionRecommended &&
            rawHistory.length >= 6
          ) {
            const summarize = this.buildSessionSummarizer(
              mcpIdentity,
              modelKey ?? 'default',
            );
            void this.contextCompactor
              .compactSessionIfNeeded({
                sessionId: input.sessionId,
                actorId: mcpIdentity.actorId,
                projectId: mcpIdentity.projectId,
                modelKey: modelKey ?? 'default',
                promptDigest: ensureSha256Hex(prompts.producer.digest),
                history: rawHistory,
                evidenceRefs: context.manifest.includedEvidenceCitations,
                compactionRecommended: true,
                repository: this.contextMemory,
                ...(summarize ? {summarize} : {}),
              })
              .then(compacted =>
                this.syncCompactionVectors(mcpIdentity, compacted),
              )
              .catch(() => undefined);
          }
        }
        const createProducer = (scope: typeof workspace) =>
          this.options.agentTeam.createScopedProducer(
            identity,
            prompts,
            modelOptions,
            context.systemPrompt,
            scope,
            false,
            domain?.contract.experts ?? [],
            {
              producerInstructions: baseInstructions,
              sharedInstructions: sharedContext.systemPrompt,
              reasoningEffort,
              reasoningBudgetTokens: resolvedReasoning.budgetTokens,
            },
          );
        const producer = await createProducer(workspace);
        if (explicitlySelected && !recordedAppliedSkills) {
          recordedAppliedSkills = true;
          for (const skill of packages)
            await this.emitDurableEvent(runId, 'skill.applied', {
              skill_digest: skill.digest,
              phase: 'instructions',
            });
        }

        const staticPipelineId =
          typeof input.manifest.pipeline_id === 'string'
            ? input.manifest.pipeline_id.trim()
            : '';
        const staticPipeline = staticPipelineId
          ? this.options.pipelines?.get(staticPipelineId)
          : undefined;

        if (!resumedPlan && staticPipelineId && !staticPipeline)
          throw new DomainError(
            'domain_dependency_unavailable',
            '指定的工作流不可用。',
          );
        // L3 Plan-and-Execute DAG Orchestration for composite multi-domain tasks or static pipelines (Design 56 §4.3 / Design 57 §4.3).
        if (
          !delegated &&
          (resumedPlan ||
            intentClassification?.complexity === 'planned_dag' ||
            Boolean(staticPipeline)) &&
          !domain &&
          !draftTarget &&
          !field
        ) {
          const effectiveIntent: IntentClassification =
            intentClassification ?? {
              primaryDomain: 'composite_workflow',
              secondaryDomains: [],
              complexity: 'planned_dag',
              confidence: 1,
              source: 'explicit',
              recommendedSkills: [],
              needsClarification: false,
              missingSlots: [],
              rationale: `static_pipeline:${staticPipelineId}`,
            };
          const taskPlanner = new TaskPlannerService(this.gatewayOrchestrator);
          const taskOrchestrator = new TaskOrchestratorService(taskPlanner);
          const plan =
            resumedPlan ??
            (await taskPlanner.buildPlan({
              goal: ragQuestion,
              intent: effectiveIntent,
              availableToolNames: Object.keys(modelTools),
              confirmedConstraints: projectMemorySnapshot.constraints,
              mode: orchestratorMode,
              ...(staticPipeline ? {staticPipeline} : {}),
              identity: mcpIdentity,
              ...(modelKey ? {modelKey} : {}),
              signal: controller.signal,
            }));
          if (plan) {
            lastTaskPlan = plan;
            const durable = this.options.startSessionPlan
              ? new SessionPlanService(
                  this.options.store.checkpoints,
                  this.options.startSessionPlan,
                  runId,
                  this.ownerId,
                  input.identity.projectId,
                  controller.signal,
                  events => this.publishEvents(events),
                )
              : undefined;
            if (!durable)
              await this.emitDurableEvent(
                runId,
                'plan.created',
                planProgress(plan),
              );

            const fullSupervisedTools =
              this.toolOrchestrator.superviseToolset(modelTools);
            const stageSkill = (step: TaskPlanStep) =>
              packages.find(pkg => pkg.name === step.skillName);
            const stepTools = (step: TaskPlanStep) =>
              this.toolPolicy.filterStepTools(
                fullSupervisedTools,
                step,
                step.skillName
                  ? (stageSkill(step)?.allowedTools ?? [])
                  : undefined,
              );
            const missingCapability = (step: TaskPlanStep) =>
              (step.requiresCapability ||
                step.allowedTools.length > 0 ||
                ['retrieve', 'tool', 'approval'].includes(step.kind)) &&
              (Object.keys(stepTools(step)).length === 0 ||
                (step.requiresWrite === true &&
                  !Object.values(stepTools(step)).some(
                    tool => resolveToolEffect(tool) === 'write',
                  )));
            const isReadOnlyStep = (step: TaskPlanStep) =>
              !missingCapability(step) &&
              step.kind !== 'approval' &&
              Object.values(stepTools(step)).every(
                tool => resolveToolEffect(tool) === 'read',
              );
            const activate = (snapshot: TaskPlanSnapshot) =>
              durable?.activate(snapshot, isReadOnlyStep, step => [
                stageSkill(step)?.digest,
                Object.entries(stepTools(step))
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([name, resource]) => [
                    name,
                    resolveToolEffect(resource),
                    resource &&
                    typeof resource === 'object' &&
                    'mcp' in resource
                      ? resource.mcp
                      : null,
                  ]),
              ]);
            await activate(plan);
            const dagResult = await taskOrchestrator.executePlan({
              ...(durable
                ? {loadConfirmedOutput: durable.load.bind(durable)}
                : {}),
              isReadOnlyStep,
              mayRecoverStep: step => !step.skillName && isReadOnlyStep(step),
              plan,
              goal: ragQuestion,
              availableToolNames: Object.keys(modelTools),
              signal: controller.signal,
              onPlanUpdated: async updatedPlan => {
                lastTaskPlan = updatedPlan;
                if (durable) return activate(updatedPlan);
                await this.emitDurableEvent(
                  runId,
                  'plan.created',
                  planProgress(updatedPlan),
                );
              },
              onStepUpdated: async (activePlan, step, output) => {
                lastTaskPlan = activePlan;
                if (durable) return durable.update(activePlan, step, output);
                await this.emitDurableEvent(runId, 'plan.step.updated', {
                  plan_id: activePlan.planId,
                  version: activePlan.version,
                  ...planStepProgress(step),
                });
              },
              runStep: async ({
                planId,
                version,
                step,
                upstreamSummaries,
                signal,
              }) => {
                const available = stepTools(step);
                const stepExecution = observeStepToolExecution(available, {
                  ...(durable
                    ? {
                        journal: (operation, receiptId) =>
                          this.options.store.checkpoints.recordOperation(
                            runId,
                            this.ownerId,
                            planId,
                            version,
                            step.stepId,
                            operation,
                            receiptId,
                          ),
                      }
                    : {}),
                  planId,
                  version,
                  stepId: step.stepId,
                });
                const upstreamText = upstreamSummaries.length
                  ? `\n\n上游已完成步骤结论（供衔接参考）：\n${upstreamSummaries.map(u => `- [${u.stepId} ${u.title}] ${u.summary}`).join('\n')}`
                  : '';
                const stepPrompt = `当前执行计划步骤 [${step.stepId}] ${step.title}。\n步骤目标：${step.goal}${upstreamText}`;
                const role =
                  step.role === 'producer' ? 'tool_operator' : step.role;
                try {
                  if (missingCapability(step)) {
                    throw new Error('plan_step_capability_unavailable');
                  }
                  const pinned = stageSkill(step);
                  if (step.skillName && !pinned)
                    throw new Error('plan_step_skill_unavailable');
                  if (step.remoteReview) {
                    if (
                      !durable ||
                      !this.options.reviewRegistryFile ||
                      !pinned ||
                      role !== 'continuity_reviewer'
                    )
                      throw new Error('plan_step_remote_review_unavailable');
                    const delegationId = runIdentifier(
                      runId,
                      `plan:${planId}:v${version}:step:${step.stepId}`,
                    );
                    const checkpoint = (next?: ReviewCheckpoint) =>
                      this.options.store.checkpoints.review(
                        runId,
                        this.ownerId,
                        planId,
                        version,
                        step.stepId,
                        next,
                      );
                    const prior = await checkpoint();
                    const sources =
                      prior?.sources ??
                      evidence.sources.map(
                        ({key, kind, id, part, version}) => ({
                          key,
                          kind,
                          id,
                          part,
                          version,
                        }),
                      );
                    if (!sources.length)
                      throw new Error('plan_step_remote_review_unavailable');
                    const verify = async () => {
                      for (const {key, ...pin} of sources) {
                        signal.throwIfAborted();
                        if (!runBudget.takeToolCall())
                          throw new Error('plan_step_budget_exhausted');
                        await openPinnedEvidence(
                          available,
                          pin,
                          runIdentifier(delegationId, key),
                          signal,
                        );
                        if (
                          !evidence.sources.some(
                            s =>
                              s.key === key &&
                              s.kind === pin.kind &&
                              s.id === pin.id &&
                              s.version === pin.version &&
                              s.part === pin.part,
                          )
                        )
                          throw new Error('plan_step_evidence_changed');
                      }
                    };
                    if (
                      !runBudget.takeToolCall() ||
                      (!prior &&
                        !(
                          await this.options.store.reserveToolStep(
                            runId,
                            this.ownerId,
                          )
                        ).allowed)
                    )
                      throw new Error('plan_step_budget_exhausted');
                    const event = {
                      expertId: 'continuity_reviewer',
                      role,
                      stepId: step.stepId,
                      delegationId,
                      configurationDigest: pinned.digest,
                      toolNames: Object.keys(available),
                    } as const;
                    const started = Date.now();
                    await recordDelegation({
                      ...event,
                      type: 'delegation.start',
                      remainingBudget: runBudget.remaining(),
                    });
                    let completed = false;
                    try {
                      await verify();
                      const review = await new ReviewAgentClient(
                        this.options.reviewRegistryFile,
                      ).run(
                        {
                          runId,
                          projectId: identity.projectId,
                          actorId: identity.actorId,
                          scopeId: identity.scopeId,
                          orgId: identity.orgId,
                          stepId: step.stepId,
                          delegationId,
                          skill: pinned.name,
                          skillDigest: pinned.digest,
                          sources,
                        },
                        signal,
                        async next => {
                          await checkpoint(next);
                        },
                        prior,
                      );
                      await verify();
                      const text = evidence.review(JSON.stringify(review));
                      completed = true;
                      return {text};
                    } finally {
                      await recordDelegation({
                        ...event,
                        type: 'delegation.end',
                        remainingBudget: runBudget.remaining(),
                        isError: !completed,
                        status: completed
                          ? 'completed'
                          : signal.aborted
                            ? 'cancelled'
                            : 'failed',
                        durationMs: Date.now() - started,
                      });
                    }
                  }
                  const worker = pinned
                    ? await createProducer(await skillWorkspace([pinned]))
                    : producer;
                  if (pinned)
                    await this.emitDurableEvent(runId, 'skill.applied', {
                      phase: 'instructions',
                      step_id: step.stepId,
                      skill_digest: pinned.digest,
                    });
                  const validateAssignedResult = () => {
                    if (approvalHandedOff) return;
                    stepExecution.requireConfirmedWrites(step.kind === 'tool');
                    if (
                      step.kind === 'retrieve' &&
                      step.domain === 'knowledge_research'
                    )
                      stepExecution.requireEvidence(
                        evidence.sources.map(source => source.key),
                      );
                    else if (step.kind === 'retrieve')
                      stepExecution.requireToolResult();
                    if (step.kind === 'tool') stepExecution.requireToolResult();
                    if (step.kind === 'approval') {
                      throw new Error('plan_step_approval_missing');
                    }
                  };
                  const stepGen = await worker.generate(stepPrompt, {
                    validateAssignedResult,
                    runBudget,
                    delegation: {
                      id: role,
                      role,
                      ...(pinned ? {instructions: pinned.instructions} : {}),
                      stepId: step.stepId,
                      delegationId: runIdentifier(
                        runId,
                        `plan:${planId}:v${version}:step:${step.stepId}`,
                      ),
                    },
                    ...skillUsage,
                    recordDelegation,
                    onEvent: handlePiRuntimeEvent,
                    ...(currentCanvasId ? {currentCanvasId} : {}),
                    includeSkillInventory: false,
                    maxSteps: 4,
                    maxTotalTurns: 8,
                    maxExpertSteps: 4,
                    maxToolSteps: 12,
                    maxInputTokens:
                      context.manifest.budget.availableInputTokens,
                    streaming: false,
                    history: context.history.slice(-4),
                    abortSignal: signal,
                    modelSettings: {
                      timeout: {
                        stepMs: stepTimeoutMs,
                        chunkMs: chunkTimeoutMs,
                      },
                      ...resolvedReasoning.providerOptions,
                    } as Record<string, unknown>,
                    toolsets: {
                      glowloom: stepExecution.tools,
                    },
                  });
                  if (stepGen.reasoning) {
                    const redactedStepReasoning =
                      this.reasoningSanitizer.redactForUi(stepGen.reasoning);
                    if (redactedStepReasoning) {
                      collectedReasoningParts.push(redactedStepReasoning);
                    }
                  }
                  if (approvalHandedOff) {
                    return {
                      text: '已提交生成报价提案，等待创作者确认。',
                      waitingApproval: true,
                    };
                  }
                  if (!stepGen.truncated) validateAssignedResult();
                  return {
                    text: stepGen.text ?? '',
                    truncated: !!stepGen.truncated,
                  };
                } catch (stepError: unknown) {
                  if (approvalHandedOff) {
                    return {
                      text: '已提交生成报价提案，等待创作者确认。',
                      waitingApproval: true,
                    };
                  }
                  throw stepError;
                }
              },
            });

            lastTaskPlan = dagResult.plan;
            if (orchestrationAudit) {
              orchestrationAudit.taskPlanId = dagResult.plan.planId;
              orchestrationAudit.planStepCount = dagResult.plan.steps.length;
              orchestrationAudit.replanCount = dagResult.plan.replanCount;
            }
            if (dagResult.status === 'waiting_approval' || approvalHandedOff) {
              await durable?.settle();
              persistContextAudit();
              return '';
            }
            if (
              dagResult.status === 'failed' ||
              dagResult.plan.steps.some(
                step =>
                  !step.optional &&
                  (step.status === 'failed' ||
                    step.status === 'pending' ||
                    step.status === 'running' ||
                    step.status === 'skipped'),
              )
            ) {
              await durable?.settle();
              failedPlan = true;
              persistContextAudit();
              throw new Error('Required plan step incomplete');
            }
            await durable?.finish();
            const combinedDraft = dagResult.stepOutputs
              .map(o => `### ${o.title}\n\n${o.text.trim()}`)
              .join('\n\n');
            const critic = new CriticGateService(this.gatewayOrchestrator);
            const checked = await critic.verify({
              draftReply: combinedDraft || '本次没有可确认完成的步骤。',
              goal: ragQuestion,
              plan: dagResult.plan,
              gaps: dagResult.gaps,
              confirmedConstraints: projectMemorySnapshot.constraints,
              allowedCitations: evidence.sources.map(src => src.key),
              identity: mcpIdentity,
              ...(modelKey ? {modelKey} : {}),
              signal: controller.signal,
            });
            lastCriticAdjusted = checked.adjusted;
            if (orchestrationAudit) {
              orchestrationAudit.criticAdjusted = checked.adjusted;
            }
            persistContextAudit();
            return checked.text;
          }
        }

        const assignment =
          delegated ??
          (domainExpert
            ? {
                id: domainExpert.id,
                role: domainExpert.role,
                delegationId: runIdentifier(runId, 'domain:primary'),
                instructions: domainExpert.instructions,
              }
            : undefined);
        const generated = await producer.generate(context.userPrompt, {
          runBudget,
          ...(assignment
            ? {
                delegation: {
                  ...assignment,
                  instructions: [assignment.instructions, baseInstructions]
                    .filter(Boolean)
                    .join('\n\n'),
                },
              }
            : {}),
          includeToolOperator: Boolean(
            !assignment &&
            !explicitlySelected &&
            intentClassification?.complexity === 'tool_loop' &&
            Object.keys(supervisedTools).length > 1,
          ),
          ...skillUsage,
          recordDelegation,
          onEvent: handlePiRuntimeEvent,
          ...(currentCanvasId ? {currentCanvasId} : {}),
          includeSkillInventory: false,
          maxSteps: 8,
          maxTotalTurns: 20,
          maxExpertSteps: 6,
          maxToolSteps: 32,
          maxInputTokens: context.manifest.budget.availableInputTokens,
          streaming:
            process.env.GLOWLOOM_PI_STREAMING === 'true' ||
            (Boolean(this.gatewayOrchestrator) &&
              process.env.GLOWLOOM_PI_STREAMING !== 'false'),
          history: context.history,
          abortSignal: controller.signal,
          modelSettings: {
            timeout: {stepMs: stepTimeoutMs, chunkMs: chunkTimeoutMs},
            ...resolvedReasoning.providerOptions,
          } as Record<string, unknown>,
          toolsets: {
            glowloom: supervisedTools,
          },
        });
        if (generated.reasoning) {
          const redactedReasoning = this.reasoningSanitizer.redactForUi(
            generated.reasoning,
          );
          if (redactedReasoning) {
            collectedReasoningParts.push(redactedReasoning);
          }
        }
        persistContextAudit();
        if (generated.truncated && !approvalHandedOff)
          throw new Error('agent_output_truncated');
        return generated.text ?? '';
      };
      if (input.manifest.script_episode !== undefined) {
        const supportsShotCards =
          domain?.contract.output.type === 'canvas-cards' &&
          domain.contract.output.kinds.includes('shot');
        if (
          !supportsShotCards ||
          !draftTarget ||
          graph ||
          source ||
          selectionRequired
        )
          throw new DomainError(
            'domain_contract_mismatch',
            '请选择支持分镜卡片交付的整集分镜能力。',
          );
        const progress = await runEpisodeStoryboards(
          discoveredTools,
          runId,
          draftTarget.source_run_id,
          draftTarget.canvas_id,
          input.manifest.script_episode,
          controller.signal,
          (scene, sequence) =>
            generateText(userGoal + '\n\n' + scene, {
              id: domainExpert?.id ?? 'storyboard_worker',
              role: domainExpert?.role ?? 'workflow_worker',
              stepId: `scene:${sequence}`,
              delegationId: runIdentifier(
                runId,
                `storyboard:scene:${sequence}`,
              ),
              ...(domainExpert?.instructions
                ? {instructions: domainExpert.instructions}
                : {}),
            }),
          (episode, scene, total, title, shots) =>
            this.emitDurableEvent(runId, 'episode.scene.completed', {
              episode_id: episode,
              total,
              scene,
              title,
              shots,
            }).then(() => undefined),
          text => {
            unconfirmedDraft = text;
          },
          reason =>
            this.options.logger.warn(
              {runId, reason},
              'Storyboard canvas write not acknowledged',
            ),
        );
        await this.publishEvents(
          await this.options.store.transitionRun(
            runId,
            ['running'],
            'completed',
            'run.completed',
            {episode_storyboard: progress},
            {
              leaseOwner: this.ownerId,
              assistantText: `本集 ${progress.scenes} 场分镜已齐备。本轮完成 ${progress.written} 场，其余沿用已有分镜。`,
            },
          ),
        );
        return;
      }
      let assistantText = graph
        ? await this.options.agentTeam.runCanvasWorkflow(
            runId,
            graph,
            async (node, upstream, signal) => {
              const skill = packages.find(
                candidate => candidate.name === node.skill,
              );
              if (!skill)
                throw new Error(`Pinned Skill unavailable: ${node.skill}`);
              const stage = await this.options.agentTeam.createScopedProducer(
                identity,
                prompts,
                modelOptions,
                `按以下技能完成当前画布步骤。输出该步骤的实际创作成果。以工具回执确认的状态描述真实执行结果。\n\n${skill.instructions}`,
                await skillWorkspace([skill]),
              );
              const toolsets = toolsFor(skill.allowedTools);
              const context = upstream.map(result => ({
                node: result.title,
                content: result.text,
              }));
              const result = await stage.generate(
                JSON.stringify({
                  goal: userGoal,
                  task: node.task,
                  inputs: context,
                }),
                {
                  maxSteps: 8,
                  maxExpertSteps: 8,
                  runBudget,
                  delegation: {
                    id: skill.name,
                    role: 'workflow_worker',
                    stepId: node.id,
                    delegationId: runIdentifier(
                      runId,
                      `canvas:node:${node.id}`,
                    ),
                  },
                  ...skillUsage,
                  recordDelegation,
                  onEvent: handlePiRuntimeEvent,
                  abortSignal: AbortSignal.any([controller.signal, signal]),
                  modelSettings: {
                    timeout: {stepMs: stepTimeoutMs, chunkMs: chunkTimeoutMs},
                  } as Record<string, unknown>,
                  ...(Object.keys(toolsets).length > 0
                    ? {toolsets: {glowloom: toolsets}}
                    : {}),
                },
              );
              if (result.truncated)
                throw new Error('workflow_node_output_truncated');
              if (!result.text.trim())
                throw new Error(
                  `Workflow node produced no artifact: ${node.id}`,
                );
              await this.emitDurableEvent(runId, 'workflow.node.completed', {
                root_run_id: runId,
                node_id: node.id,
                skill_digest: skill.digest,
              });
              return {
                nodeId: node.id,
                title: node.title,
                skillDigest: skill.digest,
                text: result.text,
              };
            },
            controller.signal,
          )
        : await generateText(userGoal);

      if (approvalHandedOff) {
        return;
      }

      if (domain) {
        await authorize();
        if (domain.contract.output.type === 'evidence-review') {
          try {
            assistantText = evidence.review(
              assistantText,
              domain.contract.output.minEpisodes,
            );
          } catch (error) {
            throw new DomainError(
              'domain_contract_mismatch',
              error instanceof Error ? error.message : '审稿证据不完整。',
            );
          }
        } else {
          const check = this.deliveryRegistry.validate(assistantText, {
            version: domain.contract.version,
            scope: domain.contract.scope,
            entries: [],
            deliveryKind: domain.contract.output.type,
            deliveryKinds:
              domain.contract.output.type === 'canvas-cards'
                ? [...domain.contract.output.kinds]
                : [],
            ...(domain.contract.output.type === 'canvas-cards' &&
            domain.contract.output.count !== undefined
              ? {deliveryCount: domain.contract.output.count}
              : {}),
            tools: [],
            optionalTools: [],
            mcpServers: [],
            studioPhrases: [],
            reasoningEffort: 'low',
          });
          if (!check.valid) {
            throw new DomainError(
              'domain_contract_mismatch',
              check.reason ?? 'Delivery contract validation failed',
            );
          }
        }
      }
      let proposal: Record<string, unknown> | undefined;
      if (field && shot?.shot_id && before) {
        const target = await this.options.store.canvasIdForRun(runId);
        if (!target)
          throw new DomainError(
            'domain_dependency_unavailable',
            '无法读取分镜所属画布。',
          );
        proposal = await proposeShotField(
          discoveredTools,
          runId,
          {
            canvas_id: target,
            node_id: shot.node_id,
            shot_id: shot.shot_id,
            field,
            before,
            after: assistantText.trim(),
          },
          controller.signal,
        ).catch(() => {
          throw new DomainError(
            'domain_dependency_unavailable',
            '创建建议时镜头字段已变化或回执不可用，请重新核对。',
          );
        });
        assistantText = '已准备单镜修改建议，等待你采用。';
      }
      let delivery: Record<string, unknown> | undefined;
      if (draftTarget) {
        const result = parseDraftResult(assistantText, draftKinds);
        if (result) {
          assistantText = result.reply;
          if (result.cards.length) {
            const write = await writeCanvasDrafts(
              discoveredTools,
              runId,
              draftTarget.source_run_id,
              result.cards,
              controller.signal,
              draftTarget.canvas_id,
              source,
            );
            if (
              cardOutput &&
              (write.status === 'pending' ||
                !write.nodes?.length ||
                !write.content_revision)
            )
              throw new DomainError(
                'domain_dependency_unavailable',
                '尚未取得画布节点回执，可从原任务重试。',
              );
            delivery = {...write, canvas_id: draftTarget.canvas_id};
            if (write.status === 'written')
              assistantText += '\n\n草稿已写入画布。';
            if (write.status === 'pending') {
              assistantText += '\n\n画布写入结果待确认，可在此轮重试。';
              assistantText += result.cards
                .map(card => `\n\n### ${card.title}\n\n${card.text}`)
                .join('');
            }
            if (write.status === 'reused')
              assistantText += '\n\n已保留这轮原有的画布草稿。';
          }
        } else {
          delivery = {
            status: 'unstructured',
            canvas_id: draftTarget.canvas_id,
          };
          assistantText += '\n\n未收到可写入画布的结构化草稿。';
        }
      }
      let fabricatedCitationCount = 0;
      if (!domain && !field && assistantText.trim().length > 0) {
        const citationCheck = this.citationVerifier.verifyAndClean(
          assistantText,
          evidence.sources.map(src => src.key),
        );
        fabricatedCitationCount = citationCheck.fabricatedCitations.length;
        if (citationCheck.hasFabrications) {
          this.options.logger.warn(
            {
              runId,
              fabricatedCitations: citationCheck.fabricatedCitations,
              verifiedCitations: citationCheck.verifiedCitations,
            },
            'Stripped fabricated [E*] citations from free-text assistant reply',
          );
          assistantText = citationCheck.text;
        }
      }
      runTracer?.recordScore?.('fabricated_citations', fabricatedCitationCount);
      runTracer?.recordScore?.('evidence_hit_count', evidence.sources.length);
      if (lastTaskPlan) {
        runTracer?.recordScore?.('replan_count', lastTaskPlan.replanCount);
        runTracer?.recordScore?.('critic_adjusted', lastCriticAdjusted ? 1 : 0);
      }
      runTracer?.finish({
        status: 'completed',
        evidenceCount: evidence.sources.length,
        memoryUpdateCount: memoryUpdates.length,
        hasCanvasScene: Boolean(persistedCanvasScene),
        ...(lastIntentClassification
          ? {
              intentDomain: lastIntentClassification.primaryDomain,
              intentComplexity: lastIntentClassification.complexity,
            }
          : {}),
        ...(lastTaskPlan
          ? {
              taskPlanId: lastTaskPlan.planId,
              planStepCount: lastTaskPlan.steps.length,
              replanCount: lastTaskPlan.replanCount,
              criticAdjusted: lastCriticAdjusted,
            }
          : {}),
      });
      const completedEvents = await this.options.store.transitionRun(
        runId,
        ['running'],
        'completed',
        'run.completed',
        {
          ...(evidence.sources.length
            ? {project_evidence: evidence.sources}
            : {}),
          ...(persistedCanvasScene ? {canvas_scene: persistedCanvasScene} : {}),
          ...(memoryUpdates.length > 0 ? {memory_updates: memoryUpdates} : {}),
          ...(lastIntentClassification
            ? {
                intent: {
                  primary_domain: lastIntentClassification.primaryDomain,
                  secondary_domains: lastIntentClassification.secondaryDomains,
                  complexity: lastIntentClassification.complexity,
                  confidence: lastIntentClassification.confidence,
                  source: lastIntentClassification.source,
                  recommended_skills:
                    lastIntentClassification.recommendedSkills,
                },
              }
            : {}),
          ...(lastTaskPlan ? {task_plan: planProgress(lastTaskPlan)} : {}),
          ...(proposal
            ? {shot_field_proposal: proposal}
            : delivery
              ? {canvas_draft: delivery}
              : missing.length
                ? {missing_tools: missing}
                : {}),
        },
        {
          leaseOwner: this.ownerId,
          assistantText,
          ...(collectedReasoningParts.length > 0
            ? {reasoningText: collectedReasoningParts.join('\n\n')}
            : {}),
        },
      );
      if (!completedEvents.length) return;
      await this.publishEvents(completedEvents);
      void this.persistPostRunMemoryAndSkills({
        runId,
        sessionId: input.sessionId,
        identity: {
          actorId: input.identity.actorId,
          orgId: input.identity.orgId ?? input.identity.actorId,
          scopeId: input.identity.scopeId ?? input.identity.projectId,
          projectId: input.identity.projectId,
        },
        goal: input.goal,
        assistantText,
        evidenceSources: evidence.sources,
        evidenceCitations: lastIncludedEvidenceCitations,
        compactionRecommended: lastCompactionRecommended,
        promptDigest: ensureSha256Hex(prompts.producer.digest),
        modelKey: modelKey ?? 'default',
        skills: packages,
      });
    } catch (cause: unknown) {
      const error = failedDomainTool ?? cause;
      if (controller.signal.aborted) {
        return;
      }
      this.options.logger.error(
        {
          runId,
          err: error instanceof Error ? error.message : String(error),
        },
        'Agent run execution failed',
      );
      await this.publishEvents(
        await this.options.store.transitionRun(
          runId,
          ['running'],
          'failed',
          'run.failed',
          {
            code:
              error instanceof DomainError
                ? error.code
                : failedPlan
                  ? 'plan_incomplete'
                  : 'execution_failed',
            ...(lastTaskPlan ? {task_plan: planProgress(lastTaskPlan)} : {}),
            ...(error instanceof DomainError ? {reason: error.message} : {}),
            ...(error instanceof CanvasNodeExecutionError
              ? {node_id: error.nodeId}
              : {}),
          },
          {
            leaseOwner: this.ownerId,
            ...(unconfirmedDraft && !failedDomainTool
              ? {assistantText: unconfirmedDraft}
              : {}),
            errorCode:
              error instanceof DomainError
                ? error.code
                : failedPlan
                  ? 'plan_incomplete'
                  : 'execution_failed',
          },
        ),
      );
    } finally {
      clearInterval(leaseTimer);
      this.activeControllers.delete(runId);
      await Promise.allSettled([
        ...(goMcpSession ? [goMcpSession.close()] : []),
        ...externalClients.map(client => client.disconnect()),
      ]);
    }
  }

  private buildSessionSummarizer(
    identity: {
      actorId: string;
      orgId: string;
      scopeId: string;
      projectId: string;
    },
    modelKey: string,
  ): ((transcript: string) => Promise<string>) | undefined {
    const provider = this.ragIntelligence;
    if (!provider || !modelKey || modelKey === 'default') return undefined;
    return transcript =>
      provider.summarizeSessionTranscript({
        identity,
        modelKey,
        transcript,
      });
  }

  private extractProjectMemorySnapshot(
    rawInput: Record<string, unknown> | undefined,
    rawManifest: Record<string, unknown>,
  ): {
    constraints: string[];
    version?: string;
    evidenceVersion?: string;
    invalidationRequested: boolean;
  } {
    const sourceMemory = rawInput?.project_memory ?? rawManifest.project_memory;
    const rawVersion =
      rawInput?.project_memory_version ?? rawManifest.project_memory_version;
    const version =
      typeof rawVersion === 'string' && rawVersion.trim().length > 0
        ? rawVersion.trim()
        : undefined;
    const rawEvidenceVersion =
      rawInput?.project_evidence_version ??
      rawManifest.project_evidence_version;
    const evidenceVersion =
      typeof rawEvidenceVersion === 'string' &&
      rawEvidenceVersion.trim().length > 0
        ? rawEvidenceVersion.trim()
        : undefined;
    const invalidationRequested =
      rawInput?.project_evidence_changed === true ||
      rawInput?.project_memory_changed === true ||
      rawManifest.project_evidence_changed === true ||
      rawManifest.project_memory_changed === true;

    const constraints: string[] = [];
    if (Array.isArray(sourceMemory)) {
      for (const item of sourceMemory) {
        if (typeof item === 'string' && item.trim()) {
          constraints.push(item.trim());
        } else if (item && typeof item === 'object' && !Array.isArray(item)) {
          const obj = item as Record<string, unknown>;
          const key = typeof obj.key === 'string' ? obj.key.trim() : '';
          const statement =
            typeof obj.statement === 'string' ? obj.statement.trim() : '';
          if (statement) {
            const shotPrefix =
              typeof obj.shot_id === 'string' && obj.shot_id.trim()
                ? '镜头约定'
                : '项目约定';
            constraints.push(
              key
                ? `${shotPrefix} [${key}]：${statement}`
                : `${shotPrefix}：${statement}`,
            );
          }
        }
      }
    }
    return {
      constraints,
      ...(version ? {version} : {}),
      ...(evidenceVersion ? {evidenceVersion} : {}),
      invalidationRequested,
    };
  }

  private async syncCompactionVectors(
    identity: {
      actorId: string;
      orgId: string;
      scopeId: string;
      projectId: string;
    },
    result: {
      summaryId?: string;
      summaryText?: string;
      hasDecisions?: boolean;
      rolledUpSummaryId?: string;
      rolledUpSummaryText?: string;
      invalidatedSummaryIds: string[];
    },
  ): Promise<void> {
    if (!this.privateVectorIndex) return;
    const docsToIndex: MemoryIndexDocument[] = [];
    const now = new Date();
    if (result.summaryId && result.summaryText) {
      docsToIndex.push({
        id: `sum:${result.summaryId}`,
        orgId: identity.orgId,
        actorId: identity.actorId,
        projectId: identity.projectId,
        kind: 'summary',
        text: result.summaryText,
        createdAt: now,
        ...(result.hasDecisions ? {hasDecisions: true} : {}),
      });
    }
    if (result.rolledUpSummaryId && result.rolledUpSummaryText) {
      docsToIndex.push({
        id: `sum:${result.rolledUpSummaryId}`,
        orgId: identity.orgId,
        actorId: identity.actorId,
        projectId: identity.projectId,
        kind: 'summary',
        text: result.rolledUpSummaryText,
        createdAt: now,
        hasDecisions: true,
      });
    }
    if (docsToIndex.length > 0) {
      await this.privateVectorIndex
        .indexMemory({
          identity,
          embeddingVersion: 'v1',
          documents: docsToIndex,
        })
        .catch(() => undefined);
    }
    if (result.invalidatedSummaryIds.length > 0) {
      await this.privateVectorIndex
        .deleteMemory({
          orgId: identity.orgId,
          ids: result.invalidatedSummaryIds.map(id => `sum:${id}`),
        })
        .catch(() => undefined);
    }
  }

  private async persistPostRunMemoryAndSkills(params: {
    runId: string;
    sessionId: string;
    identity: {
      actorId: string;
      orgId: string;
      scopeId: string;
      projectId: string;
    };
    goal: string;
    assistantText: string;
    evidenceSources: unknown[];
    evidenceCitations?: readonly string[];
    compactionRecommended?: boolean;
    promptDigest: string;
    modelKey: string;
    skills: ReadonlyArray<{
      name: string;
      catalogTitle?: string | undefined;
      description: string;
      version?: string | undefined;
      digest: string;
      deliveryKind?: string | undefined;
    }>;
  }): Promise<void> {
    if (!this.contextMemory && !this.privateVectorIndex) return;
    try {
      const cleanGoal = this.reasoningSanitizer
        .redactForUi(params.goal.trim())
        .slice(0, 240);
      const cleanReply = this.reasoningSanitizer
        .redactForUi(params.assistantText.trim())
        .slice(0, 600);
      if (this.contextMemory && cleanGoal && cleanReply) {
        const history = await this.options.store
          .conversationHistory(params.runId)
          .catch(() => []);
        if (history.length >= 6 || params.compactionRecommended) {
          const summarize = this.buildSessionSummarizer(
            params.identity,
            params.modelKey,
          );
          const compacted = await this.contextCompactor.compactSessionIfNeeded({
            sessionId: params.sessionId,
            actorId: params.identity.actorId,
            projectId: params.identity.projectId,
            modelKey: params.modelKey,
            promptDigest: ensureSha256Hex(params.promptDigest),
            history,
            ...(params.evidenceCitations?.length
              ? {evidenceRefs: params.evidenceCitations}
              : {}),
            ...(params.compactionRecommended
              ? {compactionRecommended: true}
              : {}),
            repository: this.contextMemory,
            ...(summarize ? {summarize} : {}),
          });
          if (compacted.compacted) {
            await this.syncCompactionVectors(params.identity, compacted);
          }
        } else if (history.length >= 2) {
          // Maintain a single compact snapshot for short sessions (2..5 turns) so
          // cross-session L2-B recall works immediately in new sessions without
          // duplicating recent turns inside the active session's L1 prompt.
          const existing = await this.contextMemory
            .listActiveSummaries(params.sessionId, 8)
            .catch(() => []);
          const priorSnapshots = existing.filter(s => s.shortSessionSnapshot);
          const structured =
            this.contextCompactor.deterministicExtractStructuredSummary(
              history,
              params.evidenceCitations,
            );
          structured.shortSessionSnapshot = true;
          const summaryText =
            structured.text ||
            `用户诉求：${cleanGoal}\n助手结论：${cleanReply}`;
          structured.text = summaryText;
          const inputDigest = ensureSha256Hex(
            `${params.sessionId}:${params.runId}:${summaryText}`,
          );
          const promptDigest = ensureSha256Hex(params.promptDigest);
          const summaryId = await this.contextMemory.saveContextSummary({
            sessionId: params.sessionId,
            actorId: params.identity.actorId,
            projectId: params.identity.projectId,
            fromSeq: 1,
            throughSeq: history.length,
            inputDigest,
            summaryJson: structured as unknown as Record<string, unknown>,
            evidenceRefs: params.evidenceSources,
            modelKey: params.modelKey,
            promptDigest,
          });
          const invalidatedIds =
            priorSnapshots.length > 0 &&
            typeof this.contextMemory.invalidateSummaryIds === 'function'
              ? await this.contextMemory.invalidateSummaryIds(
                  priorSnapshots.map(s => s.id),
                )
              : [];
          await this.syncCompactionVectors(params.identity, {
            summaryId,
            summaryText,
            hasDecisions: Boolean(structured.decisions?.length),
            invalidatedSummaryIds: invalidatedIds,
          });
        }
      }

      if (this.privateVectorIndex) {
        const fullCatalog = await this.dynamicSkills
          .discover(params.identity.projectId)
          .catch(() => []);
        const skillsToIndex =
          fullCatalog.length > 0
            ? fullCatalog.map(skill => ({
                skillId: skill.name,
                name: skill.name,
                title: skill.runtime.title ?? skill.catalogTitle ?? skill.name,
                description: skill.description,
                version: skill.runtime.version,
                deliveryKind: skill.runtime.deliveryKind,
                digest: skill.digest,
                ...(skill.runtime.studioPhrases.length > 0
                  ? {triggers: skill.runtime.studioPhrases}
                  : {}),
              }))
            : params.skills.map(skill => ({
                skillId: skill.name,
                name: skill.name,
                title: skill.catalogTitle ?? skill.name,
                description: skill.description,
                version: skill.version ?? '1.0.0',
                digest: skill.digest,
                ...(skill.deliveryKind
                  ? {deliveryKind: skill.deliveryKind}
                  : {}),
              }));
        if (skillsToIndex.length > 0) {
          const catalogDigest = createHash('sha256')
            .update(
              `${params.identity.orgId}:${skillsToIndex
                .map(s => `${s.name}@${s.version}:${s.digest}`)
                .sort()
                .join('|')}`,
            )
            .digest('hex');
          if (!this.indexedSkillCatalogDigests.has(catalogDigest)) {
            this.indexedSkillCatalogDigests.add(catalogDigest);
            if (this.indexedSkillCatalogDigests.size > 256) {
              const first = this.indexedSkillCatalogDigests
                .values()
                .next().value;
              if (first) this.indexedSkillCatalogDigests.delete(first);
            }
            await this.privateVectorIndex
              .indexSkills({
                identity: params.identity,
                embeddingVersion: 'v1',
                skills: skillsToIndex.map(item => ({
                  skillId: item.skillId,
                  name: item.name,
                  title: item.title,
                  description: item.description,
                  version: item.version,
                  ...(item.deliveryKind
                    ? {deliveryKind: item.deliveryKind}
                    : {}),
                  ...('triggers' in item && Array.isArray(item.triggers)
                    ? {triggers: item.triggers as readonly string[]}
                    : {}),
                })),
              })
              .catch(() => {
                this.indexedSkillCatalogDigests.delete(catalogDigest);
              });
          }
        }
      }
    } catch {
      // Best-effort async memory/skill vector indexing must never affect run completion.
    }
  }

  private async emitDurableEvent(
    runId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const event = await this.options.store.appendEvent(
      runId,
      eventType,
      {
        ...payload,
        root_run_id: runId,
      },
      eventType === 'plan.step.updated' && payload.status === 'waiting_approval'
        ? {approvalHandoff: true}
        : this.ownerId,
    );
    await this.publishEvents([event]);
  }
}
