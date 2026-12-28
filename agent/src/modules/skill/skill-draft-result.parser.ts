import {z} from 'zod';

export const draftCardKind = z.enum([
  'script',
  'character',
  'scene',
  'prop',
  'shot',
]);
const kinds = draftCardKind;
const field = z
  .string()
  .max(500)
  .regex(/^[^\n\r\0]+$/u)
  .trim()
  .min(1);
const card = z.strictObject({
  kind: kinds,
  title: z.string().trim().min(1).max(100),
  text: z.string().trim().min(1).max(4000),
});

// Keep dialogue in one editable field. A visible inscription or a different
// line must survive, even if it contains some of the same words.
function shotAction(description: string, dialogue: string) {
  const line = (value: string) => value.trim().replace(/[。.!！?？]+$/u, '');
  if (dialogue === '无' || !line(dialogue)) return description;
  const action = description.replace(
    /([，,]?保留原话|说道|说|回应|回答|低语|开口|喊道|问道|答道)[：:]?\s*(?:“([^”]+)”|‘([^’]+)’|「([^」]+)」|"([^"]+)"|'([^']+)')/gu,
    (match: string, verb: string, ...captures: string[]) => {
      const quoted = captures.slice(0, 5).find(Boolean);
      if (!quoted || line(quoted) !== line(dialogue)) return match;
      return verb.endsWith('保留原话') ? '' : verb;
    },
  );
  if (action === description || !action.trim()) return description;
  return /[。.!！?？]$/u.test(action) ? action : action + '。';
}

// A copied title placeholder is recoverable from the author's visible action.
// Never invent a missing camera direction or spoken line.
function shotTitle(title: string, action: string) {
  if (!['本镜动作', '镜头短标题'].includes(title)) return title;
  const clause = action.split(/[，,。.!！?？；;]/u, 1)[0]?.trim() || action;
  const points = Array.from(clause);
  return points.length > 18 ? points.slice(0, 18).join('') + '…' : clause;
}

// Keep the same editable fields as shot_field_propose. The model supplies
// values only. No markdown parsing or model-provided renderer is involved.
const shot = z
  .strictObject({
    kind: z.literal('shot'),
    title: field.pipe(z.string().max(100)),
    framing: field.refine(value => value !== '景别'),
    movement: field.refine(value => value !== '运镜'),
    duration_seconds: z.number().positive().max(3600),
    description: field.refine(value => value !== '该动作对应的一个原文短句'),
    // An explicitly silent line is a value. A missing line still fails.
    dialogue: z.union([
      field.refine(value => value !== '原句或无'),
      z.literal('').transform(() => '无'),
    ]),
    image_prompt: field.optional(),
    video_prompt: field.optional(),
    source: field.optional(),
  })
  .transform(s => {
    const action = shotAction(s.description, s.dialogue);
    return {
      kind: s.kind,
      title: shotTitle(s.title, action),
      text: [
        '景别：' + s.framing,
        '运镜：' + s.movement,
        '时长：' + String(s.duration_seconds) + ' 秒',
        '画面描述：' + action,
        '对白：' + s.dialogue,
        s.image_prompt && '首帧提示词：' + s.image_prompt,
        s.video_prompt && '视频提示词：' + s.video_prompt,
        s.source && '原文：' + s.source,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  })
  .pipe(card.extend({kind: z.literal('shot')}));

export const draftResult = z
  .object({
    reply: z.string().trim().min(1).max(8000),
    cards: z.array(z.union([card, shot])).max(100),
  })
  .strict();

// Existing workflows can still deliver their documented text format.
// A new storyboard turn must supply the editable shot fields.
const storyboardResult = draftResult.extend({cards: z.array(shot).max(100)});

// A storyboard may start with one short sentence on a separate line.
// Never search arbitrary prose for a JSON fragment or splice multiple results.
function storyboardSource(raw: string) {
  const text = raw.trimStart();
  const end = text.indexOf('\n');
  if (end < 1 || end > 256 || /[{}[\]`<>]/u.test(text.slice(0, end)))
    return text;
  return text.slice(end + 1).trimStart();
}

// During generation expose only a complete leading reply string, never the
// serialized cards. Committing the draft still requires the full strict schema.
export function storyboardPreview(raw: string) {
  const start = storyboardSource(raw).replace(/^```(?:json)?\s*/i, '');
  const quoted = /^\{\s*"reply"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(start)?.[1];
  if (!quoted) return;
  try {
    const reply: unknown = JSON.parse(quoted);
    if (typeof reply === 'string' && reply.length <= 8000) return reply.trim();
  } catch {
    // An invalid string is not a public preview.
  }
}

export function parseDraftResult(
  raw: string,
  allowed: ReadonlySet<z.infer<typeof kinds>>,
  shape?: 'storyboard',
) {
  const source = shape === 'storyboard' ? storyboardSource(raw) : raw;
  const json =
    /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(source)?.[1] ?? source;
  try {
    const schema = shape === 'storyboard' ? storyboardResult : draftResult;
    const result = schema.safeParse(JSON.parse(json));
    return result.success &&
      result.data.cards.every(card => allowed.has(card.kind))
      ? result.data
      : undefined;
  } catch {
    return undefined;
  }
}
