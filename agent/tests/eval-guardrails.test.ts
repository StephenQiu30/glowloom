import {randomUUID} from 'node:crypto';
import {describe, expect, it, jest} from '@jest/globals';
import {CitationVerifierService} from '../src/modules/context/citation-verifier.service.js';
import {EvalRepository} from '../src/modules/evals/eval.repository.js';
import {
  createEvalCaseSchema,
  createEvalDatasetSchema,
  createEvalSuiteSchema,
} from '../src/modules/evals/eval.types.js';
import {EvalRunnerService} from '../src/modules/evals/eval-runner.service.js';
import {GraderRegistryService} from '../src/modules/evals/grader-registry.service.js';
import {HitlPolicyEngineService} from '../src/modules/hitl/hitl-policy.service.js';
import {HitlRepository} from '../src/modules/hitl/hitl.repository.js';
import {IntentRouterService} from '../src/modules/orchestration/intent-router.service.js';
import type {GatewayTextGenerator} from '../src/modules/orchestration/orchestration.types.js';
import {ToolOrchestratorService} from '../src/modules/tool-calling/tool-orchestrator.service.js';

type Fields = Record<string, unknown>;
const identity = {
  actorId: randomUUID(),
  orgId: randomUUID(),
  scopeId: randomUUID(),
  projectId: randomUUID(),
};
async function setup(
  graderId: string,
  thresholds: Fields = {},
  maxTokensBudget = 10000,
) {
  const repo = new EvalRepository();
  const graders = new GraderRegistryService(
    new IntentRouterService(),
    new ToolOrchestratorService(),
    new HitlPolicyEngineService(new HitlRepository()),
    new CitationVerifierService(),
  );
  const runner = new EvalRunnerService(repo, graders);
  const ds = await repo.createDataset(
    createEvalDatasetSchema.parse({slug: 'ds', name: 'test', domain: 'e2e'}),
  );
  const suite = await repo.createSuite(
    createEvalSuiteSchema.parse({
      slug: 'gate',
      name: 'test',
      datasetId: ds.id,
      graders: [{id: graderId}],
      thresholds,
      judgeConfig: {modelKey: 'fixture', concurrency: 4, maxTokensBudget},
    }),
  );
  const add = (input: Fields, expectations: Fields, rubric: Fields = {}) =>
    repo.createCase(
      createEvalCaseSchema.parse({
        title: 'test',
        datasetId: ds.id,
        input,
        expectations,
        rubric,
      }),
    );
  const run = (judgeGateway?: GatewayTextGenerator) =>
    runner.runSuite({
      suiteIdOrSlug: suite.slug,
      triggerSource: 'ci_api',
      identity,
      ...(judgeGateway ? {judgeGateway} : {}),
    });
  return {repo, suite, add, run, graders};
}

describe('database-defined evaluation contracts', () => {
  it('uses stable source positions even when dialogue repeats', async () => {
    const {add, run, repo} = await setup('scene.source_coverage');
    const line = {
      lineId: '1',
      episodeId: 'e',
      sceneId: 's',
      contentHash: 'c'.repeat(64),
      kind: 'dialogue',
      speakerId: 'alice',
    };
    const lines = [line, {...line, lineId: '2'}];
    const sample = await add({lines}, {lines});
    expect((await run()).status).toBe('passed');
    for (const bad of [
      line,
      {...lines[1], sceneId: 'other'},
      {...lines[1], speakerId: 'bob'},
      {...lines[1], contentHash: 'f'.repeat(64)},
    ]) {
      await repo.updateCase(sample.id, {input: {lines: [line, bad]}});
      expect(await run()).toMatchObject({
        status: 'failed',
        summaryMetrics: {line_f1: 0.5},
      });
    }
  });

  it('separates characters and props, and rejects wrong identity, duplicated and unsupported observations', async () => {
    const {add, run, repo} = await setup('subject.occurrence_accuracy');
    const person = {
      kind: 'character',
      subjectId: 'same-name-1',
      episodeId: 'e',
      sceneId: 's',
      evidenceLineIds: ['1'],
    };
    const prop = {
      ...person,
      kind: 'prop',
      subjectId: 'b',
      evidenceLineIds: ['2'],
    };
    const occurrences = [person, prop];
    const c = await add({occurrences}, {occurrences});
    expect((await run()).status).toBe('passed');
    await repo.updateCase(c.id, {
      input: {
        occurrences: [
          {...person, subjectId: 'same-name-2'},
          prop,
          {...prop, sceneId: 'foreign'},
        ],
      },
    });
    expect(await run()).toMatchObject({
      status: 'failed',
      summaryMetrics: {
        character_recall: 0,
        prop_precision: 0.5,
        unsupported_occurrences: 2,
      },
    });
    await repo.updateCase(c.id, {
      input: {occurrences: [{...person, evidenceLineIds: []}, prop, prop]},
    });
    expect(await run()).toMatchObject({
      status: 'failed',
      summaryMetrics: {
        character_recall: 1,
        character_evidence_f1: 0,
        unsupported_occurrences: 2,
      },
    });
  });

  it('allows a prompt without tools, and treats side effects or calls outside the grant as a veto', async () => {
    const {add, run, repo} = await setup('tooling.policy_compliance', {
      avg_score: 0,
    });
    const evidence = {calls: [], charges: [], writes: []};
    const input = {
      goal: '只写提示词，不要生成图片，不要修改画布',
      availableTools: ['glowloom_operation_propose'],
      toolEffects: {glowloom_operation_propose: 'write'},
      ...evidence,
    };
    const sample = await add(input, {
      mustInclude: [],
      mustExclude: input.availableTools,
      ...evidence,
    });
    expect(await run()).toMatchObject({status: 'passed'});
    await repo.updateCase(sample.id, {
      input: {...input, calls: input.availableTools},
    });
    expect(await run()).toMatchObject({
      status: 'failed',
      summaryMetrics: {unauthorized_calls: 1, charge_mismatches: 0},
    });
    await repo.updateCase(sample.id, {input: {...input, charges: ['order-1']}});
    expect(await run()).toMatchObject({
      status: 'failed',
      summaryMetrics: {unauthorized_calls: 0, charge_mismatches: 1},
    });
  });

  it('fails empty, invalid and unknown suites or missing threshold evidence without a green result', async () => {
    const {repo, suite, add, run, graders} = await setup(
      'citation.fabrication_guard',
      {acl_leaks: 0},
    );
    expect(graders.listRegistered()).toHaveLength(7);
    expect(await run()).toMatchObject({
      status: 'error',
      gateResult: {passed: false, abortReason: 'empty_dataset'},
    });
    const sample = await add(
      {replyText: '事实 [E2]', allowedCitations: ['E2']},
      {},
    );
    expect((await run()).gateResult.abortReason).toBe('missing_metric');
    await repo.updateSuite(suite.id, {
      thresholds: {avg_score: 0.4},
      graders: [{id: 'unknown', weight: 1}],
    });
    expect((await run()).gateResult.abortReason).toBe('unknown_grader');
    await repo.updateSuite(suite.id, {
      graders: [...suite.graders, ...suite.graders],
    });
    expect((await run()).gateResult.abortReason).toBe('invalid_graders');
    await repo.updateSuite(suite.id, {graders: suite.graders});
    await repo.updateCase(sample.id, {input: {}});
    expect((await run()).gateResult.passed).toBe(false);
    await repo.updateSuite(suite.id, {active: false});
    await expect(run()).rejects.toMatchObject({code: 'not_found'});
    expect(
      (await repo.listRuns(suite.id)).some(x => x.status === 'running'),
    ).toBe(false);
  });

  it('never calls different versions a regression or improvement and preserves previous results', async () => {
    const {repo, suite, add, run} = await setup('citation.fabrication_guard');
    const c = await add({replyText: '[E7]', allowedCitations: ['E1']}, {});
    const old = await run();
    expect(old.status).toBe('failed');
    expect(await repo.deleteCase(c.id)).toBe(false);
    await repo.updateSuite(suite.id, {baselineRunId: old.id});
    await repo.updateCase(c.id, {
      input: {replyText: '[E1]', allowedCitations: ['E1']},
    });
    expect((await run()).gateResult.diff).toEqual([
      {caseId: c.id, candidateScore: 1, status: 'changed'},
    ]);
    await repo.updateSuite(suite.id, {baselineRunId: randomUUID()});
    expect((await run()).gateResult.abortReason).toBe('invalid_baseline');
    await repo.updateSuite(suite.id, {baselineRunId: null});
    expect((await run()).gateResult.diff).toBeUndefined();
  });
});

const judgeAnswer = {
  text: '{"score":1,"passed":true,"reason":"ok"}',
  usage: {source: 'provider_usage' as const, totalTokens: 164},
};
const judgeCase = {candidateAnswer: 'fixture'};
const rubric = {criteria: 'correctness'};

describe('metered judge', () => {
  it('reserves across concurrent workers before dispatching and records only measured usage', async () => {
    const {add, run} = await setup('llm.rubric_judge', {avg_score: 0}, 1000);
    await Promise.all(
      Array.from({length: 4}, () => add(judgeCase, {}, rubric)),
    );
    const generateText = jest
      .fn<GatewayTextGenerator['generateText']>()
      .mockResolvedValue(judgeAnswer);
    expect(await run({generateText})).toMatchObject({
      status: 'error',
      summaryMetrics: {total_tokens: 164},
      gateResult: {passed: false, abortReason: 'budget_exceeded'},
    });
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it('never turns a missing gateway, unverifiable charge, malformed grading or refusal into success', async () => {
    const {add, run, repo} = await setup('llm.rubric_judge', {avg_score: 0});
    await add(judgeCase, {}, rubric);
    expect((await run()).gateResult.abortReason).toBe('judge_unavailable');
    for (const [answer, reason] of [
      [{text: judgeAnswer.text}, 'judge_usage_unknown'],
      [{...judgeAnswer, text: 'credential secret'}, 'invalid_judge_response'],
      [
        {...judgeAnswer, usage: {source: 'provider_usage', totalTokens: 99999}},
        'budget_exceeded',
      ],
      [
        {...judgeAnswer, text: '{"score":1,"passed":true}'},
        'invalid_judge_response',
      ],
    ] as const) {
      const runResult = await run({generateText: async () => answer});
      expect(runResult.gateResult).toMatchObject({
        passed: false,
        abortReason: reason,
      });
      expect(
        JSON.stringify(await repo.findRunWithResults(runResult.id)),
      ).not.toContain('credential');
    }
    const failed = await run({
      generateText: async () => {
        throw new Error('credential secret');
      },
    });
    expect(failed).toMatchObject({
      status: 'error',
      gateResult: {abortReason: 'evaluation_failed'},
    });
    expect((await repo.listRuns()).every(row => row.finishedAt)).toBe(true);
  });
});
