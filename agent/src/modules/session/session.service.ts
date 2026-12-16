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
import {lookupOperation} from '../../infrastructure/go-business/operation-receipt.client.js';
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
import {CitationVerifierService} from '../context/citation-verifier.service.js';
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
  ApprovalConfirmationDeclined,
  ApprovalProposalError,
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
  runEpisodeStoryboards,
  proposeShotField,
  writeCanvasDrafts,
} from './canvas-drafts.helper.js';
import {
  CanvasNodeExecutionError,
  type AgentTeam,
} from '../pi/pi-team.service.js';
import type {SkillRegistry} from '../skill/skill-definition.loader.js';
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

export class SessionService implements AgentApplication {
  private readonly ownerId = `agent-${randomUUID()}`;
  private readonly activeControllers = new Map<string, AbortController>();
  private recoveryTimer: NodeJS.Timeout | undefined;
  private stopping = false;
  private recovering = false;

  private readonly dynamicSkills: DynamicSkillRegistryService;
  private readonly deliveryRegistry: DeliveryRegistryService;
  private readonly contextServices: ReturnType<typeof createContextServices>;
  private readonly toolPolicy: ToolPolicyService;
  private readonly toolOrchestrator = new ToolOrchestratorService();
  private readonly mcpSessionManager: McpSessionManagerService;
  private readonly mcpServices: McpServiceRegistry;
  private readonly citationVerifier = new CitationVerifierService();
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
        if (!run.workflow_run_id && !this.activeControllers.has(run.id)) {
          const recovered =
            this.options.startSessionPlan &&
            (await this.options.store.checkpoints.reclaim(
              run.id,
              this.ownerId,
              this.options.leaseMs,
            ));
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
      const selectionRequired = domain?.contract.scope === 'canvas-selection';
      if (!!input.manifest.canvas_selection !== selectionRequired)
        throw new DomainError(
          'domain_contract_mismatch',
          '选区审阅需要明确的节点与画布修订。',
        );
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
        handOff:
          this.options.temporal && this.options.approval
            ? async (target, expected_canvas_revision) => {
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
              }
            : undefined,
        emit,
        publish: publishEphemeralEvent,
      });
      runTools = tools;
      const {discoveredTools, missing, evidence, authorize, hasCanvasMcpTools} =
        tools;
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
      const {userGoal, source, field, shot, before, hasSelection} =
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
        draftInstructions: draftTarget
          ? draftInstructions(draftKinds)
          : undefined,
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
        hasDeliveryTarget: Boolean(draftTarget || field),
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
      if (input.manifest.script_episode !== undefined) {
        phase = 'storyboard';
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
          async (scene, sequence) => {
            phase = 'agent';
            const text = await root.generateScene(
              userGoal + '\n\n' + scene,
              sequence,
            );
            phase = 'storyboard';
            return text;
          },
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
          ...(reasoningProgress.summary()
            ? {reasoningText: reasoningProgress.summary()}
            : {}),
        },
      );
      if (!completedEvents.length) return;
      await this.publishEvents(completedEvents);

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
