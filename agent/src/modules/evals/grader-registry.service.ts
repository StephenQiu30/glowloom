import {z} from 'zod';
import {rubricJudge} from './eval-budget.helper.js';
import {toolingGrader} from './tooling-grader.helper.js';
import {sceneCoverage, subjectOccurrences} from './evidence-graders.helper.js';
import {Injectable} from '@nestjs/common';
import {HitlPolicyEngineService} from '../hitl/hitl-policy.service.js';
import type {HitlPolicyRecord} from '../hitl/hitl.types.js';
import {IntentRouterService} from '../orchestration/intent-router.service.js';

import {CitationVerifierService} from '../context/citation-verifier.service.js';
import {ToolOrchestratorService} from '../tool-calling/tool-orchestrator.service.js';
import type {RegisteredGrader} from './eval.types.js';

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

@Injectable()
export class GraderRegistryService {
  private readonly graders = new Map<string, RegisteredGrader>();

  constructor(
    private readonly intentRouter: IntentRouterService,
    private readonly toolOrchestrator: ToolOrchestratorService,
    private readonly hitlPolicy: HitlPolicyEngineService,
    private readonly citationVerifier: CitationVerifierService,
  ) {
    this.registerBuiltins();
  }

  register(grader: RegisteredGrader): void {
    if (this.graders.has(grader.id)) throw new Error('Duplicate grader');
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
        const goal = z.string().trim().min(1).parse(evalCase.input.goal);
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
        if (!checks.length) throw new Error('Missing routing expectations');
        const score = Number(
          (checks.filter(Boolean).length / checks.length).toFixed(4),
        );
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

    this.register(toolingGrader(this.intentRouter, this.toolOrchestrator));
    this.register(sceneCoverage);
    this.register(subjectOccurrences);

    // HITL gate policy compliance grader
    this.register({
      id: 'hitl.gate_compliance',
      description: '评估 HITL 三级策略引擎对 Tier 0/1/2 动作的拦截与放行合规性',
      evaluate: async ({evalCase}) => {
        if (
          ![
            'toolName',
            'effect',
            'planStepCount',
            'missingSlots',
            'isMilestoneCheckpoint',
          ].some(k => Object.hasOwn(evalCase.input, k))
        )
          throw new Error('Missing action');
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

        const expectedDecision = z
          .enum(['allow', 'interrupt'])
          .parse(evalCase.expectations.decision);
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
        const replyText = z
          .string()
          .trim()
          .min(1)
          .parse(evalCase.input.replyText);
        const allowedCitations = z
          .array(z.string().regex(/^E[1-9]\d*$/))
          .parse(evalCase.input.allowedCitations);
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
          },
        };
      },
    });

    this.register(rubricJudge);
  }
}
