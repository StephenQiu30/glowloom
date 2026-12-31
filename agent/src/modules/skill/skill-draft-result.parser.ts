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

// A storyboard or an asset list may start with one short sentence on a separate line.
// Never search arbitrary prose for a JSON fragment or splice multiple results.
function sourceWithoutPreface(raw: string) {
  const text = raw.trimStart();
  const end = text.indexOf('\n');
  if (end < 1 || end > 256 || /[{}[\]`<>]/u.test(text.slice(0, end)))
    return text;
  return text.slice(end + 1).trimStart();
}

// During generation expose only a complete leading reply string, never the
// serialized cards. Committing the draft still requires the full strict schema.
export function storyboardPreview(raw: string) {
  const start = sourceWithoutPreface(raw).replace(/^```(?:json)?\s*/i, '');
  const quoted = /^\{\s*"reply"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(start)?.[1];
  if (!quoted) return;
  try {
    const reply: unknown = JSON.parse(quoted);
    if (typeof reply === 'string' && reply.length <= 8000) return reply.trim();
  } catch {
    // An invalid string is not a public preview.
  }
}

// A scene asset identifies a complete place, including the room. A shooting
// time belongs to its description. Do not split compounds such as ZERO-G.
function assetLocations(cards: z.infer<typeof draftResult>['cards']) {
  const normalized: typeof cards = [];
  const seen = new Map<string, (typeof cards)[number]>();
  for (const item of cards) {
    if (item.kind !== 'scene') {
      normalized.push(item);
      continue;
    }
    const place = item.title
      .replace(
        /^(?:#{1,6}\s+)?(?:INT\.?\/EXT\.|EXT\.?\/INT\.|INT\.|EXT\.|I\/E\.|内外景|内景|外景)[\s:：]+/iu,
        '',
      )
      .replace(
        /(?:\s+-\s+|\s*[–—·]\s*)(?:DAY|NIGHT|MORNING|AFTERNOON|EVENING|DAWN|DUSK|日|夜|白天|夜晚|黄昏|清晨|傍晚|深夜|黎明)$/iu,
        '',
      )
      .trim();
    const title = place
      .replace(/\s+-\s+|\s*[–—·]\s*/gu, ' – ')
      .replace(/\s+/gu, ' ');
    const key = title.normalize('NFKC').toLowerCase();
    const text =
      place !== item.title && !item.text.includes(item.title)
        ? item.text + '\n场头：' + item.title
        : item.text;
    const candidate = card.safeParse({...item, title, text});
    if (!candidate.success) {
      normalized.push(item);
      continue;
    }
    const prior = seen.get(key);
    if (prior) {
      if (prior.text === text) continue;
      const merged = card.safeParse({
        ...prior,
        text: prior.text + '\n\n' + text,
      });
      if (merged.success) {
        prior.text = merged.data.text;
        continue;
      }
      // Keep a separate card if the combined source would be truncated.
    }
    seen.set(key, candidate.data);
    normalized.push(candidate.data);
  }
  return normalized;
}

export function parseDraftResult(
  raw: string,
  allowed: ReadonlySet<z.infer<typeof kinds>>,
  shape?: 'storyboard',
) {
  return inspectDraft(raw, allowed, shape).draft;
}

function inspectDraft(
  raw: string,
  allowed: ReadonlySet<z.infer<typeof kinds>>,
  shape?: 'storyboard',
) {
  const assets =
    allowed.size === 3 &&
    allowed.has('character') &&
    allowed.has('scene') &&
    allowed.has('prop');
  const source =
    shape === 'storyboard' || assets ? sourceWithoutPreface(raw) : raw;
  const json =
    /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(source)?.[1] ?? source;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return {reason: '模型没有返回完整的卡片 JSON，未写入画布。'};
  }
  const schema = shape === 'storyboard' ? storyboardResult : draftResult;
  const result = schema.safeParse(value);
  if (!result.success) {
    // Only reveal a bounded card number and a fixed field label. A Zod
    // diagnostic can include the author's text or arbitrary model keys.
    const issue = result.error.issues[0];
    const [root, index] = issue?.path ?? [];
    if (assets) {
      if (root === 'reply') return {reason: '缺少有效的制作说明，未写入画布。'};
      if (root === 'cards' && index === undefined)
        return {reason: '卡片列表缺失或格式不符，未写入画布。'};
      if (!root && issue?.code === 'unrecognized_keys')
        return {reason: '返回了多余字段，未写入画布。'};
    }
    if (
      assets &&
      root === 'cards' &&
      typeof index === 'number' &&
      index < 100
    ) {
      const item = (value as {cards: unknown[]}).cards[index];
      const checked = card.safeParse(item);
      if (!checked.success) {
        if (checked.error.issues[0]?.code === 'unrecognized_keys')
          return {
            reason: '第 ' + (index + 1) + ' 张卡包含多余字段，未写入画布。',
          };
        const key = checked.error.issues[0]?.path[0];
        const label =
          key === 'title'
            ? '标题'
            : key === 'text'
              ? '说明'
              : key === 'kind'
                ? '类型'
                : '字段';
        return {
          reason:
            '第 ' + (index + 1) + ' 张卡的' + label + '格式不符，未写入画布。',
        };
      }
    }
    return {reason: '卡片字段缺失、超长或格式不符，未写入画布。'};
  }
  if (result.data.cards.some(item => !allowed.has(item.kind)))
    return {reason: '返回的卡片类型不在当前技能范围内，未写入画布。'};
  if (assets) result.data.cards = assetLocations(result.data.cards);
  return {draft: result.data};
}

export interface CanonicalDeliveryValidation {
  valid: boolean;
  reason?: string;
  draft?: NonNullable<ReturnType<typeof parseDraftResult>>;
}

const evidenceReviewSchema = z.object({
  findings: z
    .array(
      z.object({
        judgment: z.enum(['supported', 'contradicted', 'insufficient']),
        statement: z.string().trim().min(1),
        citations: z.array(z.string().regex(/^E[1-9]\d*$/)),
      }),
    )
    .min(1),
});

/**
 * Single source of truth for validating declared skill/domain delivery outputs
 * across `DeliveryRegistryService` and `validateDomainValue`.
 */
export function validateDeliveryOutput(
  output: string,
  spec: {
    type:
      | 'text'
      | 'canvas-scene'
      | 'json-string-list'
      | 'shot-field'
      | 'canvas-cards'
      | 'evidence-review';
    kinds?: readonly string[];
    count?: number;
  },
): CanonicalDeliveryValidation {
  if (spec.type === 'text' || spec.type === 'canvas-scene') {
    return output.trim().length > 0
      ? {valid: true}
      : {valid: false, reason: 'Expected non-empty text output'};
  }
  if (spec.type === 'json-string-list') {
    try {
      const ok = z
        .array(z.string().trim().min(1))
        .min(1)
        .safeParse(JSON.parse(output)).success;
      return ok
        ? {valid: true}
        : {valid: false, reason: 'Expected non-empty JSON string array'};
    } catch {
      return {valid: false, reason: 'Invalid JSON string list'};
    }
  }
  if (spec.type === 'shot-field') {
    const trimmed = output.trim();
    const valid =
      trimmed.length > 0 &&
      Array.from(trimmed).length <= 500 &&
      !/[\r\n]/.test(trimmed) &&
      !output.includes('\0');
    return valid
      ? {valid: true}
      : {
          valid: false,
          reason: 'Expected single-line shot field value (<= 500 chars)',
        };
  }
  if (spec.type === 'canvas-cards') {
    const allowedKinds = new Set(
      (spec.kinds ?? []).filter(
        (k): k is z.infer<typeof kinds> => kinds.safeParse(k).success,
      ),
    );
    const {draft: parsed, reason} = inspectDraft(output, allowedKinds);
    if (!parsed || parsed.cards.length === 0) {
      return {
        valid: false,
        reason: reason ?? '未返回可写入的卡片，请核对选文。',
      };
    }
    if (spec.count !== undefined && parsed.cards.length !== spec.count) {
      return {
        valid: false,
        reason: `Expected exactly ${spec.count} canvas cards, got ${parsed.cards.length}`,
      };
    }
    return {valid: true, draft: parsed};
  }
  try {
    const parsed = evidenceReviewSchema.safeParse(JSON.parse(output));
    return parsed.success
      ? {valid: true}
      : {valid: false, reason: 'Expected structured evidence findings'};
  } catch {
    return {valid: false, reason: 'Invalid evidence review JSON'};
  }
}
