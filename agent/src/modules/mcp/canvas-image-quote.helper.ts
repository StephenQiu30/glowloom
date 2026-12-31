import {createHash} from 'node:crypto';
import {z} from 'zod';
import {
  canvasImageStageId,
  runIdentifier,
} from '@/infrastructure/identity/run-identifier.helper.js';
import type {
  OperationCheckpoint,
  OperationJournal,
} from '@/infrastructure/go-business/operation-receipt.client.js';
import type {CanvasImageAgent} from '@/modules/delegation/canvas-image-agent.client.js';
import {isMcpToolError} from '@/common/mcp-envelope.helper.js';
import {findToolByCanonicalName} from '@/modules/tool-calling/tool-capability.policy.js';
import {canvasRevision} from '@/modules/tool-calling/canvas-receipt.helper.js';
import {canvasReadData} from '@/modules/tool-calling/canvas-read-projection.helper.js';
import {
  executable,
  receipt,
} from '@/modules/mcp/media-result-reference.helper.js';
import {imageFrame} from '@/modules/mcp/image-aspect-ratio.helper.js';

const singleImage = z.object({
  capability: z.literal('image.generate'),
  mode: z.literal('text2image'),
  output_count: z.literal(1).optional(),
});
const imageRequest = singleImage
  .extend({
    model_key: z.string().trim().min(1),
    prompt: z.string().trim().min(1).max(10000),
    params: z.record(z.string(), z.unknown()),
    media_inputs: z.array(z.never()).max(0).optional(),
    source: z.never().optional(),
    result_reference: z.never().optional(),
    result_references: z.never().optional(),
  })
  .strict();
const requestContext = z.object({
  // Set by Pi on the root producer, never read from model tool arguments.
  linkCanvasImage: z.literal(true),
});
const overview = z.object({
  canvas_id: z.uuid(),
  writable: z.literal(true),
  revision: z.unknown(),
  commit_seq: z.unknown().optional(),
  truncated_list: z.boolean().optional(),
  total_edges: z.int().nonnegative().optional(),
  edges: z
    .array(z.object({source_node_id: z.uuid(), target_node_id: z.uuid()}))
    .max(200)
    .optional(),
  details: z
    .array(z.object({id: z.uuid(), node_type: z.string(), text: z.string()}))
    .max(1)
    .optional(),
  nodes: z
    .array(
      z.object({
        id: z.uuid(),
        node_type: z.string(),
        text_preview: z.string().optional(),
        ref_id: z.unknown().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
      }),
    )
    .max(200),
});
const scene = z.object({
  canvas_id: z.uuid(),
  status: z.literal('written'),
  revision: z.unknown(),
  commit_seq: z.unknown(),
  created_nodes: z
    .array(
      z.object({
        node_id: z.uuid(),
        kind: z.string(),
        prompt_node_id: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(2),
});
const signedQuote = z.object({
  operation_id: z.uuid(),
  source: z.strictObject({
    canvas_id: z.uuid(),
    node_id: z.uuid(),
    revision: z.int().positive(),
  }),
});

export type CanvasTextReference = {
  canvasId: string;
  nodeId: string;
  revision: number;
  commitSeq: number;
  text: string;
  requoteNode?: string;
};

// Called only after canvas_selection_read checked the exact pin and order.
// A title, model argument or the contents of a text node cannot enable a link.
export function canvasPromptReference(
  pin: unknown,
  nodes: unknown,
): CanvasTextReference | undefined {
  const ref = z
    .object({
      canvas_id: z.uuid(),
      node_ids: z.tuple([z.uuid()]),
      revision: z.unknown(),
      commit_seq: z.unknown(),
    })
    .safeParse(pin).data;
  const node = z
    .tuple([
      z.object({
        node_id: z.uuid(),
        kind: z.literal('text'),
        text: z.string().trim().min(1),
        media_asset_id: z.never().optional(),
        shot_id: z.never().optional(),
        files: z.array(z.never()).max(0).optional(),
      }),
    ])
    .safeParse(nodes).data?.[0];
  if (!ref || !node || node.node_id !== ref.node_ids[0]) return;
  const revision = canvasRevision(ref.revision),
    commitSeq = canvasRevision(ref.commit_seq);
  if (!revision || commitSeq === undefined) return;
  return {
    canvasId: ref.canvas_id,
    nodeId: node.node_id,
    revision,
    commitSeq,
    text: node.text,
  };
}

interface CanvasImageOptions {
  canvasId: string;
  runId: string;
  signal: AbortSignal;
  agent: CanvasImageAgent | undefined;
  onTargetVerified?: (durationMs: number) => void;
  inspect: unknown;
  create: unknown;
  reserveRead: () => Promise<void>;
  journal: OperationJournal;
  readReference?: () => CanvasTextReference | undefined;
  requiresReference?: boolean;
}

// The host owns this sub-step. A quote always uses the same visible prompt
// and a server-resolved image target, never a node id guessed by the model.
async function stageImage(
  options: CanvasImageOptions,
  request: z.infer<typeof imageRequest>,
) {
  const {prompt, params} = request;
  const {canvasId, runId, signal, agent, inspect, create} = options;
  if (!agent || !executable(inspect) || !executable(create))
    throw new Error('画布服务暂不可用，生图已暂停。');
  await options.reserveRead();
  await agent.discover(signal);
  const context = {
    abortSignal: signal,
    toolCallId: runIdentifier(runId, 'canvas:image:inspect'),
  };
  const reference = options.readReference?.();
  const board = overview.parse(
    canvasReadData(
      await inspect.execute(
        {
          canvas_id: canvasId,
          include_edges: !!reference?.requoteNode,
          ...(reference ? {node_ids: [reference.nodeId]} : {}),
        },
        context,
      ),
    ),
  );
  const revision = canvasRevision(board.revision);
  if (board.canvas_id !== canvasId || !revision)
    throw new Error('canvas_inspect_required');
  let existing: string | undefined;
  if (reference) {
    // The overview only includes the first 200 nodes and 160 characters.
    // A pinned text has a complete, versioned detail even outside that window.
    const selected = board.details?.[0];
    if (
      reference.canvasId !== canvasId ||
      reference.revision !== revision ||
      reference.commitSeq !== canvasRevision(board.commit_seq) ||
      selected?.id !== reference.nodeId ||
      selected.node_type !== 'text' ||
      (prompt === reference.text && selected.text !== prompt)
    )
      throw new Error('canvas_context_changed');
    if (selected.text === prompt) existing = selected.id;
    if (reference.requoteNode) {
      // The earlier run's grant is closed. Inspect under the new grant and
      // freeze a new price only for the same untouched, single-input image.
      const image = board.nodes.filter(n => n.id === reference.requoteNode);
      const edges = board.edges?.filter(
        e => e.target_node_id === reference.requoteNode,
      );
      const frame = draftSize(params);
      if (
        !existing ||
        prompt !== reference.text ||
        board.truncated_list !== false ||
        image.length !== 1 ||
        image[0]?.node_type !== 'image' ||
        image[0].ref_id !== undefined ||
        (frame.width !== undefined &&
          (frame.width !== image[0].width ||
            frame.height !== image[0].height)) ||
        board.total_edges !== board.edges?.length ||
        edges?.length !== 1 ||
        edges[0]?.source_node_id !== existing
      )
        throw new Error('canvas_context_changed');
      return {canvas_id: canvasId, node_id: reference.requoteNode, revision};
    }
  } else if (!board.truncated_list && Array.from(prompt).length <= 160) {
    const matches = board.nodes.filter(
      n => n.node_type === 'text' && n.text_preview === prompt,
    );
    if (matches.length === 1) existing = matches[0]!.id;
  }
  const from = existing ?? 'prompt';
  const callId = canvasImageStageId(runId);
  const key = createHash('sha256').update(callId).digest('hex');
  let confirmed: {op: OperationCheckpoint; id: string} | undefined;
  const journal: OperationJournal = async (op, id) => {
    await options.journal(op, id);
    if (id) confirmed = {op, id};
  };
  const data = scene.parse(
    canvasReadData(
      await create.execute(
        {
          canvas_id: canvasId,
          expected_revision: revision,
          operation_id: callId,
          layout: 'flow_horizontal',
          nodes: [
            ...(existing
              ? []
              : [
                  {
                    ref: from,
                    kind: 'text',
                    title: '画面描述',
                    text: prompt,
                    format: 'plain',
                  },
                ]),
            {
              ref: 'image',
              kind: 'image',
              title: '画面草稿',
              prompt_ref: from,
              ...draftSize(params),
            },
          ],
          edges: [{from, to: 'image'}],
        },
        {abortSignal: signal, operationKey: key, toolCallId: callId, journal},
      ),
    ),
  );
  const image = data.created_nodes.find(n => n.kind === 'image');
  const upstream =
    existing ?? data.created_nodes.find(n => n.kind === 'text')?.node_id;
  if (
    !confirmed ||
    confirmed.op.callId !== callId ||
    confirmed.op.key !== key ||
    !image ||
    !upstream ||
    image.prompt_node_id !== upstream ||
    data.canvas_id !== canvasId ||
    canvasRevision(data.revision) !== revision + 1
  )
    throw new Error('canvas_scene_unconfirmed');
  await options.reserveRead();
  const started = performance.now();
  const target = await agent.resolve(
    canvasId,
    confirmed.op,
    confirmed.id,
    signal,
  );
  if (
    target.canvasId !== canvasId ||
    target.nodeId !== image.node_id ||
    target.promptNodeId !== upstream ||
    target.revision !== canvasRevision(data.revision) ||
    target.commitSeq !== canvasRevision(data.commit_seq) ||
    target.receiptId !== confirmed.id
  )
    throw new Error('canvas_agent_target_mismatch');
  options.onTargetVerified?.(Math.round(performance.now() - started));
  return {
    canvas_id: canvasId,
    node_id: target.nodeId,
    revision: target.revision,
  };
}

// Keep the same physical frame when the asset arrives. Unknown provider
// formats retain Canvas's default box and never alter the quoted parameters.
function draftSize(params: Record<string, unknown>) {
  const value = imageFrame(params);
  if (typeof value !== 'string') return {};
  const match = /^([1-9]\d?):([1-9]\d?)$/.exec(value);
  if (!match) return {};
  const ratio = Number(match[1]) / Number(match[2]);
  if (ratio === 1 || ratio < 1 / 3 || ratio > 3) return {};
  return ratio < 1
    ? {width: Math.round(448 * ratio), height: 448}
    : {width: 448, height: Math.round(448 / ratio)};
}

export function bindCanvasImageQuote(
  tools: Record<string, unknown>,
  options: CanvasImageOptions,
) {
  const quoteEntry = findToolByCanonicalName(tools, 'operation_quote');
  const key = quoteEntry?.key ?? 'operation_quote';
  const quote = quoteEntry?.tool;
  const propose = findToolByCanonicalName(tools, 'operation_propose')?.tool;
  if (!executable(quote) || !executable(propose)) return tools;
  let pending: Promise<Awaited<ReturnType<typeof stageImage>>> | undefined;
  let draft: {prompt: string; ratio: unknown} | undefined;
  let busy = false;
  let submitted = false;
  return {
    ...tools,
    [key]: {
      ...quote,
      async execute(input: unknown, context?: unknown) {
        if (
          (options.readReference &&
            options.requiresReference !== false &&
            !options.readReference()) ||
          !singleImage.safeParse(input).success ||
          !requestContext.safeParse(context).success
        )
          return quote.execute(input, context);
        const request = imageRequest.parse(input);
        const ratio = imageFrame(request.params);
        if (
          busy ||
          submitted ||
          (draft && (request.prompt !== draft.prompt || ratio !== draft.ratio))
        )
          throw new Error('本轮已有一份画面草稿，请先核对。');
        busy = true;
        try {
          draft = {prompt: request.prompt, ratio};
          // Keep the first stageImage promise latched so a post-write target
          // mismatch never triggers a duplicate canvas draft creation on retry.
          pending ??= stageImage(options, request);
          const source = await pending;
          options.signal.throwIfAborted();
          const result = await quote.execute(
            {...request, output_count: 1, source},
            context,
          );
          if (isMcpToolError(result)) return result;
          const offer = signedQuote.parse(receipt(result));
          if (
            offer.source.canvas_id !== source.canvas_id ||
            offer.source.node_id !== source.node_id ||
            offer.source.revision !== source.revision
          )
            throw new Error('canvas_quote_target_mismatch');
          options.signal.throwIfAborted();
          submitted = true;
          // Only requests approval. The creator's existing command and Go's
          // frozen quote remain the sole path to a paid operation.
          await propose.execute(
            {
              operation_id: offer.operation_id,
              expected_canvas_revision: source.revision,
            },
            context,
          );
          return result;
        } finally {
          busy = false;
        }
      },
    },
  };
}
