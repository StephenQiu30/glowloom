import { z } from 'zod';

const label = z
  .string()
  .refine((value) => value.trim().length > 0, 'Expected non-blank text');
const sourceRef = z.object({
  id: label,
  revision: z.union([label, z.int().nonnegative()]),
});
const spanSchema = z.strictObject({
  start: z.int().nonnegative(),
  end: z.int().positive(),
});
const factSchema = z.strictObject({
  scope: label,
  subject: label,
  predicate: label,
  object: label,
  item: label.optional(),
  polarity: z.enum(['affirmed', 'negated', 'unknown']),
  evidence: z.array(spanSchema),
});
const goldFactSchema = factSchema.extend({
  evidenceGroups: z.array(z.array(spanSchema).min(1)).optional(),
});
const goldSchema = z.object({
  source: sourceRef.extend({
    text: z
      .string()
      .refine((value) => value.isWellFormed(), 'Invalid Unicode source text'),
  }),
  entityAliases: z.record(label, label).optional(),
  facts: z.array(goldFactSchema),
});
const candidateSchema = z.object({
  source: sourceRef,
  facts: z.array(factSchema),
});
type Span = z.infer<typeof spanSchema>;
type Fact = z.infer<typeof factSchema>;
type GoldFact = z.infer<typeof goldFactSchema>;
type Prediction = { candidateIndex: number; fact: Fact };

function factKey(fact: Fact, aliases: Map<string, string>): string {
  const entity = (name: string) => aliases.get(name) ?? name;
  return JSON.stringify([
    fact.scope,
    entity(fact.subject),
    fact.predicate,
    entity(fact.object),
    fact.item === undefined ? null : entity(fact.item),
    fact.polarity,
  ]);
}

function spanKey({ start, end }: Span): string {
  return `${start}:${end}`;
}

function validateEvidence(
  spans: Span[],
  sourceLength: number,
  path: string,
): void {
  for (const [index, { start, end }] of spans.entries()) {
    if (end <= start || end > sourceLength)
      throw new Error(
        `${path}[${index}]: invalid Unicode-scalar span [${start}, ${end})`,
      );
  }
}

function metric(matched: number, predicted: number, expected: number) {
  return {
    matched,
    predicted,
    expected,
    precision: predicted ? matched / predicted : null,
    recall: expected ? matched / expected : null,
    f1: predicted + expected ? (2 * matched) / (predicted + expected) : null,
  };
}

/**
 * Scores the assertions in a single immutable source revision. Each gold span
 * in evidence independently supports the fact. In evidenceGroups, every span
 * in any one annotated group must be present in a single prediction.
 * Non-gold predictions and citations are candidates for human adjudication.
 */
export function scoreScriptFacts(goldInput: unknown, candidateInput: unknown) {
  const reference = goldSchema.safeParse(goldInput);
  if (!reference.success) throw new Error(`gold: ${reference.error.message}`);
  const prediction = candidateSchema.safeParse(candidateInput);
  if (!prediction.success)
    throw new Error(`candidate: ${prediction.error.message}`);
  const gold = reference.data;
  const candidate = prediction.data;
  if (
    gold.source.id !== candidate.source.id ||
    gold.source.revision !== candidate.source.revision
  )
    throw new Error('candidate: source ID or revision differs from gold');

  const aliases = new Map(Object.entries(gold.entityAliases ?? {}));
  for (const target of aliases.values()) {
    if (aliases.has(target) && aliases.get(target) !== target)
      throw new Error(
        'gold: entity aliases must point directly to canonical names',
      );
  }
  const sourceLength = Array.from(gold.source.text).length;
  const expected = new Map<string, { goldIndex: number; fact: GoldFact }>();
  for (const [goldIndex, fact] of gold.facts.entries()) {
    const path = `gold.facts[${goldIndex}]`;
    validateEvidence(fact.evidence, sourceLength, `${path}.evidence`);
    for (const [index, group] of (fact.evidenceGroups ?? []).entries()) {
      validateEvidence(group, sourceLength, `${path}.evidenceGroups[${index}]`);
    }
    if (!fact.evidence.length && !fact.evidenceGroups?.length)
      throw new Error(`gold.facts[${goldIndex}]: missing evidence`);
    const key = factKey(fact, aliases);
    if (expected.has(key))
      throw new Error(`gold.facts[${goldIndex}]: duplicate normalized fact`);
    expected.set(key, { goldIndex, fact });
  }

  const groups = new Map<string, Prediction[]>();
  for (const [candidateIndex, fact] of candidate.facts.entries()) {
    validateEvidence(
      fact.evidence,
      sourceLength,
      `candidate.facts[${candidateIndex}].evidence`,
    );
    const key = factKey(fact, aliases);
    const row = { candidateIndex, fact };
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  let matched = 0;
  let grounded = 0;
  const extra: Prediction[] = [];
  const duplicates: Array<Prediction & { keptCandidateIndex: number }> = [];
  const unsupportedEvidence: Array<
    Prediction & {
      goldIndex: number;
      acceptedEvidence: Span[];
      acceptedEvidenceGroups: Span[][];
    }
  > = [];
  const unapprovedCitations: Array<{
    candidateIndex: number;
    goldIndex: number;
    span: Span;
  }> = [];
  for (const [key, rows] of groups) {
    const first = rows[0];
    if (!first) continue;
    let kept = first;
    const annotation = expected.get(key);
    if (!annotation) {
      extra.push(first);
    } else {
      matched++;
      const acceptedEvidence = annotation.fact.evidence;
      const acceptedEvidenceGroups = annotation.fact.evidenceGroups ?? [];
      const alternatives = [
        ...acceptedEvidence.map((span) => [spanKey(span)]),
        ...acceptedEvidenceGroups.map((group) => group.map(spanKey)),
      ];
      const allowed = new Set(alternatives.flat());
      const supported = rows.find(({ fact }) => {
        const cited = new Set(fact.evidence.map(spanKey));
        return alternatives.some((group) =>
          group.every((span) => cited.has(span)),
        );
      });
      if (supported) {
        kept = supported;
        grounded++;
      } else {
        unsupportedEvidence.push({
          ...kept,
          goldIndex: annotation.goldIndex,
          acceptedEvidence,
          acceptedEvidenceGroups,
        });
      }
      for (const { candidateIndex, fact } of rows) {
        for (const span of fact.evidence) {
          if (!allowed.has(spanKey(span)))
            unapprovedCitations.push({
              candidateIndex,
              goldIndex: annotation.goldIndex,
              span,
            });
        }
      }
    }
    for (const row of rows) {
      if (row !== kept)
        duplicates.push({ ...row, keptCandidateIndex: kept.candidateIndex });
    }
  }
  const missed = [...expected]
    .filter(([key]) => !groups.has(key))
    .map(([, row]) => row);
  return {
    source: candidate.source,
    facts: metric(matched, candidate.facts.length, expected.size),
    groundedFacts: metric(grounded, candidate.facts.length, expected.size),
    diagnostics: {
      missed,
      extra,
      duplicates,
      unsupportedEvidence,
      unapprovedCitations,
    },
  };
}
