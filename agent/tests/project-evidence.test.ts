import {expect, it} from '@jest/globals';
import {
  RunEvidence,
  evidenceReviewInstructions,
} from '@/modules/context/run-evidence.store.js';

const pin = {
  kind: 'prop',
  id: '2aef0410-8073-4db0-b19d-80cc8d6d4bdf',
  part: 1,
  version: 'a'.repeat(64),
};
const item = {...pin, title: '铜扣红箱', excerpt: '右侧有一道划痕'};
const receipt = (status: string, items: unknown[]) => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({status: 'completed', result: {status, items}}),
    },
  ],
});
const finding = (judgment: string, citations: string[]) =>
  JSON.stringify({
    findings: [{judgment, statement: '道具右侧有划痕。', citations}],
  });

it('only grounds a judgment in a current source opened in this run', () => {
  const run = new RunEvidence();
  run.observe('search_project_evidence', receipt('ok', [item]));
  expect(() => run.review(finding('supported', ['E1']))).toThrow();
  run.observe('read_project_evidence', receipt('changed', []));
  expect(() => run.review(finding('supported', []))).toThrow();
  run.observe('read_project_evidence', receipt('ok', [item]));
  run.observe('read_project_evidence', receipt('ok', [item]));
  expect(run.sources).toEqual([{key: 'E1', ...pin, title: item.title}]);
  expect(run.review(finding('supported', ['E1']))).toContain('[E1]');
  expect(() => run.review(finding('contradicted', ['E2']))).toThrow();
});
it('permits an explicit gap only after a real lookup and never records a failed envelope', () => {
  const run = new RunEvidence();
  expect(() => run.review(finding('insufficient', []))).toThrow();
  run.observe('search_project_evidence', {
    ...receipt('ok', [item]),
    isError: true,
  });
  expect(() => run.review(finding('insufficient', []))).toThrow();
  run.observe('search_project_evidence', receipt('no_match', []));
  expect(run.review(finding('insufficient', []))).toContain('证据不足');
});

it('requires opened original passages from distinct adopted episodes for each conclusive finding', () => {
  const run = new RunEvidence();
  const first = {...item, kind: 'episode_passage'};
  run.observe('read_project_evidence', receipt('ok', [first]));
  run.observe('read_project_evidence', receipt('ok', [{...first, part: 2}]));
  run.observe('read_project_evidence', receipt('ok', [item]));
  expect(() => run.review(finding('supported', ['E1', 'E2', 'E3']), 2)).toThrow(
    '不同分集',
  );
  run.observe(
    'mcp__reference__read_project_evidence',
    receipt('ok', [{...first, id: '50849d36-40ee-4377-8228-716772505455'}]),
  );
  expect(run.sources).toHaveLength(3);
  expect(run.review(finding('insufficient', ['E1']), 2)).toContain('证据不足');
  run.observe(
    'read_project_evidence',
    receipt('ok', [{...first, id: '50849d36-40ee-4377-8228-716772505455'}]),
  );
  expect(run.review(finding('contradicted', ['E1', 'E4']), 2)).toContain(
    '[E1] [E4]',
  );
});

it('teaches the same finding limits as delivery and never exposes rejected content', () => {
  const guidance = evidenceReviewInstructions(2);
  expect(guidance).toContain('最多 16 项');
  expect(guidance).toContain('最多 12 个');
  expect(guidance).toContain('2000');
  const run = new RunEvidence();
  run.observe('read_project_evidence', receipt('ok', [item]));
  expect(() => run.review(finding('supported', Array(13).fill('E1')))).toThrow(
    /第 1 项.*最多 12/,
  );
  expect(() => run.review(finding('supported', ['[E1]']))).toThrow(
    /第 1 项.*编号/,
  );
  expect(() => run.review(finding('other', ['E1']))).toThrow(
    /第 1 项.*判断类型/,
  );
  expect(() =>
    run.review(
      JSON.stringify({
        findings: [
          {
            judgment: 'supported',
            statement: 'secret',
            citations: ['E1'],
            secret: true,
          },
        ],
      }),
    ),
  ).toThrow(/^第 1 项.*字段[^a-z]*$/);
  expect(() =>
    run.review(
      JSON.stringify({
        findings: Array(17).fill({
          judgment: 'insufficient',
          statement: '缺少正文',
          citations: [],
        }),
      }),
    ),
  ).toThrow(/最多 16/);
});

it('withholds an invalid cross-episode verdict without losing independently verified findings', () => {
  const run = new RunEvidence();
  const first = {...item, kind: 'episode_passage'};
  const other = {...first, id: '50849d36-40ee-4377-8228-716772505455'};
  for (const source of [first, other])
    run.observe('read_project_evidence', receipt('ok', [source]));
  const valid = {
    judgment: 'supported',
    statement: '两个片段都提到红箱。',
    citations: ['E1', 'E2'],
  };
  const gap = {
    judgment: 'insufficient',
    statement: '中间集未读。',
    citations: [],
  };
  const malformed = {
    judgment: 'unverified',
    statement: '不可发布的判断',
    citations: ['E1'],
  };
  const check = (findings: unknown[], minimum = 2) =>
    run.review(JSON.stringify({findings}), minimum);
  const reply = check([gap, valid, gap, malformed]);
  expect(reply).toContain('两个片段都提到红箱。 [E1] [E2]');
  expect(reply).toContain('第 4 项审稿判断类型无效');
  expect(reply).not.toMatch(/不可发布|unverified/);
  expect(() => check([malformed, valid], 0)).toThrow(/判断类型无效/);
  expect(() => check([malformed, gap])).toThrow(/判断类型无效/);
  expect(() => check([valid, {...malformed, citations: ['E99']}])).toThrow(
    /未打开/,
  );
  expect(() => check([valid, {...malformed, statement: '引用 [E3]'}])).toThrow(
    /未打开/,
  );
  expect(() => check([{...valid, citations: []}])).toThrow(/缺少原文引用/);
  expect(() => check([{...valid, statement: '原文 [E1]'}])).toThrow(/正文混入/);
  expect(() => check([valid, {...malformed, extra: true}])).toThrow();
  expect(() => check([valid, {...malformed, citations: ['E1-3']}])).toThrow();
});
