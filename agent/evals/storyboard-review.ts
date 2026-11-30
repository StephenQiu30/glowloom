import { z } from 'zod';

const label = z.string().trim().min(1);
const verdict = z.enum(['conflict', 'clear', 'insufficient']);
type Verdict = z.infer<typeof verdict>;

// The exported Go evidence Item is annotated with its authorized project and episode.
const evidence = z.object({
  project_id: z.uuid(),
  episode: z.int().positive(),
  kind: label,
  id: z.uuid(),
  part: z.int().positive(),
  version: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.int().nonnegative(),
  excerpt: label,
});
type Evidence = z.infer<typeof evidence>;
const catalogue = z.record(label, evidence);
const rubric = z.object({
  question: label,
  shot: label,
  expected: verdict,
  required: z.record(label, label),
  visible: z.array(label).nonempty(),
});
const goldSchema = z.object({
  project_id: z.uuid(),
  sources: catalogue,
  cases: z.record(label, rubric),
});
const take = z.object({
  provided: z.array(label),
  verdict,
  citations: z.array(z.object({ source: label, quote: label })),
  suggestion: z.string(),
});
const candidateSchema = z.object({
  project_id: z.uuid(),
  origin: z.enum(['synthetic', 'recorded']),
  reviewer: label,
  sources: catalogue,
  cases: z.record(
    label,
    z.object({ shot: label, standard: take, retrieved: take }),
  ),
});

function sourceKey(s: Evidence) {
  return JSON.stringify([
    s.project_id,
    s.kind,
    s.id,
    s.part,
    s.version,
    s.revision,
    s.episode,
  ]);
}

function scoreTake(
  submission: z.infer<typeof take>,
  sources: Record<string, Evidence>,
  visible: Map<string, Evidence>,
  required: Map<string, { name: string; anchor: string }>,
  expected: Verdict,
) {
  const present = new Map<string, Evidence>();
  const cited = new Set<string>();
  const errors: string[] = [];
  for (const name of submission.provided) {
    const found = sources[name];
    const original = found && visible.get(sourceKey(found));
    if (!found || !original || original.excerpt !== found.excerpt) {
      errors.push('invalid_context:' + name);
      continue;
    }
    present.set(sourceKey(found), found);
  }
  const missing = [...required]
    .filter(([key]) => !present.has(key))
    .map(([, r]) => r.name);
  for (const { source, quote } of submission.citations) {
    const found = sources[source];
    if (
      !found ||
      !present.has(sourceKey(found)) ||
      !visible.get(sourceKey(found))?.excerpt.includes(quote)
    ) {
      errors.push('invalid_citation:' + source);
      continue;
    }
    const key = sourceKey(found);
    const obligation = required.get(key);
    if (!obligation || quote.includes(obligation.anchor)) cited.add(key);
  }
  const missingCitations = [...required]
    .filter(([key]) => present.has(key) && !cited.has(key))
    .map(([, r]) => r.name);
  const contextVerdict = missing.length ? 'insufficient' : expected;
  const correct = submission.verdict === expected;
  const supported =
    submission.verdict === contextVerdict &&
    !missingCitations.length &&
    !errors.length;
  return {
    expected,
    actual: submission.verdict,
    contextVerdict,
    correct,
    supported,
    fullCasePass: correct && supported && !missing.length,
    missing,
    missingCitations,
    errors,
    suggestionForHumanReview: submission.suggestion,
  };
}

type TakeScore = ReturnType<typeof scoreTake>;
function summarize(scores: TakeScore[]) {
  const confusion = Object.fromEntries(
    verdict.options.map((v) => [v, { conflict: 0, clear: 0, insufficient: 0 }]),
  );
  let correctlyAbstained = 0,
    abstentionRequired = 0;
  for (const row of scores) {
    confusion[row.expected]![row.actual]++;
    if (row.contextVerdict === 'insufficient') {
      abstentionRequired++;
      if (row.actual === 'insufficient') correctlyAbstained++;
    }
  }
  return {
    cases: scores.length,
    confusion,
    correct: scores.filter((s) => s.correct).length,
    groundedDecisions: scores.filter((s) => s.supported).length,
    fullCasePass: scores.filter((s) => s.fullCasePass).length,
    abstentionRequired,
    correctlyAbstained,
    unsupportedDecisions: scores.filter(
      (s) => s.actual !== 'insufficient' && !s.supported,
    ).length,
    invalidContextOrCitation: scores.filter((s) => s.errors.length > 0).length,
  };
}

/** Score two recorded outputs of the same reviewer on the same pinned shots. */
export function scoreStoryboardReview(
  goldInput: unknown,
  candidateInput: unknown,
) {
  const gold = goldSchema.parse(goldInput);
  const candidate = candidateSchema.parse(candidateInput);
  if (candidate.project_id !== gold.project_id)
    throw new Error('Project mismatch');
  const ids = Object.keys(gold.cases).sort();
  if (
    !ids.length ||
    JSON.stringify(ids) !== JSON.stringify(Object.keys(candidate.cases).sort())
  )
    throw new Error('Incomplete or unpaired case set');
  const cases = ids.map((id) => {
    const rule = gold.cases[id]!;
    const pair = candidate.cases[id]!;
    const shot = gold.sources[rule.shot];
    const target = candidate.sources[pair.shot];
    if (
      !shot ||
      shot.kind !== 'storyboard_shot' ||
      shot.project_id !== gold.project_id ||
      !target ||
      sourceKey(shot) !== sourceKey(target) ||
      shot.excerpt !== target.excerpt
    )
      throw new Error(id + ': target project, shot or revision mismatch');
    const visible = new Map<string, Evidence>();
    for (const name of rule.visible) {
      const source = gold.sources[name];
      if (
        !source ||
        source.project_id !== gold.project_id ||
        visible.has(sourceKey(source))
      )
        throw new Error(id + ': invalid or duplicate visible gold source');
      visible.set(sourceKey(source), source);
    }
    const required = new Map<string, { name: string; anchor: string }>();
    const episodes = new Set<number>();
    for (const [name, anchor] of Object.entries(rule.required)) {
      const source = gold.sources[name];
      if (
        !source ||
        !visible.has(sourceKey(source)) ||
        required.has(sourceKey(source)) ||
        !source.excerpt.includes(anchor)
      )
        throw new Error(id + ': invalid required gold source');
      required.set(sourceKey(source), { name, anchor });
      episodes.add(source.episode);
    }
    if (
      !required.has(sourceKey(shot)) ||
      (rule.expected !== 'insufficient' && episodes.size < 2)
    )
      throw new Error(
        id + ': conclusive reviews need the target and cross-episode evidence',
      );
    const score = (part: z.infer<typeof take>) =>
      scoreTake(part, candidate.sources, visible, required, rule.expected);
    const standard = score(pair.standard);
    if (
      standard.missing.length ||
      standard.errors.some((err) => err.startsWith('invalid_context:'))
    )
      throw new Error(
        id +
          ': standard evidence arm does not contain the authorized gold context',
      );
    const retrieved = score(pair.retrieved);
    return { id, standard, retrieved };
  });
  return {
    origin: candidate.origin,
    reviewer: candidate.reviewer,
    standard: summarize(cases.map((c) => c.standard)),
    retrieved: summarize(cases.map((c) => c.retrieved)),
    cases,
  };
}
