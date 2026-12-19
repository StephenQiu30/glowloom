import {z} from 'zod';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import type {TurnLimit} from '../tool-calling/media-turn.policy.js';

export const resultReferenceTool = 'glowloom_operation_result_reference';

const revisions = z.int().positive();
const reference = z.object({
  source_run_id: z.uuid(),
  position: revisions,
  operation_id: z.uuid(),
  output_id: z.uuid(),
  sequence: z.int().nonnegative(),
  media_asset_id: z.uuid(),
  revision: revisions,
});
const match = z.object({state: z.literal('matched'), reference});
const completed = z.object({
  status: z.literal('completed'),
  result: z.unknown(),
});
const envelope = z.object({
  isError: z.literal(false).optional(),
  content: z.tuple([z.object({type: z.literal('text'), text: z.string()})]),
});

function receipt(raw: unknown) {
  const message = envelope.safeParse(raw);
  if (!message.success) return;
  try {
    return completed.safeParse(JSON.parse(message.data.content[0].text)).data
      ?.result;
  } catch {
    return;
  }
}

type Selection = {
  position: number;
  source_run_id?: string;
  durationMs?: number;
  capability: 'image.generate' | 'video.generate';
  role: 'reference_image' | 'first_frame' | 'last_frame';
};

function positiveNumber(value: string) {
  if (/^\d+$/u.test(value)) return Number(value);
  if (value === '两') return 2;
  const digits = ' 一二三四五六七八九';
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(
    value,
  );
  if (tens)
    return (
      10 * (tens[1] ? digits.indexOf(tens[1]) : 1) +
      (tens[2] ? digits.indexOf(tens[2]) : 0)
    );
  return value.length === 1 ? digits.indexOf(value) : -1;
}

function matchesDuration(params: unknown, ms: number) {
  const fields = z.record(z.string(), z.unknown()).safeParse(params).data;
  if (!fields) return false;
  const keys = ['duration', 'duration_seconds', 'duration_ms'].filter(k =>
    Object.hasOwn(fields, k),
  );
  if (keys.length !== 1) return false;
  const key = keys[0]!;
  return fields[key] === (key === 'duration_ms' ? ms : ms / 1000);
}

const explicit = z.object({references: z.array(z.unknown()).min(1)});
const quotedRun = z.object({run_id: z.uuid()});

// This recognizes a reference, never authorization. A current attachment or
// canvas selection takes precedence over inferring a previous result.
export function selectImage(
  goal: string,
  input: Record<string, unknown> | undefined,
  limit: TurnLimit | undefined,
): Selection | 'clarify' | undefined {
  if (limit && limit !== 'media-only') return;
  if (
    (Array.isArray(input?.media_pins) && input.media_pins.length) ||
    explicit.safeParse(input?.draft).success
  )
    return;
  const text = goal
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|\x60[^\x60]*\x60/gu, '')
    .replace(/\s+/gu, '');
  // A position in a set the user has just asked to generate is not a
  // reference to an existing result from an older turn.
  if (
    /(?:生成|制作|画|出)[一二两三四五六七八九十\d]+张.{0,40}(?:再|然后|接着|之后|并).*第/u.test(
      text,
    )
  )
    return;
  const positions = [
    ...text.matchAll(/第([0-9]+|[一二两三四五六七八九十]+)张/gu),
  ];
  if (
    !positions.length ||
    !/(?:用|把|将|拿|选|基于|按|让|参考|^第)/u.test(text)
  )
    return;
  const video = /(?:视频|动起来|短片|首帧|尾帧)/u.test(text);
  const image = /(?:修改|调整|重绘|换|改|生图|生成|再画|做一版)/u.test(text);
  if (
    (!video && !image) ||
    /(?:提示词|建议|方案|为什么|怎么|如何|能不能|可不可以|价格|进度|情况)/u.test(
      text,
    )
  )
    return;
  const position = positiveNumber(positions[0]![1]!);
  const durations = video
    ? [
        ...text.matchAll(
          /(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)(?:秒|s\b)/giu,
        ),
      ]
    : [];
  const seconds = durations[0]?.[1];
  const durationMs =
    seconds === undefined
      ? undefined
      : (seconds.includes('.') ? Number(seconds) : positiveNumber(seconds)) *
        1000;
  const source = quotedRun.safeParse(input?.quote).data?.run_id;
  if (
    positions.length !== 1 ||
    durations.length > 1 ||
    (durationMs !== undefined &&
      (!Number.isSafeInteger(durationMs) || durationMs <= 0)) ||
    /(?:\d|[一二两三四五六七八九十])(?:到|至|~|～|-)(?:\d|[一二两三四五六七八九十])+(?:秒|s\b)/iu.test(
      text,
    ) ||
    position < 1 ||
    position > 64 ||
    (input?.quote !== undefined && input.quote !== null && !source) ||
    input?.references_unavailable === true ||
    /(?:首尾帧|[和与、]|不要用|别用)/u.test(text)
  )
    return 'clarify';
  return {
    position,
    ...(durationMs !== undefined ? {durationMs} : {}),
    ...(source ? {source_run_id: source} : {}),
    capability: video ? 'video.generate' : 'image.generate',
    role:
      !video || /风格|参考图/u.test(text)
        ? 'reference_image'
        : /尾帧/u.test(text)
          ? 'last_frame'
          : 'first_frame',
  };
}

type Tool = {execute: (input: unknown, context?: unknown) => Promise<unknown>};
function executable(value: unknown): value is Tool {
  return (
    !!value &&
    typeof value === 'object' &&
    'execute' in value &&
    typeof value.execute === 'function'
  );
}
type BoundImage = {
  tools: Record<string, unknown>;
  clarification?: string;
  context?: string;
};

export async function bindImageReference(
  selection: Selection | 'clarify',
  reader: unknown,
  tools: Record<string, unknown>,
  runId: string,
  signal: AbortSignal,
): Promise<BoundImage> {
  const unavailable = {
    tools: {},
    clarification: '请在原结果中重新选择一张可用的图片，再继续制作。',
  };
  if (selection === 'clarify' || !executable(reader)) return unavailable;
  const {capability, role, durationMs, ...choice} = selection;
  const mode =
    capability === 'image.generate'
      ? 'image2image'
      : role === 'reference_image'
        ? 'omni_reference'
        : 'image2video';
  signal.throwIfAborted();
  const result = receipt(
    await reader.execute(choice, {
      toolCallId: runIdentifier(runId, 'image-result:read'),
      abortSignal: signal,
    }),
  );
  signal.throwIfAborted();
  if (z.object({state: z.literal('ambiguous')}).safeParse(result).success)
    return {
      tools: {},
      clarification: '会话中有多组结果，请选择要使用的那张图片。',
    };
  const ref = match.safeParse(result).data?.reference;
  if (
    !ref ||
    ref.position !== choice.position ||
    (choice.source_run_id && ref.source_run_id !== choice.source_run_id)
  )
    return unavailable;

  const asset = {
    asset_id: ref.media_asset_id,
    revision: ref.revision,
    media_kind: 'image',
  };
  const inspect = z.strictObject({
    asset_id: z.literal(asset.asset_id),
    revision: z.literal(asset.revision),
    media_kind: z.literal('image'),
  });
  const item = {media_asset_id: asset.asset_id, role};
  const quote = z
    .object({
      capability: z.literal(capability),
      mode: z.literal(mode),
      output_count: z.literal(1).optional(),
      source: z.never().optional(),
      result_reference: z.never().optional(),
      media_inputs: z.tuple([
        z.strictObject({
          media_asset_id: z.literal(item.media_asset_id),
          role: z.literal(role),
        }),
      ]),
    })
    .passthrough();
  const operation = z.object({operation_id: z.uuid()});
  const quoted = new Set<string>();
  const scoped: Record<string, unknown> = {};
  for (const [key, tool] of Object.entries(tools)) {
    if (!executable(tool)) continue;
    const name = key.replace(/^glowloom_/, '');
    if (name === 'catalog_models') scoped[key] = tool;
    else if (name === 'media_reference_inspect') {
      scoped[key] = {
        ...tool,
        execute: (input: unknown, ctx?: unknown) =>
          tool.execute(inspect.parse(input), ctx),
      };
    } else if (name === 'operation_quote') {
      scoped[key] = {
        ...tool,
        execute: async (input: unknown, ctx?: unknown) => {
          const parsed = quote.safeParse(input);
          if (!parsed.success)
            throw new Error('请使用已选择的图片及对应角色重新报价。');
          if (
            durationMs !== undefined &&
            !matchesDuration(parsed.data.params, durationMs)
          )
            throw new Error(
              '请使用用户指定的 ' + durationMs / 1000 + ' 秒时长重新报价。',
            );
          const result = await tool.execute(
            {...parsed.data, result_reference: ref},
            ctx,
          );
          const id = operation.safeParse(receipt(result)).data?.operation_id;
          if (id) quoted.add(id);
          return result;
        },
      };
    } else if (name === 'operation_propose') {
      scoped[key] = {
        ...tool,
        execute: async (input: unknown, ctx?: unknown) => {
          if (!quoted.has(operation.parse(input).operation_id))
            throw new Error('请先为本轮选择的图片取得有效报价。');
          return tool.execute(input, ctx);
        },
      };
    }
  }
  return {
    tools: scoped,
    context: [
      `已核实本轮选择了第${choice.position}张图片。不得替换素材或自行猜测图片内容。`,
      ...(durationMs !== undefined
        ? [
            `请在模型支持的 params 时长字段中准确填写 ${durationMs / 1000} 秒，不支持时说明限制。`,
          ]
        : []),
      '读取画面时只使用以下版本 ' + JSON.stringify(asset),
      '仅按作者要求准备单项报价，保留时长等要求并等待重新确认。使用 ' +
        JSON.stringify({capability, mode, media_inputs: [item]}) +
        '，不填 result_reference，由系统复核来源。',
    ].join('\n'),
  };
}
