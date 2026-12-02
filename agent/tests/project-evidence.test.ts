import { expect, it } from '@jest/globals';
import { RunEvidence } from '../src/business/project-evidence.js';

const pin = {
  kind: 'prop',
  id: '2aef0410-8073-4db0-b19d-80cc8d6d4bdf',
  part: 1,
  version: 'a'.repeat(64),
};
const item = { ...pin, title: '铜扣红箱', excerpt: '右侧有一道划痕' };
const receipt = (status: string, items: unknown[]) => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({ status: 'completed', result: { status, items } }),
    },
  ],
});
const finding = (judgment: string, citations: string[]) =>
  JSON.stringify({
    findings: [{ judgment, statement: '道具右侧有划痕。', citations }],
  });

it('only grounds a judgment in a current source opened in this run', () => {
  const run = new RunEvidence();
  run.observe('search_project_evidence', receipt('ok', [item]));
  expect(() => run.review(finding('supported', ['E1']))).toThrow();
  run.observe('read_project_evidence', receipt('changed', []));
  expect(() => run.review(finding('supported', []))).toThrow();
  run.observe('read_project_evidence', receipt('ok', [item]));
  run.observe('read_project_evidence', receipt('ok', [item]));
  expect(run.sources).toEqual([{ key: 'E1', ...pin, title: item.title }]);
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
