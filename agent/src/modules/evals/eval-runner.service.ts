import {Injectable, Optional} from '@nestjs/common';
import {AgentError} from '@/common/errors/agent.errors.js';
import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import type {GatewayTextGenerator} from '@/modules/orchestration/orchestration.types.js';
import {EvalRepository} from '@/modules/evals/eval.repository.js';
import type {
  EvalResultRecord,
  EvalRunRecord,
  EvalTriggerSource,
  GraderScoreDetail,
} from '@/modules/evals/eval.types.js';
import {GraderRegistryService} from '@/modules/evals/grader-registry.service.js';

import {z} from 'zod';
import {EvalStop, EvalBudget} from '@/modules/evals/eval-budget.helper.js';
import {type CaseResult, scoreRun} from '@/modules/evals/eval-gate.helper.js';

export interface RunEvalSuiteInput {
  suiteIdOrSlug: string;
  triggerSource: EvalTriggerSource;
  triggeredBy?: string;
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
    if (!suite?.active)
      throw new AgentError('not_found', '评测套件不可用', 404);
    const dataset = await this.repository.getActiveDataset(suite.datasetId);
    if (!dataset) throw new AgentError('conflict', '评测集不可用', 409);
    const cases = await this.repository.listCases(suite.datasetId, true);
    const run = await this.repository.createRun({
      suiteId: suite.id,
      triggerSource: input.triggerSource,
      ...(input.triggeredBy ? {triggeredBy: input.triggeredBy} : {}),
      ...(suite.baselineRunId ? {baselineRunId: suite.baselineRunId} : {}),
      targetSnapshot: {
        datasetId: dataset.id,
        datasetVersion: dataset.version,
        graders: suite.graders,
        thresholds: suite.thresholds,
        judgeConfig: suite.judgeConfig,
        cases: cases.map(c => ({id: c.id, version: c.version})),
      },
      langfuseRunName: `${suite.slug}:${new Date().toISOString()}`,
    });
    const results: CaseResult[] = [];
    const budget = new EvalBudget(suite.judgeConfig.maxTokensBudget);
    let abort: string | undefined;
    let baseline: EvalResultRecord[] | undefined;
    let cursor = 0;
    const stop = (error: unknown) => {
      abort ??=
        error instanceof EvalStop
          ? error.code
          : error instanceof z.ZodError
            ? 'invalid_case'
            : 'evaluation_failed';
    };
    try {
      if (!cases.length) throw new EvalStop('empty_dataset');
      const specs = suite.graders.map(spec => {
        const grader = this.graders.get(spec.id);
        if (!grader) throw new EvalStop('unknown_grader');
        return {spec, grader};
      });
      if (
        !specs.length ||
        new Set(specs.map(({spec}) => spec.id)).size !== specs.length
      )
        throw new EvalStop('invalid_graders');
      if (suite.baselineRunId) {
        const previous = await this.repository.findRunWithResults(
          suite.baselineRunId,
        );
        if (
          !previous ||
          previous.run.suiteId !== suite.id ||
          previous.run.targetSnapshot.datasetId !== dataset.id ||
          !['passed', 'failed'].includes(previous.run.status) ||
          previous.results.length === 0 ||
          previous.results.length !== previous.run.summaryMetrics.total_cases
        )
          throw new EvalStop('invalid_baseline');
        baseline = previous.results;
      }
      const worker = async () => {
        try {
          while (!abort && cursor < cases.length) {
            const evalCase = cases[cursor++]!;
            const started = Date.now();
            const graderScores: Record<string, GraderScoreDetail> = {};
            const actualOutput: Record<string, unknown> = {};
            let totalTokens = 0,
              weightedScore = 0,
              weight = 0;
            for (const {grader, spec} of specs) {
              if (abort) return;
              const grade = await grader.evaluate({
                evalCase,
                spec,
                judgeConfig: suite.judgeConfig,
                runId: run.id,
                budget,
                ...(input.judgeGateway
                  ? {judgeGateway: input.judgeGateway}
                  : {}),
                ...(input.identity ? {identity: input.identity} : {}),
              });
              const detail = grade.score;
              if (
                detail.graderId !== spec.id ||
                !Number.isFinite(detail.score) ||
                detail.score < 0 ||
                detail.score > 1 ||
                !Object.values(detail.metrics).every(Number.isFinite)
              )
                throw new EvalStop('invalid_grade');
              graderScores[spec.id] = detail;
              actualOutput[spec.id] = grade.actualOutput;
              totalTokens += detail.tokensUsed ?? 0;
              weightedScore += spec.weight * detail.score;
              weight += spec.weight;
            }
            if (weight <= 0) throw new EvalStop('invalid_weights');
            results.push({
              caseId: evalCase.id,
              caseVersion: evalCase.version,
              graderScores,
              actualOutput,
              overallScore: weightedScore / weight,
              passed: Object.values(graderScores).every(g => g.passed),
              totalTokens,
              latencyMs: Math.max(0, Date.now() - started),
              traceId: `${run.id}:${evalCase.id}`,
            });
          }
        } catch (error) {
          stop(error);
        }
      };
      await Promise.all(
        Array.from(
          {length: Math.min(cases.length, suite.judgeConfig.concurrency)},
          worker,
        ),
      );
    } catch (error) {
      stop(error);
    }
    results.sort((a, b) => a.caseId.localeCompare(b.caseId));
    const gate = scoreRun(
      suite,
      results,
      cases.length,
      budget.used,
      baseline,
      abort,
    );
    let finalized: EvalRunRecord;
    try {
      finalized = await this.repository.recordResultsAndFinalizeRun(run.id, {
        ...gate,
        results,
      });
    } catch (error) {
      // An unacknowledged commit may already have succeeded. Do not replace it.
      const prior = await this.repository.findRunWithResults(run.id);
      if (!prior) throw error;
      if (prior.run.status !== 'running') return prior.run;
      return this.repository.recordResultsAndFinalizeRun(run.id, {
        ...scoreRun(
          suite,
          [],
          cases.length,
          budget.used,
          undefined,
          'result_persistence_failed',
        ),
        results: [],
      });
    }
    try {
      this.prompts?.recordEvaluation({
        datasetId: dataset.id,
        runId: run.id,
        passed: finalized.status === 'passed',
        average: gate.summaryMetrics.avg_score ?? 0,
        results: results.map(({caseId, caseVersion, passed, overallScore}) => ({
          caseId,
          caseVersion,
          passed,
          overallScore,
        })),
      });
    } catch {
      /* Optional telemetry cannot change the persisted result. */
    }
    return finalized;
  }
}
