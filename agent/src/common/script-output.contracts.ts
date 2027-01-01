import {z} from 'zod';

// The private Agent / Gateway boundary carries only one of these names. Schema
// definitions and provider options never come from a prompt or a project file.
export const scriptResponseProfile = z.enum([
  'asset_cards_v1',
  'review_findings_v1',
]);
export type ScriptResponseProfile = z.infer<typeof scriptResponseProfile>;

export const draftCardKind = z.enum([
  'script',
  'character',
  'scene',
  'prop',
  'shot',
]);
const assetKinds = draftCardKind.extract(['character', 'scene', 'prop']);
export function isAssetCardSet(kinds: ReadonlySet<string>) {
  return (
    kinds.size === assetKinds.options.length &&
    assetKinds.options.every(k => kinds.has(k))
  );
}

export const assetCards = z.strictObject({
  reply: z.string(),
  cards: z.array(
    z.strictObject({
      kind: assetKinds,
      title: z.string(),
      text: z.string(),
    }),
  ),
});
export const reviewFindings = z.strictObject({
  findings: z.array(
    z.strictObject({
      judgment: z.enum(['supported', 'contradicted', 'insufficient']),
      statement: z.string(),
      citations: z.array(z.string()),
    }),
  ),
});
