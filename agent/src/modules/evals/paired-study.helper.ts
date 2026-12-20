import {createHash} from 'node:crypto';
import {z} from 'zod';

// This is an offline protocol. Protocol changes require a new registration
// digest, never an override selected after seeing the results.
export const protocol = 'glowloom-paired-v1';
export const tasks = [
  'two_drafts',
  'two_of_eight',
  'costume_edit',
  'recovery',
  'screening',
  'continuity',
] as const;
export type Task = (typeof tasks)[number];
export const sides = ['candidate', 'reference'] as const;
export type Side = (typeof sides)[number];
export const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,70}$/);
export const sha = z.string().regex(/^[0-9a-f]{64}$/);
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const classification = z.enum(['conflict', 'supported', 'insufficient']);
const unique = (xs: readonly string[]) => new Set(xs).size === xs.length;
const evidence = z.array(sha).max(400).refine(unique);
const system = z.strictObject({
  release: identifier,
  build: sha,
  model: identifier,
  channel: identifier,
  settings: sha,
});
const criteria = z.strictObject({
  task: z.enum(tasks),
  required: z.number().int().min(1).max(64),
  work: sha,
  genre: identifier,
  id: identifier,
  input: sha,
  rights: sha,
  instructions: sha,
  seed: identifier.optional(),
  limits: z.strictObject({
    budgetMicros: amount,
    retakes: amount,
    humanSeconds: amount,
  }),
  // Each continuity problem has one independently registered answer.
  truth: z.strictObject({answer: classification, evidence}).optional(),
});
export type Problem = z.infer<typeof criteria>;
export const studySchema = z
  .strictObject({
    protocol: z.literal(protocol),
    scope: z.enum(['exercise', 'sealed']),
    track: z.enum(['same_model', 'native']),
    candidate: system,
    reference: system,
    development: z.array(sha).refine(unique),
    reviewers: z.array(identifier).min(2).max(20).refine(unique),
    minimumWorks: z.number().int().min(2).max(10000),
    sampleSizeBasis: sha,
    margin: z.literal(0),
    acceptance: z.enum(['direct', 'minor_ok']),
    problems: z.array(criteria).min(tasks.length).max(10000),
  })
  .superRefine((s, ctx) => {
    const reject = (message: string) => ctx.addIssue({code: 'custom', message});
    if (s.reference.release !== 'BeefTV-v2.6.3') reject('reference build');
    if (
      s.track === 'same_model' &&
      (['model', 'channel', 'settings'] as const).some(
        k => s.candidate[k] !== s.reference[k],
      )
    )
      reject('unmatched configuration');
    if (!unique(s.problems.map(p => p.id))) reject('duplicate problem');
    const dev = new Set(s.development),
      works = new Map<string, string>(),
      inputs = new Map<string, string>();
    for (const p of s.problems) {
      if (s.scope === 'sealed' && dev.has(p.work))
        reject('development overlap');
      if (works.has(p.work) && works.get(p.work) !== p.genre)
        reject('inconsistent work metadata');
      if (inputs.has(p.input) && inputs.get(p.input) !== p.work)
        reject('input relabelled as another work');
      works.set(p.work, p.genre);
      inputs.set(p.input, p.work);
      if ((p.task === 'continuity') !== !!p.truth) reject('invalid annotation');
      if (
        (p.task === 'two_drafts' || p.task === 'two_of_eight') &&
        p.required !== 2
      )
        reject('two required items');
      if (
        ['continuity', 'costume_edit', 'recovery'].includes(p.task) &&
        p.required !== 1
      )
        reject('single target');
      // Text reasoning has a cost. The no-media rule is enforced on dispatches.
    }
    for (const task of tasks)
      if (!s.problems.some(p => p.task === task))
        reject('missing primary task');
  });
export type Study = z.infer<typeof studySchema>;

export const recordSchema = z.strictObject({
  id: identifier,
  side: z.enum(sides),
  input: sha,
  // Hash of the private trace, itemized costs, edit diff and authorization.
  trace: sha,
  operator: identifier,
  artifact: sha.nullable(),
  delivered: z.number().int().min(0).max(64),
  editable: z.boolean(),
  playable: z.boolean(),
  reopened: z.boolean(),
  checks: z.strictObject({
    authorized: z.boolean(),
    billing: z.boolean(),
    preserved: z.boolean(),
    correctTarget: z.boolean(),
    originalOrder: z.boolean(),
  }),
  costMicros: amount,
  redoCostMicros: amount,
  retakes: amount,
  humanSeconds: amount,
  modelSeconds: amount,
  providerSeconds: amount,
  mediaDispatches: amount,
  response: z.strictObject({answer: classification, evidence}).optional(),
});
export type Submission = z.infer<typeof recordSchema>;

export function digest(value: unknown): string {
  const json = JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1)),
        )
      : v,
  );
  return createHash('sha256').update(json).digest('hex');
}

export function register(raw: unknown) {
  const study = studySchema.parse(raw);
  return {study, digest: digest(study)};
}
