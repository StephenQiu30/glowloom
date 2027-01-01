import {z} from 'zod';

// Only a known profile and opaque, run-local labels cross the private
// boundary. Prompts and project files never provide a schema or options.
export const scriptResponseProfile = z.enum([
  'asset_cards_v1',
  'review_findings_v1',
]);
export type ScriptResponseProfile = z.infer<typeof scriptResponseProfile>;

export const reviewLabel = z.string().regex(/^E[1-9]\d*$/);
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
