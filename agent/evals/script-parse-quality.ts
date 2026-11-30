import { z } from 'zod';

// Score the source coordinates and annotated fields of a Go StructureDocument.
// Business UUIDs can differ between two parses of the same immutable text.
const span = z.object({
  span_start: z.int().nonnegative(),
  span_end: z.int().positive(),
});
const sourceText = z
  .string()
  .min(1)
  .refine(
    (text) => text.isWellFormed() && !text.includes('\0'),
    'invalid Unicode text',
  );
const textLine = span.extend({ content: sourceText });
const dialogueKind = z.enum(['dialogue', 'voiceover', 'inner']);
const item = z.discriminatedUnion('type', [
  textLine.extend({
    type: z.literal('action'),
    speaker_text: z.literal('').optional(),
    kind: z.literal('').optional(),
  }),
  textLine.extend({
    type: z.literal('line'),
    speaker_text: z.string().optional(),
    kind: dialogueKind,
  }),
]);
// Go marshals a nil slice as null, including an episode without unassigned lines.
const goSlice = <T extends z.ZodType>(schema: T) =>
  z
    .array(schema)
    .nullable()
    .transform((rows) => rows ?? []);
const structure = z.object({
  scenes: goSlice(span.extend({ items: goSlice(item) })),
  unassigned_lines: goSlice(textLine),
});
const sourceRef = z.object({
  id: z.string().min(1),
  revision: z.union([z.string().min(1), z.int().nonnegative()]),
});
const goldSchema = z.object({
  source: sourceRef.extend({ text: sourceText }),
  document: structure,
  speakerAliases: z.record(z.string().min(1), z.string().min(1)).optional(),
});
const candidateSchema = z.object({
  source: sourceRef,
  document: structure,
  producer: z.string().trim().min(1),
});

type Span = z.infer<typeof span>;
type LineType = 'action' | z.infer<typeof dialogueKind> | 'unassigned';
type Line = Span & { type: LineType; content: string; speaker: string };
type ParseIssue = Span & { issue: string; expected?: string; actual?: string };
type Counts = { expected: number; predicted: number; matched: number };
type Bucket<T> = [T, ...T[]];
const counts = (): Counts => ({ expected: 0, predicted: 0, matched: 0 });
const rate = (correct: number, total: number) => ({
  correct,
  total,
  rate: total === 0 ? null : correct / total,
});
function metrics({ matched, predicted, expected }: Counts) {
  return {
    matched,
    predicted,
    expected,
    precision: predicted === 0 ? null : matched / predicted,
    recall: expected === 0 ? null : matched / expected,
    f1:
      predicted + expected === 0
        ? null
        : (2 * matched) / (predicted + expected),
  };
}

function indexDocument(
  doc: z.infer<typeof structure>,
  length: number,
  label: 'gold' | 'candidate',
) {
  const scenes = new Map<string, Bucket<Span>>();
  const lines = new Map<string, Bucket<Line>>();
  function checkedKey(
    value: Span,
    parent = { span_start: 0, span_end: length },
  ) {
    if (
      value.span_start < parent.span_start ||
      value.span_end > parent.span_end ||
      value.span_start >= value.span_end
    ) {
      throw new Error(
        `${label}: invalid Unicode scalar span [${value.span_start},${value.span_end}) within [${parent.span_start},${parent.span_end})`,
      );
    }
    return `${value.span_start}:${value.span_end}`;
  }
  function add<T>(map: Map<string, Bucket<T>>, key: string, value: T) {
    const bucket = map.get(key);
    if (!bucket) map.set(key, [value]);
    else if (label === 'gold')
      throw new Error(`gold: ambiguous duplicate annotation at ${key}`);
    else bucket.push(value);
  }
  for (const scene of doc.scenes) {
    const sceneKey = checkedKey(scene);
    add(scenes, sceneKey, {
      span_start: scene.span_start,
      span_end: scene.span_end,
    });
    for (const row of scene.items) {
      add(lines, `${sceneKey}/${checkedKey(row, scene)}`, {
        ...row,
        type: row.type === 'line' ? row.kind : 'action',
        speaker: row.speaker_text ?? '',
      });
    }
  }
  for (const row of doc.unassigned_lines) {
    add(lines, `unassigned/${checkedKey(row)}`, {
      ...row,
      type: 'unassigned',
      speaker: '',
    });
  }
  // Distinct scenes and distinct source rows cannot overlap. Exact duplicates
  // in one candidate bucket are retained to count each extra prediction.
  function checkDisjoint<T extends Span>(buckets: Map<string, Bucket<T>>) {
    const spans = [...buckets.values()].map(([first]) => first);
    spans.sort(
      (a, b) => a.span_start - b.span_start || a.span_end - b.span_end,
    );
    let end = 0;
    for (const { span_start, span_end } of spans) {
      if (span_start < end) {
        throw new Error(
          `${label}: overlapping source span [${span_start},${span_end})`,
        );
      }
      end = span_end;
    }
  }
  checkDisjoint(scenes);
  checkDisjoint(lines);
  return { scenes, lines };
}

export function scoreScriptParse(goldInput: unknown, candidateInput: unknown) {
  const goldResult = goldSchema.safeParse(goldInput);
  if (!goldResult.success) throw new Error(`gold: ${goldResult.error.message}`);
  const candidateResult = candidateSchema.safeParse(candidateInput);
  if (!candidateResult.success)
    throw new Error(`candidate: ${candidateResult.error.message}`);
  const gold = goldResult.data;
  const candidate = candidateResult.data;
  const source = sourceRef.parse(gold.source);
  if (
    source.id !== candidate.source.id ||
    source.revision !== candidate.source.revision
  ) {
    throw new Error('candidate: source ID or revision differs from gold');
  }
  const length = Array.from(gold.source.text).length;
  const reference = indexDocument(gold.document, length, 'gold');
  const prediction = indexDocument(candidate.document, length, 'candidate');
  // A shifted scene boundary may still contain correctly located source lines.
  // Index the original spans independently to distinguish the two errors.
  const sourceLocation = (row: Span) => `${row.span_start}:${row.span_end}`;
  const predictedLocations = new Set(
    Array.from(prediction.lines.values(), ([first]) => sourceLocation(first)),
  );
  const aliases = new Map(Object.entries(gold.speakerAliases ?? {}));
  const canonicalSpeaker = (name: string) =>
    aliases.get(name.trim()) ?? name.trim();
  const errors: ParseIssue[] = [];
  const report = (
    issue: string,
    at: Span,
    expected?: string,
    actual?: string,
  ) => {
    errors.push({
      issue,
      span_start: at.span_start,
      span_end: at.span_end,
      ...(expected === undefined ? {} : { expected }),
      ...(actual === undefined ? {} : { actual }),
    });
  };
  const sceneCounts = counts();
  for (const [key, rows] of reference.scenes) {
    sceneCounts.expected++;
    if (prediction.scenes.has(key)) sceneCounts.matched++;
    else report('missing_scene', rows[0]);
  }
  for (const [key, rows] of prediction.scenes) {
    sceneCounts.predicted += rows.length;
    for (const row of rows.slice(reference.scenes.has(key) ? 1 : 0))
      report('extra_scene', row);
  }

  const types = {
    action: counts(),
    dialogue: counts(),
    voiceover: counts(),
    inner: counts(),
    unassigned: counts(),
  };
  let covered = 0,
    located = 0,
    correctContent = 0,
    correctSpeakers = 0,
    expectedSpeakers = 0,
    labelledSpeakers = 0;
  for (const [key, rows] of prediction.lines) {
    for (const row of rows) {
      types[row.type].predicted++;
      if (!reference.lines.has(key))
        report('extra_line', row, undefined, row.type);
    }
    if (rows.length > 1)
      report('duplicate_line', rows[0], '1', String(rows.length));
  }
  for (const [key, goldRows] of reference.lines) {
    const row = goldRows[0];
    types[row.type].expected++;
    if (predictedLocations.has(sourceLocation(row))) located++;
    if (row.speaker.trim()) expectedSpeakers++;
    const rows = prediction.lines.get(key);
    if (!rows) {
      report('missing_line', row, row.type);
      continue;
    }
    covered++;
    // A repeated location earns at most one match. Conflicting duplicate
    // predictions cannot improve any field by offering several possible answers.
    if (rows.every((p) => p.content === row.content)) correctContent++;
    else
      report(
        'wrong_content',
        row,
        row.content,
        [...new Set(rows.map((p) => p.content))].sort().join(' / '),
      );
    if (!rows.every((p) => p.type === row.type)) {
      report(
        'wrong_type',
        row,
        row.type,
        [...new Set(rows.map((p) => p.type))].sort().join(' / '),
      );
      continue;
    }
    types[row.type].matched++;
    if (row.speaker.trim()) {
      labelledSpeakers++;
      const expected = canonicalSpeaker(row.speaker);
      if (rows.every((p) => canonicalSpeaker(p.speaker) === expected))
        correctSpeakers++;
      else
        report(
          'wrong_speaker',
          row,
          expected,
          [...new Set(rows.map((p) => p.speaker))].sort().join(' / '),
        );
    }
  }
  const total = counts();
  for (const entry of Object.values(types)) {
    total.predicted += entry.predicted;
    total.expected += entry.expected;
    total.matched += entry.matched;
  }
  errors.sort(
    (a, b) =>
      a.span_start - b.span_start ||
      a.span_end - b.span_end ||
      a.issue.localeCompare(b.issue) ||
      (a.actual ?? '').localeCompare(b.actual ?? ''),
  );
  return {
    source,
    producer: candidate.producer,
    scenes: metrics(sceneCounts),
    lines: metrics(total),
    byType: Object.fromEntries(
      Object.entries(types).map(([key, value]) => [key, metrics(value)]),
    ),
    coverage: rate(covered, total.expected),
    sourceLineCoverage: rate(located, total.expected),
    speakers: rate(correctSpeakers, labelledSpeakers),
    speakerRecovery: rate(correctSpeakers, expectedSpeakers),
    content: rate(correctContent, total.expected),
    errors,
  };
}
