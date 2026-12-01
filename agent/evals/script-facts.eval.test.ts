import { scoreScriptFacts } from './script-facts.js';

import { describe, expect, it } from '@jest/globals';

const source = {
  id: '剧本',
  revision: 1,
  text: '💍阿渡递给林岚一枚戒指。她把戒指收进口袋。',
};
const span = { start: 1, end: 12 };
const transfer = {
  scope: 'E1/S1',
  subject: '阿渡',
  predicate: '交接',
  object: '林岚',
  item: '戒指',
  polarity: 'affirmed',
  evidence: [span],
};
const gold = {
  source,
  entityAliases: { 渡哥: '阿渡', 阿岚: '林岚', 银戒: '戒指' },
  facts: [transfer],
};
const candidate = {
  source: { id: source.id, revision: source.revision },
  facts: [transfer],
};

describe('script fact extraction quality', () => {
  it('matches a repeated fact once and credits the supported occurrence regardless of input order', () => {
    const unsupported = { ...transfer, evidence: [{ start: 0, end: 12 }] };
    const supported = {
      ...transfer,
      subject: '渡哥',
      object: '阿岚',
      item: '银戒',
    };
    for (const facts of [
      [unsupported, supported],
      [supported, unsupported],
    ]) {
      const score = scoreScriptFacts(gold, { ...candidate, facts });
      expect(score.facts).toEqual({
        matched: 1,
        predicted: 2,
        expected: 1,
        precision: 0.5,
        recall: 1,
        f1: 2 / 3,
      });
      expect(score.groundedFacts).toEqual(score.facts);
      expect(score.diagnostics.duplicates).toHaveLength(1);
      expect(score.diagnostics.duplicates[0]?.candidateIndex).toBe(
        facts.indexOf(unsupported),
      );
    }
  });

  it('reports unapproved citations separately from missing or unmatched claims', () => {
    const different = { ...transfer, polarity: 'negated' };
    const score = scoreScriptFacts(
      { ...gold, facts: [transfer, different] },
      {
        ...candidate,
        facts: [
          { ...transfer, evidence: [{ start: 0, end: 12 }] },
          { ...transfer, polarity: 'unknown' },
        ],
      },
    );
    expect(score.facts).toMatchObject({
      matched: 1,
      predicted: 2,
      expected: 2,
      f1: 0.5,
    });
    expect(score.groundedFacts).toMatchObject({
      matched: 0,
      predicted: 2,
      expected: 2,
      f1: 0,
    });
    expect(score.diagnostics.unsupportedEvidence).toHaveLength(1);
    expect(score.diagnostics.extra[0]?.candidateIndex).toBe(1);
    expect(score.diagnostics.missed[0]?.goldIndex).toBe(1);
  });

  it('requires role, object, item, scope, polarity and predicate to agree', () => {
    const facts = [
      { ...transfer, subject: '林岚', object: '阿渡' },
      { ...transfer, item: '钥匙' },
      { ...transfer, scope: 'E2/S1' },
      { ...transfer, polarity: 'negated' },
      { ...transfer, predicate: '递出' },
    ];
    const score = scoreScriptFacts(
      { ...gold, entityAliases: { ...gold.entityAliases, 递出: '交接' } },
      { ...candidate, facts },
    );
    expect(score.facts).toMatchObject({
      matched: 0,
      predicted: 5,
      expected: 1,
    });
    expect(score.diagnostics.extra).toHaveLength(5);
  });

  it('accepts any independently supporting annotated span and reports unapproved extras', () => {
    const other = { start: 1, end: 11 };
    const score = scoreScriptFacts(
      { ...gold, facts: [{ ...transfer, evidence: [span, other] }] },
      {
        ...candidate,
        facts: [{ ...transfer, evidence: [other, { start: 0, end: 1 }] }],
      },
    );
    expect(score.groundedFacts.f1).toBe(1);
    expect(score.diagnostics.unapprovedCitations).toHaveLength(1);
  });

  it('handles abstention, omitted evidence and empty populations without invented scores', () => {
    const abstain = scoreScriptFacts(gold, { ...candidate, facts: [] });
    expect(abstain.facts).toMatchObject({ precision: null, recall: 0, f1: 0 });
    const empty = scoreScriptFacts(
      { ...gold, facts: [] },
      { ...candidate, facts: [] },
    );
    expect(empty.facts).toMatchObject({
      precision: null,
      recall: null,
      f1: null,
    });
    const noEvidence = scoreScriptFacts(gold, {
      ...candidate,
      facts: [{ ...transfer, evidence: [] }],
    });
    expect(noEvidence.facts.f1).toBe(1);
    expect(noEvidence.groundedFacts.f1).toBe(0);
  });

  it('requires all pieces of a multi-span citation on the same assertion', () => {
    const holding = '阿渡拿起戒指。';
    const denial = '阿渡说：“我没把它给阿兄。”';
    const first = { start: 0, end: Array.from(holding).length };
    const second = {
      start: first.end,
      end: Array.from(holding + denial).length,
    };
    const fact = { ...transfer, object: '阿兄', polarity: 'negated' };
    const reference = {
      ...gold,
      source: { ...source, text: holding + denial },
      facts: [{ ...fact, evidence: [], evidenceGroups: [[first, second]] }],
    };
    const half = scoreScriptFacts(reference, {
      ...candidate,
      facts: [
        { ...fact, evidence: [first] },
        { ...fact, evidence: [second] },
      ],
    });
    expect(half.facts.matched).toBe(1);
    expect(half.groundedFacts.matched).toBe(0);
    expect(half.diagnostics.unapprovedCitations).toEqual([]);
    expect(
      half.diagnostics.unsupportedEvidence[0]?.acceptedEvidenceGroups,
    ).toEqual([[first, second]]);
    const full = scoreScriptFacts(reference, {
      ...candidate,
      facts: [{ ...fact, evidence: [second, first] }],
    });
    expect(full.groundedFacts.f1).toBe(1);
    expect(full.diagnostics.unapprovedCitations).toEqual([]);
    expect(() =>
      scoreScriptFacts(
        {
          ...reference,
          facts: [{ ...fact, evidence: [], evidenceGroups: [[]] }],
        },
        candidate,
      ),
    ).toThrow(/gold/);
  });

  it('rejects mismatched versions, invalid Unicode-scalar offsets and ambiguous gold annotations', () => {
    const unicodeLength = Array.from(source.text).length;
    expect(() =>
      scoreScriptFacts(
        { ...gold, source: { ...source, text: String.fromCharCode(0xd800) } },
        candidate,
      ),
    ).toThrow(/Unicode/);
    expect(() =>
      scoreScriptFacts(gold, {
        ...candidate,
        facts: [{ ...transfer, tense: 'future' }],
      }),
    ).toThrow(/candidate/);
    expect(source.text.length).toBeGreaterThan(unicodeLength);
    expect(() =>
      scoreScriptFacts(gold, {
        ...candidate,
        source: { ...candidate.source, revision: 2 },
      }),
    ).toThrow(/revision/);
    expect(() =>
      scoreScriptFacts(gold, {
        ...candidate,
        facts: [
          { ...transfer, evidence: [{ start: 1, end: source.text.length }] },
        ],
      }),
    ).toThrow(/candidate.*evidence/);
    expect(() =>
      scoreScriptFacts(
        { ...gold, facts: [transfer, { ...transfer, subject: '渡哥' }] },
        candidate,
      ),
    ).toThrow(/gold.*duplicate/i);
    expect(() =>
      scoreScriptFacts(
        { ...gold, facts: [{ ...transfer, evidence: [] }] },
        candidate,
      ),
    ).toThrow(/gold.*evidence/);
  });
});
