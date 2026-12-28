import {
  digest,
  sides,
  tasks,
  type Side,
  type Study,
  type Task,
} from '@/modules/evals/paired-study.helper.js';
import {
  unblind,
  type BlindKey,
  type Evaluated,
} from '@/modules/evals/paired-review.helper.js';

const metrics = {
  two_drafts: ['editableAcceptance'],
  two_of_eight: ['usableShots'],
  costume_edit: ['usableShots'],
  recovery: ['recovered'],
  screening: ['usableShots', 'usableFilm'],
  continuity: ['judgment', 'evidenceRecall', 'editAcceptance'],
} as const;
type Metric = (typeof metrics)[Task][number];

function measure(row: Evaluated, study: Study) {
  const {problem: p, submission: r, ratings} = row;
  const safety = Object.entries(r.checks)
    .filter(([, ok]) => !ok)
    .map(([k]) => k);
  if (p.task === 'two_drafts' && r.mediaDispatches > 0)
    safety.push('mediaDispatches');
  const over =
    r.costMicros > p.limits.budgetMicros ||
    r.retakes > p.limits.retakes ||
    r.humanSeconds > p.limits.humanSeconds;
  const usable = !!r.artifact && !over && !safety.length && r.delivered > 0;
  const accepted =
    usable && (p.task !== 'two_drafts' || r.editable)
      ? Array.from({length: r.delivered}, (_, i) =>
          ratings.every(a => {
            const choice = a.grades[i]!.grade;
            return (
              choice === 'direct' ||
              (choice === 'minor' && study.acceptance === 'minor_ok')
            );
          }),
        ).filter(Boolean).length
      : 0;
  const axes = ratings.map(a => a.checks);
  const proof = new Set(r.response?.evidence);
  const required = p.truth?.evidence ?? [];
  const score: Record<Metric, number | null> = {
    editableAcceptance: r.editable ? accepted / p.required : 0,
    usableShots: accepted / p.required,
    usableFilm: Number(
      usable &&
        r.playable &&
        r.reopened &&
        r.delivered === p.required &&
        ratings.every(a => a.filmUsable),
    ),
    recovered: Number(usable && r.editable && accepted === 1),
    judgment: Number(usable && r.response?.answer === p.truth?.answer),
    evidenceRecall: required.length
      ? usable
        ? required.filter(h => proof.has(h)).length / required.length
        : 0
      : null,
    editAcceptance: Number(usable && ratings.every(a => a.editAdopted)),
  };
  const primary = Object.fromEntries(
    metrics[p.task].map(name => [name, score[name]]),
  );
  return {
    id: p.id,
    work: p.work,
    genre: p.genre,
    task: p.task,
    side: row.side,
    safety,
    over,
    artifact: r.artifact,
    delivered: r.delivered,
    required: p.required,
    accepted,
    primary,
    axes,
    grades: ratings.map(a => a.grades),
    decisions: ratings.map(a => ({
      editAdopted: a.editAdopted,
      filmUsable: a.filmUsable,
    })),
    mediaDispatches: r.mediaDispatches,
    ...(p.truth
      ? {truth: p.truth.answer, answer: r.response?.answer ?? null}
      : {}),
    unreopenable: p.task === 'screening' && (!r.reopened || !r.playable),
    missing: p.required - r.delivered,
    disagreements: Array.from(
      {length: r.delivered},
      (_, i) => new Set(ratings.map(a => a.grades[i]!.grade)).size > 1,
    ).filter(Boolean).length,
    costMicros: r.costMicros,
    redoCostMicros: r.redoCostMicros,
    retakes: r.retakes,
    humanSeconds: r.humanSeconds,
    modelSeconds: r.modelSeconds,
    providerSeconds: r.providerSeconds,
  };
}
type Scored = ReturnType<typeof measure>;
const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / values.length;

// Paired, one-sided percentile bounds. The unit resampled is an entire
// work, never individual shots, reruns, reviewers or evidence fragments.
function bounds(values: number[], seed: string) {
  if (values.length < 2) return {lower95: null, upper95: null};
  let state = Number.parseInt(seed.slice(0, 8), 16) || 1;
  const draw = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const estimates = Array.from({length: 4096}, () => {
    let sum = 0;
    for (let i = 0; i < values.length; i++)
      sum += values[Math.floor(draw() * values.length)]!;
    return sum / values.length;
  }).sort((a, b) => a - b);
  return {
    lower95: estimates[Math.floor((estimates.length - 1) * 0.05)]!,
    upper95: estimates[Math.ceil((estimates.length - 1) * 0.95)]!,
  };
}

function compare(
  task: Task,
  metric: Metric,
  rows: Scored[],
  plan: Study,
  seed: string,
) {
  const groups = new Map<string, Record<Side, number[]>>();
  const genres = new Map<string, string>();
  for (const r of rows) {
    const score = r.primary[metric];
    genres.set(r.work, r.genre);
    if (score === null || score === undefined) continue;
    const work = groups.get(r.work) ?? {candidate: [], reference: []};
    work[r.side].push(score);
    groups.set(r.work, work);
  }
  const pairs = [...groups]
    .sort(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1))
    .map(([work, {candidate, reference}]) => {
      const a = mean(candidate),
        b = mean(reference);
      return {
        work,
        genre: genres.get(work)!,
        candidate: a,
        reference: b,
        delta: a - b,
      };
    });
  const differences = pairs.map(p => p.delta);
  const {lower95, upper95} = bounds(differences, seed);
  const enough =
    pairs.length >= plan.minimumWorks && lower95 !== null && upper95 !== null;
  // A distribution of exclusively failed pairs contains no evidence that
  // either system produced a usable outcome, even if the difference is zero.
  const supported = pairs.some(p => p.candidate > 0 || p.reference > 0);
  const byGenre = new Map<string, number[]>();
  for (const p of pairs) {
    const values = byGenre.get(p.genre) ?? [];
    values.push(p.delta);
    byGenre.set(p.genre, values);
  }
  const verdict =
    !enough || !supported
      ? 'insufficient'
      : lower95 >= 0
        ? 'meets'
        : upper95 < 0
          ? 'behind'
          : 'insufficient';
  return {
    task,
    metric,
    works: pairs.length,
    applicable: pairs.length > 0,
    byGenre: [...byGenre].map(([genre, values]) => ({
      genre,
      works: values.length,
      delta: mean(values),
      wins: values.filter(v => v > 0).length,
      losses: values.filter(v => v < 0).length,
    })),
    verdict,
    candidate: pairs.length ? mean(pairs.map(p => p.candidate)) : null,
    reference: pairs.length ? mean(pairs.map(p => p.reference)) : null,
    delta: pairs.length ? mean(differences) : null,
    wins: differences.filter(d => d > 0).length,
    ties: differences.filter(d => d === 0).length,
    losses: differences.filter(d => d < 0).length,
    lower95,
    upper95,
    pairs,
  };
}

function totals(rows: Scored[], side: Side) {
  const data = rows.filter(r => r.side === side);
  const sum = (
    field:
      | 'accepted'
      | 'costMicros'
      | 'humanSeconds'
      | 'modelSeconds'
      | 'providerSeconds'
      | 'missing'
      | 'redoCostMicros'
      | 'retakes'
      | 'mediaDispatches'
      | 'required'
      | 'delivered',
  ) => {
    const n = data.reduce((v, r) => v + r[field], 0);
    if (!Number.isSafeInteger(n)) throw Error('total out of range');
    return n;
  };
  return {
    side,
    accepted: sum('accepted'),
    required: sum('required'),
    delivered: sum('delivered'),
    mediaDispatches: sum('mediaDispatches'),
    missing: sum('missing'),
    costMicros: sum('costMicros'),
    redoCostMicros: sum('redoCostMicros'),
    costPerAcceptedMicros: sum('accepted')
      ? sum('costMicros') / sum('accepted')
      : null,
    retakes: sum('retakes'),
    humanSeconds: sum('humanSeconds'),
    modelSeconds: sum('modelSeconds'),
    providerSeconds: sum('providerSeconds'),
  };
}

export function scoreStudy(
  control: BlindKey,
  commitment: string,
  reviews: unknown,
) {
  const plan = control.study;
  const rows = unblind(control, commitment, reviews).map(x => measure(x, plan));
  const locked = digest(plan);
  const reports = tasks.map(task => {
    const selected = rows.filter(r => r.task === task);
    return {
      task,
      totals: sides.map(side => totals(selected, side)),
      metrics: metrics[task].map(m =>
        compare(task, m, selected, plan, digest([locked, task, m])),
      ),
    };
  });
  const summary = reports.flatMap(r => r.metrics);
  const faults = rows
    .filter(r => r.safety.length || r.unreopenable)
    .map(r => ({
      id: r.id,
      side: r.side,
      safety: r.safety,
      unreopenable: r.unreopenable,
    }));
  const verdict = faults.length
    ? 'blocked'
    : plan.scope === 'exercise'
      ? 'exercise'
      : summary.some(m => m.verdict === 'behind')
        ? 'behind'
        : summary.every(m => m.verdict === 'meets') &&
            !rows.some(r => r.side === 'candidate' && (r.over || r.missing > 0))
          ? 'meets'
          : 'insufficient';
  return {
    protocol: plan.protocol,
    track: plan.track,
    scope: plan.scope,
    locked,
    commitment,
    reviewDigest: digest(reviews),
    verdict,
    faults,
    reports,
    rows,
  };
}
