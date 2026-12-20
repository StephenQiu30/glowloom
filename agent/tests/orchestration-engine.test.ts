import {describe, expect, it, jest} from '@jest/globals';
import {z} from 'zod';
import {publicIntent} from '../src/modules/agent/root-agent.service.js';
import {IntentRouterService} from '../src/modules/orchestration/intent-router.service.js';
import {
  TaskPlannerService,
  validateDagPlan,
} from '../src/modules/orchestration/task-planner.service.js';
import {TaskOrchestratorService} from '../src/modules/orchestration/task-orchestrator.service.js';
import {CriticGateService} from '../src/modules/orchestration/critic-gate.service.js';
import {
  ToolOrchestratorService,
  classifyToolError,
} from '../src/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';
import {observeStepToolExecution} from '../src/modules/tool-calling/step-execution.service.js';
import {mediaPlanningContext} from '../src/modules/session/media-planning.helper.js';
import {selectedDraftKinds} from '../src/modules/delivery/canvas-drafts.helper.js';
import type {
  GatewayTextGenerator,
  IntentClassification,
  TaskPlanSnapshot,
  TaskPlanStep,
} from '../src/modules/orchestration/orchestration.types.js';
import type {PipelineDefinition} from '../src/modules/orchestration/pipelines/pipeline-engine.service.js';

const testIdentity = {
  orgId: '00000000-0000-0000-0000-000000000001',
  projectId: '00000000-0000-0000-0000-000000000002',
  actorId: '00000000-0000-0000-0000-000000000003',
  scopeId: 'project:00000000-0000-0000-0000-000000000002',
};

const makeStep = (overrides: Partial<TaskPlanStep>): TaskPlanStep => ({
  stepId: 'S1',
  title: '步骤',
  kind: 'retrieve',
  role: 'producer',
  domain: 'knowledge_research',
  dependsOn: [],
  allowedTools: [],
  optional: false,
  goal: '执行目标',
  status: 'pending',
  ...overrides,
});

describe('IntentRouterService (Design 56 §4.1)', () => {
  it.each([
    '生成一张车站图',
    '复查刚才生成的那张图，把雨天改成晴天，再生成一张图',
    '生成2幅车站夜景图',
  ])('recognizes a counted illustration request: %s', goal => {
    expect(new IntentRouterService().classifyByRules(goal).primaryDomain).toBe(
      'media_generation',
    );
  });
  it.each(['生成一张图表', '生成一张图文卡片', '复查刚才生成的那张图'])(
    'does not infer image production from %s',
    goal => {
      expect(
        new IntentRouterService().classifyByRules(goal).primaryDomain,
      ).not.toBe('media_generation');
    },
  );
  it('recognizes a request to prepare a generation list without inferring a purchase', () => {
    expect(
      new IntentRouterService().classifyByRules('为两集分别准备生成清单')
        .primaryDomain,
    ).toBe('media_generation');
  });

  it('routes synopsis writing without an auxiliary model dispatch', async () => {
    const generateText = jest.fn<GatewayTextGenerator['generateText']>();
    const res = await new IntentRouterService({generateText}).classify({
      goal: '请为一部短片写两句梗概，主角叫林舟，道具是一只靛蓝色纸船。不要生成媒体，不要修改项目。',
      identity: testIdentity,
      modelKey: 'test',
    });
    expect(res.primaryDomain).toBe('script_creation');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('prioritizes explicit Skill or domain contract above heuristic rules', async () => {
    const generateTextMock = jest.fn<GatewayTextGenerator['generateText']>();
    const gateway: GatewayTextGenerator = {
      generateText: generateTextMock,
    };
    const router = new IntentRouterService(gateway);

    const res = await router.classify({
      goal: '你好，介绍一下三幕结构',
      explicitSkillNames: ['script-review-builtin'],
      identity: testIdentity,
      modelKey: 'gpt-4o-mini',
    });

    expect(res.source).toBe('explicit');
    expect(res.complexity).toBe('tool_loop');
    expect(res.confidence).toBe(1);
    expect(res.recommendedSkills).toEqual(['script-review-builtin']);
    expect(gateway.generateText).not.toHaveBeenCalled();
  });

  it('routes pure conceptual Q&A directly without planning or LLM fallback', async () => {
    const generateTextMock = jest.fn<GatewayTextGenerator['generateText']>();
    const gateway: GatewayTextGenerator = {
      generateText: generateTextMock,
    };
    const router = new IntentRouterService(gateway);

    const res = await router.classify({
      goal: '什么是镜头语言和景别切换原则？',
      identity: testIdentity,
      modelKey: 'gpt-4o-mini',
    });

    expect(res.primaryDomain).toBe('qa_chat');
    expect(res.complexity).toBe('direct');
    expect(res.source).toBe('rule');
    expect(res.needsClarification).toBe(false);
    expect(gateway.generateText).not.toHaveBeenCalled();
  });

  it('routes multi-domain composite workflows to planned_dag', async () => {
    const router = new IntentRouterService();

    const res = await router.classify({
      goal: '先核查第1集和第2集的伏笔矛盾，再把线索整理成关系板画到画布上',
    });

    expect(res.primaryDomain).toBe('composite_workflow');
    expect(res.complexity).toBe('planned_dag');
    expect(res.secondaryDomains).toEqual(
      expect.arrayContaining(['knowledge_research', 'canvas_design']),
    );
    expect(res.needsClarification).toBe(false);
  });

  it('flags targetless ambiguous write requests for clarification when ungrounded', async () => {
    const router = new IntentRouterService();

    const ungrounded = await router.classify({
      goal: '帮我把那一段重写一下',
      hasSelectionContext: false,
      hasRecentHistory: false,
    });
    expect(ungrounded.needsClarification).toBe(true);
    expect(ungrounded.missingSlots).toContain('target_object');
    expect(ungrounded.clarificationQuestion).toBeTruthy();

    const grounded = await router.classify({
      goal: '帮我把那一段重写一下',
      hasSelectionContext: true,
    });
    expect(grounded.needsClarification).toBe(false);
  });

  it('falls back to lightweight gateway LLM on low-confidence input and gracefully recovers on timeout', async () => {
    const generateTextMock = jest
      .fn<GatewayTextGenerator['generateText']>()
      .mockResolvedValueOnce({
        text: JSON.stringify({
          primaryDomain: 'knowledge_research',
          secondaryDomains: [],
          complexity: 'tool_loop',
          confidence: 0.87,
          needsClarification: false,
          missingSlots: [],
          rationale: 'user asks about character backstory',
        }),
      });
    const gateway: GatewayTextGenerator = {
      generateText: generateTextMock,
    };
    const router = new IntentRouterService(gateway);

    const llmClassified = await router.classify({
      goal: '林雪和周明之间到底藏了什么秘密',
      identity: testIdentity,
      modelKey: 'gpt-4o-mini',
    });
    expect(llmClassified.source).toBe('llm');
    expect(llmClassified.primaryDomain).toBe('knowledge_research');
    expect(llmClassified.complexity).toBe('tool_loop');

    // Timeout / rejection falls back cleanly to rule result without crashing.
    generateTextMock.mockRejectedValueOnce(new Error('gateway timeout'));
    const fallback = await router.classify({
      goal: '林雪和周明之间到底藏了什么秘密',
      identity: testIdentity,
      modelKey: 'gpt-4o-mini',
    });
    expect(fallback.source).toBe('rule');
    expect(fallback.primaryDomain).toBe('qa_chat');
  });

  it('recommends only matching authorized Skills without a model', async () => {
    const router = new IntentRouterService();

    const res = await router.classify({
      goal: '核查第3集的连戏伏笔',
      identity: testIdentity,
      availableSkills: [
        {
          skillId: 'continuity-audit',
          name: 'continuity-audit',
          title: '连戏核查',
          description: '核查剧本伏笔与前后连戏冲突',
          version: '1.0.0',
        },
      ],
    });

    expect(res.recommendedSkills).toEqual(['continuity-audit']);
    const pin = {name: 'continuity-audit', digest: 'f'.repeat(64)};
    expect(publicIntent(res, [pin]).recommended_pins).toEqual([pin]);
    expect(publicIntent(res, []).recommended_pins).toBeUndefined();
    expect(
      publicIntent({...res, source: 'explicit'}, [pin]).recommended_pins,
    ).toBeUndefined();
  });

  it('routes natural Chinese video & image-to-video phrasing to media_generation (Design 57)', async () => {
    const router = new IntentRouterService();

    const shotVideo = await router.classify({
      goal: '帮我把镜头1生成5秒视频，镜头缓慢推近',
    });
    expect(shotVideo.primaryDomain).toBe('media_generation');
    expect(shotVideo.complexity).toBe('tool_loop');

    const i2v = await router.classify({
      goal: '用这张首尾帧图生视频，做成一段动态视频',
      hasMediaPins: true,
    });
    expect(i2v.primaryDomain).toBe('media_generation');
    expect(i2v.complexity).toBe('tool_loop');

    const storyboardShot = await router.classify({
      goal: '生成一张分镜',
    });
    expect(storyboardShot.primaryDomain).toBe('media_generation');
    expect(storyboardShot.secondaryDomains).toContain('script_creation');
    expect(storyboardShot.complexity).toBe('tool_loop');
    const pruned = new ToolOrchestratorService().pruneToolsForIntent(
      {
        glowloom_operation_propose: {execute: async () => ({})},
        glowloom_operation_batch_propose: {execute: async () => ({})},
      },
      storyboardShot,
    );
    expect(Object.keys(pruned.tools)).toEqual([
      'glowloom_operation_propose',
      'glowloom_operation_batch_propose',
    ]);

    const storyboardSheet = await router.classify({
      goal: '生成分镜表',
    });
    expect(storyboardSheet.primaryDomain).toBe('script_creation');
  });
});

describe('ToolOrchestratorService (Design 56 §4.2)', () => {
  const orchestrator = new ToolOrchestratorService();

  const makeTool = (
    effect: 'read' | 'write',
    execute: (args: unknown) => Promise<unknown>,
  ) => ({
    mcp: {_meta: {effect}},
    execute,
  });

  it('prunes tools strictly within authorized set by intent domain and step allowlist', () => {
    const authorized = {
      glowloom_search_project_evidence: makeTool('read', async () => ({})),
      glowloom_canvas_inspect: makeTool('read', async () => ({})),
      glowloom_canvas_create_scene: makeTool('write', async () => ({})),
      glowloom_operation_propose: makeTool('write', async () => ({})),
      remember_user_preference: makeTool('write', async () => ({})),
    };

    const canvasIntent: IntentClassification = {
      primaryDomain: 'canvas_design',
      secondaryDomains: [],
      complexity: 'tool_loop',
      confidence: 0.9,
      source: 'rule',
      recommendedSkills: [],
      needsClarification: false,
      missingSlots: [],
      rationale: 'canvas',
    };
    const prunedCanvas = orchestrator.pruneToolsForIntent(
      authorized,
      canvasIntent,
    );
    expect(Object.keys(prunedCanvas.tools)).toEqual(
      expect.arrayContaining([
        'glowloom_canvas_inspect',
        'glowloom_canvas_create_scene',
        'glowloom_search_project_evidence',
        'remember_user_preference',
      ]),
    );
    expect(prunedCanvas.tools).not.toHaveProperty('glowloom_operation_propose');
    expect(prunedCanvas.prunedCount).toBe(1);

    // Step allowlist cannot expand beyond authorized tools.
    const stepPruned = orchestrator.pruneToolsForIntent(
      authorized,
      canvasIntent,
      ['canvas_inspect', 'non_existent_admin_tool'],
    );
    expect(Object.keys(stepPruned.tools)).toEqual(['glowloom_canvas_inspect']);
  });

  it('retries read-only tools on transient errors up to maxReadRetries, but never retries write tools', async () => {
    let readCalls = 0;
    let writeCalls = 0;
    const telemetry: Array<{
      toolName: string;
      retryCount: number;
      ok: boolean;
    }> = [];

    const supervised = orchestrator.superviseToolset(
      {
        search_docs: makeTool('read', async () => {
          readCalls += 1;
          if (readCalls < 3) {
            throw new Error('503 temporarily unavailable');
          }
          return {items: ['ok']};
        }),
        create_scene: makeTool('write', async () => {
          writeCalls += 1;
          throw new Error('503 temporarily unavailable');
        }),
      },
      {
        maxReadRetries: 2,
        baseRetryDelayMs: 0,
        onTelemetry: ev => telemetry.push(ev),
      },
    );

    const readOut = await supervised.search_docs.execute({});
    expect(readOut).toEqual({items: ['ok']});
    expect(readCalls).toBe(3);

    await expect(supervised.create_scene.execute({})).rejects.toThrow(
      '503 temporarily unavailable',
    );
    expect(writeCalls).toBe(1);
    expect(telemetry).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolName: 'search_docs',
          retryCount: 2,
          ok: true,
        }),
        expect.objectContaining({
          toolName: 'create_scene',
          retryCount: 0,
          ok: false,
        }),
      ]),
    );
  });

  it.each([
    ['mcp__film__lookup', 'read', {}, 1],
    ['mcp__film__lookup', 'read', {replay: 'safe'}, 3],
    ['lookup', 'read', {replay: 'unsafe'}, 1],
    [
      'lookup',
      'read',
      {'glowloom.dev/capability': {effect: 'read', replay: 'unsafe'}},
      1,
    ],
    [
      'lookup',
      'read',
      {'glowloom.dev/capability': {effect: 'read', replay: 'idempotent'}},
      3,
    ],
    ['unknown', undefined, {}, 1],
    ['operation_confirm', 'read', {}, 1],
    ['save', 'write', {replay: 'safe'}, 1],
    ['submit', 'billable', {replay: 'safe'}, 1],
  ] as const)(
    'bounds %s (%s, %j) to %i attempts',
    async (name, effect, meta, count) => {
      const execute = jest.fn(async () => {
        throw new Error('timeout');
      });
      const tools = orchestrator.superviseToolset(
        {[name]: {mcp: {_meta: {effect, ...meta}}, execute}},
        {baseRetryDelayMs: 0},
      );
      await expect(tools[name]!.execute()).rejects.toThrow('timeout');
      expect(execute).toHaveBeenCalledTimes(count);
    },
  );
  it('never repeats a successful call if telemetry fails', async () => {
    const execute = jest.fn(async () => ({items: ['ok']}));
    const {read} = orchestrator.superviseToolset(
      {read: {mcp: {_meta: {effect: 'read'}}, execute}},
      {
        baseRetryDelayMs: 0,
        onTelemetry: () => {
          throw new Error('telemetry timeout');
        },
      },
    );
    await expect(read.execute()).resolves.toEqual({items: ['ok']});
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('cancels retry backoff without issuing the next read', async () => {
    const controller = new AbortController();
    const execute = jest.fn<
      (input: unknown, context: unknown) => Promise<never>
    >(async () => {
      setTimeout(() => controller.abort(), 5);
      throw new Error('timeout');
    });
    const {read} = orchestrator.superviseToolset(
      {read: {mcp: {_meta: {effect: 'read'}}, execute}},
      {baseRetryDelayMs: 30},
    );
    await expect(
      read.execute({}, {abortSignal: controller.signal}),
    ).rejects.toMatchObject({name: 'AbortError'});
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('converts Zod validation errors into structured self-repair feedback instead of crashing', async () => {
    const schema = z.object({episode_id: z.string().uuid()});
    const supervised = orchestrator.superviseToolset({
      read_episode: makeTool('read', async args => schema.parse(args)),
    });

    const out = (await supervised.read_episode.execute({
      episode_id: 'not-a-uuid',
    })) as Record<string, unknown>;

    expect(out.status).toBe('validation_error');
    expect(out.retryable).toBe(true);
    expect(out.tool).toBe('read_episode');
    expect(String(out.error)).toContain('episode_id');
    expect(classifyToolError(new Error('revision_conflict'))).toBe(
      'conflict_error',
    );
  });

  it('retains catalog_models, operation_task, canvas_inspect, and script_workspace in real MCP matrix & blocks shot_delivery (Design 57)', () => {
    const allMcpTools = {
      glowloom_catalog_models: makeTool('read', async () => ({})),
      glowloom_operation_quote: makeTool('write', async () => ({})),
      glowloom_operation_propose: makeTool('write', async () => ({})),
      glowloom_operation_batch_quote: makeTool('write', async () => ({})),
      glowloom_operation_batch_propose: makeTool('write', async () => ({})),
      glowloom_operation_confirm: makeTool('write', async () => ({})),
      glowloom_operation_task: makeTool('read', async () => ({})),
      glowloom_media_list: makeTool('read', async () => ({})),
      glowloom_media_export_create: makeTool('write', async () => ({})),
      glowloom_script_workspace: makeTool('read', async () => ({})),
      glowloom_script_sources: makeTool('read', async () => ({})),
      glowloom_bible_change: makeTool('write', async () => ({})),
      glowloom_shot_delivery_propose: makeTool('write', async () => ({})),
      glowloom_shot_delivery_create: makeTool('write', async () => ({})),
      canvas_inspect: makeTool('read', async () => ({})),
    };

    const mediaIntent: IntentClassification = {
      primaryDomain: 'media_generation',
      secondaryDomains: [],
      complexity: 'tool_loop',
      confidence: 0.9,
      source: 'rule',
      recommendedSkills: [],
      needsClarification: false,
      missingSlots: [],
      rationale: 'media',
    };
    const mediaPruned = orchestrator.pruneToolsForIntent(
      allMcpTools,
      mediaIntent,
    );
    expect(Object.keys(mediaPruned.tools)).toEqual(
      expect.arrayContaining([
        'glowloom_catalog_models',
        'glowloom_operation_quote',
        'glowloom_operation_propose',
        'glowloom_operation_batch_quote',
        'glowloom_operation_batch_propose',
        'glowloom_operation_task',
        'glowloom_media_list',
        'glowloom_media_export_create',
        'canvas_inspect',
      ]),
    );

    const researchIntent: IntentClassification = {
      ...mediaIntent,
      primaryDomain: 'knowledge_research',
    };
    const researchPruned = orchestrator.pruneToolsForIntent(
      allMcpTools,
      researchIntent,
    );
    expect(Object.keys(researchPruned.tools)).toEqual(
      expect.arrayContaining([
        'glowloom_script_workspace',
        'glowloom_script_sources',
        'canvas_inspect',
      ]),
    );

    // ToolPolicyService blocks operation_confirm and unintegrated shot_delivery tools.
    const policy = new ToolPolicyService();
    const roleFiltered = policy.filterTools(
      {
        glowloom_catalog_models: {
          mcp: {_meta: {roles: ['producer'], effect: 'read' as const}},
        },
        glowloom_operation_confirm: {
          mcp: {_meta: {roles: ['producer'], effect: 'write' as const}},
        },
        glowloom_shot_delivery_propose: {
          mcp: {_meta: {roles: ['producer'], effect: 'write' as const}},
        },
        glowloom_shot_delivery_create: {
          mcp: {_meta: {roles: ['producer'], effect: 'write' as const}},
        },
      },
      {role: 'producer'},
    );
    expect(Object.keys(roleFiltered)).toEqual(['glowloom_catalog_models']);

    expect(
      policy.filterTools(roleFiltered, {role: 'producer', declaredTools: []}),
    ).toEqual({});

    // mediaPlanningContext provides media_inputs guidance for empty media_preferences object.
    const guidance = mediaPlanningContext({}, [
      'glowloom_catalog_models',
      'glowloom_operation_quote',
    ]);
    expect(guidance).toContain('catalog_models');
    expect(guidance).toContain('media_inputs');
    expect(guidance).toContain('image2video');

    // Builtin storyboard skill keeps 'shot' draft kind when pinned to a private canvas.
    const fakeDigest = 'a'.repeat(64);
    const draftKinds = selectedDraftKinds(
      {
        builtin_skills: [{name: 'short-drama-storyboard', digest: fakeDigest}],
      },
      [
        {
          name: 'short-drama-storyboard',
          description: 'storyboard',
          instructions: 'markdown',
          allowedTools: [],
          digest: fakeDigest,
          tree: {entries: {}},
          blobs: [],
        },
      ],
    );
    expect([...draftKinds]).toEqual(['shot']);
  });
});

describe('TaskPlannerService & TaskOrchestratorService (Design 56 §4.3)', () => {
  const planner = new TaskPlannerService();
  const orchestrator = new TaskOrchestratorService(planner);

  it('rejects cyclic DAGs via Kahn topological validation and converts static PipelineDefinition', () => {
    const cyclic = validateDagPlan([
      makeStep({stepId: 'S1', dependsOn: ['S2']}),
      makeStep({stepId: 'S2', dependsOn: ['S1']}),
    ]);
    expect(cyclic.valid).toBe(false);
    expect(cyclic.reason).toContain('Cycle');

    const staticPipeline: PipelineDefinition = {
      id: 'pipe-demo',
      version: '1.0.0',
      description: '测试静态管线',
      defaultAspectRatio: '9:16',
      stages: [
        {
          id: 'st-1',
          name: '编剧分场',
          role: 'scriptwriter',
          skill: 'script-outline',
          maxReviewRounds: 1,
        },
        {
          id: 'st-2',
          name: '视觉生成审批',
          role: 'production',
          skill: 'shot-media',
          maxReviewRounds: 1,
          approvalGate: {
            required: true,
            stageKey: 'visual-gen',
            quoteTool: 'operation_quote',
          },
        },
      ],
    };

    const converted = planner.fromPipelineDefinition(
      staticPipeline,
      '制作第一集分镜',
      ['operation_quote'],
    );
    expect(converted.steps).toHaveLength(2);
    expect(converted.steps[0]?.dependsOn).toEqual([]);
    expect(converted.steps[1]?.dependsOn).toEqual(['S1']);
    expect(converted.steps[1]?.kind).toBe('approval');
    expect(converted.steps[1]?.allowedTools).toEqual(['operation_quote']);
  });

  it('executes independent read steps in parallel and write steps sequentially', async () => {
    const plan: TaskPlanSnapshot = {
      planId: 'plan:par',
      version: 1,
      replanCount: 0,
      steps: [
        makeStep({stepId: 'S1', title: '读证据A', kind: 'retrieve'}),
        makeStep({stepId: 'S2', title: '读证据B', kind: 'review'}),
        makeStep({
          stepId: 'S3',
          title: '写画布1',
          kind: 'tool',
          dependsOn: ['S1', 'S2'],
        }),
        makeStep({
          stepId: 'S4',
          title: '写画布2',
          kind: 'tool',
          dependsOn: ['S1', 'S2'],
        }),
      ],
    };

    let activeReads = 0;
    let maxConcurrentReads = 0;
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    let upstreamSeenByS3 = 0;

    const result = await orchestrator.executePlan({
      plan,
      isReadOnlyStep: step => step.stepId === 'S1' || step.stepId === 'S2',
      goal: '核查并绘制画布',
      availableToolNames: ['canvas_create_scene'],
      signal: new AbortController().signal,
      runStep: async ({step, upstreamSummaries}) => {
        if (step.kind === 'retrieve' || step.kind === 'review') {
          activeReads += 1;
          maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
          await new Promise(r => setTimeout(r, 25));
          activeReads -= 1;
          return {text: `${step.title} 结论`};
        }
        if (step.stepId === 'S3') upstreamSeenByS3 = upstreamSummaries.length;
        activeWrites += 1;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
        await new Promise(r => setTimeout(r, 15));
        activeWrites -= 1;
        return {text: `${step.title} 已落盘`};
      },
    });

    expect(result.status).toBe('completed');
    expect(maxConcurrentReads).toBe(2);
    expect(maxConcurrentWrites).toBe(1);
    expect(upstreamSeenByS3).toBe(2);
  });

  it('skips optional step failures and triggers bounded 1x local replan on required step failure', async () => {
    const plan: TaskPlanSnapshot = {
      planId: 'plan:recover',
      version: 1,
      replanCount: 0,
      steps: [
        makeStep({stepId: 'S1', title: '首步核查', kind: 'retrieve'}),
        makeStep({
          stepId: 'S2',
          title: '可选读取偏好',
          kind: 'tool',
          dependsOn: ['S1'],
          optional: true,
        }),
        makeStep({
          stepId: 'S3',
          title: '必需读取画布',
          kind: 'tool',
          dependsOn: ['S1'],
          optional: false,
        }),
      ],
    };

    const planUpdates: number[] = [];
    const result = await orchestrator.executePlan({
      plan,
      goal: '核查画布',
      isReadOnlyStep: () => true,
      availableToolNames: ['read_project_evidence'],
      signal: new AbortController().signal,
      onPlanUpdated: p => {
        planUpdates.push(p.version);
      },
      runStep: async ({step}) => {
        if (step.stepId === 'S1') return {text: '已核查证据 [E1]'};
        if (step.stepId === 'S2') throw new Error('pref_read_timeout');
        if (step.stepId === 'S3') throw new Error('canvas_locked');
        return {text: '降级替代完成并保留建议方案'};
      },
    });

    expect(planUpdates).toEqual([2]);
    expect(result.plan.replanCount).toBe(1);
    expect(result.stepOutputs.map(o => o.stepId)).toEqual(['S1', 'R2']);
    expect(result.gaps.length).toBeGreaterThanOrEqual(2);
  });

  const chain = {
    plan: {
      planId: 'chain',
      version: 1,
      replanCount: 0,
      steps: ['A', 'B', 'C'].map((stepId, i) =>
        makeStep({
          stepId,
          title: stepId,
          dependsOn: i ? ['ABC'[i - 1]!] : [],
        }),
      ),
    },
    goal: '核查',
    availableToolNames: ['canvas_inspect'],
    signal: new AbortController().signal,
    isReadOnlyStep: () => true,
  };

  it('blocks downstream calls when restored steps only have a display summary', async () => {
    const calls: string[] = [];
    const result = await orchestrator.executePlan({
      ...chain,
      plan: {
        ...chain.plan,
        steps: chain.plan.steps.map(step =>
          step.stepId === 'A'
            ? {...step, status: 'completed' as const, outputSummary: 'preview'}
            : step,
        ),
      },
      isReadOnlyStep: () => false,
      runStep: async ({step}) => {
        calls.push(step.stepId);
        return {text: 'wrong'};
      },
    });
    expect(calls).toEqual([]);
    expect(result.status).toBe('failed');
    expect(result.gaps.join(' ')).toContain('A');
  });

  it('reuses only a verified original output and does not repeat its step', async () => {
    const calls: string[] = [];
    const result = await orchestrator.executePlan({
      ...chain,
      plan: {
        ...chain.plan,
        steps: chain.plan.steps.map(step =>
          step.stepId === 'A'
            ? {...step, status: 'completed' as const, outputSummary: 'preview'}
            : step,
        ),
      },
      loadConfirmedOutput: async (
        planId: string,
        version: number,
        stepId: string,
      ) =>
        planId === 'chain' && version === 1 && stepId === 'A'
          ? 'verified'
          : undefined,
      runStep: async ({step, upstreamSummaries}) => {
        calls.push(step.stepId);
        return {text: upstreamSummaries[0]?.summary ?? 'missing'};
      },
    });
    expect(calls).toEqual(['B', 'C']);
    expect(result.stepOutputs.at(-1)?.text).toBe('verified');
    expect(result.status).toBe('completed');
  });

  it('does not replan an executed step when its progress cannot be committed', async () => {
    const calls: string[] = [];
    await expect(
      orchestrator.executePlan({
        ...chain,
        onStepUpdated: async (_, step) => {
          if (step.status === 'completed') throw new Error('storage_offline');
        },
        runStep: async ({step}) => {
          calls.push(step.stepId);
          return {text: 'verified'};
        },
      }),
    ).rejects.toThrow('storage_offline');
    expect(calls).toEqual(['A']);
  });

  it('preserves pending dependencies and capability bounds after recovery', async () => {
    const result = await orchestrator.executePlan({
      ...chain,
      runStep: async ({step, upstreamSummaries}) => {
        if (step.stepId === 'A') throw new Error('offline');
        return {text: upstreamSummaries[0]?.stepId ?? 'fallback'};
      },
    });
    expect(result.stepOutputs.at(-1)?.text).toBe('B');
    expect(result.plan.steps[0]?.allowedTools).toEqual([]);
    expect(result.status).toBe('partial');
  });

  it('does not authorize a write through an intermediate read after recovery', async () => {
    const executed: string[] = [];
    const result = await orchestrator.executePlan({
      ...chain,
      isReadOnlyStep: step => step.stepId !== 'C',
      runStep: async ({step}) => {
        executed.push(step.stepId);
        if (step.stepId === 'A') throw new Error('offline');
        return {text: 'fallback'};
      },
    });
    expect(executed).toEqual(['A', 'R2', 'B']);
    expect(result.plan.steps.at(-1)?.errorCode).toBe(
      'upstream_evidence_incomplete',
    );
    expect(result.status).toBe('partial');
  });

  it('does not execute independent work while approval is pending', async () => {
    const steps = chain.plan.steps.map((step, i) =>
      i === 2 ? {...step, status: 'waiting_approval' as const} : step,
    );
    const runStep = jest.fn(async () => ({text: 'unexpected'}));
    const result = await orchestrator.executePlan({
      ...chain,
      plan: {...chain.plan, steps},
      runStep,
    });
    expect(result.status).toBe('waiting_approval');
    expect(runStep).not.toHaveBeenCalled();
  });

  it('never retries an unclassified tool or an approval as a summary', async () => {
    for (const kind of ['tool', 'approval'] as const) {
      const result = await orchestrator.executePlan({
        ...chain,
        isReadOnlyStep: () => kind === 'approval',
        plan: {...chain.plan, steps: [makeStep({kind, optional: true})]},
        runStep: async () => {
          throw new Error('timeout');
        },
      });
      expect(result.status).toBe('failed');
      expect(result.plan.replanCount).toBe(0);
    }
  });

  it('retains both failed parallel branches and blocks their consumer', async () => {
    const steps = chain.plan.steps.map((step, i) => ({
      ...step,
      dependsOn: i === 2 ? ['A', 'B'] : [],
    }));
    const result = await orchestrator.executePlan({
      ...chain,
      plan: {...chain.plan, steps},
      runStep: async ({step}) => {
        if (['A', 'B'].includes(step.stepId)) throw new Error('offline');
        return {text: 'unexpected'};
      },
    });
    expect(result.status).toBe('failed');
    expect(result.gaps).toHaveLength(2);
    expect(result.plan.steps.map(s => s.status)).toEqual([
      'failed',
      'failed',
      'pending',
    ]);
  });

  it('rejects truncated output before releasing dependents', async () => {
    const result = await orchestrator.executePlan({
      ...chain,
      mayRecoverStep: () => false,
      runStep: async () => ({text: 'partial', truncated: true}),
    });
    expect(result.status).toBe('failed');
    expect(result.stepOutputs).toEqual([]);
  });

  it('suspends gracefully when a step signals waitingApproval', async () => {
    const plan: TaskPlanSnapshot = {
      planId: 'plan:hitl',
      version: 1,
      replanCount: 0,
      steps: [
        makeStep({stepId: 'S1', title: '检索设定', kind: 'retrieve'}),
        makeStep({
          stepId: 'S2',
          title: '提交生图提案',
          kind: 'approval',
          dependsOn: ['S1'],
        }),
        makeStep({
          stepId: 'S3',
          title: '后置整理',
          kind: 'tool',
          dependsOn: ['S2'],
        }),
      ],
    };

    const executed: string[] = [];
    const result = await orchestrator.executePlan({
      plan,
      goal: '生成封面图',
      availableToolNames: [],
      signal: new AbortController().signal,
      runStep: async ({step}) => {
        executed.push(step.stepId);
        if (step.stepId === 'S2') {
          return {text: '已生成报价，等待确认', waitingApproval: true};
        }
        return {text: '完成'};
      },
    });

    expect(result.status).toBe('waiting_approval');
    expect(executed).toEqual(['S1', 'S2']);
    expect(result.plan.steps[1]?.status).toBe('waiting_approval');
    expect(result.plan.steps[2]?.status).toBe('pending');
  });
});

describe('CriticGateService (Design 56 §4.4)', () => {
  it('strips fabricated citations and appends honest incomplete-step disclosure', async () => {
    const critic = new CriticGateService();
    const res = await critic.verify({
      draftReply: '第1集确认主角持有钥匙 [E1]，并提到隐藏密室 [E99]。',
      goal: '核查钥匙与密室线索',
      allowedCitations: ['E1'],
      plan: {
        planId: 'plan:1',
        version: 1,
        replanCount: 0,
        steps: [
          {
            stepId: 'S1',
            title: '核查剧本',
            kind: 'retrieve',
            role: 'continuity_reviewer',
            domain: 'knowledge_research',
            dependsOn: [],
            allowedTools: [],
            optional: false,
            goal: '核查',
            status: 'completed',
          },
          {
            stepId: 'S2',
            title: '写入画布',
            kind: 'tool',
            role: 'producer',
            domain: 'canvas_design',
            dependsOn: ['S1'],
            allowedTools: [],
            optional: true,
            goal: '写入',
            status: 'skipped',
            errorCode: 'canvas_unavailable',
          },
        ],
      },
    });

    expect(res.adjusted).toBe(true);
    expect(res.fabricatedCitations).toEqual(['E99']);
    expect(res.text).toContain('[E1]');
    expect(res.text).not.toContain('[E99]');
    expect(res.text).toContain('写入画布');
    expect(res.text).toContain('已跳过');
  });

  it('applies L3 constraint revision when gateway detects violation and passes through safely on timeout', async () => {
    const generateTextMock = jest
      .fn<GatewayTextGenerator['generateText']>()
      .mockResolvedValueOnce({
        text: '已按现代都市写实风格修正全部对白与场景描述，保留核心证据 [E1] 并去除超自然元素。',
      });
    const gateway: GatewayTextGenerator = {
      generateText: generateTextMock,
    };
    const critic = new CriticGateService(gateway);

    const revised = await critic.verify({
      draftReply: '主角施展魔法打开传送门 [E1]。',
      goal: '改写开场',
      allowedCitations: ['E1'],
      confirmedConstraints: ['现代都市写实题材，禁止出现超自然魔法'],
      plan: {
        planId: 'plan:2',
        version: 1,
        replanCount: 0,
        steps: [],
      },
      identity: testIdentity,
      modelKey: 'gpt-4o-mini',
    });

    expect(revised.adjusted).toBe(true);
    expect(revised.notes).toContain('critic_constraint_revision');
    expect(revised.text).toContain('现代都市写实');

    // Safe pass-through on timeout.
    generateTextMock.mockRejectedValueOnce(new Error('critic timeout'));
    const passthrough = await critic.verify({
      draftReply: '保留原稿输出 [E1]。',
      goal: '改写开场',
      allowedCitations: ['E1'],
      confirmedConstraints: ['写实风格'],
      plan: {planId: 'plan:3', version: 1, replanCount: 0, steps: []},
      identity: testIdentity,
      modelKey: 'gpt-4o-mini',
    });
    expect(passthrough.adjusted).toBe(false);
    expect(passthrough.text).toBe('保留原稿输出 [E1]。');
  });
});

describe('explicit step capabilities', () => {
  it('keeps empty or no-longer-available allowlists empty', () => {
    const service = new ToolOrchestratorService();
    const intent: IntentClassification = {
      primaryDomain: 'composite_workflow',
      secondaryDomains: [],
      complexity: 'planned_dag',
      confidence: 1,
      source: 'explicit',
      recommendedSkills: [],
      needsClarification: false,
      missingSlots: [],
      rationale: '',
    };
    const tools = {project_read: {}};
    expect(service.pruneToolsForIntent(tools, intent, []).tools).toEqual({});
    expect(
      service.pruneToolsForIntent(tools, intent, ['retired_reader']).tools,
    ).toEqual({});
    expect(service.pruneToolsForIntent(tools, intent).tools).toEqual(tools);
  });
});

describe('plan write completion', () => {
  it('requires a confirmed tool receipt and stops an unconfirmed write branch', async () => {
    const makeWrite = (result: unknown) => ({
      mcp: {_meta: {effect: 'write'}},
      execute: async () => result,
    });
    const pending = observeStepToolExecution({
      canvas_patch_nodes: makeWrite({isError: true}),
    });
    expect(() => pending.requireConfirmedWrites()).toThrow(
      'write_receipt_unconfirmed',
    );

    for (const structuredContent of [
      {canvas_id: ' ', revision: 2},
      {canvas_id: 'canvas', revision: -1},
      {canvas_id: 'canvas', operation_id: ''},
    ]) {
      const invalid = observeStepToolExecution({
        canvas_patch_nodes: makeWrite({structuredContent}),
      });
      await (
        invalid.tools.canvas_patch_nodes as ReturnType<typeof makeWrite>
      ).execute();
      expect(() => invalid.requireConfirmedWrites()).toThrow(
        'write_receipt_unconfirmed',
      );
    }
    const completed = observeStepToolExecution({
      canvas_patch_nodes: makeWrite({
        structuredContent: {canvas_id: 'canvas', revision: 2},
      }),
    });
    const writer = completed.tools.canvas_patch_nodes as {
      execute: (args: unknown) => Promise<unknown>;
    };
    await writer.execute({});
    expect(() => completed.requireConfirmedWrites()).not.toThrow();

    const planner = new TaskPlannerService();
    const scheduler = new TaskOrchestratorService(planner);
    const executed: string[] = [];
    const plan: TaskPlanSnapshot = {
      planId: 'plan:write-receipt',
      version: 1,
      replanCount: 0,
      steps: [
        makeStep({stepId: 'S1', kind: 'tool', optional: true}),
        makeStep({stepId: 'S2', kind: 'tool', dependsOn: ['S1']}),
      ],
    };
    const result = await scheduler.executePlan({
      plan,
      goal: '修改画布',
      availableToolNames: ['canvas_patch_nodes'],
      signal: new AbortController().signal,
      mayRecoverStep: () => false,
      runStep: async ({step}) => {
        executed.push(step.stepId);
        pending.requireConfirmedWrites();
        return {text: '未确认'};
      },
    });
    expect(result.status).toBe('failed');
    expect(result.plan.replanCount).toBe(0);
    expect(executed).toEqual(['S1']);
  });
});

describe('planned step authorization and evidence', () => {
  it('computes the effective role and skill intersection before classifying a step', () => {
    const tools = {
      glowloom_script_read: {
        mcp: {_meta: {roles: ['script', 'qa'], effect: 'read'}},
      },
      glowloom_script_save: {
        mcp: {_meta: {roles: ['script'], effect: 'write'}},
      },
    };
    const policy = new ToolPolicyService();
    const base = makeStep({
      role: 'scriptwriter',
      kind: 'delegate',
      allowedTools: ['script_read', 'script_save'],
    });
    expect(Object.keys(policy.filterStepTools(tools, base))).toEqual(
      Object.keys(tools),
    );
    expect(policy.filterStepTools(tools, base, [])).toEqual({});
    expect(
      policy.filterStepTools(tools, {...base, role: 'continuity_reviewer'}, [
        'script_save',
      ]),
    ).toEqual({});
    for (const kind of ['review', 'retrieve', 'reason']) {
      expect(
        Object.keys(policy.filterStepTools(tools, {...base, kind})),
      ).toEqual(['glowloom_script_read']);
    }
  });
  it('accepts verified sources only from this retrieval, never candidates or failed calls', async () => {
    async function observe(name: string, result: unknown) {
      const step = observeStepToolExecution({
        [name]: {mcp: {_meta: {effect: 'read'}}, execute: async () => result},
      });
      await (step.tools[name] as {execute(): Promise<unknown>}).execute();
      return step;
    }
    const evidence = {
      status: 'ok',
      citation: 'E1',
      items: [{version: 'v1', excerpt: '原文'}],
    };
    const verified = await observe('read_project_evidence', evidence);
    expect(() => verified.requireEvidence(['E1'])).not.toThrow();
    expect(() => verified.requireEvidence(['E2'])).toThrow(
      'plan_step_evidence_unconfirmed',
    );
    for (const data of [
      {...evidence, items: []},
      {...evidence, isError: true},
      {...evidence, status: 'changed'},
    ]) {
      const invalid = await observe('read_project_evidence', data);
      expect(() => invalid.requireEvidence(['E1'])).toThrow(
        'plan_step_evidence_unconfirmed',
      );
    }
    const candidates = await observe('glowloom_search_project_evidence', {
      status: 'ok',
      citation: 'E1',
    });
    expect(() => candidates.requireEvidence(['E1'])).toThrow(
      'plan_step_evidence_unconfirmed',
    );
    const opened = await observe('glowloom_read_project_evidence', {
      status: 'ok',
      citation: 'E1',
      items: [{version: 'v1', excerpt: '原文'}],
    });
    expect(() => opened.requireEvidence(['E1'])).not.toThrow();
  });
  it('allows text-only suggestions but requires confirmation once a write is attempted', async () => {
    const step = observeStepToolExecution({
      save: {
        mcp: {_meta: {effect: 'write'}},
        execute: async () => ({isError: true}),
      },
    });
    expect(() => step.requireConfirmedWrites(false)).not.toThrow();
    expect(() => step.requireToolResult()).toThrow(
      'plan_step_tool_result_unconfirmed',
    );
    await (step.tools.save as {execute(): Promise<unknown>}).execute();
    expect(() => step.requireConfirmedWrites(false)).toThrow(
      'plan_step_write_receipt_unconfirmed',
    );
  });
});
