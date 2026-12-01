import { scoreScriptParse } from './script-parse-quality.js';

import { describe, expect, it } from '@jest/globals';

const source = { id: '第一集', revision: 2 };
const dialogue = {
  span_start: 2,
  span_end: 6,
  type: 'line',
  kind: 'dialogue',
  content: '好',
  speaker_text: '林岚',
};
const firstScene = { span_start: 0, span_end: 7, items: [dialogue] };
const lastScene = { span_start: 7, span_end: 9, items: null };
const document = { scenes: [firstScene, lastScene], unassigned_lines: null };
const gold = {
  source: { ...source, text: '🎬\n林岚：好\n散场' },
  document,
  speakerAliases: { 阿岚: '林岚' },
};
const candidate = { source, producer: 'test', document };

function scoreLines(...items: (typeof dialogue)[]) {
  return scoreScriptParse(gold, {
    ...candidate,
    document: { ...document, scenes: [{ ...firstScene, items }, lastScene] },
  });
}

describe('script structure parsing quality', () => {
  it('uses the annotated speaker alias and counts Unicode scalars in source spans', () => {
    const report = scoreLines({ ...dialogue, speaker_text: '阿岚' });
    expect(report.scenes).toMatchObject({ matched: 2, f1: 1 });
    expect(report.lines).toMatchObject({ matched: 1, f1: 1 });
    expect(report.speakers).toEqual({ correct: 1, total: 1, rate: 1 });
    expect(report.content.rate).toBe(1);
    expect(report.errors).toEqual([]);

    const utf16End = gold.source.text.length;
    expect(utf16End).toBe(10);
    expect(() =>
      scoreScriptParse(gold, {
        ...candidate,
        document: {
          ...document,
          scenes: [firstScene, { ...lastScene, span_end: utf16End }],
        },
      }),
    ).toThrow(/candidate: invalid Unicode scalar span/);
  });

  it('retains line recall when the speaker is wrong and locates the wrong attribution', () => {
    const report = scoreLines({ ...dialogue, speaker_text: '叶青' });
    expect(report.lines.recall).toBe(1);
    expect(report.speakers).toEqual({ correct: 0, total: 1, rate: 0 });
    expect(report.errors).toEqual([
      {
        issue: 'wrong_speaker',
        span_start: 2,
        span_end: 6,
        expected: '林岚',
        actual: '叶青',
      },
    ]);
  });

  it('loses the line match when the same text and coordinates belong to another scene', () => {
    const report = scoreScriptParse(gold, {
      ...candidate,
      document: {
        ...document,
        scenes: [
          { ...firstScene, span_end: 2, items: null },
          { ...lastScene, span_start: 2, items: [dialogue] },
        ],
      },
    });
    expect(report.scenes).toMatchObject({
      expected: 2,
      predicted: 2,
      matched: 0,
    });
    expect(report.lines).toMatchObject({
      expected: 1,
      predicted: 1,
      matched: 0,
    });
    expect(report.coverage.rate).toBe(0);
    expect(report.sourceLineCoverage.rate).toBe(1);
    expect(
      report.errors
        .filter((error) => error.span_start === 2 && error.span_end === 6)
        .map((error) => error.issue)
        .sort(),
    ).toEqual(['extra_line', 'missing_line']);
  });

  it('counts an omission as a miss and exact duplicates as extra predictions', () => {
    const omitted = scoreLines();
    expect(omitted.lines).toMatchObject({
      predicted: 0,
      precision: null,
      recall: 0,
    });
    expect(omitted.content).toEqual({ correct: 0, total: 1, rate: 0 });
    expect(omitted.speakers.rate).toBeNull();
    expect(omitted.speakerRecovery).toEqual({ correct: 0, total: 1, rate: 0 });
    expect(omitted.errors.map((error) => error.issue)).toEqual([
      'missing_line',
    ]);

    const repeated = scoreLines(dialogue, dialogue);
    expect(repeated.lines).toMatchObject({
      predicted: 2,
      matched: 1,
      precision: 0.5,
      recall: 1,
    });
    expect(repeated.errors.map((error) => error.issue)).toEqual([
      'duplicate_line',
    ]);
  });

  it('scores conflicting duplicate predictions independently of their order', () => {
    const other = { ...dialogue, speaker_text: '叶青', content: '走' };
    const report = scoreLines(dialogue, other);
    expect(scoreLines(other, dialogue)).toEqual(report);
    expect(report.lines.precision).toBe(0.5);
    expect(report.speakers.rate).toBe(0);
    expect(report.content.rate).toBe(0);
    expect(report.errors.map((error) => error.issue).sort()).toEqual([
      'duplicate_line',
      'wrong_content',
      'wrong_speaker',
    ]);
  });

  it('distinguishes locating the line from classifying dialogue as a voiceover', () => {
    const report = scoreLines({ ...dialogue, kind: 'voiceover' });
    expect(report.coverage.rate).toBe(1);
    expect(report.byType.dialogue).toMatchObject({
      expected: 1,
      predicted: 0,
      recall: 0,
    });
    expect(report.byType.voiceover).toMatchObject({
      expected: 0,
      predicted: 1,
      precision: 0,
    });
    expect(report.errors).toMatchObject([
      { issue: 'wrong_type', expected: 'dialogue', actual: 'voiceover' },
    ]);
  });

  it.each([
    { ...source, revision: 3 },
    { ...source, id: '第二集' },
  ])(
    'rejects a candidate for a different source or revision ($id, $revision)',
    (otherSource) => {
      expect(() =>
        scoreScriptParse(gold, { ...candidate, source: otherSource }),
      ).toThrow(/source ID or revision differs/);
    },
  );
});
