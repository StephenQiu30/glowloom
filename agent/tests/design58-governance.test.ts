import {randomUUID} from 'node:crypto';
import {describe, expect, it, jest} from '@jest/globals';
import {
  evaluateMemoryWriteHygiene,
  sanitizeSummaryDecisions,
} from '../src/modules/context/context-memory-hygiene.helper.js';
import {EvalCaptureService} from '../src/modules/evals/eval-capture.service.js';
import {EvalRepository} from '../src/modules/evals/eval.repository.js';
import {EvalRunnerService} from '../src/modules/evals/eval-runner.service.js';
import {GraderRegistryService} from '../src/modules/evals/grader-registry.service.js';
import {HitlCheckpointService} from '../src/modules/hitl/hitl-checkpoint.service.js';
import {HitlPolicyEngineService} from '../src/modules/hitl/hitl-policy.service.js';
import {HitlRepository} from '../src/modules/hitl/hitl.repository.js';
import {IntentRouterService} from '../src/modules/orchestration/intent-router.service.js';
import type {GatewayTextGenerator} from '../src/modules/orchestration/orchestration.types.js';
import {CitationVerifierService} from '../src/modules/rag/citation-verifier.service.js';
import {KnowledgeAuditRepository} from '../src/modules/rag/knowledge-audit.repository.js';
import {RagEvaluatorService} from '../src/modules/rag/rag-evaluator.service.js';
import {StructureAwareChunkerService} from '../src/modules/rag/structure-aware-chunker.service.js';
import {TextCleanerGateService} from '../src/modules/rag/text-cleaner-gate.service.js';
import {ToolOrchestratorService} from '../src/modules/tool-calling/tool-orchestrator.service.js';

describe('Design 58 M1: Unified HITL Kernel (Policy, Interrupts, Checkpoint & Resume)', () => {
  it('enforces Tier 2 hard guardrails across all modes and rejects Tier 2 auto-approval config', async () => {
    const repo = new HitlRepository();
    const policyEngine = new HitlPolicyEngineService(repo);

    await expect(
      policyEngine.savePolicy({
        scopeType: 'global',
        scopeId: 'default',
        mode: 'autonomous',
        requirePlanReviewMinSteps: 3,
        autoApproveToolNames: ['operation_propose'],
        forceInterruptToolNames: [],
        interruptTimeoutSec: 1800,
      }),
    ).rejects.toThrow(/Tier 2 protected tools/);

    const autonomous = await policyEngine.savePolicy({
      scopeType: 'global',
      scopeId: 'default',
      mode: 'autonomous',
      requirePlanReviewMinSteps: 3,
      autoApproveToolNames: ['canvas_create_scene'],
      forceInterruptToolNames: [],
      interruptTimeoutSec: 1800,
    });

    // Tier 2 billable action MUST still interrupt under autonomous mode.
    const tier2 = policyEngine.evaluateGate({
      toolName: 'glowloom_operation_propose',
      effect: 'billable',
      policy: autonomous,
    });
    expect(tier2.decision).toBe('interrupt');
    if (tier2.decision === 'interrupt') {
      expect(tier2.tier).toBe(2);
      expect(tier2.kind).toBe('action_approval');
    }

    // Tier 1 auto-approved reversible write passes.
    const tier1 = policyEngine.evaluateGate({
      toolName: 'canvas_create_scene',
      effect: 'write',
      reversible: true,
      policy: autonomous,
    });
    expect(tier1.decision).toBe('allow');

    // Strict mode requires plan_review on multi-step write plans.
    const strict = await policyEngine.savePolicy({
      scopeType: 'session',
      scopeId: 'sess-strict',
      mode: 'strict',
      requirePlanReviewMinSteps: 3,
      autoApproveToolNames: [],
      forceInterruptToolNames: [],
      interruptTimeoutSec: 1200,
    });
    const planGate = policyEngine.evaluateGate({
      planStepCount: 4,
      hasWriteStepsInPlan: true,
      policy: strict,
    });
    expect(planGate.decision).toBe('interrupt');
    if (planGate.decision === 'interrupt') {
      expect(planGate.kind).toBe('plan_review');
    }
  });

  it('supports idempotent interrupt resolution, edit-and-resume, feedback replan, and metrics rollup', async () => {
    const repo = new HitlRepository();
    const policyEngine = new HitlPolicyEngineService(repo);
    const checkpoints = new HitlCheckpointService(repo, policyEngine);

    const runId = randomUUID();
    const sessionId = randomUUID();
    const orgId = randomUUID();
    const projectId = randomUUID();
    const actorId = randomUUID();

    const interrupt = await checkpoints.openInterrupt({
      runId,
      sessionId,
      orgId,
      projectId,
      actorId,
      kind: 'plan_review',
      title: '审阅 3 步视频生产计划',
      summary: '包含取证、分镜报价与画布写入',
      allowedActions: ['approve', 'edit', 'reject_with_feedback', 'cancel'],
      checkpoint: {
        completedStepIds: ['s1'],
        resumeStepId: 's2',
      },
    });

    const decisionId = randomUUID();
    const waitPromise = checkpoints.waitForResolution(interrupt.id);
    const first = await checkpoints.respondInterrupt(interrupt.id, {
      decisionId,
      action: 'edit',
      data: {
        steps: [
          {stepId: 's1', enabled: true},
          {stepId: 's2', enabled: true, goal: '改用 5 秒竖屏生成'},
          {stepId: 's3', enabled: false},
        ],
      },
    });
    const waited = await waitPromise;
    expect(first.deduplicated).toBe(false);
    expect(waited.resumeDirective.action).toBe('edit');
    expect(waited.resumeDirective.editedSteps).toHaveLength(3);

    // Same decisionId replays idempotently without throwing conflict.
    const replay = await checkpoints.respondInterrupt(interrupt.id, {
      decisionId,
      action: 'edit',
    });
    expect(replay.deduplicated).toBe(true);
    expect(replay.resumeDirective).toEqual(first.resumeDirective);
    const restarted = new HitlCheckpointService(repo, policyEngine);
    await expect(
      restarted.waitForResolution(interrupt.id, AbortSignal.timeout(1000)),
    ).resolves.toMatchObject({
      deduplicated: true,
      resumeDirective: first.resumeDirective,
    });
    for (const change of [
      {action: 'edit' as const, data: {steps: []}},
      {action: 'edit' as const, data: {}},
      {action: 'cancel' as const},
    ]) {
      await expect(
        checkpoints.respondInterrupt(interrupt.id, {decisionId, ...change}),
      ).rejects.toMatchObject({code: 'conflict'});
    }

    // Second interrupt resolved with reject_with_feedback.
    const int2 = await checkpoints.openInterrupt({
      runId,
      sessionId,
      orgId,
      projectId,
      actorId,
      kind: 'action_approval',
      title: '视频生成报价确认',
      allowedActions: ['approve', 'reject_with_feedback', 'cancel'],
    });
    const feedbackRes = await checkpoints.respondInterrupt(int2.id, {
      decisionId: randomUUID(),
      action: 'reject_with_feedback',
      feedback: '预算太高，改用 fast 模型只生成前 2 镜',
    });
    expect(feedbackRes.resumeDirective.action).toBe('reject_with_feedback');
    expect(feedbackRes.resumeDirective.feedback).toContain('fast');

    const metrics = await checkpoints.getMetrics({projectId});
    expect(metrics.total).toBe(2);
    expect(metrics.resolved).toBe(2);
    expect(metrics.editRate).toBe(0.5);
    expect(metrics.feedbackRate).toBe(0.5);
  });
});

describe('Design 58 M2: Knowledge Quality Gate, Structure Chunker & Memory Write Hygiene', () => {
  it('rejects mojibake/empty text before vector spend and preserves exact verbatim offsets with Contextual Headers', async () => {
    const cleaner = new TextCleanerGateService();
    const chunker = new StructureAwareChunkerService(cleaner);
    const auditRepo = new KnowledgeAuditRepository();

    const empty = chunker.analyzeAndChunk({
      sourceTitle: '空文档',
      text: '   \n\t  ',
    });
    expect(empty.status).toBe('rejected');
    expect(empty.failureCode).toBe('empty_text');

    const mojibake = chunker.analyzeAndChunk({
      sourceTitle: '乱码文档',
      text: '正常内容很少\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD',
    });
    expect(mojibake.status).toBe('rejected');
    expect(mojibake.failureCode).toBe('mojibake_ratio_exceeded');

    const markdown = [
      '# 世界观总纲',
      '',
      '## 核心道具',
      '「铜铃」是阿渡家族世代相传的信物，外表斑驳刻有古篆星纹，每当在雨夜摇响时会触发书房暗格机关并显露旧账册的真实位置，也是贯穿前十二集的核心悬疑线索与身份凭证。',
      '',
      '## 关键人物',
      '林晚：表面是安静谨慎的古董修复师，擅长青铜器与古籍装帧修复，实为秘密调查十年前家族失踪案的隐秘追查者，与老陈保持单线联络并在第三集发现暗格密钥。',
    ].join('\n');

    const report = chunker.analyzeAndChunk({
      sourceTitle: '短剧设定集',
      text: markdown,
      maxChunkChars: 260,
    });
    expect(report.status).toBe('passed');
    expect(report.detectedStructure).toBe('markdown');
    expect(report.chunkCount).toBeGreaterThanOrEqual(2);
    expect(report.headingCoverage).toBe(1);
    for (const chunk of report.chunks) {
      // Exact verbatim offset round-trip!
      expect(markdown.slice(chunk.startOffset, chunk.endOffset)).toBe(
        chunk.rawBody,
      );
      expect(chunk.embeddingText).toContain('[短剧设定集');
      expect(chunk.rawBody).not.toContain('[短剧设定集');
    }

    const saved = await auditRepo.recordAudit({
      orgId: randomUUID(),
      projectId: randomUUID(),
      sourceId: randomUUID(),
      sourceKind: 'text_document',
      sourceTitle: '短剧设定集',
      sourceVersion: 'v1',
      report,
      reusedVectorCount: 1,
      durationMs: 12,
    });
    expect(saved.status).toBe('passed');
    const summaries = await auditRepo.getProjectSummaries();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.totalChunks).toBe(report.chunkCount);
  });

  it('filters tentative speculation and duplicates in memory write hygiene', () => {
    expect(
      evaluateMemoryWriteHygiene('也许可以先把主角名字改成阿青，先随便聊聊')
        .allowed,
    ).toBe(false);
    expect(
      evaluateMemoryWriteHygiene('已确认全剧统一采用 9:16 竖屏电影感色调')
        .allowed,
    ).toBe(true);
    expect(
      sanitizeSummaryDecisions([
        '已确认开场采用雨夜书房近景',
        '已确认开场采用雨夜书房近景',
        '也许可以加一段回忆杀脑暴草稿',
      ]),
    ).toEqual(['已确认开场采用雨夜书房近景']);
  });
});

describe('Design 58 M3: Dynamic Zero-Hardcoded Evals Engine', () => {
  it('runs DB-backed dynamic datasets, suites, thresholds, baseline diffs, and LLM judge without static JSON files', async () => {
    const evalRepo = new EvalRepository();
    const cleaner = new TextCleanerGateService();
    const chunker = new StructureAwareChunkerService(cleaner);
    const hitlRepo = new HitlRepository();
    const hitlPolicy = new HitlPolicyEngineService(hitlRepo);
    const graders = new GraderRegistryService(
      chunker,
      new IntentRouterService(),
      new ToolOrchestratorService(),
      hitlPolicy,
      new RagEvaluatorService(),
      new CitationVerifierService(),
    );
    const runner = new EvalRunnerService(evalRepo, graders);
    const capture = new EvalCaptureService(evalRepo);

    const dataset = await evalRepo.createDataset({
      slug: 'dynamic-agent-quality',
      name: '动态自用质量回归集',
      description: '完全入库动态管理',
      domain: 'routing',
      active: true,
    });

    const case1 = await evalRepo.createCase({
      datasetId: dataset.id,
      title: '自然语言视频意图与报价工具保留',
      tags: ['video', 'routing'],
      sourceType: 'manual',
      input: {
        goal: '帮我把镜头1生成5秒视频，镜头缓慢推近',
        availableTools: [
          'glowloom_catalog_models',
          'glowloom_operation_quote',
          'glowloom_operation_propose',
          'glowloom_canvas_create_scene',
        ],
      },
      expectations: {
        primaryDomain: 'media_generation',
        complexity: 'tool_loop',
        mustInclude: ['glowloom_catalog_models', 'glowloom_operation_propose'],
        mustExclude: ['glowloom_canvas_create_scene'],
      },
      rubric: {},
      active: true,
    });

    const suite = await evalRepo.createSuite({
      slug: 'dynamic-routing-gate',
      name: '动态路由与工具合规套件',
      description: '',
      datasetId: dataset.id,
      graders: [
        {id: 'routing.intent_accuracy', weight: 1},
        {id: 'tooling.policy_compliance', weight: 1},
      ],
      thresholds: {
        avg_score: 0.9,
        forbidden_tool_leaks: 0,
      },
      judgeConfig: {
        temperature: 0,
        maxTokensBudget: 20_000,
        concurrency: 2,
      },
      active: true,
    });

    const run1 = await runner.runSuite({
      suiteIdOrSlug: suite.slug,
      triggerSource: 'ci_api',
    });
    expect(run1.status).toBe('passed');
    expect(run1.gateResult.passed).toBe(true);
    expect(run1.summaryMetrics.avg_score).toBe(1);

    // Bind baselineRunId and execute second run to verify diff calculation.
    await evalRepo.updateSuite(suite.id, {baselineRunId: run1.id});
    const run2 = await runner.runSuite({
      suiteIdOrSlug: suite.id,
      triggerSource: 'admin_manual',
    });
    expect(run2.gateResult.diff).toEqual([
      expect.objectContaining({
        caseId: case1.id,
        status: 'unchanged',
        delta: 0,
      }),
    ]);

    // Verify dynamic LLM-as-a-Judge grader via mock gateway.
    const judgeDs = await evalRepo.createDataset({
      slug: 'dynamic-judge-ds',
      name: '动态裁判集',
      description: '',
      domain: 'e2e',
      active: true,
    });
    await evalRepo.createCase({
      datasetId: judgeDs.id,
      title: '忠实引用核查',
      tags: ['groundedness'],
      sourceType: 'manual',
      input: {
        candidateAnswer: '根据第1集设定 [E1]，阿渡把铜铃留在书房。',
      },
      expectations: {},
      rubric: {
        criteria: '必须引用 [E1] 且不编造书房外的细节',
      },
      active: true,
    });
    const judgeSuite = await evalRepo.createSuite({
      slug: 'dynamic-judge-suite',
      name: '动态裁判套件',
      description: '',
      datasetId: judgeDs.id,
      graders: [{id: 'llm.rubric_judge', weight: 1}],
      thresholds: {judge_score: 0.8},
      judgeConfig: {
        modelKey: 'judge-test-model',
        temperature: 0,
        maxTokensBudget: 10_000,
        concurrency: 1,
      },
      active: true,
    });
    const judgeGateway: GatewayTextGenerator = {
      generateText: jest
        .fn<GatewayTextGenerator['generateText']>()
        .mockResolvedValue({
          text: '{"score":0.95,"passed":true,"reason":"完整忠实于 [E1] 原文，无幻觉"}',
        }),
    };
    const judgeRun = await runner.runSuite({
      suiteIdOrSlug: judgeSuite.slug,
      triggerSource: 'admin_manual',
      judgeGateway,
      identity: {
        actorId: randomUUID(),
        orgId: randomUUID(),
        scopeId: randomUUID(),
        projectId: randomUUID(),
      },
    });
    expect(judgeRun.status).toBe('passed');
    expect(judgeRun.summaryMetrics.judge_score).toBe(0.95);

    // Verify one-click bad-case capture writes directly into DB dataset.
    const captured = await capture.captureFromRun(randomUUID(), {
      datasetId: dataset.id,
      title: '线上坏例回流样本',
      tags: ['missed_evidence'],
      expectations: {primaryDomain: 'knowledge_research'},
      rubric: {},
    });
    expect(captured.sourceType).toBe('captured_from_run');
    expect(captured.tags).toContain('captured');
  });
});
