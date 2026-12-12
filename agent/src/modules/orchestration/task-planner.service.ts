import {Injectable, Optional} from '@nestjs/common';
import {createHash, randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {GatewayDispatchIdentity} from '../gateway/gateway.types.js';
import type {PipelineDefinition} from './pipelines/pipeline-engine.service.js';
import type {
  GatewayTextGenerator,
  IntentClassification,
  IntentDomain,
  OrchestratorMode,
  PlanStepKind,
  PlanStepRole,
  TaskPlanSnapshot,
  TaskPlanStep,
} from './orchestration.types.js';

export const MAX_PLAN_STEPS = 6;
const MIN_PLAN_STEPS = 2;
const LLM_PLANNER_TIMEOUT_MS = 5_000;

const llmStepSchema = z.object({
  stepId: z.string().trim().min(1).max(16),
  title: z.string().trim().min(1).max(60),
  kind: z.enum([
    'retrieve',
    'reason',
    'tool',
    'delegate',
    'review',
    'approval',
  ]),
  role: z.enum([
    'producer',
    'scriptwriter',
    'asset_director',
    'production',
    'continuity_reviewer',
  ]),
  domain: z.enum([
    'qa_chat',
    'knowledge_research',
    'canvas_design',
    'script_creation',
    'media_generation',
    'memory_preference',
    'composite_workflow',
  ]),
  dependsOn: z.array(z.string().trim().min(1)).max(5).default([]),
  allowedTools: z.array(z.string().trim().min(1)).max(12).default([]),
  optional: z.boolean().default(false),
  goal: z.string().trim().min(1).max(300),
});

const llmPlanSchema = z.object({
  steps: z.array(llmStepSchema).min(MIN_PLAN_STEPS).max(MAX_PLAN_STEPS),
});

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return undefined;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export interface DagValidationResult {
  valid: boolean;
  reason?: string;
  layers: TaskPlanStep[][];
}

/**
 * Validates that a `TaskPlanSnapshot` is a bounded (1..6 steps), acyclic DAG
 * with valid `dependsOn` references, and returns topological execution layers.
 */
export function validateDagPlan(
  steps: readonly TaskPlanStep[],
  maxSteps = MAX_PLAN_STEPS,
): DagValidationResult {
  if (steps.length === 0 || steps.length > maxSteps) {
    return {
      valid: false,
      reason: `Plan step count ${steps.length} outside [1..${maxSteps}]`,
      layers: [],
    };
  }
  const byId = new Map<string, TaskPlanStep>();
  for (const step of steps) {
    if (byId.has(step.stepId)) {
      return {
        valid: false,
        reason: `Duplicate stepId ${step.stepId}`,
        layers: [],
      };
    }
    byId.set(step.stepId, step);
  }
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    inDegree.set(step.stepId, step.dependsOn.length);
    for (const dep of step.dependsOn) {
      if (!byId.has(dep) || dep === step.stepId) {
        return {
          valid: false,
          reason: `Invalid dependency ${dep} in step ${step.stepId}`,
          layers: [],
        };
      }
      const list = dependents.get(dep) ?? [];
      list.push(step.stepId);
      dependents.set(dep, list);
    }
  }

  const layers: TaskPlanStep[][] = [];
  let remaining = steps.length;
  let frontier = steps
    .filter(s => (inDegree.get(s.stepId) ?? 0) === 0)
    .map(s => s.stepId);

  while (frontier.length > 0) {
    const currentLayer = frontier.map(id => byId.get(id)!);
    layers.push(currentLayer);
    remaining -= currentLayer.length;
    const nextFrontier: string[] = [];
    for (const id of frontier) {
      for (const depId of dependents.get(id) ?? []) {
        const nextDeg = (inDegree.get(depId) ?? 1) - 1;
        inDegree.set(depId, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(depId);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (remaining !== 0) {
    return {
      valid: false,
      reason: 'Cycle detected in TaskPlan DAG',
      layers: [],
    };
  }
  return {valid: true, layers};
}

export interface BuildPlanInput {
  goal: string;
  intent: IntentClassification;
  availableToolNames: readonly string[];
  confirmedConstraints?: readonly string[];
  mode?: OrchestratorMode;
  staticPipeline?: PipelineDefinition;
  identity?: GatewayDispatchIdentity;
  modelKey?: string;
  signal?: AbortSignal;
}

/**
 * Dynamic & Static Task Planner (Design 56 §4.3):
 *
 * - Converts static `PipelineDefinition` templates into unified `TaskPlanSnapshot`;
 * - Generates bounded 2..6 step DAG plans via lightweight gateway LLM when enabled,
 *   with deterministic multi-domain fallback and strict Kahn DAG validation.
 */
@Injectable()
export class TaskPlannerService {
  constructor(@Optional() private readonly gateway?: GatewayTextGenerator) {}

  fromPipelineDefinition(
    pipeline: PipelineDefinition,
    goal: string,
    availableToolNames: readonly string[],
  ): TaskPlanSnapshot {
    const availableSet = new Set(
      availableToolNames.map(name => name.replace(/^glowloom_/, '')),
    );
    if (!pipeline.stages.length || pipeline.stages.length > MAX_PLAN_STEPS)
      throw new Error('invalid_pipeline_stage_count');
    const steps: TaskPlanStep[] = pipeline.stages.map((stage, idx) => ({
      stepId: `S${idx + 1}`,
      title: stage.name,
      skillName: stage.skill,
      ...(stage.remoteReview ? {remoteReview: true as const} : {}),
      kind: stage.approvalGate?.required
        ? ('approval' as PlanStepKind)
        : stage.reviewer || stage.remoteReview
          ? ('review' as PlanStepKind)
          : ('delegate' as PlanStepKind),
      role: stage.role as PlanStepRole,
      domain: stage.approvalGate?.required
        ? 'media_generation'
        : 'script_creation',
      dependsOn: idx > 0 ? [`S${idx}`] : [],
      allowedTools: stage.remoteReview
        ? ['read_project_evidence']
        : stage.approvalGate?.quoteTool &&
            availableSet.has(
              stage.approvalGate.quoteTool.replace(/^glowloom_/, ''),
            )
          ? [stage.approvalGate.quoteTool]
          : [],
      optional: false,
      goal: `${stage.name}：围绕创作者目标「${goal.slice(0, 120)}」完成本阶段交付（使用技能 ${stage.skill}）`,
      status: 'pending',
    }));

    return {
      planId: `pipe:${pipeline.id}:${randomUUID().slice(0, 8)}`,
      version: 1,
      replanCount: 0,
      steps,
    };
  }

  async buildPlan(
    input: BuildPlanInput,
  ): Promise<TaskPlanSnapshot | undefined> {
    if (input.staticPipeline) {
      return this.fromPipelineDefinition(
        input.staticPipeline,
        input.goal,
        input.availableToolNames,
      );
    }

    const mode = input.mode ?? 'auto';
    if (
      mode === 'auto' &&
      this.gateway &&
      input.identity &&
      input.modelKey &&
      input.modelKey !== 'default'
    ) {
      const llmPlan = await this.buildPlanWithLlm(input, this.gateway).catch(
        () => undefined,
      );
      if (llmPlan && validateDagPlan(llmPlan.steps).valid) {
        return llmPlan;
      }
    }

    const fallback = this.buildDeterministicPlan(input);
    return fallback && validateDagPlan(fallback.steps).valid
      ? fallback
      : undefined;
  }

  async replanRemaining(input: {
    originalPlan: TaskPlanSnapshot;
    failedStepId: string;
    errorMessage: string;
    goal: string;
    availableToolNames: readonly string[];
  }): Promise<TaskPlanSnapshot | undefined> {
    if (input.originalPlan.replanCount >= 1) return undefined;
    const {steps} = input.originalPlan;
    const recoveryStepId = `R${input.originalPlan.version + 1}`;
    const failedStep = steps.find(s => s.stepId === input.failedStepId);
    if (
      failedStep?.status !== 'failed' ||
      steps.some(
        s =>
          s.stepId === recoveryStepId ||
          s.status === 'running' ||
          s.status === 'waiting_approval' ||
          (s.status === 'failed' && s !== failedStep),
      )
    )
      return undefined;

    // Build a safe degraded recovery step replacing the failed step with Producer reasoning/summary.
    const recoveryStep: TaskPlanStep = {
      stepId: recoveryStepId,
      degraded: true,
      title: `降级替代：${failedStep.title}`,
      kind: 'reason',
      role: 'producer',
      domain: failedStep.domain,
      dependsOn: [...failedStep.dependsOn],
      allowedTools: [],
      optional: false,
      goal: `原步骤「${failedStep.title}」执行受阻（${input.errorMessage.slice(0, 120)}）。请基于已完成步骤的可靠信息尽量补全该部分结论并如实说明缺口。`,
      status: 'pending',
    };

    const nextSteps = steps.map(step =>
      step === failedStep
        ? recoveryStep
        : {
            ...step,
            dependsOn: step.dependsOn.map(dep =>
              dep === failedStep.stepId ? recoveryStepId : dep,
            ),
          },
    );
    if (!validateDagPlan(nextSteps).valid) {
      return undefined;
    }

    return {
      planId: input.originalPlan.planId,
      version: input.originalPlan.version + 1,
      replanCount: input.originalPlan.replanCount + 1,
      steps: nextSteps,
    };
  }

  buildDeterministicPlan(
    input: Pick<BuildPlanInput, 'goal' | 'intent' | 'availableToolNames'>,
  ): TaskPlanSnapshot | undefined {
    const domains = new Set<IntentDomain>([
      input.intent.primaryDomain,
      ...input.intent.secondaryDomains,
    ]);
    const available = new Set(input.availableToolNames);
    const pickTools = (patterns: RegExp[]) =>
      input.availableToolNames.filter(name =>
        patterns.some(p => p.test(name.replace(/^glowloom_/, ''))),
      );

    const steps: TaskPlanStep[] = [];
    let seq = 0;
    const nextId = () => {
      seq += 1;
      return `S${seq}`;
    };

    let researchStepId: string | undefined;
    if (domains.has('knowledge_research')) {
      researchStepId = nextId();
      steps.push({
        stepId: researchStepId,
        title: '核查项目知识与已授权证据',
        kind: 'retrieve',
        role: 'continuity_reviewer',
        domain: 'knowledge_research',
        dependsOn: [],
        allowedTools: pickTools([
          /search_and_verify_project_knowledge/,
          /project_evidence/,
          /script_.*read/,
        ]),
        optional: false,
        goal: `围绕用户请求「${input.goal.slice(0, 160)}」检索并核对项目已授权原文证据，输出带 [E1] 编号的事实结论与缺口。`,
        status: 'pending',
      });
    }

    if (
      domains.has('memory_preference') &&
      (available.has('remember_user_preference') ||
        available.has('forget_user_preference'))
    ) {
      const memStepId = nextId();
      steps.push({
        stepId: memStepId,
        title: '保存或更新个人长期偏好',
        kind: 'tool',
        requiresWrite: true,
        role: 'producer',
        domain: 'memory_preference',
        dependsOn: [],
        allowedTools: pickTools([
          /remember_user_preference/,
          /forget_user_preference/,
        ]),
        optional: true,
        goal: `识别并执行用户请求「${input.goal.slice(0, 160)}」中明确提出的长期个人偏好保存或遗忘指令。`,
        status: 'pending',
      });
    }

    let scriptStepId: string | undefined;
    if (domains.has('script_creation')) {
      scriptStepId = nextId();
      steps.push({
        stepId: scriptStepId,
        title: '创作与优化剧本/分镜内容',
        kind: 'delegate',
        role: 'scriptwriter',
        domain: 'script_creation',
        dependsOn: researchStepId ? [researchStepId] : [],
        allowedTools: pickTools([
          /script_/,
          /episode_/,
          /project_evidence/,
          /search_and_verify_project_knowledge/,
        ]),
        optional: false,
        goal: `基于上游核查结论与项目约定，完成「${input.goal.slice(0, 160)}」中的剧本/分镜创作与修改建议。`,
        status: 'pending',
      });
    }

    if (domains.has('canvas_design')) {
      const canvasStepId = nextId();
      const deps = [scriptStepId, researchStepId].filter((id): id is string =>
        Boolean(id),
      );
      steps.push({
        stepId: canvasStepId,
        title: '在画布构建与同步可视化节点',
        kind: 'tool',
        requiresWrite: true,
        role: 'producer',
        domain: 'canvas_design',
        dependsOn: deps,
        allowedTools: pickTools([/^canvas_/, /media_list/]),
        optional: false,
        goal: `基于已有信息先 inspect 当前画布，再调用 canvas_create_scene / canvas_patch_nodes 将「${input.goal.slice(0, 140)}」整理呈现到画布上。`,
        status: 'pending',
      });
    }

    if (domains.has('media_generation')) {
      const mediaStepId = nextId();
      const deps = [scriptStepId, researchStepId].filter((id): id is string =>
        Boolean(id),
      );
      steps.push({
        stepId: mediaStepId,
        title: '准备媒体生成报价与审批提案',
        kind: 'approval',
        role: 'production',
        domain: 'media_generation',
        dependsOn: deps,
        allowedTools: pickTools([
          /catalog_models/,
          /media_/,
          /subject_/,
          /canvas_inspect/,
          /canvas_get/,
          /operation_quote/,
          /operation_propose/,
          /operation_batch_(?:quote|propose)/,
          /operation_task/,
        ]),
        optional: false,
        goal: `针对「${input.goal.slice(0, 140)}」准备计费媒体生成的报价或提案并等待创作者审批确认。`,
        status: 'pending',
      });
    }

    if (steps.length < MIN_PLAN_STEPS) {
      return undefined;
    }

    return {
      planId: `plan:${randomUUID().slice(0, 8)}`,
      version: 1,
      replanCount: 0,
      steps: steps.slice(0, MAX_PLAN_STEPS),
    };
  }

  private async buildPlanWithLlm(
    input: BuildPlanInput,
    gateway: GatewayTextGenerator,
  ): Promise<TaskPlanSnapshot | undefined> {
    if (!input.identity || !input.modelKey) return undefined;
    const prompt = [
      `用户复合目标：${input.goal.slice(0, 600)}`,
      `意图域：${[input.intent.primaryDomain, ...input.intent.secondaryDomains].join(', ')}`,
      `当前可用工具：${input.availableToolNames.slice(0, 24).join(', ')}`,
      input.confirmedConstraints?.length
        ? `项目约定：\n${input.confirmedConstraints.slice(0, 6).join('\n')}`
        : '',
      '请将此复合任务拆分为 2 到 6 步有向无环图（DAG），只读步骤可无依赖并发，画布/写入步骤依赖前置步骤，计费媒体步骤标注 kind="approval"。仅返回合法 JSON：{"steps":[{"stepId":"S1","title":"...","kind":"retrieve","role":"continuity_reviewer","domain":"knowledge_research","dependsOn":[],"allowedTools":[],"optional":false,"goal":"..."}]}',
    ]
      .filter(Boolean)
      .join('\n\n');

    const digest = createHash('sha256')
      .update(
        `${input.identity.orgId}:${input.identity.actorId}:${input.identity.runId ?? ''}:${input.modelKey}:${prompt}`,
      )
      .digest('hex');
    const res = await gateway.generateText({
      identity: input.identity,
      requestId: randomUUID(),
      idempotencyKey: `agent-orch/plan/${digest}`,
      modelKey: input.modelKey,
      systemPrompt:
        '你是 Glowloom 任务编排规划器。只输出严格 JSON 对象 {"steps":[...]}，步数严格在 2..6 之间，严禁环依赖，严禁虚构不在可用列表中的工具名。',
      messages: [{role: 'user', content: prompt}],
      maxOutputTokens: 768,
      temperature: 0,
      reasoningEffort: 'none',
      timeoutMs: LLM_PLANNER_TIMEOUT_MS,
      ...(input.signal ? {signal: input.signal} : {}),
    });

    const parsed = llmPlanSchema.safeParse(extractJsonObject(res.text));
    if (!parsed.success) return undefined;

    const allowedSet = new Set(
      input.availableToolNames.map(name => name.replace(/^glowloom_/, '')),
    );
    const steps: TaskPlanStep[] = parsed.data.steps.map(s => ({
      stepId: s.stepId,
      title: s.title,
      kind: s.kind,
      role: s.role,
      domain: s.domain,
      dependsOn: s.dependsOn,
      allowedTools: s.allowedTools.filter(t =>
        allowedSet.has(t.replace(/^glowloom_/, '')),
      ),
      ...(s.allowedTools.length ? {requiresCapability: true} : {}),
      optional: s.optional,
      goal: s.goal,
      status: 'pending',
    }));

    return {
      planId: `plan:${randomUUID().slice(0, 8)}`,
      version: 1,
      replanCount: 0,
      steps,
    };
  }
}
