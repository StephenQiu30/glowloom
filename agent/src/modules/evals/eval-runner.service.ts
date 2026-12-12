import { Injectable, Optional } from '@nestjs/common';
import { AgentError } from '../../common/errors/agent.errors.js';
import { PromptRegistry } from '../../infrastructure/observability/prompt-registry.service.js';
import type { GatewayTextGenerator } from '../orchestration/orchestration.types.js';
import { EvalRepository } from './eval.repository.js';
import type {
  EvalCaseDiffItem,
  EvalGateCheck,
  EvalRunRecord,
  EvalTriggerSource,
  GraderScoreDetail,
} from './eval.types.js';
import { GraderRegistryService } from './grader-registry.service.js';

const UPPER_BOUND_METRICS = new Set([
  'false_positive_rate',
  'fabricated_citations',
  'acl_leaks',
  'forbidden_tool_leaks',
  'orphan_chunk_ratio',
  'duplicate_ratio',
]);

export interface RunEvalSuiteInput {
  suiteIdOrSlug: string;
  triggerSource: EvalTriggerSource;
  triggeredBy?: string;
  targetSnapshot?: Record<string, unknown>;
  judgeGateway?: GatewayTextGenerator;
  identity?: {
    actorId: string;
    orgId: string;
    scopeId: string;
    projectId: string;
  };
}

/**
 * Dynamic, zero-hardcoded Eval Suite Runner (Design 58 §4.3):
 * Reads suite config, active cases, grader specs, and pass thresholds exclusively
 * from PostgreSQL (`EvalRepository`), enforces concurrency & token budget caps,
 * computes baseline diffs, and syncs scores to Langfuse when enabled.
 */
@Injectable()
export class EvalRunnerService {
  constructor(
    private readonly repository: EvalRepository,
    private readonly graders: GraderRegistryService,
    @Optional() private readonly prompts?: PromptRegistry,
  ) {}

  async runSuite(input: RunEvalSuiteInput): Promise<EvalRunRecord> {
    const suite = await this.repository.findSuite(input.suiteIdOrSlug);
    if (!suite) {
      throw new AgentError(
        'not_found',
        `Eval suite not found: ${input.suiteIdOrSlug}`,
        404,
      );
    }
    const cases = await this.repository.listCases(suite.datasetId, true);
    const langfuseRunName = `${suite.slug}:${new Date().toISOString()}`;
    const run = await this.repository.createRun({
      suiteId: suite.id,
      triggerSource: input.triggerSource,
      ...(input.triggeredBy ? { triggeredBy: input.triggeredBy } : {}),
      ...(suite.baselineRunId ? { baselineRunId: suite.baselineRunId } : {}),
      targetSnapshot: input.targetSnapshot ?? {},
      langfuseRunName,
    });

    const maxBudget = suite.judgeConfig.maxTokensBudget ?? 50_000;
    const concurrency = Math.max(
      1,
      Math.min(8, suite.judgeConfig.concurrency ?? 3),
    );
    let totalTokensUsed = 0;
    let budgetExceeded = false;

    const results: Array<{
      caseId: string;
      caseVersion: number;
      passed: boolean;
      overallScore: number;
      graderScores: Record<string, GraderScoreDetail>;
      actualOutput: Record<string, unknown>;
      latencyMs: number;
      totalTokens: number;
      traceId?: string;
    }> = [];

    let cursor = 0;
    const worker = async () => {
      while (cursor < cases.length) {
        if (budgetExceeded) return;
        const idx = cursor;
        cursor += 1;
        const evalCase = cases[idx]!;
        const started = Date.now();
        const graderScores: Record<string, GraderScoreDetail> = {};
        const actualOutput: Record<string, unknown> = {};
        let caseTokens = 0;
        let weightedScoreSum = 0;
        let weightSum = 0;
        let allGradersPassed = true;

        for (const spec of suite.graders) {
          if (totalTokensUsed >= maxBudget) {
            budgetExceeded = true;
            break;
          }
          const grader = this.graders.get(spec.id);
          if (!grader) {
            allGradersPassed = false;
            graderScores[spec.id] = {
              graderId: spec.id,
              score: 0,
              passed: false,
              metrics: {},
              reason: `Unknown grader: ${spec.id}`,
            };
            continue;
          }
          const evaluated = await grader.evaluate({
            evalCase,
            spec,
            judgeConfig: suite.judgeConfig,
            ...(input.judgeGateway ? { judgeGateway: input.judgeGateway } : {}),
            ...(input.identity ? { identity: input.identity } : {}),
          });
          graderScores[spec.id] = evaluated.score;
          actualOutput[spec.id] = evaluated.actualOutput;
          caseTokens += evaluated.score.tokensUsed ?? 0;
          totalTokensUsed += evaluated.score.tokensUsed ?? 0;
          weightedScoreSum += evaluated.score.score * spec.weight;
          weightSum += spec.weight;
          if (!evaluated.score.passed) allGradersPassed = false;
        }

        const overallScore =
          weightSum > 0
            ? Number((weightedScoreSum / weightSum).toFixed(4))
            : allGradersPassed
              ? 1
              : 0;
        results.push({
          caseId: evalCase.id,
          caseVersion: evalCase.version,
          passed: allGradersPassed && !budgetExceeded,
          overallScore,
          graderScores,
          actualOutput,
          latencyMs: Date.now() - started,
          totalTokens: caseTokens,
          traceId: `${run.id}:${evalCase.id}`,
        });
      }
    };

    await Promise.all(
      Array.from(
        { length: Math.min(concurrency, Math.max(1, cases.length)) },
        () => worker(),
      ),
    );

    // Aggregate metrics across all evaluated cases.
    const metricSums = new Map<string, number>();
    const metricCounts = new Map<string, number>();
    let passedCases = 0;
    let overallSum = 0;
    for (const r of results) {
      if (r.passed) passedCases += 1;
      overallSum += r.overallScore;
      for (const detail of Object.values(r.graderScores)) {
        for (const [metric, value] of Object.entries(detail.metrics)) {
          metricSums.set(metric, (metricSums.get(metric) ?? 0) + value);
          metricCounts.set(metric, (metricCounts.get(metric) ?? 0) + 1);
        }
      }
    }

    const summaryMetrics: Record<string, number> = {
      total_cases: cases.length,
      evaluated_cases: results.length,
      pass_rate:
        results.length > 0
          ? Number((passedCases / results.length).toFixed(4))
          : 0,
      avg_score:
        results.length > 0
          ? Number((overallSum / results.length).toFixed(4))
          : 0,
      total_tokens: totalTokensUsed,
    };
    for (const [metric, sum] of metricSums.entries()) {
      const count = metricCounts.get(metric) ?? 1;
      summaryMetrics[metric] =
        UPPER_BOUND_METRICS.has(metric) && metric.endsWith('s')
          ? sum
          : Number((sum / count).toFixed(4));
    }

    // Dynamic threshold gate checks (loaded exclusively from `eval_suites.thresholdsJson`).
    const checks: EvalGateCheck[] = [];
    for (const [metric, threshold] of Object.entries(suite.thresholds)) {
      const actual = summaryMetrics[metric] ?? 0;
      const isUpperBound = UPPER_BOUND_METRICS.has(metric);
      const passed = isUpperBound ? actual <= threshold : actual >= threshold;
      checks.push({
        metric,
        actual,
        threshold,
        operator: isUpperBound ? '<=' : '>=',
        passed,
      });
    }

    // Baseline comparison diff when `suite.baselineRunId` is configured.
    let diff: EvalCaseDiffItem[] | undefined;
    if (suite.baselineRunId) {
      const baseline = await this.repository.findRunWithResults(
        suite.baselineRunId,
      );
      if (baseline) {
        const baseMap = new Map(
          baseline.results.map((item) => [item.caseId, item.overallScore]),
        );
        diff = results.map((item) => {
          const baseScore = baseMap.get(item.caseId);
          if (baseScore === undefined) {
            return {
              caseId: item.caseId,
              candidateScore: item.overallScore,
              delta: 0,
              status: 'new',
            };
          }
          const delta = Number((item.overallScore - baseScore).toFixed(4));
          return {
            caseId: item.caseId,
            baselineScore: baseScore,
            candidateScore: item.overallScore,
            delta,
            status:
              delta > 0.01
                ? 'improved'
                : delta < -0.01
                  ? 'regressed'
                  : 'unchanged',
          };
        });
      }
    }

    const gatePassed =
      !budgetExceeded &&
      checks.every((c) => c.passed) &&
      (checks.length > 0 || passedCases === results.length);

    const finalized = await this.repository.recordResultsAndFinalizeRun(
      run.id,
      {
        status: gatePassed ? 'passed' : 'failed',
        summaryMetrics,
        gateResult: {
          passed: gatePassed,
          checks,
          ...(diff ? { diff } : {}),
          ...(budgetExceeded ? { abortReason: 'budget_exceeded' } : {}),
        },
        results,
      },
    );

    if (this.prompts) {
      this.prompts.recordTraceScore({
        traceId: finalized.id,
        name: `eval.${suite.slug}.avg_score`,
        value: summaryMetrics.avg_score ?? 0,
        comment: gatePassed ? 'gate_passed' : 'gate_failed',
      });
    }

    return finalized;
  }
}
