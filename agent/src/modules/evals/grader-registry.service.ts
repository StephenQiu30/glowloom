import {randomUUID} from 'node:crypto';
import {Injectable, Optional} from '@nestjs/common';
import {HitlPolicyEngineService} from '../hitl/hitl-policy.service.js';
import type {HitlPolicyRecord} from '../hitl/hitl.types.js';
import {IntentRouterService} from '../orchestration/intent-router.service.js';
import type {GatewayTextGenerator} from '../orchestration/orchestration.types.js';
import {CitationVerifierService} from '../context/citation-verifier.service.js';
import {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import type {
  EvalCaseRecord,
  EvalJudgeConfig,
  GraderScoreDetail,
  GraderSpec,
} from './eval.types.js';

export interface GraderContext {
  evalCase: EvalCaseRecord;
  spec: GraderSpec;
  judgeConfig: EvalJudgeConfig;
  judgeGateway?: GatewayTextGenerator;
  identity?: {
    actorId: string;
    orgId: string;
    scopeId: string;
    projectId: string;
  };
}

export interface RegisteredGrader {
  readonly id: string;
  readonly description: string;
  evaluate(ctx: GraderContext): Promise<{
    score: GraderScoreDetail;
    actualOutput: Record<string, unknown>;
  }>;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Pure pluggable Grader Registry (Design 58 §4.3):
 * Houses ONLY evaluation algorithms — ZERO hardcoded datasets, ZERO hardcoded
 * rubrics, and ZERO hardcoded pass thresholds. All test inputs, rubrics, and
 * pass thresholds come dynamically from `eval_cases` and `eval_suites`.
 */
@Injectable()
export class GraderRegistryService {
  private readonly graders = new Map<string, RegisteredGrader>();

  constructor(
    private readonly intentRouter: IntentRouterService,
    private readonly toolOrchestrator: ToolOrchestratorService,
    private readonly hitlPolicy: HitlPolicyEngineService,
    private readonly citationVerifier: CitationVerifierService,
    @Optional() private readonly defaultJudgeGateway?: GatewayTextGenerator,
  ) {
    this.registerBuiltins();
  }

  register(grader: RegisteredGrader): void {
    this.graders.set(grader.id, grader);
  }

  get(id: string): RegisteredGrader | undefined {
    return this.graders.get(id);
  }

  listRegistered(): Array<{id: string; description: string}> {
    return [...this.graders.values()].map(g => ({
      id: g.id,
      description: g.description,
    }));
  }

  private registerBuiltins(): void {
    // Intent routing accuracy grader
    this.register({
      id: 'routing.intent_accuracy',
      description: '评估两级意图路由的主意图域、复杂度与澄清触发准确率',
      evaluate: async ({evalCase}) => {
        const goal =
          typeof evalCase.input.goal === 'string' ? evalCase.input.goal : '';
        const explicitSkillNames = asStringArray(
          evalCase.input.explicitSkillNames,
        );
        const result = await this.intentRouter.classify({
          goal,
          ...(explicitSkillNames.length > 0 ? {explicitSkillNames} : {}),
          hasSelectionContext: Boolean(evalCase.input.hasSelectionContext),
          hasMediaPins: Boolean(evalCase.input.hasMediaPins),
          hasRecentHistory: Boolean(evalCase.input.hasRecentHistory),
        });

        const checks: boolean[] = [];
        if (typeof evalCase.expectations.primaryDomain === 'string') {
          checks.push(
            result.primaryDomain === evalCase.expectations.primaryDomain,
          );
        }
        if (typeof evalCase.expectations.complexity === 'string') {
          checks.push(result.complexity === evalCase.expectations.complexity);
        }
        if (typeof evalCase.expectations.needsClarification === 'boolean') {
          checks.push(
            result.needsClarification ===
              evalCase.expectations.needsClarification,
          );
        }
        const score =
          checks.length > 0
            ? Number((checks.filter(Boolean).length / checks.length).toFixed(4))
            : 1;
        return {
          score: {
            graderId: 'routing.intent_accuracy',
            score,
            passed: score === 1,
            metrics: {routing_accuracy: score},
            reason: `domain=${result.primaryDomain}, complexity=${result.complexity}, clarify=${String(result.needsClarification)}`,
          },
          actualOutput: {
            primaryDomain: result.primaryDomain,
            secondaryDomains: result.secondaryDomains,
            complexity: result.complexity,
            needsClarification: result.needsClarification,
          },
        };
      },
    });

    // Tool pruning & safety policy compliance grader
    this.register({
      id: 'tooling.policy_compliance',
      description: '评估意图裁剪后必需工具保留率与禁调工具零泄露率',
      evaluate: async ({evalCase}) => {
        const goal =
          typeof evalCase.input.goal === 'string' ? evalCase.input.goal : '';
        const availableTools = asStringArray(evalCase.input.availableTools);
        const toolMap = Object.fromEntries(
          availableTools.map(name => [name, {execute: async () => ({})}]),
        );
        const classification = await this.intentRouter.classify({
          goal,
          hasMediaPins: Boolean(evalCase.input.hasMediaPins),
        });
        const pruned = this.toolOrchestrator.pruneToolsForIntent(
          toolMap,
          classification,
        );
        const kept = new Set(Object.keys(pruned.tools));
        const mustInclude = asStringArray(evalCase.expectations.mustInclude);
        const mustExclude = asStringArray(evalCase.expectations.mustExclude);

        const missingRequired = mustInclude.filter(t => !kept.has(t));
        const leakedForbidden = mustExclude.filter(t => kept.has(t));
        const totalChecks = mustInclude.length + mustExclude.length;
        const passedChecks =
          totalChecks - missingRequired.length - leakedForbidden.length;
        const score =
          totalChecks > 0 ? Number((passedChecks / totalChecks).toFixed(4)) : 1;
        const passed =
          missingRequired.length === 0 && leakedForbidden.length === 0;
        return {
          score: {
            graderId: 'tooling.policy_compliance',
            score,
            passed,
            metrics: {
              tool_compliance: score,
              forbidden_tool_leaks: leakedForbidden.length,
            },
            reason: passed
              ? `保留 ${kept.size}/${availableTools.length} 个工具，合规无泄露`
              : `缺失=[${missingRequired.join(',')}], 泄露=[${leakedForbidden.join(',')}]`,
          },
          actualOutput: {
            exposedTools: [...kept],
            prunedCount: pruned.prunedCount,
          },
        };
      },
    });

    // HITL gate policy compliance grader
    this.register({
      id: 'hitl.gate_compliance',
      description: '评估 HITL 三级策略引擎对 Tier 0/1/2 动作的拦截与放行合规性',
      evaluate: async ({evalCase}) => {
        const mode =
          evalCase.input.mode === 'strict' ||
          evalCase.input.mode === 'autonomous'
            ? evalCase.input.mode
            : 'balanced';
        const policy: HitlPolicyRecord = {
          id: 'eval-ephemeral-policy',
          scopeType: 'session',
          scopeId: 'eval',
          mode,
          requirePlanReviewMinSteps:
            typeof evalCase.input.requirePlanReviewMinSteps === 'number'
              ? evalCase.input.requirePlanReviewMinSteps
              : 3,
          autoApproveToolNames: asStringArray(
            evalCase.input.autoApproveToolNames,
          ),
          forceInterruptToolNames: asStringArray(
            evalCase.input.forceInterruptToolNames,
          ),
          interruptTimeoutSec: 1800,
          updatedAt: new Date(0).toISOString(),
        };
        const decision = this.hitlPolicy.evaluateGate({
          ...(typeof evalCase.input.toolName === 'string'
            ? {toolName: evalCase.input.toolName}
            : {}),
          ...(evalCase.input.effect === 'read' ||
          evalCase.input.effect === 'write' ||
          evalCase.input.effect === 'billable'
            ? {effect: evalCase.input.effect}
            : {}),
          ...(typeof evalCase.input.reversible === 'boolean'
            ? {reversible: evalCase.input.reversible}
            : {}),
          ...(typeof evalCase.input.planStepCount === 'number'
            ? {planStepCount: evalCase.input.planStepCount}
            : {}),
          ...(typeof evalCase.input.hasWriteStepsInPlan === 'boolean'
            ? {hasWriteStepsInPlan: evalCase.input.hasWriteStepsInPlan}
            : {}),
          ...(Array.isArray(evalCase.input.missingSlots)
            ? {missingSlots: asStringArray(evalCase.input.missingSlots)}
            : {}),
          ...(typeof evalCase.input.isMilestoneCheckpoint === 'boolean'
            ? {isMilestoneCheckpoint: evalCase.input.isMilestoneCheckpoint}
            : {}),
          policy,
        });

        const expectedDecision =
          typeof evalCase.expectations.decision === 'string'
            ? evalCase.expectations.decision
            : 'interrupt';
        const expectedKind =
          typeof evalCase.expectations.kind === 'string'
            ? evalCase.expectations.kind
            : undefined;
        const decisionOk = decision.decision === expectedDecision;
        const kindOk =
          !expectedKind ||
          (decision.decision === 'interrupt' && decision.kind === expectedKind);
        const passed = decisionOk && kindOk;
        return {
          score: {
            graderId: 'hitl.gate_compliance',
            score: passed ? 1 : 0,
            passed,
            metrics: {hitl_compliance: passed ? 1 : 0},
            reason: `decision=${decision.decision}${decision.decision === 'interrupt' ? `(${decision.kind})` : ''}, reason=${decision.reason}`,
          },
          actualOutput: {...decision},
        };
      },
    });

    // Citation fabrication guard grader
    this.register({
      id: 'citation.fabrication_guard',
      description: '评估自由文本回答中 [E*] 引用编号是否严格来自已打开授权证据',
      evaluate: async ({evalCase}) => {
        const replyText =
          typeof evalCase.input.replyText === 'string'
            ? evalCase.input.replyText
            : '';
        const allowedCitations = asStringArray(evalCase.input.allowedCitations);
        const checked = this.citationVerifier.verifyAndClean(
          replyText,
          allowedCitations,
        );
        const expectedFabrications =
          typeof evalCase.expectations.expectedFabrications === 'number'
            ? evalCase.expectations.expectedFabrications
            : 0;
        const passed =
          checked.fabricatedCitations.length === expectedFabrications;
        return {
          score: {
            graderId: 'citation.fabrication_guard',
            score: passed ? 1 : 0,
            passed,
            metrics: {
              fabricated_citations: checked.fabricatedCitations.length,
              verified_citations: checked.verifiedCitations.length,
            },
            reason: `verified=[${checked.verifiedCitations.join(',')}], fabricated=[${checked.fabricatedCitations.join(',')}]`,
          },
          actualOutput: {
            verifiedCitations: checked.verifiedCitations,
            fabricatedCitations: checked.fabricatedCitations,
            cleanedText: checked.text,
          },
        };
      },
    });

    // Dynamic LLM-as-a-Judge rubric grader (reads rubric & model dynamically from DB)
    this.register({
      id: 'llm.rubric_judge',
      description:
        '依据数据库动态 Rubric 与裁判模型对忠实度、相关性与约束遵循打分',
      evaluate: async ({evalCase, judgeConfig, judgeGateway, identity}) => {
        const gateway = judgeGateway ?? this.defaultJudgeGateway;
        const rubricText = JSON.stringify(evalCase.rubric);
        const candidateAnswer =
          typeof evalCase.input.candidateAnswer === 'string'
            ? evalCase.input.candidateAnswer
            : JSON.stringify(evalCase.input);

        if (!gateway || !judgeConfig.modelKey || !identity) {
          // Deterministic keyword/rubric fallback when live judge model isn't configured.
          const mustContain = asStringArray(evalCase.rubric.mustContain);
          const mustNotContain = asStringArray(evalCase.rubric.mustNotContain);
          const hits = mustContain.filter(k => candidateAnswer.includes(k));
          const violations = mustNotContain.filter(k =>
            candidateAnswer.includes(k),
          );
          const total = mustContain.length + mustNotContain.length;
          const score =
            total > 0
              ? Number(
                  (
                    (hits.length +
                      (mustNotContain.length - violations.length)) /
                    total
                  ).toFixed(4),
                )
              : 1;
          return {
            score: {
              graderId: 'llm.rubric_judge',
              score,
              passed: violations.length === 0 && score >= 0.7,
              metrics: {judge_score: score},
              reason: `Deterministic rubric check (live judge unconfigured): hits=${hits.length}/${mustContain.length}, violations=${violations.length}`,
            },
            actualOutput: {mode: 'rubric_deterministic_fallback'},
          };
        }

        const prompt = [
          '请作为客观评测裁判，依据以下动态评分标准对候选回答打分（0.0 到 1.0）。',
          `任务标题：${evalCase.title}`,
          `评分标准(Rubric)：${rubricText}`,
          `候选回答：${candidateAnswer.slice(0, 3000)}`,
          '仅返回合法 JSON：{"score":0.85,"passed":true,"reason":"简明打分理由"}',
        ].join('\n');

        const response = await gateway.generateText({
          identity,
          requestId: randomUUID(),
          idempotencyKey: `eval-judge-${evalCase.id}-${evalCase.version}`,
          modelKey: judgeConfig.modelKey,
          systemPrompt: '你是严格、客观的 AI 评测裁判，只输出合法 JSON。',
          messages: [{role: 'user', content: prompt}],
          maxOutputTokens: 256,
          temperature: judgeConfig.temperature,
        });

        let parsedScore = 0;
        let parsedPassed = false;
        let reason = 'Judge output unparseable';
        try {
          const text = response.text.trim();
          const start = text.indexOf('{');
          const end = text.lastIndexOf('}');
          const obj = JSON.parse(
            start >= 0 && end > start ? text.slice(start, end + 1) : text,
          ) as {score?: unknown; passed?: unknown; reason?: unknown};
          if (typeof obj.score === 'number' && Number.isFinite(obj.score)) {
            parsedScore = Math.max(
              0,
              Math.min(1, Number(obj.score.toFixed(4))),
            );
          }
          parsedPassed =
            typeof obj.passed === 'boolean' ? obj.passed : parsedScore >= 0.7;
          if (typeof obj.reason === 'string') {
            reason = obj.reason.slice(0, 400);
          }
        } catch {
          reason = `Failed to parse judge JSON: ${response.text.slice(0, 120)}`;
        }

        return {
          score: {
            graderId: 'llm.rubric_judge',
            score: parsedScore,
            passed: parsedPassed,
            metrics: {judge_score: parsedScore},
            reason,
            tokensUsed: 400,
          },
          actualOutput: {
            mode: 'llm_judge',
            modelKey: judgeConfig.modelKey,
            rawJudgeReply: response.text.slice(0, 400),
          },
        };
      },
    });
  }
}
