import {z} from 'zod';
import type {draftResult} from '@/modules/skill/skill-draft-result.parser.js';

const cue = z.strictObject({
  kind: z.enum(['character', 'scene', 'prop']),
  basis: z.enum(['speech', 'voice', 'action', 'heading', 'owner', 'object']),
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\r\n\0]+$/u),
  quote: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .regex(/^[^\r\n\0]+$/u),
});
export type AssetCue = z.infer<typeof cue>;
type Cards = z.infer<typeof draftResult>['cards'];

const key = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/(?:\s+-\s+|\s*[–—·]\s*)/gu, ' – ')
    .replace(/\s+/gu, ' ')
    .trim();

// Optional hints from the same Go read receipt. A title must have its own
// quoted evidence. Never accept a name from the prompt or continuity notes.
export function readAssetCues(raw: unknown, text: string): AssetCue[] {
  if (!Array.isArray(raw) || raw.length > 100) return [];
  return raw.flatMap(value => {
    const checked = cue.safeParse(value);
    if (!checked.success) return [];
    const {name, kind, basis, quote} = checked.data;
    if (!text.includes(quote)) return [];
    if (kind === 'character' && basis === 'action')
      return quote.startsWith(name + ' ') || quote.startsWith(name + ',')
        ? [checked.data]
        : [];
    if (kind === 'character')
      return (basis === 'speech' || basis === 'voice') &&
        (quote === name || quote.split(/[（(]/u, 1)[0]?.trim() === name)
        ? [checked.data]
        : [];
    if (kind === 'scene')
      return basis === 'heading' && quote.includes(name) ? [checked.data] : [];
    if (basis === 'object')
      return name === quote &&
        !key(name).includes("'s ") &&
        !key(name).includes(' of ')
        ? [checked.data]
        : [];
    if (basis !== 'owner') return [];
    const parts = key(name).split("'s ");
    return parts.length === 2 &&
      parts.every(Boolean) &&
      (key(quote) === key(name) ||
        (key(quote).startsWith(parts[0] + ' ') &&
          /\s(?:his|her|their)\s/u.test(key(quote)) &&
          key(quote).endsWith(' ' + parts[1])))
      ? [checked.data]
      : [];
  });
}

const labels = {
  action: '动作出场',
  speech: '发言标签',
  voice: '声音标签，未判定出镜',
  heading: '场头',
  owner: '物品归属',
  object: '可见物件，物主待核对',
};

// Preserve the original model batch, including all conflicting candidates.
// A short label only resolves to a single longer name of the same kind.
export function supplementAssetCards(cards: Cards, cues: AssetCue[]): Cards {
  if (!cards.length || !cues.length) return cards;
  // A slash in a title need not be a location separator. Only split
  // it when Go found these exact places in the same frozen heading.
  const places = cues.filter(c => c.kind === 'scene');
  const combined: Cards = [];
  const speakers = new Set(
    cues.filter(c => c.kind === 'character').map(c => key(c.name)),
  );
  for (const [i, original] of cards.entries()) {
    let card = original;
    if (original.kind === 'character') {
      // A voice direction is part of a performance, not the character's identity.
      // Keep unverified qualifiers (age, disguise, etc.) on the original card.
      const match =
        /^(.+?)\s*[(（]\s*(V\.?\s*O\.?|O\.?\s*[SC]\.?|ON (?:PHONE|TERMINAL)|画外音|内心独白)\s*[)）]$/iu.exec(
          original.title,
        );
      if (match && speakers.has(key(match[1]!))) {
        const text = original.text.includes(match[2]!)
          ? original.text
          : '声音标记：' + match[2] + '\n' + original.text;
        if (text.length <= 4000)
          card = {...original, title: match[1]!.trim(), text};
      }
    }
    const parts = card.title.split(/\s+[/／]\s+/u);
    const first = places.find(
      c =>
        key(c.name) === key(parts[0]!) &&
        key(c.quote).includes(key(card.title)),
    );
    if (
      card.kind === 'scene' &&
      parts.length > 1 &&
      first &&
      combined.length + parts.length + (cards.length - i - 1) <= 100 &&
      parts.every(title =>
        places.some(c => c.quote === first.quote && key(c.name) === key(title)),
      )
    ) {
      for (const title of parts) {
        if (
          !cards.some(c => c.kind === 'scene' && key(c.title) === key(title)) &&
          !combined.some(c => c.kind === 'scene' && key(c.title) === key(title))
        )
          combined.push({...card, title});
      }
    } else combined.push(card);
  }
  for (const {kind, name, basis, quote} of cues) {
    if (combined.length >= 100) break;
    const names = combined.filter(c => c.kind === kind).map(c => key(c.title));
    const target = key(name);
    if (names.includes(target)) continue;
    if (
      kind === 'character' &&
      !target.includes(' ') &&
      names.some(n => n.startsWith(target + ' '))
    )
      continue;
    // Only an exact title above can replace a quoted object. A longer
    // model title can add an unsupported modifier or an unverified owner.
    if (basis === 'owner') {
      const [owner, object] = target.split("'s ");
      if (
        names.some(n => {
          const [who, what] = n.split("'s ");
          return (
            who &&
            owner &&
            (who === owner ||
              who.startsWith(owner + ' ') ||
              owner.startsWith(who + ' ')) &&
            what === object
          );
        })
      )
        continue;
    }
    combined.push({
      kind,
      title: name,
      text: '原文补充 · ' + labels[basis] + ' “' + quote + '”。待补参考。',
    });
  }
  return combined;
}
