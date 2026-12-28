import {z} from 'zod';
import type {RegisteredGrader} from '@/modules/evals/eval.types.js';

const id = z.string().trim().min(1).max(128);
const line = z.strictObject({
  episodeId: id,
  lineId: id,
  sceneId: id.nullable(),
  kind: z.enum([
    'action',
    'dialogue',
    'voiceover',
    'thought',
    'heading',
    'unassigned',
  ]),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  speakerId: id.nullable().optional(),
});
type Line = z.infer<typeof line>;
const occurrence = z.strictObject({
  kind: z.enum(['character', 'prop']),
  subjectId: id,
  episodeId: id,
  sceneId: id,
  evidenceLineIds: z.array(id).max(256),
});
type Occurrence = z.infer<typeof occurrence>;

function rate(n: number, d: number) {
  return d === 0 ? 0 : n / d;
}
function prf(hits: number, found: number, total: number) {
  const empty = !found && !total;
  return {
    precision: empty ? 1 : rate(hits, found),
    recall: empty ? 1 : rate(hits, total),
    f1: empty ? 1 : rate(2 * hits, total + found),
  };
}

const lineKey = (row: Line) => JSON.stringify([row.episodeId, row.lineId]);
const occurrenceKey = (row: Occurrence) =>
  JSON.stringify([row.kind, row.subjectId, row.episodeId, row.sceneId]);

export const sceneCoverage: RegisteredGrader = {
  id: 'scene.source_coverage',
  description: '逐行核对集场、位置、类型、原文摘要及说话人',
  async evaluate({evalCase}) {
    const rows = z.array(line).max(25000);
    const truth = rows
      .min(1)
      .refine(a => new Set(a.map(lineKey)).size === a.length)
      .parse(evalCase.expectations.lines);
    const actual = rows.parse(evalCase.input.lines);
    const expected = new Map(truth.map(x => [lineKey(x), x]));
    const seen = new Set<string>();
    let located = 0,
      bound = 0,
      faithful = 0,
      hits = 0,
      speakers = 0,
      named = 0;
    for (const row of actual) {
      const key = lineKey(row),
        origin = expected.get(key);
      if (!origin || seen.has(key)) continue;
      seen.add(key);
      located++;
      if (row.sceneId !== origin.sceneId || row.kind !== origin.kind) continue;
      if (row.sceneId) bound++;
      if (origin.speakerId) {
        named++;
        if (row.speakerId === origin.speakerId) speakers++;
      }
      if (row.contentHash !== origin.contentHash) continue;
      faithful++;
      if ((row.speakerId ?? null) === (origin.speakerId ?? null)) hits++;
    }
    const counts = prf(hits, actual.length, truth.length);
    const namedTotal = truth.filter(x => x.speakerId).length;
    const metrics = {
      line_precision: counts.precision,
      line_recall: counts.recall,
      line_f1: counts.f1,
      source_location: rate(located, truth.length),
      scene_coverage: rate(bound, truth.length),
      source_fidelity: rate(faithful, truth.length),
      ...(namedTotal
        ? {
            speaker_accuracy: rate(speakers, namedTotal),
            aligned_speaker_accuracy: rate(speakers, named),
          }
        : {}),
      extra_lines: actual.length - located,
    };
    return {
      score: {
        graderId: 'scene.source_coverage',
        score: counts.f1,
        passed: counts.f1 === 1,
        metrics,
        reason: `原文 ${truth.length} 行，匹配 ${hits} 行，重复或无依据 ${actual.length - located} 行`,
      },
      actualOutput: {
        matched: hits,
        unmatched: truth.length - hits,
        extra: actual.length - located,
      },
    };
  },
};

export const subjectOccurrences: RegisteredGrader = {
  id: 'subject.occurrence_accuracy',
  description: '分别核对角色和道具的集场、身份、误报与来源证据',
  async evaluate({evalCase}) {
    const rows = z.array(occurrence).max(25000);
    const truth = rows
      .refine(
        a =>
          new Set(a.map(occurrenceKey)).size === a.length &&
          a.every(x => x.evidenceLineIds.length > 0),
      )
      .parse(evalCase.expectations.occurrences);
    const actual = rows.parse(evalCase.input.occurrences);
    // A negative example must name a subject; two omitted/empty sets prove nothing.
    if (!truth.length) id.parse(evalCase.expectations.absentSubjectId);
    const metrics: Record<string, number> = {};
    let hits = 0,
      supported = 0;
    for (const kind of ['character', 'prop'] as const) {
      const expected = new Map(
        truth
          .filter(x => x.kind === kind)
          .map(x => [occurrenceKey(x), new Set(x.evidenceLineIds)]),
      );
      const found = actual.filter(x => x.kind === kind);
      if (!found.length && !expected.size) continue;
      const seen = new Set<string>();
      let matches = 0,
        verified = 0;
      for (const item of found) {
        const key = occurrenceKey(item),
          valid = expected.get(key);
        if (!valid || seen.has(key)) continue;
        seen.add(key);
        matches++;
        if (
          item.evidenceLineIds.length &&
          item.evidenceLineIds.every(value => valid.has(value))
        )
          verified++;
      }
      const rates = prf(matches, found.length, expected.size);
      metrics[kind + '_precision'] = rates.precision;
      metrics[kind + '_recall'] = rates.recall;
      metrics[kind + '_evidence_f1'] = prf(
        verified,
        found.length,
        expected.size,
      ).f1;
      hits += matches;
      supported += verified;
    }
    const score = prf(supported, actual.length, truth.length).f1;
    metrics.occurrence_f1 = prf(hits, actual.length, truth.length).f1;
    metrics.occurrence_evidence_f1 = score;
    metrics.unsupported_occurrences = actual.length - supported;
    return {
      score: {
        graderId: 'subject.occurrence_accuracy',
        score,
        passed: score === 1,
        metrics,
        reason: `预期 ${truth.length} 项，身份与集场匹配 ${hits} 项，有据 ${supported} 项`,
      },
      actualOutput: {
        matched: hits,
        supported,
        missing: truth.length - hits,
        extra: actual.length - hits,
      },
    };
  },
};
