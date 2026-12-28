import {randomBytes, randomInt} from 'node:crypto';
import {z} from 'zod';
import {
  digest,
  identifier,
  recordSchema,
  register,
  sha,
  sides,
  type Problem,
  type Side,
  type Study,
  type Submission,
} from '@/modules/evals/paired-study.helper.js';

const unit = z.strictObject({
  grade: z.enum(['direct', 'minor', 'redo']),
  locator: identifier,
  timeMs: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
});
const axes = z.strictObject({
  story: z.boolean(),
  appearance: z.boolean(),
  motion: z.boolean(),
  sound: z.boolean(),
  captions: z.boolean(),
});
const annotation = z.strictObject({
  code: sha,
  grades: z.array(unit).max(64),
  checks: axes,
  editAdopted: z.boolean(),
  filmUsable: z.boolean(),
});
const reviews = z.array(
  z.strictObject({
    reviewer: identifier,
    packet: sha,
    independent: z.literal(true),
    answers: z.array(annotation),
  }),
);
type Annotation = z.infer<typeof annotation>;
type Pair = {id: string; order: Side; codes: [string, string]};
type Assignment = {reviewer: string; pairs: Pair[]};
export type BlindKey = {
  study: Study;
  records: Submission[];
  assignments: Assignment[];
};
export type Evaluated = {
  problem: Problem;
  side: Side;
  submission: Submission;
  ratings: Annotation[];
};

function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}
const key = (id: string, side: Side) => id + '/' + side;

function indexStudy(study: Study, records: Submission[]) {
  const entries = new Map(study.problems.map(p => [p.id, p]));
  const reports = new Map<string, Submission>();
  for (const r of records) {
    const p = entries.get(r.id);
    const k = key(r.id, r.side);
    if (
      !p ||
      r.input !== p.input ||
      reports.has(k) ||
      r.delivered > p.required ||
      r.redoCostMicros > r.costMicros ||
      study.reviewers.includes(r.operator)
    )
      throw Error('record identity or limits');
    if (
      (!r.artifact &&
        (r.delivered > 0 ||
          r.response ||
          r.playable ||
          r.reopened ||
          r.editable)) ||
      (r.response && p.task !== 'continuity') ||
      (p.truth && r.delivered && !r.response)
    )
      throw Error('inconsistent delivery');
    reports.set(k, r);
  }
  // Omitted rows have unknown safety and spend. A missing delivery must be
  // recorded explicitly with a null artifact and a trace of the failed attempt.
  if (reports.size !== entries.size * 2) throw Error('missing operator record');
  return {entries, reports};
}

export function prepare(
  rawStudy: unknown,
  locked: string,
  rawRecords: unknown,
) {
  const {study, digest: hash} = register(rawStudy);
  if (hash !== locked) throw Error('registration changed');
  const records = z.array(recordSchema).max(20000).parse(rawRecords);
  indexStudy(study, records);
  const assignments = study.reviewers.map((reviewer): Assignment => ({
    reviewer,
    pairs: shuffle(
      study.problems.map(({id}): Pair => ({
        id,
        order: sides[randomInt(2)]!,
        codes: [
          randomBytes(32).toString('hex'),
          randomBytes(32).toString('hex'),
        ],
      })),
    ),
  }));
  const control: BlindKey = {study, records, assignments};
  return {control, commitment: digest(control), packets: packets(control)};
}

function packets(control: BlindKey) {
  const {study, records, assignments} = control;
  const {entries, reports} = indexStudy(study, records);
  const visited = new Set<string>();
  return assignments.map(({reviewer, pairs}) => {
    if (
      pairs.length !== study.problems.length ||
      new Set(pairs.map(p => p.id)).size !== pairs.length
    )
      throw Error('incomplete assignment');
    const delivery = pairs.map(pair => {
      if (
        !sides.includes(pair.order) ||
        pair.codes.length !== 2 ||
        pair.codes.some(c => !sha.safeParse(c).success)
      )
        throw Error('invalid assignment');
      const problem = entries.get(pair.id)!;
      return {
        task: problem.task,
        instructions: problem.instructions,
        required: problem.required,
        outputs: pair.codes.map((code, i) => {
          if (visited.has(code)) throw Error('duplicate anonymous code');
          visited.add(code);
          const side =
            i === 0
              ? pair.order
              : pair.order === 'candidate'
                ? 'reference'
                : 'candidate';
          const r = reports.get(key(pair.id, side))!;
          return {code, artifact: r.artifact, delivered: r.delivered};
        }),
      };
    });
    // Only anonymous delivery hashes, task instructions and blank forms leave the operator.
    return {reviewer, delivery, packet: digest({reviewer, delivery})};
  });
}

export function unblind(
  control: BlindKey,
  commitment: string,
  rawReviews: unknown,
) {
  if (!/^[a-f0-9]{64}$/.test(commitment) || digest(control) !== commitment)
    throw Error('private pairing changed');
  const {study} = register(control.study);
  const records = z.array(recordSchema).max(20000).parse(control.records);
  const {entries, reports} = indexStudy(study, records);
  const signed = reviews.parse(rawReviews);
  if (
    signed.length !== study.reviewers.length ||
    control.assignments.length !== study.reviewers.length
  )
    throw Error('independent reviews required');
  const ratings = new Map<string, Annotation[]>();
  const forms = packets(control);
  for (const [i, reviewer] of study.reviewers.entries()) {
    const assignment = control.assignments[i]!;
    const form = forms[i]!;
    const review = signed.find(r => r.reviewer === reviewer);
    if (
      !review ||
      review.packet !== form.packet ||
      assignment.reviewer !== reviewer
    )
      throw Error('unknown review packet');
    const annotations = new Map(review.answers.map(a => [a.code, a]));
    if (annotations.size !== review.answers.length)
      throw Error('duplicate answer');
    for (const [j, pair] of assignment.pairs.entries()) {
      for (const [n, output] of form.delivery[j]!.outputs.entries()) {
        if (!output.artifact) continue;
        const a = annotations.get(output.code);
        if (
          !a ||
          a.grades.length !== output.delivered ||
          new Set(a.grades.map(g => g.locator)).size !== a.grades.length
        )
          throw Error('missing or duplicate unit');
        annotations.delete(output.code);
        const side =
          n === 0
            ? pair.order
            : pair.order === 'candidate'
              ? 'reference'
              : 'candidate';
        const k = key(pair.id, side);
        const prev = ratings.get(k) ?? [];
        if (
          prev.length &&
          a.grades.some((g, i) => prev[0]!.grades[i]?.locator !== g.locator)
        )
          throw Error('unit mismatch');
        ratings.set(k, [...prev, a]);
      }
    }
    if (annotations.size) throw Error('unknown answer');
  }
  return Array.from(entries.values()).flatMap(problem =>
    sides.map((side): Evaluated => {
      const k = key(problem.id, side);
      const submission = reports.get(k)!;
      const annotations = ratings.get(k) ?? [];
      if (submission.artifact && annotations.length !== study.reviewers.length)
        throw Error('missing independent ratings');
      return {problem, side, submission, ratings: annotations};
    }),
  );
}
