import { z } from 'zod';
import { runIdentifier } from '../business/run-identity.js';
import type { PinnedSkill } from '../skills/loader.js';

const kinds = z.enum(['script', 'character', 'scene', 'prop', 'shot']);
const skills = new Map<string, readonly z.infer<typeof kinds>[]>([
  ['episode-script-analysis', ['script']],
  ['chapter-asset-extraction', ['character', 'scene', 'prop']],
  ['short-drama-storyboard', ['shot']],
]);
const draftResult = z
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

export function selectedDraftKinds(
  manifest: Record<string, unknown>,
  packages: readonly PinnedSkill[],
) {
  const pins = z
    .array(z.object({ name: z.string(), digest: z.string() }))
    .safeParse(manifest.builtin_skills);
  return new Set(
    pins.success
      ? pins.data.flatMap(({ name, digest }) =>
          packages.some((pkg) => pkg.name === name && pkg.digest === digest)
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

const receipt = z.object({
  status: z.literal('completed'),
  result: z.object({
    status: z.enum(['written', 'reused']),
    canvas_id: z.uuid(),
  }),
});
const envelope = z.object({
  isError: z.boolean().optional(),
  content: z
    .array(z.object({ type: z.literal('text'), text: z.string() }))
    .length(1),
});
const draftTool = z.custom<{
  execute(
    args: Record<string, unknown>,
    options: { toolCallId: string; abortSignal: AbortSignal },
  ): Promise<unknown>;
}>(
  (tool) =>
    typeof tool === 'object' &&
    tool !== null &&
    'execute' in tool &&
    typeof tool.execute === 'function',
);

export async function writeCanvasDrafts(
  tools: Record<string, unknown>,
  runId: string,
  sourceRunId: string,
  cards: z.infer<typeof draftResult>['cards'],
  signal: AbortSignal,
) {
  const tool = draftTool.safeParse(
    tools.glowloom_canvas_append_drafts ?? tools.canvas_append_drafts,
  );
  if (!tool.success) return { status: 'pending' };
  const operationId = runIdentifier(runId, 'canvas:append-drafts');
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    try {
      const result = envelope.safeParse(
        await tool.data.execute(
          { operation_id: operationId, source_run_id: sourceRunId, cards },
          { toolCallId: operationId, abortSignal: signal },
        ),
      );
      if (!result.success) break;
      const message = result.data.content[0]?.text ?? '';
      if (result.data.isError) {
        if (
          /baseline changed|idempotency conflict|agent.*conflict/i.test(message)
        )
          continue;
        break;
      }
      return receipt.parse(JSON.parse(message)).result;
    } catch {
      signal.throwIfAborted();
    }
  }
  return { status: 'pending' };
}
