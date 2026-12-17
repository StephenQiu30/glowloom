import {z} from 'zod';

// Go serializes 64-bit Canvas revisions as decimal strings.
export function canvasRevision(input: unknown) {
  const value =
    typeof input === 'string' && /^(0|[1-9]\d*)$/.test(input)
      ? Number(input)
      : input;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

const createdScene = z.object({
  status: z.literal('written'),
  canvas_id: z.uuid(),
  created_count: z.number().int().positive(),
  created_nodes: z
    .array(z.object({ref: z.string(), node_id: z.uuid()}))
    .min(1)
    .max(60),
});
const submittedCards = z.array(
  z.object({
    ref: z.string(),
    title: z.string(),
    kind: z.string(),
    text: z.string().optional(),
  }),
);
const sceneDetails = z.object({
  revision: z.union([z.number(), z.string()]),
  canvas_id: z.uuid(),
  details: z.array(
    z.object({id: z.uuid(), title: z.string(), text: z.string()}),
  ),
});

// Verify against the authorized Canvas projection, never against the model's answer.
export async function verifyScene(
  receipt: Record<string, unknown>,
  nodes: unknown,
  read: (ids: string[]) => Promise<unknown>,
) {
  const scene = createdScene.parse(receipt);
  const cards = submittedCards.parse(nodes);
  const ids = scene.created_nodes.map(node => node.node_id);
  const byRef = new Map(cards.map(card => [card.ref, card]));
  const revision = canvasRevision(receipt.revision);
  if (
    !revision ||
    !canvasRevision(receipt.commit_seq) ||
    scene.created_count !== ids.length ||
    ids.length !== cards.length ||
    new Set(ids).size !== ids.length ||
    new Set(scene.created_nodes.map(node => node.ref)).size !== ids.length
  )
    throw new Error('canvas_scene_unconfirmed');
  // Go accepts at most 32 detail IDs per inspect.
  for (let i = 0; i < ids.length; i += 32) {
    const result = sceneDetails.parse(await read(ids.slice(i, i + 32)));
    if (
      result.canvas_id !== scene.canvas_id ||
      canvasRevision(result.revision) !== revision
    )
      throw new Error('canvas_scene_unconfirmed');
    for (const node of scene.created_nodes.slice(i, i + 32)) {
      const expected = byRef.get(node.ref);
      const actual = result.details.find(item => item.id === node.node_id);
      if (
        !expected ||
        !actual ||
        actual.title !== expected.title.trim() ||
        (expected.kind === 'text' && actual.text !== expected.text?.trim())
      )
        throw new Error('canvas_scene_unconfirmed');
    }
  }
}
