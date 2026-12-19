import type {RunIdentityHeaders} from '../../infrastructure/go-business/run-identity.types.js';
import type {
  AgentRunTracer,
  PromptSnapshot,
} from '../../infrastructure/observability/prompt-registry.service.js';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import type {RunContext} from '../context/run-context.service.js';
import {
  createPlanDelegation,
  type PlanDelegationOptions,
} from '../delegation/plan-delegation.service.js';
import type {CreateGatewayModelOptions} from '../gateway/business-gateway.provider.js';
import type {RunTools} from '../mcp/run-tools.service.js';
import {CriticGateService} from '../orchestration/critic-gate.service.js';
import {IntentRouterService} from '../orchestration/intent-router.service.js';
import {
  resolveOrchestratorMode,
  type GatewayTextGenerator,
  type IntentClassification,
  type OrchestrationAuditSummary,
  type TaskPlanSnapshot,
} from '../orchestration/orchestration.types.js';
import {PlanCapabilities} from '../orchestration/plan-capabilities.service.js';
import {
  executeTaskPlan,
  type PlanProgress,
} from '../orchestration/plan-execution.service.js';
import type {CanvasWorkflow} from '../orchestration/pipelines/canvas-delivery.workflow.js';
import type {PipelineRegistry} from '../orchestration/pipelines/pipeline-engine.service.js';
import {TaskPlannerService} from '../orchestration/task-planner.service.js';
import type {
  GenerateOptions,
  PiSubAgentAssignment,
} from '../pi/pi-producer.service.js';
import type {AgentTeam} from '../pi/pi-team.service.js';
import type {RunLoopBudget} from '../pi/run-loop-budget.service.js';
import {
  DomainError,
  type DomainSnapshot,
} from '../skill/skill-domains.loader.js';
import {
  skillWorkspace,
  type PinnedSkill,
} from '../skill/skill-definition.loader.js';
import {permitsCanvasWrite} from '../tool-calling/media-turn.policy.js';
import type {ToolPolicyService} from '../tool-calling/tool-policy.service.js';

interface RootOptions {
  identity: RunIdentityHeaders & {runId: string};
  sessionId: string;
  goal: string;
  hasDeliveryTarget: boolean;
  hasSelection: boolean;
  hasMediaPins: boolean;
  pipelineId: string;
  resumedPlan: TaskPlanSnapshot | undefined;
  domain: DomainSnapshot | undefined;
  packages: readonly PinnedSkill[];
  explicitlySelected: boolean;
  prompts: PromptSnapshot;
  team: AgentTeam;
  model: CreateGatewayModelOptions &
    Required<Pick<CreateGatewayModelOptions, 'reserveModelRequest'>>;
  gateway: GatewayTextGenerator | undefined;
  pipelines: Pick<PipelineRegistry, 'get'> | undefined;
  timeout: {stepMs: number; chunkMs: number};
  budget: RunLoopBudget;
  context: Pick<RunContext, 'load' | 'assemble' | 'constraints'>;
  tools: Pick<
    RunTools,
    'availableNames' | 'forSkill' | 'forTurn' | 'missing' | 'evidence'
  > & {
    limit?: RunTools['limit'];
    activate?: RunTools['activate'];
    imageReference?: RunTools['imageReference'];
  };
  policy: ToolPolicyService;
  signal: AbortSignal;
  trace: AgentRunTracer | undefined;
  progress: PlanProgress &
    Pick<PlanDelegationOptions, 'journal'> & {
      readonly current: TaskPlanSnapshot | undefined;
      settle(): Promise<void>;
      finish(): Promise<void>;
    };
  remote: PlanDelegationOptions['remote'];
  waitingApproval: () => boolean;
  recordDelegation: PlanDelegationOptions['recordDelegation'];
  onEvent: NonNullable<GenerateOptions['onEvent']>;
  currentCanvasId: string | undefined;
  emit: (name: string, data: Record<string, unknown>) => Promise<void>;
  publish: (name: string, data: Record<string, unknown>) => void;
}
type TurnContext = Awaited<ReturnType<RunContext['assemble']>>;
type TurnTools = ReturnType<RunTools['forTurn']>;

// One instance per Run. Decisions and generation share quotas across scenes and plan steps.
export class RootAgent {
  private readonly mode = resolveOrchestratorMode();
  private readonly planningGateway: GatewayTextGenerator | undefined;
  private readonly planner: TaskPlannerService;
  private recordedAppliedSkills = false;
  private readonly skillUsage: Pick<
    GenerateOptions,
    'onSkillActivated' | 'onSkillReferenceRead'
  >;
  phase = 'prepare';
  plan: TaskPlanSnapshot | undefined;
  intent: IntentClassification | undefined;
  failedPlan = false;
  criticAdjusted = false;

  constructor(private readonly options: RootOptions) {
    const {gateway, signal, budget, model, packages, emit} = options;
    this.planningGateway = gateway && {
      generateText: request => {
        signal.throwIfAborted();
        if (!budget.takeTurn()) throw new Error('agent_turn_budget_exhausted');
        return gateway.generateText({
          ...request,
          reserveModelRequest: model.reserveModelRequest,
        });
      },
    };
    this.planner = new TaskPlannerService(this.planningGateway);
    this.skillUsage = {
      onSkillActivated: async (name: string) => {
        const skill = packages.find(item => item.name === name);
        if (skill) await options.tools.activate?.(skill);
        if (skill)
          await emit('skill.activated', {
            skill_digest: skill.digest,
          });
      },
      onSkillReferenceRead: async (name: string, path: string) => {
        const skill = packages.find(item => item.name === name);
        if (skill) await options.tools.activate?.(skill);
        if (skill)
          await emit('skill.reference_read', {
            skill_digest: skill.digest,
            resource_path: path,
          });
      },
    };
  }

  private get expert() {
    const experts = this.options.domain?.contract.experts;
    return experts?.length === 1 ? experts[0] : undefined;
  }

  private async classify(
    question: string,
    snapshot: Awaited<ReturnType<RunContext['load']>>,
  ) {
    const {
      resumedPlan,
      identity,
      domain,
      model,
      signal,
      explicitlySelected,
      packages,
      hasSelection,
      hasMediaPins,
      publish,
    } = this.options;
    if (resumedPlan || this.mode === 'off') return;
    const intent = await new IntentRouterService(this.planningGateway).classify(
      {
        goal: question,
        mode: this.mode,
        ...(explicitlySelected
          ? {explicitSkillNames: packages.map(p => p.name)}
          : {}),
        hasDomainContract: !!domain,
        hasSelectionContext: hasSelection,
        hasMediaPins,
        hasRecentHistory: snapshot.rawHistory.length > 0,
        recentHistory: snapshot.rawHistory.slice(-4),
        availableSkills: snapshot.routerSkillCandidates,
        identity,
        ...(model.modelKey ? {modelKey: model.modelKey} : {}),
        signal,
      },
    );
    publish('intent.classified', publicIntent(intent));
    return intent;
  }

  private async selectPlan(question: string, delegated: boolean) {
    const {
      resumedPlan,
      model,
      signal,
      pipelines,
      pipelineId,
      identity,
      tools,
      hasDeliveryTarget,
      domain,
    } = this.options;
    if (tools.limit && !resumedPlan) return;
    const staticPipeline = pipelineId ? pipelines?.get(pipelineId) : undefined;
    if (!resumedPlan && pipelineId && !staticPipeline)
      throw new DomainError(
        'domain_dependency_unavailable',
        '指定的工作流不可用。',
      );
    if (delegated || domain || hasDeliveryTarget) return;
    if (resumedPlan) return resumedPlan;
    if (this.intent?.complexity !== 'planned_dag' && !staticPipeline) return;
    const effectiveIntent: IntentClassification = this.intent ?? {
      primaryDomain: 'composite_workflow',
      secondaryDomains: [],
      complexity: 'planned_dag',
      confidence: 1,
      source: 'explicit',
      recommendedSkills: [],
      needsClarification: false,
      missingSlots: [],
      rationale: `static_pipeline:${pipelineId}`,
    };

    return this.planner.buildPlan({
      goal: question,
      intent: effectiveIntent,
      availableToolNames: tools.availableNames,
      confirmedConstraints: this.options.context.constraints,
      mode: this.mode,
      ...(staticPipeline ? {staticPipeline} : {}),
      identity,
      ...(model.modelKey ? {modelKey: model.modelKey} : {}),
      signal,
    });
  }

  private async createProducer(turn: TurnContext, skill?: PinnedSkill) {
    const {team, identity, model, prompts, domain} = this.options;
    if (skill) await this.options.tools.activate?.(skill);
    const scope = await skillWorkspace(skill ? [skill] : turn.packages);
    return team.createScopedProducer(
      {...identity, sessionId: this.options.sessionId},
      prompts,
      model,
      scope,
      false,
      domain?.contract.experts ?? [],
      {
        producerInstructions: turn.baseInstructions,
        sharedInstructions: turn.sharedInstructions,
        reasoningEffort: turn.reasoningEffort,
        reasoningBudgetTokens: turn.resolvedReasoning.budgetTokens,
      },
    );
  }

  private generation(turn: TurnContext) {
    const {onEvent, currentCanvasId, timeout} = this.options;
    return {
      ...this.skillUsage,
      onEvent,
      ...(currentCanvasId ? {currentCanvasId} : {}),
      maxInputTokens: turn.context.manifest.budget.availableInputTokens,
      modelSettings: {timeout, ...turn.resolvedReasoning.providerOptions},
    };
  }

  private async executePlan(
    question: string,
    plan: TaskPlanSnapshot,
    turn: TurnContext,
    scoped: TurnTools,
  ) {
    const {
      identity,
      model,
      signal,
      policy,
      budget,
      tools,
      progress,
      recordDelegation,
      remote,
      waitingApproval,
      emit,
      trace,
    } = this.options;
    const {evidence} = tools;
    const orchestrationAudit = turn.context.manifest.orchestration;
    this.plan = plan;
    this.phase = 'plan.execute';
    let shared: ReturnType<RootAgent['createProducer']> | undefined;
    const runStep = createPlanDelegation({
      identity,
      evidence,
      runBudget: budget,
      recordDelegation,
      producer: skill =>
        skill
          ? this.createProducer(turn, skill)
          : (shared ??= this.createProducer(turn)),
      waitingApproval,
      journal: progress.journal.bind(progress),
      onSkillApplied: (stepId, digest) =>
        emit('skill.applied', {
          phase: 'instructions',
          step_id: stepId,
          skill_digest: digest,
        }),
      generation: this.generation(turn),
      ...(remote ? {remote} : {}),
    });
    const dagResult = await executeTaskPlan({
      plan,
      planner: this.planner,
      goal: question,
      signal,
      progress,
      trace,
      runStep,
      capabilities: new PlanCapabilities(
        policy,
        turn.packages,
        scoped.forPlan(),
      ),
    }).catch((error: unknown) => {
      this.plan = progress.current ?? plan;
      throw error;
    });
    this.plan = dagResult.plan;
    if (orchestrationAudit) {
      orchestrationAudit.taskPlanId = dagResult.plan.planId;
      orchestrationAudit.planStepCount = dagResult.plan.steps.length;
      orchestrationAudit.replanCount = dagResult.plan.replanCount;
    }
    if (dagResult.status === 'waiting_approval' || waitingApproval()) {
      await progress.settle();
      turn.persistContextAudit();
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
      await progress.settle();
      this.failedPlan = true;
      turn.persistContextAudit();
      throw new Error('Required plan step incomplete');
    }
    await progress.finish();
    this.phase = 'plan.review';
    const combinedDraft = dagResult.stepOutputs
      .map(o => `### ${o.title}\n\n${o.text.trim()}`)
      .join('\n\n');
    const critic = new CriticGateService(this.planningGateway);
    const checked = await critic.verify({
      draftReply: combinedDraft || '本次没有可确认完成的步骤。',
      goal: question,
      plan: dagResult.plan,
      gaps: dagResult.gaps,
      confirmedConstraints: this.options.context.constraints,
      allowedCitations: evidence.sources.map(src => src.key),
      identity,
      ...(model.modelKey ? {modelKey: model.modelKey} : {}),
      signal,
    });
    this.criticAdjusted = checked.adjusted;
    if (orchestrationAudit) {
      orchestrationAudit.criticAdjusted = checked.adjusted;
    }
    turn.persistContextAudit();
    return checked.text;
  }

  private async generatePi(
    turn: TurnContext,
    scoped: TurnTools,
    delegated?: PiSubAgentAssignment,
  ) {
    const {
      signal,
      identity,
      recordDelegation,
      budget,
      gateway,
      waitingApproval,
      explicitlySelected,
    } = this.options;
    const {baseInstructions, context} = turn;
    const domainExpert = this.expert;
    const {runId} = identity;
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
    this.phase = 'pi.generate';
    const producer = await this.createProducer(turn);
    const generated = await producer.generate(context.userPrompt, {
      runBudget: budget,
      requireCanvasScene:
        permitsCanvasWrite(this.options.tools.limit) &&
        explicitlySelected &&
        this.options.packages.some(
          skill => skill.runtime?.deliveryKind === 'canvas-scene',
        ),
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
        this.intent?.complexity === 'tool_loop' &&
        scoped.exposedCount > 1,
      ),

      ...this.generation(turn),
      recordDelegation,
      includeSkillInventory: false,
      maxSteps: 8,
      maxTotalTurns: 20,
      maxExpertSteps: 6,
      maxToolSteps: 32,
      streaming:
        process.env.GLOWLOOM_PI_STREAMING === 'true' ||
        (Boolean(gateway) && process.env.GLOWLOOM_PI_STREAMING !== 'false'),
      history: context.history,
      abortSignal: signal,
      toolsets: {
        glowloom: scoped.forProducer(assignment?.delegationId ?? 'producer'),
      },
    });
    turn.persistContextAudit();
    if (generated.truncated && !waitingApproval())
      throw new Error('agent_output_truncated');
    return generated.text ?? '';
  }

  async generate(goal: string, delegated?: PiSubAgentAssignment) {
    const {
      context: runContext,
      domain,
      packages,
      tools,
      explicitlySelected,
      hasDeliveryTarget,
      emit,
    } = this.options;
    if (tools.imageReference?.clarification)
      return tools.imageReference.clarification;
    if (tools.limit === 'pause')
      return '本轮已停止发起新操作。已提交任务的状态和取消结果请在原任务中核实。';
    this.phase = 'context.load';
    const snapshot = await runContext.load();
    const question = this.options.goal.trim() || goal;
    this.phase = 'intent';
    const intentClassification = await this.classify(question, snapshot);
    this.intent = intentClassification;
    if (
      intentClassification?.needsClarification &&
      intentClassification.clarificationQuestion &&
      !domain &&
      !hasDeliveryTarget
    )
      return intentClassification.clarificationQuestion;
    this.phase = 'context.assemble';
    const turn = await runContext.assemble(
      goal,
      question,
      snapshot,
      intentClassification,
      tools.missing,
    );
    const scoped = tools.forTurn(intentClassification);
    const {context} = turn;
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
            prunedToolCount: scoped.prunedCount,
            exposedToolCount: scoped.exposedCount,
          }
        : undefined;
    if (orchestrationAudit) {
      context.manifest.orchestration = orchestrationAudit;
    }
    if (explicitlySelected && !this.recordedAppliedSkills) {
      this.recordedAppliedSkills = true;
      for (const skill of packages)
        await emit('skill.applied', {
          skill_digest: skill.digest,
          phase: 'instructions',
        });
    }

    this.phase = 'plan.select';
    const plan = await this.selectPlan(question, !!delegated);
    return plan
      ? this.executePlan(question, plan, turn, scoped)
      : this.generatePi(turn, scoped, delegated);
  }

  generateScene(goal: string, sequence: number) {
    const {runId} = this.options.identity;
    const domainExpert = this.expert;
    return this.generate(goal, {
      id: domainExpert?.id ?? 'storyboard_worker',
      role: domainExpert?.role ?? 'workflow_worker',
      stepId: `scene:${sequence}`,
      delegationId: runIdentifier(runId, `storyboard:scene:${sequence}`),
      ...(domainExpert?.instructions
        ? {instructions: domainExpert.instructions}
        : {}),
    });
  }

  runCanvas(graph: CanvasWorkflow, userGoal: string) {
    this.phase = 'workflow';
    const {
      identity,
      prompts,
      model: modelOptions,
      team,
      signal: parentSignal,
      budget: runBudget,
      tools,
      packages,
      recordDelegation,
      onEvent,
      timeout,
      emit,
    } = this.options;
    const {runId} = identity;
    return team.runCanvasWorkflow(
      runId,
      graph,
      async (node, upstream, signal) => {
        const skill = packages.find(candidate => candidate.name === node.skill);
        if (skill) await tools.activate?.(skill);
        if (!skill) throw new Error(`Pinned Skill unavailable: ${node.skill}`);
        const stage = await team.createScopedProducer(
          {...identity, sessionId: this.options.sessionId},
          prompts,
          modelOptions,
          await skillWorkspace([skill]),
          undefined,
          undefined,
          {
            producerInstructions: `按以下技能完成当前画布步骤。输出该步骤的实际创作成果。以工具回执确认的状态描述真实执行结果。\n\n${skill.instructions}`,
          },
        );

        const toolsets = tools.forSkill(skill, node.id);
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
            requireCanvasScene:
              permitsCanvasWrite(tools.limit) &&
              skill.runtime?.deliveryKind === 'canvas-scene',
            runBudget,
            delegation: {
              id: skill.name,
              role: 'workflow_worker',
              stepId: node.id,
              delegationId: runIdentifier(runId, `canvas:node:${node.id}`),
            },
            ...this.skillUsage,
            recordDelegation,
            onEvent,
            abortSignal: AbortSignal.any([parentSignal, signal]),
            modelSettings: {timeout},
            ...(Object.keys(toolsets).length
              ? {toolsets: {glowloom: toolsets}}
              : {}),
          },
        );
        if (result.truncated) throw new Error('workflow_node_output_truncated');
        if (!result.text.trim())
          throw new Error(`Workflow node produced no artifact: ${node.id}`);
        await emit('workflow.node.completed', {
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
      parentSignal,
    );
  }
}

export function publicIntent(intent: IntentClassification) {
  return {
    primary_domain: intent.primaryDomain,
    secondary_domains: intent.secondaryDomains,
    complexity: intent.complexity,
    confidence: intent.confidence,
    source: intent.source,
    recommended_skills: intent.recommendedSkills,
  };
}
