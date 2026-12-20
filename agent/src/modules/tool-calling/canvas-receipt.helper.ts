import {z} from 'zod';
import {sceneProjectionDigest} from '../../infrastructure/go-business/operation-receipt.client.js';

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
    .array(
      z.object({
        ref: z.string(),
        kind: z.string().optional(),
        node_id: z.uuid(),
      }),
    )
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
  commit_seq: z.union([z.number(), z.string()]).optional(),
  revision: z.union([z.number(), z.string()]),
  canvas_id: z.uuid(),
  details: z.array(
    z.object({id: z.uuid(), title: z.string(), text: z.string()}),
  ),
});

// Re-open only the original IDs through the authorized Canvas projection.
// Go accepts at most 32 detail IDs per inspect.
async function readScene(
  receipt: Record<string, unknown>,
  read: (ids: string[]) => Promise<unknown>,
) {
  const scene = createdScene.parse(receipt);
  const ids = scene.created_nodes.map(n => n.node_id);
  const revision = canvasRevision(receipt.revision);
  const seq = canvasRevision(receipt.commit_seq);
  if (
    !revision ||
    !seq ||
    scene.created_count !== ids.length ||
    new Set(ids).size !== ids.length ||
    new Set(scene.created_nodes.map(n => n.ref)).size !== ids.length
  )
    throw new Error('canvas_scene_unconfirmed');
  const cards = [];
  for (let i = 0; i < ids.length; i += 32) {
    const slice = ids.slice(i, i + 32);
    const result = sceneDetails.parse(await read(slice));
    if (
      result.canvas_id !== scene.canvas_id ||
      canvasRevision(result.revision) !== revision ||
      (result.commit_seq !== undefined &&
        canvasRevision(result.commit_seq) !== seq) ||
      result.details.length !== slice.length
    )
      throw new Error('canvas_scene_unconfirmed');
    for (const node of scene.created_nodes.slice(i, i + 32)) {
      const actual = result.details.find(d => d.id === node.node_id);
      if (!actual) throw new Error('canvas_scene_unconfirmed');
      cards.push({
        ref: node.ref,
        kind: node.kind,
        title: actual.title,
        text: actual.text,
      });
    }
  }
  return {scene, cards, ids, revision, seq};
}

// Verify against the authorized Canvas projection, never against the model's answer.
export async function verifyScene(
  receipt: Record<string, unknown>,
  nodes: unknown,
  read: (ids: string[]) => Promise<unknown>,
) {
  const expected = submittedCards.parse(nodes);
  const {cards} = await readScene(receipt, read);
  const byRef = new Map(expected.map(card => [card.ref, card]));
  if (
    cards.length !== expected.length ||
    cards.some(actual => {
      const card = byRef.get(actual.ref);
      return (
        !card ||
        actual.title !== card.title.trim() ||
        (card.kind === 'text' && actual.text !== card.text?.trim())
      );
    })
  )
    throw new Error('canvas_scene_unconfirmed');
}

export interface FrozenSceneSource {
  canvas_id: string;
  revision: string;
  commit_seq: string;
}

// A committed single-write flow can finish from owner evidence alone. Never
// store card text in the operation journal or let a moved head count as proof.
export async function restoreScene(
  source: FrozenSceneSource,
  digest: string,
  receipt: Record<string, unknown>,
  read: (ids: string[]) => Promise<unknown>,
) {
  if (
    receipt.canvas_id !== source.canvas_id ||
    canvasRevision(receipt.revision) !== Number(source.revision) + 1 ||
    canvasRevision(receipt.commit_seq) !== Number(source.commit_seq) + 1 ||
    !/^[0-9a-f]{64}$/.test(digest)
  )
    throw new Error('canvas_scene_unconfirmed');
  const {ids, cards, revision} = await readScene(receipt, read);
  if (sceneProjectionDigest(cards) !== digest)
    throw new Error('canvas_scene_unconfirmed');
  return {
    canvas_id: source.canvas_id,
    created_node_ids: ids,
    created_count: ids.length,
    revision,
    focus_node_id: ids.find(id => id === receipt.focus_node_id) ?? ids[0],
  };
}
