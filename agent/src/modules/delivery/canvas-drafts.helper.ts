import {z} from 'zod';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import {DomainError} from '../skill/skill-domains.loader.js';
import type {PinnedSkill} from '../skill/skill-definition.loader.js';

import {
  draftCardKind as kinds,
  type draftResult,
  parseDraftResult,
} from '../skill/skill-draft-result.parser.js';
export {parseDraftResult};

// Builtin canvas-draft skills bound to private canvas sessions declare their
// allowed draft card kinds here; sessions without a bound canvas skip draft
// parsing and deliver ordinary markdown responses.
const skills = new Map<string, readonly z.infer<typeof kinds>[]>([
  ['episode-script-analysis', ['script']],
  ['chapter-asset-extraction', ['character', 'scene', 'prop']],
  ['short-drama-storyboard', ['shot']],
]);
export function selectedDraftKinds(
  manifest: Record<string, unknown>,
  packages: readonly PinnedSkill[],
) {
  const pins = z
    .array(z.object({name: z.string(), digest: z.string()}))
    .safeParse(manifest.builtin_skills);
  return new Set(
    pins.success
      ? pins.data.flatMap(({name, digest}) =>
          packages.some(pkg => pkg.name === name && pkg.digest === digest)
            ? (skills.get(name) ?? [])
            : [],
        )
      : [],
  );
}

export function draftInstructions(allowed: ReadonlySet<z.infer<typeof kinds>>) {
  return [
    '这轮的正式文本结果将存为当前画布上的可编辑草稿。',
    '最终答复只返回一个 JSON 对象，格式 {"reply":"给创作者的回复","cards":[{"kind":"卡片类型","title":"简短名称","text":"可独立阅读和编辑的正文"}]}。',
    `可用卡片类型：${[...allowed].join(', ')}。script 每场一张；character、scene、prop 每个资产候选一张；shot 每镜一张。按原文或镜头顺序排序，正文带原文出处和待补项（有则填写）。`,
    '需要创作者补充输入、尚无可交付草稿时，使用空 cards 和明确的回复。单次画布命令最多含 100 张卡片。',
  ].join('\n');
}

export const scriptExcerptPin = z
  .strictObject({
    version_id: z.uuid(),
    lineage_id: z.uuid(),
    source_id: z.uuid(),
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    episode_id: z.uuid().optional(),
    version_span: z.literal(true).optional(),
    continuity: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .refine(
    pin =>
      pin.end > pin.start &&
      pin.end - pin.start <= 8000 &&
      (!pin.version_span || Boolean(pin.episode_id)) &&
      Boolean(pin.episode_id) === Boolean(pin.continuity),
  );
export type ScriptExcerptPin = z.infer<typeof scriptExcerptPin>;
const receipt = z.object({
  status: z.literal('completed'),
  result: z.object({
    status: z.enum(['written', 'reused']),
    canvas_id: z.uuid(),
    source: scriptExcerptPin.optional(),
    content_revision: z
      .string()
      .regex(/^[1-9]\d*$/)
      .optional(),
    commit_seq: z.string().regex(/^\d+$/).optional(),
    nodes: z
      .array(
        z.object({
          node_id: z.uuid(),
          shot_id: z.uuid().optional(),
          kind: kinds,
          title: z.string(),
          position: z.number().int().nonnegative(),
        }),
      )
      .min(1)
      .max(100)
      .optional(),
  }),
});
const envelope = z.object({
  isError: z.boolean().optional(),
  content: z
    .array(z.object({type: z.literal('text'), text: z.string()}))
    .length(1),
});
const draftTool = z.custom<{
  execute(
    args: Record<string, unknown>,
    options: {toolCallId: string; abortSignal: AbortSignal},
  ): Promise<unknown>;
}>(
  tool =>
    typeof tool === 'object' &&
    tool !== null &&
    'execute' in tool &&
    typeof tool.execute === 'function',
);

const canvasSelection = z.strictObject({
  canvas_id: z.uuid(),
  revision: z.string().regex(/^[1-9]\d*$/),
  commit_seq: z.string().regex(/^\d+$/),
  node_ids: z
    .array(z.uuid())
    .min(1)
    .max(32)
    .refine(ids => new Set(ids).size === ids.length),
});
export async function readCanvasSelection(
  tools: Record<string, unknown>,
  runId: string,
  raw: unknown,
  signal: AbortSignal,
  purpose: 'selection' | 'references' = 'selection',
) {
  const pin = canvasSelection.parse(raw);
  const tool = draftTool.parse(
    tools.glowloom_canvas_selection_read ?? tools.canvas_selection_read,
  );
  const response = envelope.parse(
    await tool.execute(pin, {
      toolCallId: runIdentifier(
        runId,
        purpose === 'selection'
          ? 'canvas:read-selection'
          : 'canvas:read-references',
      ),
      abortSignal: signal,
    }),
  );
  if (response.isError) throw new Error('画布或选区已经改变，请重新选择节点。');
  const nodes = z
    .array(
      z.object({
        node_id: z.uuid(),
        title: z.string(),
        kind: z.string(),
        content_version: z.string(),
        media_asset_id: z.uuid().optional(),
        files: z
          .array(
            z.object({
              fileId: z.uuid(),
              version: z.string(),
              purpose: z.string(),
            }),
          )
          .max(64)
          .optional(),
        shot_id: z.uuid().optional(),
        fields: z
          .object({
            framing: z.string().optional(),
            dialogue: z.string().optional(),
          })
          .optional(),
        text: z.string(),
      }),
    )
    .max(32);
  const result = z
    .object({
      status: z.literal('completed'),
      result: z.object({selection: canvasSelection, nodes}),
    })
    .parse(JSON.parse(response.content[0]!.text)).result;
  if (
    result.selection.canvas_id !== pin.canvas_id ||
    result.selection.revision !== pin.revision ||
    result.selection.commit_seq !== pin.commit_seq ||
    result.selection.node_ids.length !== pin.node_ids.length ||
    result.selection.node_ids.some((id, i) => id !== pin.node_ids[i]) ||
    result.nodes.length !== pin.node_ids.length ||
    result.nodes.some((n, i) => n.node_id !== pin.node_ids[i])
  )
    throw new Error('选区回执不匹配。');
  return result.nodes;
}

export const shotFieldName = z.enum(['framing', 'dialogue']);
const fieldChange = z.object({
  canvas_id: z.uuid(),
  node_id: z.uuid(),
  shot_id: z.uuid(),
  field: shotFieldName,
  before: z.string(),
  after: z.string(),
});
export type ShotChange = Omit<
  z.infer<typeof fieldChange>,
  'canvas_id' | 'after'
>;
export async function proposeShotField(
  tools: Record<string, unknown>,
  runId: string,
  change: z.infer<typeof fieldChange>,
  signal: AbortSignal,
) {
  const tool = draftTool.parse(
    tools.glowloom_canvas_shot_field_propose ?? tools.canvas_shot_field_propose,
  );
  const reply = envelope.parse(
    await tool.execute(change, {
      toolCallId: runIdentifier(runId, 'canvas:shot-field-propose'),
      abortSignal: signal,
    }),
  );
  if (reply.isError) throw new Error('无法创建镜头字段建议。');
  const proposal = z
    .object({
      status: z.literal('completed'),
      result: z.object({
        status: z.literal('pending'),
        id: z.uuid(),
        change: fieldChange,
      }),
    })
    .parse(JSON.parse(reply.content[0]!.text));
  if (
    Object.entries(change).some(
      ([k, v]) => proposal.result.change[k as keyof typeof change] !== v,
    )
  )
    throw new Error('镜头建议回执不匹配。');
  return proposal.result;
}

export async function readScriptExcerpt(
  tools: Record<string, unknown>,
  runId: string,
  source: z.infer<typeof scriptExcerptPin>,
  signal: AbortSignal,
  sceneKey?: string,
) {
  const tool = draftTool.parse(
    tools.glowloom_script_excerpt_read ?? tools.script_excerpt_read,
  );
  const key = runIdentifier(
    runId,
    sceneKey ? 'script:read-excerpt:' + sceneKey : 'script:read-excerpt',
  );
  const reply = envelope.parse(
    await tool.execute(source, {toolCallId: key, abortSignal: signal}),
  );
  if (reply.isError) throw new Error('剧本来源已无法读取。');
  const {result} = z
    .object({
      status: z.literal('completed'),
      result: z.object({
        source: scriptExcerptPin,
        text: z.string().min(1).max(16000),
        continuity_text: z.string().optional(),
      }),
    })
    .parse(JSON.parse(reply.content[0]!.text));
  if (
    Object.entries(source).some(
      ([field, value]) => result.source[field as keyof typeof source] !== value,
    )
  )
    throw new Error('剧本来源回执不匹配。');
  return result.continuity_text
    ? `${result.text}\n\n本集已采用的角色与道具设定（仅用于出场主体）：\n${result.continuity_text}`
    : result.text;
}

export async function writeCanvasDrafts(
  tools: Record<string, unknown>,
  runId: string,
  sourceRunId: string,
  cards: z.infer<typeof draftResult>['cards'],
  signal: AbortSignal,
  targetCanvas?: string,
  source?: z.infer<typeof scriptExcerptPin>,
  sceneKey?: string,
  onWriteIssue?: (reason: string) => void,
) {
  const tool = draftTool.safeParse(
    tools.glowloom_canvas_append_drafts ?? tools.canvas_append_drafts,
  );
  if (!tool.success) {
    onWriteIssue?.('tool_unavailable');
    return {status: 'pending' as const};
  }
  const operationId = runIdentifier(
    runId,
    sceneKey ? 'canvas:append-drafts:' + sceneKey : 'canvas:append-drafts',
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    try {
      const result = envelope.safeParse(
        await tool.data.execute(
          {
            operation_id: operationId,
            source_run_id: sourceRunId,
            ...(sceneKey ? {episode_batch: true} : {}),
            cards,
            ...(source ? {source} : {}),
          },
          {toolCallId: operationId, abortSignal: signal},
        ),
      );
      if (!result.success) {
        onWriteIssue?.('invalid_mcp_response');
        break;
      }
      const message = result.data.content[0]?.text ?? '';
      if (result.data.isError) {
        onWriteIssue?.(
          message.match(
            /\b(agent_[a-z_]+|invalid_agent_request|PROJECTION_DRIFT|INVALID_COMMAND_PROJECTION|SQLSTATE [0-9A-Z]{5})\b/,
          )?.[0] ?? 'tool_rejected',
        );
        if (
          /baseline changed|idempotency conflict|agent.*conflict/i.test(message)
        )
          continue;
        break;
      }
      const written = receipt.parse(JSON.parse(message)).result;
      if (targetCanvas && written.canvas_id !== targetCanvas) break;
      return written;
    } catch (error) {
      signal.throwIfAborted();
      onWriteIssue?.(
        error instanceof z.ZodError
          ? 'invalid_canvas_receipt'
          : 'canvas_write_transport',
      );
    }
  }
  return {status: 'pending' as const};
}

export const episodePin = z.strictObject({
  episode_id: z.uuid(),
  continuity: z.string().regex(/^[a-f0-9]{64}$/),
});

// Scene receipts are persisted by Go before advancing to the next model request.
export async function runEpisodeStoryboards(
  tools: Record<string, unknown>,
  runId: string,
  sourceRunId: string,
  canvasId: string,
  input: unknown,
  signal: AbortSignal,
  generate: (prompt: string, sequence: number) => Promise<string>,
  sceneDone: (
    episode: string,
    sequence: number,
    total: number,
    title: string,
    nodes: number,
  ) => Promise<void>,
  onUnconfirmed?: (text: string) => void,
  onWriteIssue?: (reason: string) => void,
) {
  const pin = episodePin.parse(input);
  const tool = draftTool.parse(
    tools.glowloom_script_episode_storyboard_read ??
      tools.script_episode_storyboard_read,
  );
  const reply = envelope.parse(
    await tool.execute(pin, {
      toolCallId: runIdentifier(runId, 'script:episode-plan'),
      abortSignal: signal,
    }),
  );
  if (reply.isError)
    throw new DomainError(
      'domain_dependency_unavailable',
      '本集设定或权限已变化，请回工作室重新核对。',
    );
  const plan = z
    .object({
      status: z.literal('completed'),
      result: z.object({
        canvas_id: z.literal(canvasId),
        episode_id: z.literal(pin.episode_id),
        continuity: z.literal(pin.continuity),
        scenes: z
          .array(
            z.object({
              source: scriptExcerptPin,
              title: z.string(),
              deliveries: z
                .array(
                  z.object({
                    command_id: z.uuid(),
                    shot_titles: z.array(z.string()).optional(),
                  }),
                )
                .nullish(),
            }),
          )
          .min(1),
      }),
    })
    .parse(JSON.parse(reply.content[0]!.text)).result;
  let written = 0;
  let preceding = '';
  for (const [index, scene] of plan.scenes.entries()) {
    signal.throwIfAborted();
    if (
      scene.source.episode_id !== pin.episode_id ||
      scene.source.continuity !== pin.continuity
    )
      throw new DomainError(
        'domain_contract_mismatch',
        '场次与本集设定不匹配。',
      );
    if (scene.deliveries?.length) {
      preceding =
        scene.deliveries.length === 1
          ? [scene.title, ...(scene.deliveries[0]?.shot_titles ?? [])].join(
              '、',
            )
          : scene.title;
      continue;
    }
    const key = String(index + 1);
    const excerpt = await readScriptExcerpt(
      tools,
      runId,
      scene.source,
      signal,
      key,
    );
    const raw = await generate(
      `本集第${index + 1}场，共${plan.scenes.length}场。请只处理当前场。${preceding ? '\n前场分镜（用于衔接）：' + preceding : ''}\n<source>\n${excerpt}\n</source>`,
      index + 1,
    );
    const cards = parseDraftResult(raw, new Set(['shot']));
    if (cards?.cards.length !== 3)
      throw new DomainError(
        'domain_contract_mismatch',
        `第 ${index + 1} 场的分镜不完整。可在整集制作中继续，已有场次将沿用。`,
      );
    const delivery = await writeCanvasDrafts(
      tools,
      runId,
      sourceRunId,
      cards.cards,
      signal,
      canvasId,
      scene.source,
      key,
      onWriteIssue,
    );
    if (
      delivery.status === 'pending' ||
      delivery.nodes?.length !== 3 ||
      !delivery.content_revision ||
      !delivery.source ||
      delivery.source.continuity !== pin.continuity ||
      Object.entries(scene.source).some(
        ([k, v]) => delivery.source?.[k as keyof typeof scene.source] !== v,
      )
    ) {
      onUnconfirmed?.(
        [
          `**第 ${index + 1} 场 · 分镜草稿**（画布写入待确认）`,
          ...cards.cards.map(
            card =>
              `### ${card.title}\n\n${card.text.replaceAll('\n', '  \n')}`,
          ),
        ].join('\n\n'),
      );
      throw new DomainError(
        'domain_dependency_unavailable',
        `第 ${index + 1} 场的画布写入待核对。继续制作时会先读取原回执。`,
      );
    }
    preceding = [scene.title, ...delivery.nodes.map(n => n.title)].join('、');
    if (delivery.status === 'written') written++;
    await sceneDone(
      pin.episode_id,
      index + 1,
      plan.scenes.length,
      scene.title,
      delivery.nodes.length,
    );
  }
  return {episode_id: pin.episode_id, scenes: plan.scenes.length, written};
}
