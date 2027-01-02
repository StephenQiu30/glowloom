import {
  isInsufficientFunds,
  isModelPreSendFailure,
} from '@/modules/gateway/gateway-failure.helper.js';
import {
  readOperationReceipt,
  type OperationCheckpoint,
} from '@/infrastructure/go-business/operation-receipt.client.js';
import type {
  RunInput,
  RunInputTarget,
} from '@/modules/session/run-input.types.js';
import {canOmitDefaultSkills} from '@/modules/session/run-input.helper.js';
import {InputIssue} from '@/modules/context/input-observation.helper.js';
import {ReviewPaused} from '@/modules/delegation/review-state.helper.js';
import {ReviewAgentClient} from '@/modules/delegation/review-agent.client.js';
import {
  RunRuntimeFactory,
  runIdentity,
  type RunRuntimeOptions,
  type RunRuntime,
} from '@/modules/session/run-runtime.factory.js';
import {createContextServices} from '@/modules/context/run-context.service.js';
import {UserPreferencesService} from '@/modules/context/user-preference.service.js';
import {pinRunTools} from '@/modules/mcp/run-tools.service.js';
import {
  type InteractionScope,
  type InteractionResponse,
  type InteractionResume,
} from '@/modules/hitl/hitl-interaction.helper.js';
import {SessionRecoveryService} from '@/modules/session/session-recovery.service.js';
import {planProgress} from '@/modules/session/plan-progress.helper.js';
import type {ContextAssemblerService} from '@/modules/context/context-assembler.service.js';
import type {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {DeliveryRegistryService} from '@/modules/delivery/delivery-registry.service.js';
import {McpSessionManagerService} from '@/modules/mcp/mcp-session.service.js';
import {
  compileCreationFlow,
  readCreationFlow,
} from '@/modules/orchestration/pipelines/creation-flow-compiler.helper.js';
import {canvasWorkflowSchema} from '@/modules/orchestration/pipelines/canvas-delivery.workflow.js';
import {
  type GatewayTextGenerator,
  type TaskPlanSnapshot,
} from '@/modules/orchestration/orchestration.types.js';
import type {ReasoningPolicyService} from '@/modules/reasoning/reasoning-policy.service.js';
import type {ReasoningSanitizerService} from '@/modules/reasoning/reasoning-sanitizer.service.js';
import {FsSkillProvider} from '@/modules/skill/providers/fs-skill.provider.js';
import {resolveAdmissionSkills} from '@/modules/skill/skill-admission.service.js';
import {SkillParserService} from '@/modules/skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from '@/modules/skill/skill-registry.service.js';
import {McpServiceRegistry} from '@/modules/mcp/mcp-registry.loader.js';
import type {SessionSummarizerService} from '@/modules/context/session-summarizer.service.js';
import {randomUUID} from 'node:crypto';
import {
  checkDomainSelection,
  DomainError,
  validateDomainValue,
  type DomainSnapshot,
} from '@/modules/skill/skill-domains.loader.js';
import {loadPrivateSkills} from '@/modules/skill/providers/run-skills.resolver.js';
import {
  SessionApprovalService,
  type ApprovalClient,
} from '@/modules/session/session-approval.service.js';
import {
  approvalWorkflowId,
  type DeclinedAction,
} from '@/modules/session/run-transition.policy.js';
import {AgentError, WaitingForCreator} from '@/common/errors/agent.errors.js';
import {
  deliverReply,
  deliverEpisode,
} from '@/modules/delivery/run-delivery.service.js';
import {CanvasNodeExecutionError} from '@/modules/pi/pi-team.service.js';
import type {PiHarnessPoolService} from '@/modules/harness/pi-harness-pool.service.js';
import type {
  EntryId,
  PiHarnessService,
} from '@/modules/harness/pi-harness.service.js';
import {
  runPiHarnessTurn,
  type ParkedHarnessApprovalRef,
  type PiHarnessTurnInput,
  type PiHarnessTurnResult,
} from '@/modules/harness/pi-harness-turn.adapter.js';
import type {SkillRegistry} from '@/modules/skill/skill-definition.loader.js';
import type {SessionStore} from '@/modules/session/session.repository.js';
import type {
  AgentApplication,
  AttachOperationInput,
  ConversationPage,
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
} from '@/modules/session/session.types.js';

export interface SessionServiceOptions extends RunRuntimeOptions {
  store: SessionStore;
  approval?: ApprovalClient;
  mcpRegistryFile?: string;
  skills: SkillRegistry;
  dynamicSkills?: DynamicSkillRegistryService;
  deliveryRegistry?: DeliveryRegistryService;
  reasoningPolicy?: ReasoningPolicyService;
  reasoningSanitizer?: ReasoningSanitizerService;
  contextAssembler?: ContextAssemblerService;
  mcpSessionManager?: McpSessionManagerService;
  leaseMs: number;
  recoveryPollMs: number;
}

export class SessionService implements AgentApplication {
  private readonly ownerId = `agent-${randomUUID()}`;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly approvals: SessionApprovalService;
  private readonly recovery: SessionRecoveryService;

  private readonly dynamicSkills: DynamicSkillRegistryService;
  private readonly deliveryRegistry: DeliveryRegistryService;
  private readonly contextServices: ReturnType<typeof createContextServices>;
  private readonly runtimeFactory: RunRuntimeFactory;
  private readonly mcpSessionManager: McpSessionManagerService;
  private readonly mcpServices: McpServiceRegistry;
  private sessionSummarizer: SessionSummarizerService | undefined;
  private gatewayOrchestrator: GatewayTextGenerator | undefined;
  private contextMemory: ContextMemoryRepository | undefined;
  private piHarness: PiHarnessService | undefined;
  private piHarnessPool: PiHarnessPoolService | undefined;
  private readonly parkedHarnessApprovals = new Map<
    string,
    ParkedHarnessApprovalRef & {sessionId?: string}
  >();

  attachSessionSummarizer(provider: SessionSummarizerService): void {
    this.sessionSummarizer = provider;
  }

  attachGatewayOrchestrator(gateway: GatewayTextGenerator): void {
    this.gatewayOrchestrator = gateway;
  }

  attachContextMemory(repository: ContextMemoryRepository): void {
    this.contextMemory = repository;
  }

  attachPiHarness(harness: PiHarnessService): void {
    this.piHarness = harness;
  }

  attachPiHarnessPool(pool: PiHarnessPoolService): void {
    this.piHarnessPool = pool;
  }

  async executeHarnessTurn(
    input: PiHarnessTurnInput,
  ): Promise<PiHarnessTurnResult> {
    const runWithHarness = async (harness: PiHarnessService) => {
      try {
        return await runPiHarnessTurn(harness, {
          ...input,
          onApprovalRequested: notice => {
            this.parkedHarnessApprovals.set(input.runId, {
              taskId: notice.taskId,
              key: notice.key,
              sessionId: input.sessionKey,
            });
            input.onApprovalRequested?.(notice);
          },
          onProjectedEvent: async event => {
            this.options.eventBus.publish({
              id: `${input.runId}:${Date.now()}`,
              seq: 0,
              runId: input.runId,
              event: `harness.${event.type}`,
              data: event as unknown as Record<string, unknown>,
            });
            await input.onProjectedEvent?.(event);
          },
        });
      } finally {
        this.parkedHarnessApprovals.delete(input.runId);
      }
    };

    if (this.piHarnessPool?.isConfigured) {
      return this.piHarnessPool.withSession(input.sessionKey, runWithHarness);
    }
    if (!this.piHarness?.isOpen) {
      throw new AgentError(
        'internal_error',
        'Pi Durable Harness is not open on this Agent instance',
        503,
      );
    }
    return runWithHarness(this.piHarness);
  }

  compactHarnessSession(sessionKey: string, instructions?: string) {
    if (this.piHarnessPool?.isConfigured) {
      return this.piHarnessPool.compact(sessionKey, instructions);
    }
    if (!this.piHarness?.isOpen) {
      throw new AgentError(
        'internal_error',
        'Pi Durable Harness is not open on this Agent instance',
        503,
      );
    }
    return this.piHarness.compact(sessionKey, instructions);
  }

  forkHarnessSession(
    sourceSessionKey: string,
    targetSessionKey: string,
    atEntryId: EntryId,
  ) {
    if (this.piHarnessPool?.isConfigured) {
      return this.piHarnessPool.fork(
        sourceSessionKey,
        targetSessionKey,
        atEntryId,
      );
    }
    if (!this.piHarness?.isOpen) {
      throw new AgentError(
        'internal_error',
        'Pi Durable Harness is not open on this Agent instance',
        503,
      );
    }
    return this.piHarness.fork(sourceSessionKey, targetSessionKey, atEntryId);
  }

  constructor(private readonly options: SessionServiceOptions) {
    this.approvals = new SessionApprovalService({
      store: options.store,
      approval: options.approval,
      logger: options.logger,
      publish: events => this.publishEvents(events),
      abort: runId => this.activeControllers.get(runId)?.abort(),
    });
    this.recovery = new SessionRecoveryService({
      recoverRemote: !!options.reviewRegistryFile,
      store: options.store,
      owner: this.ownerId,
      leaseMs: options.leaseMs,
      pollMs: options.recoveryPollMs,
      mcpConfig: options.mcpConfig,
      logger: options.logger,
      isActive: runId => this.activeControllers.has(runId),
      retryPending: signal => this.approvals.retryPending(signal),
      publish: events => this.publishEvents(events),
      resumeInteraction: (id, input, resume) => {
        void this.executeRun(id, input, undefined, resume.plan, resume);
      },
      resume: (runId, input, plan) => {
        void this.executeRun(runId, input, undefined, plan);
      },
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
    this.mcpSessionManager =
      options.mcpSessionManager ?? new McpSessionManagerService();
    this.runtimeFactory = new RunRuntimeFactory(options, {
      store: options.store,
      ownerId: this.ownerId,
      approvals: this.approvals,
      manager: this.mcpSessionManager,
      registry: this.mcpServices,
      dynamicSkills: this.dynamicSkills,
      contextServices: this.contextServices,
      reauthorize: (pin, projectId) =>
        this.reauthorizeDynamicSkill(pin, projectId),
      publishEvents: events => this.publishEvents(events),
    });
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
      ...(e.requiredInput ? {required_input: e.requiredInput} : {}),
      ...(e.deliveryCount ? {delivery_count: e.deliveryCount} : {}),
      ...(e.deliveryShape ? {delivery_shape: e.deliveryShape} : {}),
      flow_eligible: e.flowEligible,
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

  listHistory(
    identity: Required<Pick<Identity, 'actorId' | 'orgId' | 'scopeId'>>,
    limit?: number,
    cursor?: string,
  ) {
    return this.options.store.views.listHistory(identity, limit, cursor);
  }

  listSessions(
    identity: Identity,
    limit?: number,
    cursor?: string,
  ): Promise<{items: SessionView[]; next_cursor?: string}> {
    return this.options.store.views.listSessions(identity, limit, cursor);
  }

  async getSession(
    identity: Identity,
    sessionId: string,
  ): Promise<SessionView> {
    const session = await this.options.store.views.getSession(
      identity,
      sessionId,
    );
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
    input = await this.options.store.studioContinuation(input);
    const parsedWorkflow = canvasWorkflowSchema
      .optional()
      .safeParse(input.manifest.workflow);
    if (!parsedWorkflow.success)
      throw new AgentError(
        'invalid_request',
        parsedWorkflow.error.issues.map(issue => issue.message).join(', '),
      );
    const graph = parsedWorkflow.data;
    const flow = readCreationFlow(input.manifest);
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
            omitDefaultSkills: canOmitDefaultSkills(input),
            goal: input.goal,
            manifest: input.manifest,
            ...(graph || flow
              ? {workflowSkills: (graph ?? flow)!.nodes.map(node => node.skill)}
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
          if (flow)
            compileCreationFlow(flow, skills, runId, {
              plainText: input.input?.plain_text,
              preferences: input.manifest.media_preferences,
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
    if (admitted.workflowRunId === approvalWorkflowId(admitted.runId)) {
      await this.approvals.start(admitted.runId);
    } else if (!admitted.deduplicated) {
      void this.executeRun(admitted.runId, input, admitted.domain);
    }

    return {
      root_run_id: admitted.runId,
      session_id: input.sessionId,
      submission_id: admitted.submissionId,
      accepted_revision: admitted.acceptedRevision,
      execution_revision: admitted.acceptedRevision,
      status: admitted.status,
    };
  }

  listOperationIds(identity: Identity, sessionId: string, cursor?: string) {
    return this.options.store.views.listOperationIds(
      identity,
      sessionId,
      cursor,
    );
  }

  attachOperation(input: AttachOperationInput): Promise<SessionView> {
    return this.options.store.attachOperation(input);
  }

  listRuns(
    identity: Identity,
    sessionId: string,
    limit?: number,
    cursor?: string,
    includeOperations?: boolean,
  ): Promise<ConversationPage> {
    return this.options.store.views.listRuns(
      identity,
      sessionId,
      limit,
      cursor,
      includeOperations,
    );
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
  deleteUserPreference(
    identity: Identity,
    preferenceId: string,
    expectedUpdatedAt?: string,
  ) {
    return this.preferences.deleteUserPreference(
      identity,
      preferenceId,
      expectedUpdatedAt,
    );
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
      await this.options.store.views.getRun(identity, runId),
    );
  }

  getCurrentSubmission(
    identity: Identity,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    return this.options.store.views.getCurrentSubmission(identity, sessionId);
  }

  getSubmission(
    identity: Identity,
    sessionId: string,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    return this.options.store.views.getSubmission(
      identity,
      sessionId,
      requestId,
    );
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
    return this.options.store.views.listMessages(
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
    return this.options.store.views.getMessage(identity, runId, messageId);
  }

  async applyDecision(input: ApplyDecisionInput) {
    const parked = this.parkedHarnessApprovals.get(input.runId);
    if (parked) {
      this.parkedHarnessApprovals.delete(input.runId);
      const reason =
        typeof input.payload.reason === 'string'
          ? input.payload.reason
          : undefined;
      const payload = {
        approved: input.action === 'approve',
        decisionId: input.decisionId,
        ...(reason ? {reason} : {}),
      };
      if (parked.sessionId && this.piHarnessPool?.isConfigured) {
        await this.piHarnessPool.deliverApprovalSignal(
          parked.sessionId,
          parked.taskId,
          parked.key,
          payload,
        );
      } else if (this.piHarness?.isOpen) {
        await this.piHarness.deliverApprovalSignal(
          parked.taskId,
          parked.key,
          payload,
        );
      }
    }
    return this.approvals.applyDecision(input);
  }

  async submitRunInput(
    scope: InteractionScope,
    input: RunInput,
    replayOnly: boolean,
  ) {
    const result = await this.options.store.inputs.submit(
      scope,
      input,
      replayOnly,
    );
    // Only the run lease owner drains this attempt's durable inbox at Pi
    // generation boundaries. Forwarding by session ID opens a different
    // partition on the receiving host, including for duplicate requests.
    if (result.event) await this.publishEvents([result.event]);
    return result.sequence;
  }

  async withdrawRunInput(
    scope: InteractionScope,
    input: RunInputTarget,
    replayOnly: boolean,
  ) {
    const result = await this.options.store.inputs.withdraw(
      scope,
      input,
      replayOnly,
    );
    if (result.event) await this.publishEvents([result.event]);
    return result.sequence;
  }

  async listRunEventsAfter(
    identity: Identity,
    runId: string,
    lastEventId?: string,
  ): Promise<{events: RunEvent[]; terminal: boolean}> {
    const result = await this.options.store.views.listRunEventsAfter(
      identity,
      runId,
      lastEventId,
    );
    // Scope and cursor must be authorized before asking the current owner.
    if (!result.terminal)
      void this.options.eventBus
        .signalOwner(runId, 'preview')
        .catch(() => undefined);
    return result;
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

  private async publishEvents(events: RunEvent[]): Promise<void> {
    for (const event of events) {
      if (event.event === 'run.cancelled')
        void this.options.eventBus
          .signalOwner(event.runId, 'cancelled')
          .catch(() => undefined);
      try {
        this.options.prompts?.recordOutcome?.(event.runId, event.event);
      } catch {
        /* optional telemetry cannot block live delivery */
      }
      if (
        this.options.reviewRegistryFile &&
        (event.event === 'run.cancelled' ||
          event.event === 'run.failed' ||
          event.event === 'run.completed')
      ) {
        const reviewer = new ReviewAgentClient(this.options.reviewRegistryFile);
        await this.options.store.checkpoints
          .closeRemoteTasks(event.runId, (pid, task) =>
            reviewer.closeTask(pid, task),
          )
          .catch(() =>
            this.options.logger.warn(
              {runId: event.runId},
              'Remote cancellation is not confirmed',
            ),
          );
        if (event.event !== 'run.completed')
          await this.options.store.checkpoints
            .closePausedReviews(event.runId, (pid, task) =>
              reviewer.closeTask(pid, task),
            )
            .catch(() =>
              this.options.logger.warn(
                {runId: event.runId},
                'Remote review cancellation is not confirmed',
              ),
            );
      }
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

  async runInteraction(
    scope: InteractionScope,
    response?: InteractionResponse,
  ) {
    if (!response) return this.options.store.interactions.read(scope);
    const result = await this.options.store.interactions.respond(
      scope,
      response,
    );
    await this.publishEvents(result.events);
    return result.view;
  }

  private async executeRun(
    runId: string,
    input: StartRunInput,
    domain?: DomainSnapshot,
    resumedPlan?: TaskPlanSnapshot,
    interaction?: InteractionResume,
  ): Promise<void> {
    let runtime: RunRuntime | undefined;
    let phase = 'prepare';
    let unconfirmedDraft: string | undefined;
    const controller = new AbortController();
    this.activeControllers.set(runId, controller);
    const unwatch = this.options.eventBus.watchOwner(runId, signal => {
      if (signal === 'cancelled') controller.abort();
      else if (!controller.signal.aborted) runtime?.replayPreview();
    });
    const leaseTimer = setInterval(
      () => {
        void this.options.store.runtime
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

    const {signal} = controller;
    try {
      runtime = await this.runtimeFactory.open({
        runId,
        input,
        domain,
        resumedPlan,
        interaction,
        controller,
        memory: this.contextMemory,
        preferences: this.preferences,
        gateway: this.gatewayOrchestrator,
        summarizer: this.sessionSummarizer,
        onPhase: current => {
          phase = current;
        },
      });
      const {
        root,
        tools,
        context,
        delivery,
        graph,
        userGoal,
        source,
        shotChange,
        emit,
        runTracer,
        memoryUpdates,
        reasoningProgress,
      } = runtime;
      const {evidence} = tools;
      phase = 'agent';
      const deliveryOptions = {
        runId,
        readReceipt: (op: OperationCheckpoint, signal: AbortSignal) =>
          readOperationReceipt(this.options.mcpConfig, runId, op, signal),
        tools,
        signal,
        logger: this.options.logger,
      };
      if (delivery.storyboard) {
        phase = 'storyboard';
        const result = await deliverEpisode(delivery.storyboard, {
          ...deliveryOptions,
          emit,
          generate: async (scene, sequence, repair) => {
            phase = 'agent';
            const text = await root.generateScene(
              userGoal + '\n\n' + scene,
              sequence,
              repair,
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
      const lastTaskPlan = root.plan;
      const persistedCanvasScene = tools.scene;
      if (signal.aborted) return;

      phase = 'delivery';
      const {assistantText, details, fabricatedCitationCount} =
        await deliverReply(generated, delivery, {
          ...deliveryOptions,
          registry: this.deliveryRegistry,
          onUnconfirmed: text => {
            unconfirmedDraft = text;
          },
          source,
          shotChange,
          loadCanvasId: () => this.options.store.runtime.canvasIdForRun(runId),
        });
      phase = 'persist';
      const completedEvents = await this.options.store.transitionRun(
        runId,
        ['running'],
        'completed',
        'run.completed',
        {
          ...(root.turns?.length
            ? {
                pi_turns: {version: 1, items: root.turns},
                ...(root.truncated ? {truncated: true} : {}),
              }
            : {}),
          ...(evidence.sources.length
            ? {project_evidence: evidence.sources}
            : {}),
          ...(persistedCanvasScene ? {canvas_scene: persistedCanvasScene} : {}),
          ...(memoryUpdates.length > 0 ? {memory_updates: memoryUpdates} : {}),

          ...(runtime.observation &&
          Object.values(runtime.observation).some(Boolean)
            ? {input_observation: runtime.observation}
            : {}),
          ...(lastTaskPlan ? {task_plan: planProgress(lastTaskPlan)} : {}),
          ...details,
        },
        {
          leaseOwner: this.ownerId,
          assistantText,
          ...(root.turns?.length
            ? {messageId: root.turns.at(-1)!.messageId}
            : {}),
          ...(reasoningProgress.summary()
            ? {reasoningText: reasoningProgress.summary()}
            : {}),
        },
      );
      if (!completedEvents.length) return;
      runTracer?.recordScore?.('fabricated_citations', fabricatedCitationCount);
      runTracer?.recordScore?.('evidence_hit_count', evidence.sources.length);
      if (lastTaskPlan) {
        runTracer?.recordScore?.('replan_count', lastTaskPlan.replanCount);
      }
      await this.publishEvents(completedEvents);
      runTracer?.finish({
        status: 'completed',
        evidenceCount: evidence.sources.length,
        memoryUpdateCount: memoryUpdates.length,
        hasCanvasScene: Boolean(persistedCanvasScene),
        ...(lastTaskPlan
          ? {
              taskPlanId: lastTaskPlan.planId,
              planStepCount: lastTaskPlan.steps.length,
              replanCount: lastTaskPlan.replanCount,
            }
          : {}),
      });

      void context.persistPostRunMemory();
    } catch (cause: unknown) {
      if (cause instanceof ReviewPaused && runtime) {
        try {
          await runtime.pauseSpecialist(cause);
        } catch (error) {
          cause = error;
        }
      }
      if (cause instanceof WaitingForCreator) return;
      const agent = runtime?.root;
      const failedDomainTool = runtime?.tools.failure;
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
                'agent_output_truncated',
                'plan_step_write_receipt_unconfirmed',
              ].includes(cause.message)
            ? cause.message
            : error instanceof DomainError
              ? error.code
              : isInsufficientFunds(error)
                ? 'insufficient_funds'
                : failedPlan
                  ? 'plan_incomplete'
                  : isModelPreSendFailure(error)
                    ? 'provider_pre_send_failed'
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
            ...(error instanceof InputIssue
              ? {input_issue: {kind: error.kind, problem: error.problem}}
              : {}),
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
      unwatch();
      this.activeControllers.delete(runId);
      await runtime?.tools.close();
    }
  }
}
