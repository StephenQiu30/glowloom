import {findToolByCanonicalName} from '@/modules/tool-calling/tool-capability.policy.js';
import {studioContext} from '@/modules/skill/skill-domains.loader.js';
import {WaitingForCreator} from '@/common/errors/agent.errors.js';
import {
  parseExplicitTurnMode,
  permitsCanvasWrite,
  requestsStoryboard,
} from '@/modules/tool-calling/media-turn.policy.js';
import {RootAgent} from '@/modules/agent/root-agent.service.js';
import {
  RunContext,
  extractProjectMemorySnapshot,
  type createContextServices,
} from '@/modules/context/run-context.service.js';
import type {UserPreferencesService} from '@/modules/context/user-preference.service.js';
import {openRunTools, type RunTools} from '@/modules/mcp/run-tools.service.js';
import type {McpSessionManagerService} from '@/modules/mcp/mcp-session.service.js';
import type {McpServiceRegistry} from '@/modules/mcp/mcp-registry.loader.js';
import type {
  GatewayTextGenerator,
  TaskPlanSnapshot,
} from '@/modules/orchestration/orchestration.types.js';
import {
  prepareDelivery,
  scriptResponseFor,
} from '@/modules/delivery/run-delivery.service.js';
import type {AgentTeam} from '@/modules/pi/pi-team.service.js';
import {
  DomainError,
  type DomainSnapshot,
} from '@/modules/skill/skill-domains.loader.js';
import type {SessionApprovalService} from '@/modules/session/session-approval.service.js';
import type {
  RunEvent,
  StartRunInput,
  UserPreferenceView,
} from '@/modules/session/session.types.js';
import type {Logger} from 'pino';
import type {ContextMemoryRepository} from '@/modules/context/context-memory.repository.js';
import {
  compileCreationFlow,
  readCreationFlow,
} from '@/modules/orchestration/pipelines/creation-flow-compiler.helper.js';
import {canvasWorkflowSchema} from '@/modules/orchestration/pipelines/canvas-delivery.workflow.js';
import type {DynamicSkillRegistryService} from '@/modules/skill/skill-registry.service.js';
import type {SessionSummarizerService} from '@/modules/context/session-summarizer.service.js';
import type {SessionStore} from '@/modules/session/session.repository.js';
import {ReviewPaused} from '@/modules/delegation/review-state.helper.js';
import {collaboration} from '@/modules/delegation/collaboration.service.js';
import {ReviewAgentClient} from '@/modules/delegation/review-agent.client.js';
import {SessionPlanService} from '@/modules/session/session-plan.service.js';
import {createDelegationRecorder} from '@/modules/session/delegation-recorder.helper.js';
import {recoverDraft} from '@/modules/delivery/canvas-drafts.helper.js';
import {
  canvasClarification,
  canAnswerFromTurn,
  prepareRunInput,
} from '@/modules/session/run-input.helper.js';
import {createRunProgress} from '@/modules/session/run-progress.helper.js';
import {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import {ToolOrchestratorService} from '@/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '@/modules/tool-calling/tool-policy.service.js';
import type {PipelineRegistry} from '@/modules/orchestration/pipelines/pipeline-engine.service.js';
import type {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import type {BusinessMcpConfig} from '@/infrastructure/go-business/business-mcp.client.js';
import type {RunEventBus} from '@/modules/session/session-event-bus.service.js';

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
  store: Pick<
    SessionStore,
    'runtime' | 'checkpoints' | 'appendEvent' | 'interactions' | 'inputs'
  >;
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

import {
  type InteractionRequest,
  type InteractionResume,
} from '@/modules/hitl/hitl-interaction.helper.js';
interface RunSetup {
  interaction?: InteractionResume | undefined;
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
    interaction,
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
    const {
      packages: admitted,
      prompts,
      canvasId,
      remaining,
    } = await store.runtime.snapshot(runId, {ownerId});
    controller.signal.throwIfAborted();
    const spec = readCreationFlow(input.manifest);
    const flow = spec
      ? compileCreationFlow(spec, admitted, runId, {
          plainText: input.input?.plain_text,
          preferences: input.manifest.media_preferences,
        })
      : undefined;
    if (
      flow &&
      (spec?.source.canvas_id !== canvasId ||
        (resumedPlan && resumedPlan.planId !== flow.plan.planId))
    )
      throw new DomainError('domain_contract_mismatch', '无法接续原流程。');
    const selected =
      !!flow ||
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
    const referenceQuestion = canvasClarification(input);
    const clarification = referenceQuestion ?? interaction?.answer;
    const authorGoal =
      referenceQuestion ??
      (typeof input.input?.plain_text === 'string'
        ? input.input.plain_text
        : input.goal);
    const modelKey =
      typeof input.manifest.model_key === 'string'
        ? input.manifest.model_key
        : undefined;
    const identity = {...mcpIdentity, sessionId: input.sessionId};
    const {signal} = controller;
    const emit = (name: string, data: Record<string, unknown>) =>
      this.emitDurableEvent(runId, name, data);
    let approvalHandedOff = false;
    const {
      publish: publishEphemeralEvent,
      replay: replayPreview,
      onEvent: observeAgent,
      onStoryboardEvent,
      reasoning: reasoningProgress,
    } = createRunProgress(runId, this.options.eventBus);
    const shotProduction = input.manifest.shot_production !== undefined;
    const characterSheet = input.manifest.character_turnaround !== undefined;
    const hasCanvasReferences =
      shotProduction || input.manifest.canvas_references !== undefined;
    const automatic =
      canvasId &&
      !selected &&
      !graph &&
      !resumedPlan &&
      !clarification &&
      !characterSheet &&
      !shotProduction &&
      !input.manifest.project_evidence &&
      !input.manifest.canvas_selection &&
      !input.manifest.pipeline_id &&
      !input.manifest.script_episode &&
      !input.manifest.script_excerpt &&
      requestsStoryboard(authorGoal)
        ? admitted.find(
            pkg =>
              !pkg.imported &&
              pkg.runtime &&
              !pkg.runtime.requiredInput &&
              pkg.runtime.deliveryKind === 'text' &&
              pkg.runtime.deliveryKinds?.length === 1 &&
              pkg.runtime.deliveryKinds[0] === 'shot' &&
              (!pkg.runtime.entries?.length ||
                pkg.runtime.entries.includes('canvas')),
          )
        : undefined;
    const explicitlySelected = selected || !!automatic;
    const directReply =
      !explicitlySelected &&
      !graph &&
      !resumedPlan &&
      !interaction &&
      !clarification &&
      !characterSheet &&
      !shotProduction &&
      canAnswerFromTurn(authorGoal, input);
    const packages = directReply ? [] : automatic ? [automatic] : admitted;
    const deliveryManifest = automatic
      ? {
          ...input.manifest,
          builtin_skills: [{name: automatic.name, digest: automatic.digest}],
        }
      : input.manifest;
    onPhase('mcp.discovery');

    const reserveTool = () => store.runtime.reserveToolStep(runId, ownerId);
    const memoryUpdates: Array<{
      action: 'saved' | 'deleted';
      preference: UserPreferenceView;
    }> = [];

    const runTracer = this.options.prompts?.startRunTrace({runId});

    const tools = await openRunTools({
      trace: runTracer,
      preferenceTools:
        graph || flow || hasCanvasReferences || characterSheet
          ? {}
          : preferences.tools(identity, runId, authorGoal, update => {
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
      ...(canvasId &&
      !input.manifest.canvas_selection &&
      !input.manifest.pipeline_id
        ? {canvasId}
        : {}),
      shotProduction,
      characterSheet,
      characterBatch: Array.isArray(input.manifest.character_turnaround),
      mediaPreferences: input.manifest.media_preferences,
      ...(clarification ? {clarification} : {}),
      ...(parseExplicitTurnMode(input.manifest.turn_mode)
        ? {turnMode: parseExplicitTurnMode(input.manifest.turn_mode)!}
        : {}),
      goal: authorGoal,
      studio: !!input.manifest.studio_context,
      loadParentScene: () => store.runtime.parentCanvasScene(runId),
      input: input.input,
      canReviewImage:
        typeof input.manifest.reference_images === 'number' &&
        input.manifest.reference_images > 0,
      workflow: Boolean(graph || flow),
      ...(flow ? {authoredFlow: flow.output?.type ?? 'text'} : {}),
      ...(spec && flow?.output?.type === 'canvas-scene'
        ? {frozenScene: spec.source}
        : {}),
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
      if (
        flow?.imageProposal &&
        tools.limit !== 'pause' &&
        (tools.limit !== 'media-only' || !tools.single || tools.single.conflict)
      )
        throw new DomainError(
          'domain_access_revoked',
          '请核对本轮的单张图片要求和引用。',
        );
      if (
        flow?.output &&
        tools.limit !== 'pause' &&
        !permitsCanvasWrite(tools.limit)
      )
        throw new DomainError(
          'domain_access_revoked',
          '本轮要求禁止写入，请改用只读流程。',
        );
      const delivery = await prepareDelivery(
        deliveryManifest,
        packages,
        domain,
        () => store.runtime.canvasDraftTarget(runId),
        tools.limit,
        flow?.output,
        authorGoal,
      );
      if (
        delivery.stageEpisode &&
        (flow ||
          graph ||
          resumedPlan ||
          !findToolByCanonicalName(
            tools.discoveredTools,
            'script_stage_assets',
          ))
      )
        throw new DomainError(
          'domain_dependency_unavailable',
          '本集的资产核对服务尚未就绪。',
        );
      onPhase('tools.prepare');
      const textOnly =
        directReply &&
        !delivery.draftTarget &&
        !tools.linkCanvasImage &&
        !tools.linkCanvasText &&
        !tools.single &&
        !tools.imageReference &&
        (!tools.limit || tools.limit === 'draft');
      // Built-in tool-free structured draft skills (shot list / shot field) return
      // structured text. The host reads authorized references and validates the result
      // before invoking the canvas writer. Keep the tool requirement for other skills.
      const textShot =
        input.manifest.supports_pi_tools === false &&
        !flow &&
        !graph &&
        !resumedPlan &&
        !shotProduction &&
        !characterSheet &&
        !input.manifest.pipeline_id &&
        !input.manifest.script_episode &&
        !input.manifest.script_excerpt &&
        !input.manifest.project_evidence &&
        !tools.linkCanvasText &&
        !tools.linkCanvasImage &&
        !tools.imageReference &&
        !tools.single &&
        packages.length === 1 &&
        !packages[0]?.imported &&
        !packages[0]?.runtime?.tools.length &&
        ((!!delivery.draftTarget &&
          delivery.draftKinds.size === 1 &&
          delivery.draftKinds.has('shot')) ||
          delivery.output?.type === 'shot-field');
      const responseProfile =
        !flow &&
        !graph &&
        !resumedPlan &&
        input.manifest.supports_pi_tools === false
          ? scriptResponseFor(delivery, input.manifest)
          : undefined;
      const modelOptions = {
        ...(responseProfile ? {responseProfile} : {}),
        // Host evidence is opened after the model is bound. Snapshot only
        // the verified labels at the actual generation step.
        ...(responseProfile === 'review_findings_v1'
          ? {
              reviewLabels: () =>
                tools.evidence.sources.map(source => source.key),
            }
          : {}),
        ...(modelKey ? {modelKey} : {}),
        ...(textOnly || textShot || input.manifest.supports_pi_tools === false
          ? {supportsPiTools: false}
          : {}),
        reserveModelRequest: async () => {
          await authorize();
          return store.runtime.reserveModelRequest(runId, ownerId);
        },
      };
      const stepTimeoutMs = this.options.stepTimeoutMs ?? 120_000;
      const chunkTimeoutMs = this.options.chunkTimeoutMs ?? 45_000;
      const currentCanvasId = hasCanvasMcpTools ? canvasId : undefined;
      onPhase('context.input');
      let confirmed;
      if (resumedPlan && flow?.output?.type === 'canvas-scene') {
        resumedPlan = await this.reconcileScene(
          runId,
          resumedPlan,
          flow.terminal,
          tools,
        );
      }
      if (
        flow?.terminal &&
        delivery.draftTarget &&
        resumedPlan?.steps.every(step => step.status === 'completed')
      ) {
        const step = await store.checkpoints.state(
          runId,
          resumedPlan.planId,
          resumedPlan.version,
          flow.terminal,
        );
        if (step.state !== 'completed' || !step.outputText)
          throw new Error('flow_delivery_missing');
        confirmed = await recoverDraft(
          this.options.mcpConfig,
          runId,
          delivery.draftTarget,
          step.outputText,
          delivery.draftKinds,
          signal,
        );
      }
      const {
        userGoal,
        source,
        assetExcerpt,
        assetCues,
        shotChange,
        hasSelection,
        hasMediaPins,
        observation,
      } =
        confirmed || tools.scene
          ? {
              userGoal: input.goal,
              source: undefined,
              assetExcerpt: undefined,
              assetCues: undefined,
              shotChange: undefined,
              hasSelection: false,
              hasMediaPins: false,
              observation: undefined,
            }
          : await prepareRunInput(
              input,
              runId,
              domain,
              textOnly ? {...tools, modelTools: {}} : tools,
              signal,
            );
      signal.throwIfAborted();
      const recordDelegation = createDelegationRecorder(
        runId,
        store,
        this.options.eventBus,
        () => approvalHandedOff,
        ownerId,
      );

      const context = new RunContext({
        ...(typeof input.manifest.context_window === 'number' &&
        input.manifest.context_window > 0
          ? {modelWindow: input.manifest.context_window}
          : {}),
        ...(typeof input.manifest.max_tokens === 'number' &&
        input.manifest.max_tokens > 0
          ? {outputLimit: input.manifest.max_tokens}
          : {}),
        identity: mcpIdentity,
        sessionId: input.sessionId,
        signal,
        modelKey,
        promptDigest: prompts.producer.digest,
        packages,
        domain,
        explicitlySelected,
        draftInstructions: flow ? undefined : delivery.instructions,
        memory,
        dynamicSkills,
        loadHistory: includeCurrent =>
          store.runtime.conversationHistory(runId, includeCurrent),
        ...contextServices,
        summarizer,
        trace: runTracer,
        logger: this.options.logger,
        project: extractProjectMemorySnapshot(input.input, input.manifest),
      });
      const reviewPolicy =
        flow ||
        (!domain &&
          !graph &&
          !delivery.draftTarget &&
          !shotChange &&
          (!tools.limit || tools.limit === 'draft') &&
          !explicitlySelected)
          ? await store.interactions.policy(input.sessionId, identity.projectId)
          : undefined;
      const pause = async (request: InteractionRequest): Promise<never> => {
        if (!reviewPolicy) throw new Error('session_review_unavailable');
        const event = await store.interactions.pause(
          runId,
          ownerId,
          request,
          reviewPolicy.interruptTimeoutSec,
        );
        await publishEvents([event]);
        throw new WaitingForCreator();
      };
      const progress = new SessionPlanService({
        ...(reviewPolicy
          ? {
              review: {
                policy: reviewPolicy,
                pause,
                interaction,
                recovered: !!resumedPlan && !interaction,
              },
            }
          : {}),
        repository: store.checkpoints,
        runId,
        owner: ownerId,
        signal,
        publish: publishEvents,
      });
      const client = this.options.reviewRegistryFile
        ? new ReviewAgentClient(this.options.reviewRegistryFile)
        : undefined;
      const budget = new RunLoopBudget(remaining.turns, remaining.toolCalls);
      const directory =
        client && reviewPolicy
          ? () =>
              collaboration(
                client,
                mcpIdentity,
                (id, next) =>
                  store.checkpoints.remoteTask(runId, ownerId, id, next),
                reserveTool,
                {
                  budget,
                  tools: tools.forProducer('producer'),
                  evidence: tools.evidence,
                  loadReply: id => store.interactions.reviewReply(runId, id),
                },
              )
          : undefined;
      const pauseSpecialist = async (error: ReviewPaused) =>
        pause({
          kind:
            error.wait.reason === 'input'
              ? 'clarification'
              : 'checkpoint_handoff',
          remote: error.wait,
          title:
            error.wait.reason === 'input'
              ? (error.wait.question ?? '请补充本次专业任务的要求。') +
                ' 回复将发送给原只读服务，请勿填写凭证。'
              : error.wait.reason === 'access'
                ? '专业服务需要重新授权。请在服务端恢复授权后继续，无需填写密钥。'
                : '暂时无法确认专业任务状态。继续时会核对原任务。',
        });
      let advice: string | undefined;
      if (interaction?.remote) {
        const wait = interaction.remote;
        const checkpoint = await store.checkpoints.remoteTask(
          runId,
          ownerId,
          wait.delegationId,
        );
        const assignment = checkpoint?.assignment;
        if (
          !directory ||
          !assignment ||
          checkpoint.interactionId !== wait.interactionId ||
          checkpoint.deadline !== wait.deadline ||
          checkpoint.taskId !== wait.taskId ||
          assignment.expertId !== wait.stepId
        )
          throw new Error('remote_checkpoint_conflict');
        const team = await directory();
        const expert = team.experts.find(
          item => item.id === assignment.expertId,
        );
        if (!expert || expert.registryHash !== checkpoint.registryHash)
          throw new Error('remote_directory_changed');
        const event = {
          expertId: expert.id,
          role: expert.role,
          delegationId: assignment.callId,
          configurationDigest: expert.registryHash,
          toolNames: [],
          remainingBudget: budget.remaining(),
        };
        await recordDelegation({...event, type: 'delegation.start'});
        const started = Date.now();
        try {
          advice = (
            await team.run(
              expert.id,
              assignment.callId,
              assignment.task,
              signal,
            )
          ).text;
        } catch (error) {
          const paused = error instanceof ReviewPaused;
          await recordDelegation({
            ...event,
            type: 'delegation.end',
            durationMs: Date.now() - started,
            isError: !paused,
            status: paused ? 'waiting_input' : 'failed',
          });
          if (paused) return await pauseSpecialist(error);
          throw error;
        }
        await recordDelegation({
          ...event,
          type: 'delegation.end',
          durationMs: Date.now() - started,
          isError: false,
          status: 'completed',
        });
      }
      const root = new RootAgent({
        ...(advice && interaction?.remote
          ? {
              resumedAdvice: advice,
              resumeId:
                interaction.remote.interactionId ??
                interaction.remote.delegationId,
            }
          : directory
            ? {
                collaboration: () =>
                  directory().catch(() => {
                    this.options.logger.warn(
                      {runId},
                      'Remote directory unavailable',
                    );
                    return undefined;
                  }),
              }
            : {}),
        ...(referenceQuestion ? {referenceQuestion} : {}),
        ...(flow
          ? {
              flow,
              flowInput: userGoal,
              ...(delivery.instructions
                ? {flowInstructions: delivery.instructions}
                : {}),
            }
          : {}),
        ...(reviewPolicy && !resumedPlan
          ? {clarify: (title: string) => pause({kind: 'clarification', title})}
          : {}),
        ...(interaction?.answer ? {creatorReply: true} : {}),
        identity: mcpIdentity,
        sessionId: input.sessionId,
        goal: authorGoal,
        studioContext: !!input.manifest.studio_context,
        studioEpisodeID: studioContext.safeParse(input.manifest.studio_context)
          .data?.episode_id,
        hasDeliveryTarget: Boolean(delivery.draftTarget || shotChange),
        hasSelection,
        hasMediaPins,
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
        budget,
        context,
        tools,
        policy: this.policy,
        signal,
        trace: runTracer,
        progress,
        remote: client
          ? {
              client,
              checkpoint: progress.review.bind(progress),
              pause: progress.pauseRemote.bind(progress),
              loadReply: (id: string) =>
                store.interactions.reviewReply(runId, id),
              reserveTool,
            }
          : undefined,
        waitingApproval: () => approvalHandedOff,
        recordDelegation,
        onEvent:
          delivery.draftTarget &&
          delivery.draftKinds.size === 1 &&
          delivery.draftKinds.has('shot')
            ? onStoryboardEvent
            : observeAgent,
        ...(!flow &&
        !graph &&
        !delivery.draftTarget &&
        !delivery.storyboard &&
        !shotChange
          ? {
              liveInputs: {
                open: attempt =>
                  emit('run.input.opened', {attempt, can_withdraw: true}),
                claim: async (attempt, requestId) => {
                  if (approvalHandedOff || signal.aborted) return false;
                  const event = await store.inputs.claim(runId, ownerId, {
                    attempt,
                    request_id: requestId,
                  });
                  if (!event) return false;
                  await publishEvents([event]);
                  return true;
                },
                read: async (attempt, after, closeIfEmpty) => {
                  if (approvalHandedOff || signal.aborted) return [];
                  if (!closeIfEmpty)
                    return store.inputs.read(runId, ownerId, attempt, after);
                  const result = await store.inputs.readOrClose(
                    runId,
                    ownerId,
                    attempt,
                    after,
                  );
                  if (result.closed) await publishEvents([result.closed]);
                  return result.items;
                },
                included: (attempt, messageId, ids) =>
                  emit('run.input.included', {
                    attempt,
                    message_id: messageId,
                    request_ids: ids,
                  }),
                close: async attempt => {
                  if (!approvalHandedOff && !signal.aborted)
                    await emit('run.input.closed', {attempt});
                },
              },
            }
          : {}),
        currentCanvasId,
        emit,
        publish: publishEphemeralEvent,
      });
      return {
        root,
        replayPreview,
        pauseSpecialist,
        tools,
        context,
        observation,
        delivery: {
          ...delivery,
          confirmed,
          assetExcerpt,
          assetCues: flow ? undefined : assetCues,
        },
        graph: permitsCanvasWrite(tools.limit) ? graph : undefined,
        userGoal: interaction?.answer
          ? userGoal +
            '\n\n作者补充意见（本次仅答复或修订方案，不能写入或下单）：' +
            interaction.answer
          : userGoal,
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

  // Resume a terminal write by reading the exact receipt, never by releasing
  // the scene step back to Pi. Completed steps need their public scene link too.
  private async reconcileScene(
    runId: string,
    plan: TaskPlanSnapshot,
    stepId: string | undefined,
    tools: Pick<RunTools, 'restoreScene'>,
  ): Promise<TaskPlanSnapshot> {
    const {ownerId, store, publishEvents} = this.deps;
    const terminal = plan.steps.find(s => s.stepId === stepId);
    if (
      !terminal ||
      plan.steps.some(s => s.status === 'running' && s !== terminal)
    )
      throw new Error('flow_delivery_missing');
    if (terminal.status !== 'running' && terminal.status !== 'completed')
      return plan;
    if (plan.steps.some(s => s !== terminal && s.status !== 'completed'))
      throw new Error('flow_delivery_missing');
    const {op, announced} = await store.checkpoints.scene(
      runId,
      plan,
      terminal.stepId,
    );
    const result = await tools
      .restoreScene(op, announced)
      .catch((cause: unknown) => {
        throw new Error('plan_step_write_receipt_unconfirmed', {cause});
      });
    if (terminal.status === 'completed') return plan;
    await store.checkpoints.recordOperation(
      runId,
      ownerId,
      plan.planId,
      plan.version,
      terminal.stepId,
      op,
      result.receiptId,
    );
    const output = '原任务已写入画布，内容核对无误。';
    const done = {
      ...terminal,
      status: 'completed' as const,
      outputSummary: output,
    };
    await publishEvents(
      await store.checkpoints.transition(runId, ownerId, plan, done, output),
    );
    return {...plan, steps: plan.steps.map(s => (s === terminal ? done : s))};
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
