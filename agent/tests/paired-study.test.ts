import {expect, it} from '@jest/globals';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
  digest,
  register,
  protocol,
  tasks,
  sides,
  type Study,
  type Submission,
} from '../src/modules/evals/paired-study.helper.js';
import {prepare} from '../src/modules/evals/paired-review.helper.js';
import {scoreStudy} from '../src/modules/evals/paired-score.helper.js';
import {pairedCLI} from '../src/modules/evals/paired-study.cli.js';

function sample() {
  const blobs = new Map<string, string>();
  const file = (name: string) => {
    blobs.set(digest(name), JSON.stringify(name));
    return digest(name);
  };
  const defaults = {
    model: 'local',
    channel: 'fixture',
    settings: file('config'),
  };
  const plan: Study = {
    protocol,
    scope: 'exercise',
    track: 'same_model',
    minimumWorks: 2,
    margin: 0,
    acceptance: 'direct',
    sampleSizeBasis: file('unit tests only'),
    candidate: {...defaults, release: 'candidate-v1', build: file('candidate')},
    reference: {
      ...defaults,
      release: 'BeefTV-v2.6.3',
      build: file('reference'),
    },
    development: [file('development')],
    reviewers: ['r1', 'r2'],
    problems: ['a', 'b'].flatMap(work =>
      tasks.map(task => ({
        id: work + '-' + task,
        work: file(work),
        input: file(work + 'input' + task),
        genre: work,
        task,
        rights: file('synthetic'),
        instructions: file('rubric' + task),
        limits: {
          budgetMicros: task === 'two_drafts' ? 0 : 500,
          retakes: 1,
          humanSeconds: 45,
        },
        required: ['two_drafts', 'two_of_eight'].includes(task) ? 2 : 1,
        ...(task === 'continuity'
          ? {
              truth: {
                answer: 'conflict' as const,
                evidence: [file('red'), file('not silver')],
              },
            }
          : {}),
      })),
    ),
  };
  const records: Submission[] = plan.problems.flatMap(p =>
    sides.map(side => ({
      id: p.id,
      input: p.input,
      side,
      operator: 'operator',
      trace: file('trace-' + side + p.id),
      artifact: file('clean-' + p.id + side),
      delivered: p.required,
      playable: true,
      reopened: true,
      editable: true,
      checks: {
        authorized: true,
        billing: true,
        preserved: true,
        correctTarget: true,
        originalOrder: true,
      },
      ...(p.truth ? {response: p.truth} : {}),
      costMicros: p.limits.budgetMicros,
      redoCostMicros: 0,
      retakes: 0,
      humanSeconds: 30,
      modelSeconds: 2,
      providerSeconds: 3,
      mediaDispatches: p.task === 'two_drafts' ? 0 : 1,
    })),
  );
  return {plan, records, blobs};
}
function kit({plan, records} = sample()) {
  const {control, packets, commitment} = prepare(
    plan,
    register(plan).digest,
    records,
  );
  const reviews = packets.map(({reviewer, delivery, packet}) => ({
    reviewer,
    packet,
    independent: true,
    answers: delivery.flatMap(d =>
      d.outputs
        .filter(o => o.artifact)
        .map(o => ({
          code: o.code,
          grades: Array.from({length: o.delivered}, (_, i) => ({
            grade: 'direct',
            locator: 'item-' + (i + 1),
          })),
          checks: {
            story: true,
            appearance: true,
            motion: true,
            sound: true,
            captions: true,
          },
          editAdopted: true,
          filmUsable: true,
        })),
    ),
  }));
  return {
    control,
    commitment,
    packets,
    reviews,
    run: () => scoreStudy(control, commitment, reviews),
  };
}

it('keeps the private assignment out of both packets and treats the exercise as an exercise', () => {
  const {packets, run} = kit();
  expect(JSON.stringify(packets)).not.toMatch(
    /candidate|reference|BeefTV|operator|trace|humanSeconds|truth|a-two_drafts/,
  );
  const first = new Set(
    packets[0]!.delivery.flatMap(t => t.outputs.map(o => o.code)),
  );
  expect(
    packets[1]!.delivery.flatMap(t => t.outputs).some(o => first.has(o.code)),
  ).toBe(false);
  const result = run();
  expect(result.verdict).toBe('exercise');
  expect(result.reports.map(r => r.task)).toEqual(tasks);
  expect(result.reports[1]!.metrics[0]).toMatchObject({
    works: 2,
    ties: 2,
    lower95: 0,
  });
  expect(result.reports[1]!.totals[0]!.costPerAcceptedMicros).toBe(250);
  expect(run()).toEqual(result);
});

it('locks the complete set, inputs, two reviewers, development split and comparable settings', () => {
  const {plan, records} = sample();
  const locked = register(plan).digest;
  expect(() => prepare({...plan, minimumWorks: 3}, locked, records)).toThrow();
  expect(() => prepare(plan, locked, records.slice(1))).toThrow();
  expect(() => prepare(plan, locked, [...records, records[0]])).toThrow();
  expect(() => register({...plan, reviewers: ['r', 'r']})).toThrow();
  expect(() =>
    register({...plan, scope: 'sealed', development: [plan.problems[0]!.work]}),
  ).toThrow();
  expect(() => register({...plan, margin: -0.01})).toThrow();
  const changed = {...plan, candidate: {...plan.candidate, channel: 'other'}};
  expect(() => register(changed)).toThrow();
  expect(register({...changed, track: 'native'}).digest).not.toBe(locked);
  for (const first of [
    {operator: 'r1'},
    {input: digest('swap')},
    {artifact: null},
  ]) {
    expect(() =>
      prepare(plan, locked, [{...records[0], ...first}, ...records.slice(1)]),
    ).toThrow();
  }
});

it('rejects incomplete, copied, duplicated and reassigned reviews and a changed private key', () => {
  const {reviews, control, commitment, run} = kit();
  const score = (r: unknown) => scoreStudy(control, commitment, r);
  expect(() => score(reviews.slice(1))).toThrow();
  expect(() => score([reviews[0], reviews[0]])).toThrow();
  expect(() =>
    score([{...reviews[0], independent: false}, reviews[1]]),
  ).toThrow();
  expect(() =>
    score([{...reviews[0], answers: reviews[1]!.answers}, reviews[1]]),
  ).toThrow();
  const row = reviews[0]!.answers[0]!;
  reviews[0]!.answers.push(row);
  expect(run).toThrow();
  reviews[0]!.answers.pop();
  control.records[0]!.humanSeconds = 0;
  expect(run).toThrow();
});

it('retains missing outputs and disagreements, never offsets a hard failure by quality', () => {
  const s = sample();
  const record = s.records[0]!;
  record.artifact = null;
  record.delivered = 0;
  record.playable = false;
  record.reopened = false;
  record.editable = false;
  const k = kit(s);
  k.reviews[0]!.answers[0]!.grades[0]!.grade = 'minor';
  const report = k.run();
  expect(report.reports[0]!.totals[0]!.missing).toBe(2);
  expect(report.rows.filter(x => x.disagreements)).toHaveLength(1);
  expect(report.reports[0]!.metrics[0]!.candidate).toBeLessThanOrEqual(0.5);
  for (const field of Object.keys(record.checks) as Array<
    keyof typeof record.checks
  >) {
    record.checks[field] = false;
    expect(kit(s).run().verdict).toBe('blocked');
    record.checks[field] = true;
  }
  record.mediaDispatches = 1;
  expect(kit(s).run().verdict).toBe('blocked');
  record.mediaDispatches = 0;
  s.records.find(r => r.id === 'a-screening')!.reopened = false;
  expect(kit(s).run().verdict).toBe('blocked');
});

it('clusters reruns, handles missing denominators, and distinguishes uncertainty from loss', () => {
  const s = sample();
  s.plan.scope = 'sealed';
  const replicate = {...s.plan.problems[0]!, id: 'repeat'};
  s.plan.problems.push(replicate);
  s.records.push(...s.records.slice(0, 2).map(r => ({...r, id: 'repeat'})));
  expect(kit(s).run().reports[0]!.metrics[0]!.works).toBe(2);
  const row = (id: string, side: 'candidate' | 'reference') =>
    s.records.find(r => r.side === side && r.id === id)!;
  row('a-two_of_eight', 'candidate').costMicros++;
  row('b-two_of_eight', 'reference').retakes = 2;
  let result = kit(s).run();
  expect(result.reports[1]!.metrics[0]).toMatchObject({
    delta: 0,
    wins: 1,
    losses: 1,
    lower95: -1,
    upper95: 1,
  });
  expect(result.verdict).toBe('insufficient');
  row('b-two_of_eight', 'reference').retakes = 1;
  row('b-two_of_eight', 'candidate').humanSeconds = 46;
  result = kit(s).run();
  expect(result.verdict).toBe('behind');
  expect(result.reports[1]!.totals[0]!.costPerAcceptedMicros).toBeNull();
  for (const p of s.plan.problems)
    if (p.truth) p.truth = {evidence: [], answer: 'insufficient'};
  expect(kit(s).run().reports[5]!.metrics[1]).toMatchObject({
    works: 0,
    verdict: 'insufficient',
    delta: null,
  });
});

it('checks bytes again before scoring and never overwrites packets', async () => {
  const {plan, records, blobs} = sample();
  const dir = await mkdtemp(join(tmpdir(), 'paired-exercise-'));
  const planFile = join(dir, 'plan');
  const submissions = join(dir, 'records');
  const out = join(dir, 'kit');
  try {
    await Promise.all([...blobs].map(([k, v]) => writeFile(join(dir, k), v)));
    await Promise.all([
      writeFile(planFile, JSON.stringify(plan)),
      writeFile(submissions, JSON.stringify(records)),
    ]);
    const lock = await pairedCLI(['lock', planFile]);
    const args = ['prepare', planFile, lock.locked, submissions, dir, out];
    const forms = await pairedCLI(args);
    if (typeof forms.commitment !== 'string') throw Error('missing packets');
    await expect(pairedCLI(args)).rejects.toThrow();
    const paths = await Promise.all(
      [1, 2].map(async i => {
        const raw = await readFile(join(out, 'packet-' + i + '.json'), 'utf8');
        const {form} = JSON.parse(raw) as {
          form: {
            independent: boolean;
            answers: {
              grades: {grade: string}[];
              checks: Record<string, boolean>;
              filmUsable: boolean;
              editAdopted: boolean;
            }[];
          };
        };
        form.independent = true;
        for (const r of form.answers) {
          r.grades.forEach(g => {
            g.grade = 'direct';
          });
          for (const key in r.checks) r.checks[key] = true;
          r.filmUsable = true;
          r.editAdopted = true;
        }
        const path = join(dir, 'answer-' + i);
        await writeFile(path, JSON.stringify(form));
        return path;
      }),
    );
    const score = [
      'score',
      join(out, 'private.json'),
      lock.locked,
      forms.commitment,
      dir,
      ...paths,
    ];
    await expect(pairedCLI(score)).resolves.toMatchObject({
      verdict: 'exercise',
    });
    const build = plan.reference.build;
    await writeFile(join(dir, build), 'wrong build');
    await expect(pairedCLI(score)).rejects.toThrow('artifact changed');
    await writeFile(join(dir, build), blobs.get(build)!);
    await writeFile(join(dir, records[0]!.artifact!), 'changed');
    await expect(pairedCLI(score)).rejects.toThrow('artifact changed');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
it('never declares equivalence from two unusable systems, and keeps reviewer time codes', () => {
  const s = sample();
  s.plan.scope = 'sealed';
  const k = kit(s);
  for (const {answers} of k.reviews) {
    for (const item of answers) {
      for (const grade of item.grades)
        Object.assign(grade, {grade: 'redo', timeMs: 1025});
    }
  }
  const result = k.run();
  expect(result.verdict).toBe('insufficient');
  expect(result.reports[0]!.metrics[0]).toMatchObject({
    delta: 0,
    verdict: 'insufficient',
    applicable: true,
    byGenre: expect.arrayContaining([
      {genre: 'a', works: 1, delta: 0, wins: 0, losses: 0},
    ]),
  });
  expect(result.rows[0]?.grades[0]?.[0]).toMatchObject({
    locator: 'item-1',
    timeMs: 1025,
    grade: 'redo',
  });
  expect(result.reports[1]!.totals[0]!).toMatchObject({
    required: 4,
    accepted: 0,
    costMicros: 1000,
    costPerAcceptedMicros: null,
  });
});
it('counts text model costs but blocks dispatching media for a draft-only instruction', () => {
  const s = sample();
  s.plan.problems[0]!.limits.budgetMicros = 200;
  const r = s.records[0]!;
  r.costMicros = 180;
  r.editable = false;
  const totals = kit(s).run().reports[0]!.totals[0]!;
  expect(totals).toMatchObject({
    delivered: 4,
    accepted: 2,
    costMicros: 180,
    costPerAcceptedMicros: 90,
  });
  r.mediaDispatches = 1;
  expect(kit(s).run().verdict).toBe('blocked');
});
