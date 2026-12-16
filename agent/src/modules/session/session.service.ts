import {RootAgent, publicIntent} from '../agent/root-agent.service.js';
import {
  RunContext,
  createContextServices,
  extractProjectMemorySnapshot,
} from '../context/run-context.service.js';
import {UserPreferencesService} from '../context/user-preferences.service.js';
import {
  openRunTools,
  pinRunTools,
  type RunTools,
} from '../mcp/run-tools.service.js';
import {SessionRecoveryService} from './session-recovery.service.js';
import {ReviewAgentClient} from '../delegation/review-agent.client.js';
import {SessionPlanService} from './session-plan.service.js';
import type {
  StepDispatch,
  StartSessionPlan,
} from '../orchestration/temporal/temporal.contracts.js';
import {planProgress} from './plan-progress.helper.js';
import {createDelegationRecorder} from './delegation-recorder.helper.js';
import {prepareRunInput} from './run-input.helper.js';
import type {ContextAssemblerService} from '../context/context-assembler.service.js';
import type {ContextMemoryRepository} from '../context/context-memory.repository.js';
import {DeliveryRegistryService} from '../delivery/delivery-registry.service.js';
import {McpSessionManagerService} from '../mcp/mcp-session.service.js';
import {canvasWorkflowSchema} from '../orchestration/pipelines/canvas-delivery.workflow.js';
import {
  type GatewayTextGenerator,
  type TaskPlanSnapshot,
} from '../orchestration/orchestration.types.js';
import {createRunProgress} from './run-progress.helper.js';
import {RunLoopBudget} from '../pi/run-loop-budget.service.js';
import type {ReasoningPolicyService} from '../reasoning/reasoning-policy.service.js';
import type {ReasoningSanitizerService} from '../reasoning/reasoning-sanitizer.service.js';
import {FsSkillProvider} from '../skill/providers/fs-skill.provider.js';
import {resolveAdmissionSkills} from '../skill/skill-admission.service.js';
import {SkillParserService} from '../skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from '../skill/skill-registry.service.js';
import {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '../tool-calling/tool-policy.service.js';
import type {PipelineRegistry} from '../orchestration/pipelines/pipeline-engine.service.js';
import {McpServiceRegistry} from '../mcp/mcp-registry.loader.js';
import type {SessionSummarizerService} from '../context/session-summarizer.service.js';
import type {PromptRegistry} from '../../infrastructure/observability/prompt-registry.service.js';
import {randomUUID} from 'node:crypto';
import type {Logger} from 'pino';
import {
  checkDomainSelection,
  studioContext,
  DomainError,
  validateDomainValue,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import {loadPrivateSkills} from '../skill/providers/run-skills.resolver.js';
import type {BusinessMcpConfig} from '../../infrastructure/go-business/business-mcp.client.js';
import type {GatewayProtocol} from '../gateway/business-gateway.provider.js';
import {
  SessionApprovalService,
  type ApprovalClient,
} from './session-approval.service.js';
import {
  temporalWorkflowId,
  type DeclinedAction,
  type TemporalRunGateway,
} from '../orchestration/temporal/session-workflow.contracts.js';
import {AgentError} from '../../common/errors/agent.errors.js';
import {
  prepareDelivery,
  deliverReply,
  deliverEpisode,
} from '../delivery/run-delivery.service.js';
import {
  CanvasNodeExecutionError,
  type AgentTeam,
} from '../pi/pi-team.service.js';
import type {SkillRegistry} from '../skill/skill-definition.loader.js';
import type {RunEventBus} from './session-event-bus.service.js';
import type {SessionStore} from './session.repository.js';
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

function runIdentity(input: StartRunInput, runId: string) {
  return {
    actorId: input.identity.actorId,
    orgId: input.identity.orgId ?? input.identity.actorId,
    scopeId: input.identity.scopeId ?? input.identity.projectId,
    projectId: input.identity.projectId,
    runId,
    ...(input.traceparent ? {traceparent: input.traceparent} : {}),
  };
}

export interface SessionServiceOptions {
  store: SessionStore;
  eventBus: RunEventBus;
  temporal?: TemporalRunGateway;
  startSessionPlan?: StartSessionPlan;
  approval?: ApprovalClient;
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

export class SessionService implements AgentApplication {
  private readonly ownerId = `agent-${randomUUID()}`;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly approvals: SessionApprovalService;
  private readonly recovery: SessionRecoveryService;

  private readonly dynamicSkills: DynamicSkillRegistryService;
  private readonly deliveryRegistry: DeliveryRegistryService;
  private readonly contextServices: ReturnType<typeof createContextServices>;
  private readonly toolPolicy: ToolPolicyService;
  private readonly toolOrchestrator = new ToolOrchestratorService();
  private readonly mcpSessionManager: McpSessionManagerService;
  private readonly mcpServices: McpServiceRegistry;
  private sessionSummarizer: SessionSummarizerService | undefined;
  private gatewayOrchestrator: GatewayTextGenerator | undefined;
  private contextMemory: ContextMemoryRepository | undefined;

  attachSessionSummarizer(provider: SessionSummarizerService): void {
    this.sessionSummarizer = provider;
  }

  attachGatewayOrchestrator(gateway: GatewayTextGenerator): void {
    this.gatewayOrchestrator = gateway;
  }

  attachContextMemory(repository: ContextMemoryRepository): void {
    this.contextMemory = repository;
  }

  constructor(private readonly options: SessionServiceOptions) {
    this.approvals = new SessionApprovalService({
      store: options.store,
      temporal: options.temporal,
      approval: options.approval,
      logger: options.logger,
      publish: events => this.publishEvents(events),
      abort: runId => this.activeControllers.get(runId)?.abort(),
    });
    this.recovery = new SessionRecoveryService({
      store: options.store,
      owner: this.ownerId,
      leaseMs: options.leaseMs,
      pollMs: options.recoveryPollMs,
      mcpConfig: options.mcpConfig,
      logger: options.logger,
      isActive: runId => this.activeControllers.has(runId),
      retryPending: signal => this.approvals.retryPending(signal),
      publish: events => this.publishEvents(events),
      resume: options.startSessionPlan
        ? (runId, input, plan) => {
            void this.executeRun(runId, input, undefined, plan);
          }
        : undefined,
    });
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
    this.contextServices = createContextServices(options);
    this.toolPolicy = options.toolPolicy ?? new ToolPolicyService();
    this.mcpSessionManager =
      options.mcpSessionManager ?? new McpSessionManagerService();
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
    if (this.recovery.stopped) return false;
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
      session.run = await this.approvals.reconcileRunView(
        identity,
        session.run,
      );
    return session;
  }

  async updateSession(input: UpdateSessionInput): Promise<SessionView> {
    const updated = await this.options.store.updateSession(input);
    if (input.archived === true && this.contextMemory) {
      void this.contextMemory
        .invalidateSessionSummaries(input.sessionId)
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
          const {domain, skills} = await resolveAdmissionSkills({
            registry: this.dynamicSkills,
            projectId: input.identity.projectId,
            goal: input.goal,
            manifest: input.manifest,
            ...(graph
              ? {workflowSkills: graph.nodes.map(node => node.skill)}
              : {}),
            loadPrivate: () =>
              loadPrivateSkills(
                this.options.mcpConfig,
                {...runIdentity(input, runId), sessionId: input.sessionId},
                runId,
                submissionId,
                this.options.leaseMs,
                input.manifest.skills,
              ),
          });
          if (domain) {
            const mcpBindings = await pinRunTools(
              domain,
              runIdentity(input, runId),
              this.options.mcpConfig,
              this.mcpSessionManager,
              this.mcpServices,
            );
            return {
              skills,
              domain: {
                ...domain,
                ...(studio.data ? {studioContext: studio.data} : {}),
                ...(mcpBindings ? {mcpBindings} : {}),
              },
              prompts: await this.options.agentTeam.snapshotPrompts(),
            };
          }
          return {
            skills,
            prompts: await this.options.agentTeam.snapshotPrompts(),
          };
        },
        this.approvals.enabled,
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
      await this.approvals.start(admitted.runId);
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

  private get preferences() {
    return new UserPreferencesService(
      this.contextMemory,
      this.contextServices.sanitizer,
    );
  }
  listUserPreferences(identity: Identity) {
    return this.preferences.listUserPreferences(identity);
  }
  upsertUserPreference(identity: Identity, input: UpsertUserPreferenceInput) {
    return this.preferences.upsertUserPreference(identity, input);
  }
  deleteUserPreference(identity: Identity, preferenceId: string) {
    return this.preferences.deleteUserPreference(identity, preferenceId);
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
    return this.approvals.reconcileRunView(
      identity,
      await this.options.store.getRun(identity, runId),
    );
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

  applyDecision(input: ApplyDecisionInput) {
    return this.approvals.applyDecision(input);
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
    this.recovery.start();
  }

  async stopRecovery(): Promise<void> {
    const stopped = this.recovery.stop();
    for (const controller of this.activeControllers.values())
      controller.abort();
    this.activeControllers.clear();
    await stopped;
  }

  pollSessionStep(input: StepDispatch) {
    return this.options.store.checkpoints.poll(input);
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

  markWaiting(runId: string) {
    return this.approvals.markWaiting(runId);
  }

  resolveDecision(runId: string, decisionId: string) {
    return this.approvals.resolveDecision(runId, decisionId);
  }

  finishDeclinedRun(runId: string, decisionId: string, action: DeclinedAction) {
    return this.approvals.finishDeclinedRun(runId, decisionId, action);
  }

  executeApprovedRun(runId: string, decisionId: string, signal?: AbortSignal) {
    return this.approvals.executeApprovedRun(runId, decisionId, signal);
  }

  markExecutionUncertain(
    runId: string,
    decisionId: string,
    finalAttempt = true,
  ) {
    return this.approvals.markExecutionUncertain(
      runId,
      decisionId,
      finalAttempt,
    );
  }

  private async executeRun(
    runId: string,
    input: StartRunInput,
    domain?: DomainSnapshot,
    resumedPlan?: TaskPlanSnapshot,
  ): Promise<void> {
    let agent: RootAgent | undefined;
    let runTools: RunTools | undefined;
    let phase = 'prepare';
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

    const mcpIdentity = runIdentity(input, runId);

    try {
      const [packages, prompts] = await Promise.all([
        this.options.store.skillsForRun(runId),
        this.options.store.promptsForRun(runId),
      ]);
      const explicitlySelected =
        domain !== undefined ||
        input.manifest.skill_names !== undefined ||
        input.manifest.builtin_skills !== undefined ||
        (Array.isArray(input.manifest.skills) &&
          input.manifest.skills.length > 0);
      const graph = canvasWorkflowSchema
        .optional()
        .parse(input.manifest.workflow);
      const delivery = await prepareDelivery(
        input.manifest,
        packages,
        domain,
        () => this.options.store.canvasDraftTarget(runId),
      );
      const modelKey =
        typeof input.manifest.model_key === 'string'
          ? input.manifest.model_key
          : undefined;
      const modelProtocol =
        typeof input.manifest.model_protocol === 'string'
          ? (input.manifest.model_protocol as GatewayProtocol)
          : undefined;

      const identity = {...mcpIdentity, sessionId: input.sessionId};
      const {signal} = controller;
      const emit = (name: string, data: Record<string, unknown>) =>
        this.emitDurableEvent(runId, name, data);
      let approvalHandedOff = false;
      const {
        publish: publishEphemeralEvent,
        onEvent: handlePiRuntimeEvent,
        reasoning: reasoningProgress,
      } = createRunProgress(runId, this.options.eventBus);
      const hasCanvasReferences =
        input.manifest.canvas_references !== undefined;
      phase = 'mcp.discovery';

      const reserveTool = () =>
        this.options.store.reserveToolStep(runId, this.ownerId);
      const memoryUpdates: Array<{
        action: 'saved' | 'deleted';
        preference: UserPreferenceView;
      }> = [];

      const tools = await openRunTools({
        preferenceTools: this.preferences.tools(identity, runId, update => {
          memoryUpdates.push(update);
          publishEphemeralEvent('memory.preference.updated', update);
        }),
        identity: mcpIdentity,
        config: this.options.mcpConfig,
        manager: this.mcpSessionManager,
        registry: this.mcpServices,
        logger: this.options.logger,
        policy: this.toolPolicy,
        supervisor: this.toolOrchestrator,
        signal,
        domain,
        packages,
        explicitlySelected,
        hasCanvasReferences,
        reauthorize: pin =>
          this.reauthorizeDynamicSkill(pin, identity.projectId),
        reserve: reserveTool,
        journal: (operation, receiptId) =>
          this.options.store.checkpoints.recordRunOperation(
            runId,
            this.ownerId,
            operation,
            receiptId,
          ),
        handOff: this.approvals.enabled
          ? (target, revision) =>
              this.approvals.handOff(
                runId,
                this.ownerId,
                target,
                revision,
                () => {
                  approvalHandedOff = true;
                  controller.abort();
                },
              )
          : undefined,
        emit,
        publish: publishEphemeralEvent,
      });
      runTools = tools;
      const {evidence, authorize, hasCanvasMcpTools} = tools;
      phase = 'tools.prepare';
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
      const currentCanvasId = hasCanvasMcpTools
        ? await this.options.store.canvasIdForRun(runId)
        : undefined;
      phase = 'context.input';
      const {userGoal, source, shotChange, hasSelection} =
        await prepareRunInput(input, runId, domain, tools, signal);
      const recordDelegation = createDelegationRecorder(
        runId,
        this.options.store,
        this.options.eventBus,
        () => approvalHandedOff,
        this.ownerId,
      );

      const runTracer = this.options.prompts?.startRunTrace({
        runId,
        sessionId: input.sessionId,
        actorId: input.identity.actorId,
        ...(input.identity.orgId ? {orgId: input.identity.orgId} : {}),
        projectId: input.identity.projectId,
        goal: input.goal,
        ...(modelKey ? {modelKey} : {}),
      });

      const context = new RunContext({
        identity: mcpIdentity,
        sessionId: input.sessionId,
        signal,
        modelKey,
        modelProtocol,
        promptDigest: prompts.producer.digest,
        packages,
        domain,
        explicitlySelected,
        draftInstructions: delivery.instructions,
        memory: this.contextMemory,
        dynamicSkills: this.dynamicSkills,
        loadHistory: () => this.options.store.conversationHistory(runId),
        ...this.contextServices,
        summarizer: this.sessionSummarizer,
        trace: runTracer,
        logger: this.options.logger,
        project: extractProjectMemorySnapshot(input.input, input.manifest),
      });
      const progress = new SessionPlanService({
        repository: this.options.store.checkpoints,
        start: this.options.startSessionPlan,
        runId,
        owner: this.ownerId,
        projectId: identity.projectId,
        signal,
        publish: events => this.publishEvents(events),
        emit,
      });
      const root = new RootAgent({
        identity: mcpIdentity,
        sessionId: input.sessionId,
        goal: input.goal,
        hasDeliveryTarget: Boolean(delivery.draftTarget || shotChange),
        hasSelection,
        hasMediaPins:
          Array.isArray(input.input?.media_pins) &&
          input.input.media_pins.length > 0,
        pipelineId:
          typeof input.manifest.pipeline_id === 'string'
            ? input.manifest.pipeline_id.trim()
            : '',
        resumedPlan,
        domain,
        packages,
        explicitlySelected,
        prompts,
        team: this.options.agentTeam,
        model: modelOptions,
        gateway: this.gatewayOrchestrator,
        pipelines: this.options.pipelines,
        timeout: {stepMs: stepTimeoutMs, chunkMs: chunkTimeoutMs},
        budget: new RunLoopBudget(
          this.options.maxModelRequests ?? 24,
          this.options.maxToolSteps ?? 32,
        ),
        context,
        tools,
        policy: this.toolPolicy,
        signal,
        trace: runTracer,
        progress,
        remote:
          progress.durable && this.options.reviewRegistryFile
            ? {
                client: new ReviewAgentClient(this.options.reviewRegistryFile),
                checkpoint: progress.review.bind(progress),
                reserveTool,
              }
            : undefined,
        waitingApproval: () => approvalHandedOff,
        recordDelegation,
        onEvent: handlePiRuntimeEvent,
        currentCanvasId,
        emit,
        publish: publishEphemeralEvent,
      });
      agent = root;
      phase = 'agent';
      const deliveryOptions = {
        runId,
        tools,
        signal,
        logger: this.options.logger,
      };
      if (delivery.storyboard) {
        phase = 'storyboard';
        const result = await deliverEpisode(delivery.storyboard, {
          ...deliveryOptions,
          emit,
          generate: async (scene, sequence) => {
            phase = 'agent';
            const text = await root.generateScene(
              userGoal + '\n\n' + scene,
              sequence,
            );
            phase = 'storyboard';
            return text;
          },
          onUnconfirmed: text => {
            unconfirmedDraft = text;
          },
        });
        phase = 'persist';
        await this.publishEvents(
          await this.options.store.transitionRun(
            runId,
            ['running'],
            'completed',
            'run.completed',
            result.details,
            {leaseOwner: this.ownerId, assistantText: result.assistantText},
          ),
        );
        return;
      }

      const generated = graph
        ? await root.runCanvas(graph, userGoal)
        : await root.generate(userGoal);
      const {
        plan: lastTaskPlan,
        intent: lastIntentClassification,
        criticAdjusted: lastCriticAdjusted,
      } = root;
      const persistedCanvasScene = tools.scene;
      if (approvalHandedOff) {
        return;
      }

      phase = 'delivery';
      const {assistantText, details, fabricatedCitationCount} =
        await deliverReply(generated, delivery, {
          ...deliveryOptions,
          registry: this.deliveryRegistry,
          source,
          shotChange,
          loadCanvasId: () => this.options.store.canvasIdForRun(runId),
        });
      runTracer?.recordScore?.('fabricated_citations', fabricatedCitationCount);
      runTracer?.recordScore?.('evidence_hit_count', evidence.sources.length);
      if (lastTaskPlan) {
        runTracer?.recordScore?.('replan_count', lastTaskPlan.replanCount);
        runTracer?.recordScore?.('critic_adjusted', lastCriticAdjusted ? 1 : 0);
      }
      phase = 'persist';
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
            ? {intent: publicIntent(lastIntentClassification)}
            : {}),
          ...(lastTaskPlan ? {task_plan: planProgress(lastTaskPlan)} : {}),
          ...details,
        },
        {
          leaseOwner: this.ownerId,
          assistantText,
          ...(reasoningProgress.summary()
            ? {reasoningText: reasoningProgress.summary()}
            : {}),
        },
      );
      if (!completedEvents.length) return;
      await this.publishEvents(completedEvents);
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

      void context.persistPostRunMemory(
        input.goal,
        assistantText,
        evidence.sources,
      );
    } catch (cause: unknown) {
      const failedDomainTool = runTools?.failure;
      const lastTaskPlan = agent?.plan;
      const failedPlan = agent?.failedPlan;
      if (phase === 'agent' && agent) phase = agent.phase;
      const error = failedDomainTool ?? cause;
      const code =
        lastTaskPlan?.steps.some(
          step => step.errorCode === 'plan_step_write_receipt_unconfirmed',
        ) ||
        (cause instanceof CanvasNodeExecutionError &&
          cause.cause instanceof Error &&
          cause.cause.message === 'plan_step_write_receipt_unconfirmed')
          ? 'plan_step_write_receipt_unconfirmed'
          : cause instanceof Error &&
              [
                'agent_no_progress',
                'plan_step_write_receipt_unconfirmed',
              ].includes(cause.message)
            ? cause.message
            : error instanceof DomainError
              ? error.code
              : failedPlan
                ? 'plan_incomplete'
                : 'execution_failed';
      if (controller.signal.aborted) {
        return;
      }
      this.options.logger.error(
        {
          runId,
          phase,
          code,
          ...(lastTaskPlan
            ? {
                planId: lastTaskPlan.planId,
                planVersion: lastTaskPlan.version,
                failedSteps: lastTaskPlan.steps
                  .filter(
                    step =>
                      step.status === 'failed' ||
                      step.status === 'running' ||
                      step.errorCode,
                  )
                  .map(({stepId, status, errorCode}) => ({
                    stepId,
                    status,
                    errorCode,
                  })),
              }
            : {}),
          ...(error instanceof CanvasNodeExecutionError
            ? {nodeId: error.nodeId}
            : {}),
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
            code,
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
            errorCode: code,
          },
        ),
      );
    } finally {
      clearInterval(leaseTimer);
      this.activeControllers.delete(runId);
      await runTools?.close();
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
