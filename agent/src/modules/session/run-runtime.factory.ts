import {permitsCanvasWrite} from '../tool-calling/media-turn.policy.js';
import {RootAgent} from '../agent/root-agent.service.js';
import {
  RunContext,
  extractProjectMemorySnapshot,
  type createContextServices,
} from '../context/run-context.service.js';
import type {UserPreferencesService} from '../context/user-preferences.service.js';
import {openRunTools} from '../mcp/run-tools.service.js';
import type {McpSessionManagerService} from '../mcp/mcp-session.service.js';
import type {McpServiceRegistry} from '../mcp/mcp-registry.loader.js';
import type {StartSessionPlan} from '../orchestration/temporal/temporal.contracts.js';
import type {
  GatewayTextGenerator,
  TaskPlanSnapshot,
} from '../orchestration/orchestration.types.js';
import {prepareDelivery} from '../delivery/run-delivery.service.js';
import type {AgentTeam} from '../pi/pi-team.service.js';
import {
  DomainError,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import type {SessionApprovalService} from './session-approval.service.js';
import type {
  RunEvent,
  StartRunInput,
  UserPreferenceView,
} from './session.types.js';
import type {Logger} from 'pino';
import type {ContextMemoryRepository} from '../context/context-memory.repository.js';
import {canvasWorkflowSchema} from '../orchestration/pipelines/canvas-delivery.workflow.js';
import type {DynamicSkillRegistryService} from '../skill/skill-registry.service.js';
import type {SessionSummarizerService} from '../context/session-summarizer.service.js';
import type {SessionStore} from './session.repository.js';
import {ReviewAgentClient} from '../delegation/review-agent.client.js';
import {SessionPlanService} from './session-plan.service.js';
import {createDelegationRecorder} from './delegation-recorder.helper.js';
import {prepareRunInput} from './run-input.helper.js';
import {createRunProgress} from './run-progress.helper.js';
import {RunLoopBudget} from '../pi/run-loop-budget.service.js';
import {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '../tool-calling/tool-policy.service.js';
import type {PipelineRegistry} from '../orchestration/pipelines/pipeline-engine.service.js';
import type {PromptRegistry} from '../../infrastructure/observability/prompt-registry.service.js';
import type {BusinessMcpConfig} from '../../infrastructure/go-business/business-mcp.client.js';
import type {GatewayProtocol} from '../gateway/business-gateway.provider.js';
import type {RunEventBus} from './session-event-bus.service.js';

export function runIdentity(input: StartRunInput, runId: string) {
  return {
    actorId: input.identity.actorId,
    orgId: input.identity.orgId ?? input.identity.actorId,
    scopeId: input.identity.scopeId ?? input.identity.projectId,
    projectId: input.identity.projectId,
    runId,
    ...(input.traceparent ? {traceparent: input.traceparent} : {}),
  };
}

export interface RunRuntimeOptions {
  eventBus: RunEventBus;
  startSessionPlan?: StartSessionPlan;
  agentTeam: AgentTeam;
  mcpConfig: BusinessMcpConfig;
  reviewRegistryFile?: string;
  pipelines?: PipelineRegistry;
  prompts?: PromptRegistry;
  toolPolicy?: ToolPolicyService;
  logger: Logger;
  stepTimeoutMs?: number;
  chunkTimeoutMs?: number;
}

interface RuntimeDependencies {
  ownerId: string;
  store: Pick<SessionStore, 'runtime' | 'checkpoints' | 'appendEvent'>;
  approvals: Pick<SessionApprovalService, 'enabled' | 'handOff'>;
  manager: McpSessionManagerService;
  registry: McpServiceRegistry;
  dynamicSkills: DynamicSkillRegistryService;
  contextServices: ReturnType<typeof createContextServices>;
  reauthorize: (
    pin: DomainSnapshot,
    projectId: string,
  ) => Promise<DomainSnapshot['contract']>;
  publishEvents: (events: RunEvent[]) => Promise<void>;
}

interface RunSetup {
  runId: string;
  input: StartRunInput;
  domain: DomainSnapshot | undefined;
  resumedPlan: TaskPlanSnapshot | undefined;
  controller: AbortController;
  memory: ContextMemoryRepository | undefined;
  preferences: UserPreferencesService;
  gateway: GatewayTextGenerator | undefined;
  summarizer: SessionSummarizerService | undefined;
  onPhase: (phase: string) => void;
}

export type RunRuntime = Awaited<ReturnType<RunRuntimeFactory['open']>>;

export class RunRuntimeFactory {
  private readonly policy: ToolPolicyService;
  private readonly supervisor = new ToolOrchestratorService();
  constructor(
    private readonly options: RunRuntimeOptions,
    private readonly deps: RuntimeDependencies,
  ) {
    this.policy = options.toolPolicy ?? new ToolPolicyService();
  }

  async open({
    runId,
    input,
    domain,
    resumedPlan,
    controller,
    memory,
    preferences,
    gateway,
    summarizer,
    onPhase,
  }: RunSetup) {
    const {
      store,
      ownerId,
      approvals,
      dynamicSkills,
      contextServices,
      publishEvents,
    } = this.deps;
    const mcpIdentity = runIdentity(input, runId);
    controller.signal.throwIfAborted();
    const {packages, prompts, canvasId, remaining} =
      await store.runtime.snapshot(runId, {ownerId});
    controller.signal.throwIfAborted();
    const explicitlySelected =
      domain !== undefined ||
      input.manifest.skill_names !== undefined ||
      input.manifest.builtin_skills !== undefined ||
      (Array.isArray(input.manifest.skills) &&
        input.manifest.skills.length > 0);
    const graph = canvasWorkflowSchema
      .optional()
      .parse(input.manifest.workflow);
    // Only creator-authored text can change the action boundary. Compiled
    // labels, selected material and workflow instructions are context.
    const authorGoal =
      typeof input.input?.plain_text === 'string'
        ? input.input.plain_text
        : input.goal;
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
    const hasCanvasReferences = input.manifest.canvas_references !== undefined;
    onPhase('mcp.discovery');

    const reserveTool = () => store.runtime.reserveToolStep(runId, ownerId);
    const memoryUpdates: Array<{
      action: 'saved' | 'deleted';
      preference: UserPreferenceView;
    }> = [];

    const runTracer = this.options.prompts?.startRunTrace({
      runId,
      sessionId: input.sessionId,
      actorId: input.identity.actorId,
      ...(input.identity.orgId ? {orgId: input.identity.orgId} : {}),
      projectId: input.identity.projectId,
      goal: input.goal,
      ...(modelKey ? {modelKey} : {}),
    });

    const tools = await openRunTools({
      trace: runTracer,
      preferenceTools: preferences.tools(identity, runId, update => {
        memoryUpdates.push(update);
        publishEphemeralEvent('memory.preference.updated', update);
      }),
      identity: mcpIdentity,
      config: this.options.mcpConfig,
      manager: this.deps.manager,
      registry: this.deps.registry,
      logger: this.options.logger,
      policy: this.policy,
      supervisor: this.supervisor,
      signal,
      domain,
      packages,
      explicitlySelected,
      hasCanvasReferences,
      goal: authorGoal,
      input: input.input,
      workflow: Boolean(graph),
      reauthorize: pin => this.deps.reauthorize(pin, identity.projectId),
      reauthorizeSkills: async skills => {
        // Private bundles are authorized by Go's grant and skill_pins.
        const published = skills.filter(skill => skill.runtime);
        if (!published.length) return;
        const current = await dynamicSkills.discover(identity.projectId);
        const versions = new Map(current.map(pkg => [pkg.name, pkg.digest]));
        if (published.some(pkg => versions.get(pkg.name) !== pkg.digest))
          throw new DomainError(
            'domain_access_revoked',
            '所选技能已更新或停用，请重新选择。',
          );
      },
      reserve: reserveTool,
      journal: (operation, receiptId) =>
        store.checkpoints.recordRunOperation(
          runId,
          ownerId,
          operation,
          receiptId,
        ),
      handOff: approvals.enabled
        ? (target, revision) =>
            approvals.handOff(runId, ownerId, target, revision, () => {
              approvalHandedOff = true;
              controller.abort();
            })
        : undefined,
      emit,
    });
    try {
      signal.throwIfAborted();
      const {authorize, hasCanvasMcpTools} = tools;
      const delivery = await prepareDelivery(
        input.manifest,
        packages,
        domain,
        () => store.runtime.canvasDraftTarget(runId),
        tools.limit,
      );
      onPhase('tools.prepare');
      const modelOptions = {
        ...(modelKey ? {modelKey} : {}),
        ...(modelProtocol ? {protocol: modelProtocol} : {}),
        reserveModelRequest: async () => {
          await authorize();
          return store.runtime.reserveModelRequest(runId, ownerId);
        },
      };
      const stepTimeoutMs = this.options.stepTimeoutMs ?? 120_000;
      const chunkTimeoutMs = this.options.chunkTimeoutMs ?? 45_000;
      const currentCanvasId = hasCanvasMcpTools ? canvasId : undefined;
      onPhase('context.input');
      const {userGoal, source, shotChange, hasSelection} =
        await prepareRunInput(input, runId, domain, tools, signal);
      signal.throwIfAborted();
      const recordDelegation = createDelegationRecorder(
        runId,
        store,
        this.options.eventBus,
        () => approvalHandedOff,
        ownerId,
      );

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
        memory,
        dynamicSkills,
        loadHistory: () => store.runtime.conversationHistory(runId),
        ...contextServices,
        summarizer,
        trace: runTracer,
        logger: this.options.logger,
        project: extractProjectMemorySnapshot(input.input, input.manifest),
      });
      const progress = new SessionPlanService({
        repository: store.checkpoints,
        start: this.options.startSessionPlan,
        runId,
        owner: ownerId,
        projectId: identity.projectId,
        signal,
        publish: publishEvents,
        emit,
      });
      const root = new RootAgent({
        identity: mcpIdentity,
        sessionId: input.sessionId,
        goal: authorGoal,
        hasDeliveryTarget: Boolean(delivery.draftTarget || shotChange),
        hasSelection,
        hasMediaPins:
          Boolean(tools.imageReference?.context) ||
          (Array.isArray(input.input?.media_pins) &&
            input.input.media_pins.length > 0),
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
        gateway,
        pipelines: this.options.pipelines,
        timeout: {stepMs: stepTimeoutMs, chunkMs: chunkTimeoutMs},
        budget: new RunLoopBudget(remaining.turns, remaining.toolCalls),
        context,
        tools,
        policy: this.policy,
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
      return {
        root,
        tools,
        context,
        delivery,
        graph: permitsCanvasWrite(tools.limit) ? graph : undefined,
        userGoal,
        source,
        shotChange,
        emit,
        runTracer,
        memoryUpdates,
        reasoningProgress,
      };
    } catch (error) {
      // Ownership transfers to the session only when the whole Run is ready.
      await tools.close();
      throw error;
    }
  }

  private async emitDurableEvent(
    runId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const event = await this.deps.store.appendEvent(
      runId,
      eventType,
      {
        ...payload,
        root_run_id: runId,
      },
      eventType === 'plan.step.updated' && payload.status === 'waiting_approval'
        ? {approvalHandoff: true}
        : this.deps.ownerId,
    );
    await this.deps.publishEvents([event]);
  }
}
