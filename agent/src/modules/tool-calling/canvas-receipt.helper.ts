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

// Only include authorized display fields in the user message. A preview
// can be incomplete; edits of longer text still need a detail read.
const sceneOverview = z.object({
  canvas_id: z.uuid(),
  writable: z.literal(true),
  revision: z.unknown(),
  commit_seq: z.unknown(),
  truncated_list: z.boolean().optional(),
  nodes: z
    .array(
      z.object({
        id: z.uuid(),
        node_type: z.string().max(64),
        title: z.string().max(256),
        text_preview: z.string().max(321).optional(),
      }),
    )
    .max(200),
});

export function canvasSceneContext(canvasId: string, data: unknown) {
  const snapshot = sceneOverview.safeParse(data).data;
  const revision = canvasRevision(snapshot?.revision);
  if (
    !snapshot ||
    snapshot.canvas_id !== canvasId ||
    !revision ||
    canvasRevision(snapshot.commit_seq) === undefined
  )
    throw new Error('canvas_inspect_required');
  const {nodes, truncated_list} = snapshot;
  const context = {
    canvas_id: canvasId,
    revision,
    truncated_list: !!truncated_list || nodes.length > 32,
    nodes: nodes.slice(0, 32),
  };
  return JSON.stringify(context)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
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

type ReadNodes = (ids: string[]) => Promise<unknown>;

// Go accepts at most 32 detail IDs per inspect. Bind each page to the
// authorized commit, including the original order even if Go reorders rows.
export async function readDetails(
  canvasId: string,
  ids: string[],
  revision: number,
  seq: number,
  read: ReadNodes,
  requireSequence = false,
) {
  const details = [];
  for (let i = 0; i < ids.length; i += 32) {
    const slice = ids.slice(i, i + 32);
    const result = sceneDetails.parse(await read(slice));
    if (
      result.canvas_id !== canvasId ||
      canvasRevision(result.revision) !== revision ||
      ((requireSequence || result.commit_seq !== undefined) &&
        canvasRevision(result.commit_seq) !== seq) ||
      result.details.length !== slice.length
    )
      throw new Error('canvas_scene_unconfirmed');
    for (const id of slice) {
      const actual = result.details.find(d => d.id === id);
      if (!actual) throw new Error('canvas_scene_unconfirmed');
      details.push(actual);
    }
  }
  return details;
}

async function readScene(receipt: Record<string, unknown>, read: ReadNodes) {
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
  const details = await readDetails(scene.canvas_id, ids, revision, seq, read);
  const cards = scene.created_nodes.map(({ref, kind}, i) => ({
    ref,
    kind,
    title: details[i]!.title,
    text: details[i]!.text,
  }));
  return {scene, cards, ids, revision, seq};
}

const nodeChanges = z
  .array(
    z.object({
      node_id: z.uuid(),
      title: z.string().optional(),
      text: z.string().optional(),
    }),
  )
  .min(1)
  .max(60);

// Layout/edge-only changes do not deliver a text scene. Reject ambiguous
// edits before issuing a write, when retrying is still safe.
export function canvasContentChanges(updates: unknown) {
  if (
    !Array.isArray(updates) ||
    !updates.some(item => item?.text !== undefined || item?.title !== undefined)
  )
    return undefined;
  const changes = nodeChanges.parse(updates);
  if (new Set(changes.map(change => change.node_id)).size !== changes.length)
    throw new Error('canvas_scene_unconfirmed');
  return changes;
}

// Public receipt metadata contains references only. Resolve content through
// current Canvas authorization; never persist tool input or inferred diffs.
function creationChange(revision: number, seq: number) {
  return {version: 1, kind: 'create', revision, commit_seq: seq} as const;
}

export type CanvasSceneChange =
  | ReturnType<typeof creationChange>
  | Awaited<ReturnType<typeof verifySceneEdit>>;

// An edit receipt contains only an operation count. Verify the original IDs
// and submitted content against the authorized projection before announcing it.
export async function verifySceneEdit(
  receipt: Record<string, unknown>,
  changes: z.infer<typeof nodeChanges>,
  previousRevision: number,
  previousSequence: number,
  read: ReadNodes,
) {
  if (
    receipt.status !== 'updated' ||
    typeof receipt.canvas_id !== 'string' ||
    !Number.isSafeInteger(receipt.operation_count) ||
    Number(receipt.operation_count) < changes.length ||
    canvasRevision(receipt.revision) !== previousRevision + 1 ||
    canvasRevision(receipt.commit_seq) !== previousSequence + 1
  )
    throw new Error('canvas_scene_unconfirmed');
  const ids = changes.map(item => item.node_id);
  const details = await readDetails(
    receipt.canvas_id,
    ids,
    previousRevision + 1,
    previousSequence + 1,
    read,
    true,
  );
  for (const [i, item] of changes.entries()) {
    const actual = details[i]!;
    if (
      (item.title !== undefined && actual.title !== item.title.trim()) ||
      (item.text !== undefined && actual.text !== item.text.trim())
    )
      throw new Error('canvas_scene_unconfirmed');
  }
  const targets = changes.flatMap(item => {
    const fields = (['title', 'text'] as const).filter(
      field => item[field] !== undefined,
    );
    return fields.length ? [{node_id: item.node_id, fields}] : [];
  });
  if (!targets.length) throw new Error('canvas_scene_unconfirmed');
  return {
    version: 1,
    kind: 'update',
    base_revision: previousRevision,
    revision: previousRevision + 1,
    commit_seq: previousSequence + 1,
    targets,
  } as const;
}

// Verify against the authorized Canvas projection, never against the model's answer.
export async function verifyScene(
  receipt: Record<string, unknown>,
  nodes: unknown,
  read: (ids: string[]) => Promise<unknown>,
) {
  const expected = submittedCards.parse(nodes);
  const {cards, revision, seq} = await readScene(receipt, read);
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
  return creationChange(revision, seq);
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
  const {ids, cards, revision, seq} = await readScene(receipt, read);
  if (sceneProjectionDigest(cards) !== digest)
    throw new Error('canvas_scene_unconfirmed');
  return {
    canvas_id: source.canvas_id,
    change: creationChange(revision, seq),
    created_node_ids: ids,
    created_count: ids.length,
    revision,
    focus_node_id: ids.find(id => id === receipt.focus_node_id) ?? ids[0],
  };
}
