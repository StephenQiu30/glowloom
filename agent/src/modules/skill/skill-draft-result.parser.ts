import { z } from 'zod';

export const draftCardKind = z.enum([
  'script',
  'character',
  'scene',
  'prop',
  'shot',
]);
const kinds = draftCardKind;
export const draftResult = z
  .object({
    reply: z.string().trim().min(1).max(8000),
    cards: z
      .array(
        z
          .object({
            kind: kinds,
            title: z.string().trim().min(1).max(100),
            text: z.string().trim().min(1).max(4000),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

export function parseDraftResult(
  raw: string,
  allowed: ReadonlySet<z.infer<typeof kinds>>,
) {
  const json = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(raw)?.[1] ?? raw;
  try {
    const result = draftResult.safeParse(JSON.parse(json));
    return result.success &&
      result.data.cards.every((card) => allowed.has(card.kind))
      ? result.data
      : undefined;
  } catch {
    return undefined;
  }
}
