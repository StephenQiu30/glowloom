import gold from './fixtures/storyboard-review/gold.json' with { type: 'json' };
import sample from './fixtures/storyboard-review/candidate.json' with { type: 'json' };
import { scoreStoryboardReview } from './storyboard-review.js';

import { describe, expect, it } from '@jest/globals';

const conflict = 'inscription-visible';
const evaluate = (candidate = structuredClone(sample)) =>
  scoreStoryboardReview(gold, candidate);
describe('cross-episode storyboard review quality', () => {
  it('separates correct abstention under missing context from solving the full review', () => {
    const report = evaluate();
    expect(report.origin).toBe('synthetic');
    expect(report.standard).toMatchObject({
      cases: 3,
      correct: 3,
      groundedDecisions: 3,
      fullCasePass: 3,
    });
    expect(report.retrieved).toMatchObject({
      cases: 3,
      correct: 2,
      groundedDecisions: 3,
      fullCasePass: 2,
      abstentionRequired: 2,
      correctlyAbstained: 2,
      unsupportedDecisions: 0,
      confusion: { conflict: { insufficient: 1 } },
    });
    expect(
      report.cases.find((c) => c.id === conflict)?.retrieved.missing,
    ).toEqual(['first-reveal']);
  });

  it('identifies a reviewer error despite complete standard evidence', () => {
    const candidate = structuredClone(sample);
    candidate.cases[conflict].standard.verdict = 'clear';
    expect(evaluate(candidate).standard).toMatchObject({
      correct: 2,
      fullCasePass: 2,
      confusion: { conflict: { clear: 1 } },
    });
  });

  it('does not credit a memorized answer when the retrieved episode is missing', () => {
    const candidate = structuredClone(sample);
    candidate.cases[conflict].retrieved.verdict = 'conflict';
    expect(evaluate(candidate).retrieved).toMatchObject({
      correct: 3,
      groundedDecisions: 2,
      fullCasePass: 2,
      unsupportedDecisions: 1,
    });
  });

  it('requires the cited passage to support the finding in each episode', () => {
    const candidate = structuredClone(sample);
    const take = candidate.cases[conflict].standard;
    take.citations = [
      { source: 'visible-ring', quote: '打捞工' },
      { source: 'first-reveal', quote: '编造的字样' },
    ];
    const row = evaluate(candidate).cases.find(
      (c) => c.id === conflict,
    )!.standard;
    expect(row.correct).toBe(true);
    expect(row.supported).toBe(false);
    expect(row.missingCitations.sort()).toEqual([
      'first-reveal',
      'visible-ring',
    ]);
    expect(row.errors).toEqual(['invalid_citation:first-reveal']);
  });

  it.each(['project_id', 'revision', 'version', 'excerpt'] as const)(
    'rejects %s drift even when the candidate predicts the correct label',
    (field) => {
      const candidate = structuredClone(sample);
      const other = { ...candidate.sources['first-reveal'] };
      if (field === 'revision') other.revision += 1;
      else if (field === 'project_id')
        other.project_id = '421b1909-72aa-4ce4-9486-7ee62d6f512a';
      else if (field === 'excerpt') other.excerpt += '未核准的补写。';
      else other.version = 'f'.repeat(64);
      Object.assign(candidate.sources, { altered: other });
      const take = candidate.cases['inscription-hidden'].retrieved;
      take.provided = ['hidden-ring', 'altered'];
      expect(evaluate(candidate).retrieved.invalidContextOrCitation).toBe(1);
      expect(evaluate(candidate).retrieved.fullCasePass).toBe(1);
    },
  );

  it('rejects a substituted target revision, incomplete pairs and incorrect reference-arm recordings', () => {
    const candidate = structuredClone(sample);
    candidate.cases[conflict].shot = 'hidden-ring';
    expect(() => evaluate(candidate)).toThrow('target');
    const missing = structuredClone(sample);
    Reflect.deleteProperty(missing.cases, 'inscription-hidden');
    expect(() => evaluate(missing)).toThrow('unpaired');
    candidate.cases[conflict].shot = 'visible-ring';
    candidate.cases[conflict].standard.provided.pop();
    expect(() => evaluate(candidate)).toThrow('standard evidence');
  });

  it('leaves adoption of a proposed edit for human review', () => {
    const candidate = structuredClone(sample);
    candidate.cases[conflict].standard.suggestion = '留待编剧比对分镜。';
    const result = evaluate(candidate);
    expect(result.standard).toEqual(evaluate().standard);
    expect(
      result.cases.find((c) => c.id === conflict)?.standard
        .suggestionForHumanReview,
    ).toBe('留待编剧比对分镜。');
  });
});
