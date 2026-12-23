import {referenceResult} from '../tool-calling/reference-content.helper.js';
import {z} from 'zod';
import {runIdentifier} from '../../infrastructure/identity/run-identifier.helper.js';
import type {
  TurnLimit,
  SingleImageLimit,
} from '../tool-calling/media-turn.policy.js';

export const resultReferenceTool = 'glowloom_operation_result_reference';

const mediaPins = z
  .array(
    z.object({
      sourceId: z.uuid(),
      sourceVersion: z.string(),
      mediaKind: z.enum(['image', 'video', 'document']),
    }),
  )
  .max(90);
const inspection = z.object({
  asset_id: z.uuid(),
  revision: z.int().positive(),
  media_kind: z.enum(['image', 'video', 'document']),
});

export function matchesPinnedSource(pins: unknown, args: unknown) {
  const item = inspection.safeParse(args).data;
  return (
    !!item &&
    mediaPins
      .safeParse(pins)
      .data?.some(
        pin =>
          pin.sourceId === item.asset_id &&
          pin.sourceVersion === String(item.revision) &&
          pin.mediaKind === item.media_kind,
      ) === true
  );
}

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

export function receipt(raw: unknown) {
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
  lastPosition?: number;
  require_unique?: true;
  reviewBeforeEdit?: true;
  source_run_id?: string;
  durationMs?: number;
  capability: 'image.generate' | 'video.generate' | 'review';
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

// Only bind a pair when the author has assigned both ends. Never infer
// endpoints from a list of image numbers or from order of completion.
function framePair(text: string, positions: RegExpMatchArray[]) {
  if (
    positions.length !== 2 ||
    /(?:首帧|尾帧|首尾帧)/u.test(text.slice(0, positions[0]!.index)) ||
    /(?:不要|不再|别用|不用|不能|或|还是|风格|参考图|其他|另外|取消|不要用|改[用为成])/u.test(
      text,
    )
  )
    return;
  const left = positions[0]!,
    right = positions[1]!;
  const a = positiveNumber(left[1]!),
    b = positiveNumber(right[1]!);
  if (a === b || Math.min(a, b) < 1 || Math.max(a, b) > 64) return;
  const body = text.slice(left.index);
  const roles = [...body.matchAll(/首帧|尾帧|首尾帧/gu)].map(x => x[0]);
  const label =
    /^(?:图片|图)?(?:来)?(?:做|作|作为|当|当作|用作|设为|是|为)?(首帧|尾帧)/u;
  const mid = text.slice(left.index! + left[0].length, right.index);
  const tail = text.slice(right.index! + right[0].length);
  if (
    roles.length === 1 &&
    /^(?:和|与|、|，|,)$/u.test(mid) &&
    /^分别(?:作为|用作|做|作|当作|设为|是|为)?首尾帧/u.test(tail)
  )
    return {position: a, lastPosition: b};
  const first = label.exec(mid)?.[1],
    second = label.exec(tail)?.[1];
  if (roles.length !== 2 || !first || !second || first === second) return;
  return first === '首帧'
    ? {position: a, lastPosition: b}
    : {position: b, lastPosition: a};
}

// This recognizes a reference, never authorization. A current attachment or
// canvas selection takes precedence over inferring a previous result.
export function selectImage(
  goal: string,
  input: Record<string, unknown> | undefined,
  limit: TurnLimit | undefined,
): Selection | 'clarify' | undefined {
  if (limit && limit !== 'media-only' && limit !== 'draft') return;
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
  const sole =
    !positions.length &&
    /(?:刚刚|刚才|上一轮|上次)(?:(?:生成|出|画|做)(?:好|完|出来)?)?的?(?:那|这|一|那一|这一)?张(?:图|照片|原图)/u.test(
      text,
    );
  if (!positions.length && !sole) return;
  const review =
    /(?:再看|重看|复查|重查|检查|核对|审阅|复核|确认一下|看看|看一下)/u.test(
      text,
    ) &&
    !/(?:不(?:要|用|能)?|别|无需)(?:再|重新)?(?:看|检查|核对|复查|审阅|复核)|(?:价格|进度|状态|估价|报价|费用|怎么|如何|能不能|有没有生成|为什么|解释|流程)/u.test(
      text,
    );
  if (review) {
    const position = sole ? 1 : positiveNumber(positions[0]![1]!);
    const source = quotedRun.safeParse(input?.quote).data?.run_id;
    if (
      (!sole && positions.length !== 1) ||
      position < 1 ||
      position > 64 ||
      input?.references_unavailable === true ||
      (input?.quote !== undefined && input.quote !== null && !source) ||
      /(?:[和与、](?:第?[一二两三四五六七八九十\d]+张?|另[一两]?张|其他图)|不要用|别用)/u.test(
        text,
      )
    )
      return 'clarify';
    // A review alone grants no write tools. Only allow a separate proposal
    // when the author explicitly requests an edited image after that review.
    const edit =
      limit !== 'draft' &&
      /(?:改成|改为|替换|修正|修改|调整|修复).{0,60}(?:再|并|然后|重新)(?:生成|出|画)(?:一|1)张(?:图|照片)/u.test(
        text,
      ) &&
      !/(?:不要|先不|不用|不必|禁止|无需|别|仅看|只看|建议|方案|提示词|视频|如果|要是|[?？])/u.test(
        text,
      );
    return {
      position,
      ...(sole ? {require_unique: true} : {}),
      ...(source ? {source_run_id: source} : {}),
      ...(edit
        ? {
            reviewBeforeEdit: true as const,
            capability: 'image.generate' as const,
          }
        : {capability: 'review' as const}),
      role: 'reference_image',
    };
  }
  if (sole) return;
  if (
    limit === 'draft' ||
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
    durations.length > 1 ||
    (durationMs !== undefined &&
      (!Number.isSafeInteger(durationMs) || durationMs <= 0)) ||
    /(?:\d|[一二两三四五六七八九十])(?:到|至|~|～|-)(?:\d|[一二两三四五六七八九十])+(?:秒|s\b)/iu.test(
      text,
    ) ||
    position < 1 ||
    position > 64 ||
    (input?.quote !== undefined && input.quote !== null && !source) ||
    input?.references_unavailable === true
  )
    return 'clarify';
  const pair = video ? framePair(text, positions) : undefined;
  if (
    !pair &&
    (positions.length !== 1 ||
      /(?:首尾帧|尾帧|[和与、]|不要用|别用)/u.test(text))
  )
    return 'clarify';
  return {
    ...(pair ?? {position}),
    ...(durationMs !== undefined ? {durationMs} : {}),
    ...(source ? {source_run_id: source} : {}),
    capability: video ? 'video.generate' : 'image.generate',
    role:
      !video || /风格|参考图/u.test(text) ? 'reference_image' : 'first_frame',
  };
}

type Tool = {execute: (input: unknown, context?: unknown) => Promise<unknown>};
export function executable(value: unknown): value is Tool {
  return (
    !!value &&
    typeof value === 'object' &&
    'execute' in value &&
    typeof value.execute === 'function'
  );
}
export type BoundImage = {
  unavailable?: string;
  review?: () => Promise<
    {type: 'image'; data: string; mimeType: 'image/jpeg'}[] | undefined
  >;
  tools: Record<string, unknown>;
  clarification?: string;
  context?: string;
};

// Bind the proposal to the sole successful quote of this turn. The same
// wrapper is shared by the producer, explicit methods and delegated steps.
export function bindSingleImage(
  tools: Record<string, unknown>,
  rule: SingleImageLimit,
) {
  const scoped: Record<string, unknown> = {};
  const quote = z
    .object({
      capability: z.literal('image.generate'),
      mode: z.enum(['text2image', 'image2image']),
      output_count: z.literal(1).optional(),
      params: z.record(z.string(), z.unknown()),
    })
    .passthrough();
  const operation = z.object({operation_id: z.uuid()});
  let active = false;
  let id: string | undefined;
  for (const [key, tool] of Object.entries(tools)) {
    if (!executable(tool)) continue;
    const name = key.replace(/^glowloom_/, '');
    if (name === 'operation_quote') {
      scoped[key] = {
        ...tool,
        execute: async (input: unknown, ctx?: unknown) => {
          const request = quote.safeParse(input).data;
          if (!request || active || id)
            throw new Error('本轮只能为一张图片取得单项报价。');
          const {ratio, source} = rule;
          if (
            request.source !== undefined ||
            (rule.followFrame && (!source || !ratio || rule.conflict))
          )
            throw new Error('请使用已核对的画布来源。');
          const params = request.params;
          if (
            (ratio && (params.aspect_ratio ?? params.ratio) !== ratio) ||
            ('aspect_ratio' in params && 'ratio' in params)
          ) {
            throw new Error('画幅与本轮要求不符，请按已确认的画幅报价。');
          }
          active = true;
          try {
            const result = await tool.execute(
              {...request, output_count: 1, ...(source ? {source} : {})},
              ctx,
            );
            id = operation.safeParse(receipt(result)).data?.operation_id;
            return result;
          } finally {
            active = false;
          }
        },
      };
    } else if (name === 'operation_propose') {
      scoped[key] = {
        ...tool,
        execute: async (input: unknown, ctx?: unknown) => {
          if (!id || operation.parse(input).operation_id !== id)
            throw new Error('请先为本轮指定的单张图片取得报价。');
          return tool.execute(input, ctx);
        },
      };
    } else scoped[key] = tool;
  }
  return scoped;
}

export async function bindImageReference(
  selection: Selection | 'clarify',
  reader: unknown,
  tools: Record<string, unknown>,
  runId: string,
  signal: AbortSignal,
  canReview: boolean,
): Promise<BoundImage> {
  const unavailable = {
    tools: {},
    clarification: '请在原结果中重新选择一张可用的图片，再继续制作。',
  };
  if (selection === 'clarify' || !executable(reader)) return unavailable;
  const {
    capability,
    role,
    durationMs,
    lastPosition,
    reviewBeforeEdit,
    ...choice
  } = selection;
  const needsReview = capability === 'review' || reviewBeforeEdit;
  if (needsReview && !canReview)
    return {
      tools: {},
      clarification: '当前模型无法核对原图。请选择支持图片参考的模型。',
    };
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
      clarification: '有多张或多组结果，请选择要使用的那张图片。',
    };
  const ref = match.safeParse(result).data?.reference;
  if (
    !ref ||
    ref.position !== choice.position ||
    (choice.source_run_id && ref.source_run_id !== choice.source_run_id)
  )
    return unavailable;

  const refs = [ref];
  if (lastPosition !== undefined) {
    const last = match.safeParse(
      receipt(
        await reader.execute(
          {position: lastPosition, source_run_id: ref.source_run_id},
          {
            toolCallId: runIdentifier(runId, 'image-result:read-last'),
            abortSignal: signal,
          },
        ),
      ),
    ).data?.reference;
    signal.throwIfAborted();
    if (
      !last ||
      last.position !== lastPosition ||
      last.source_run_id !== ref.source_run_id ||
      last.output_id === ref.output_id ||
      last.media_asset_id === ref.media_asset_id
    )
      return {
        tools: {},
        clarification: '请重新选择同一组结果中可用的首帧和尾帧。',
      };
    refs.push(last);
  }
  const assets = refs.map(r => ({
    asset_id: r.media_asset_id,
    revision: r.revision,
    media_kind: 'image' as const,
  }));
  const inspect = inspection
    .strict()
    .refine(input =>
      assets.some(
        asset =>
          input.asset_id === asset.asset_id &&
          input.revision === asset.revision &&
          input.media_kind === asset.media_kind,
      ),
    );
  let reviewed = false;
  let review: BoundImage['review'];
  if (needsReview) {
    const asset = assets[0]!;
    const read = tools.glowloom_media_reference_inspect;
    if (!executable(read)) return unavailable;
    review = async () => {
      reviewed = false;
      signal.throwIfAborted();
      const payload = await read.execute(asset, {
        toolCallId: runIdentifier(runId, 'image-result:review'),
        abortSignal: signal,
      });
      signal.throwIfAborted();
      const result = referenceResult(
        'glowloom_media_reference_inspect',
        asset,
        payload,
      );
      for (const part of result?.content ?? [])
        if (part.type === 'image') {
          reviewed = true;
          return [part];
        }
      return undefined;
    };
    if (!reviewBeforeEdit)
      return {
        tools: {},
        review,
        context:
          '复查原清单的第' +
          choice.position +
          '张图。仅依据本轮附上的实际画面提出意见，保留原候选，不要下单。',
      };
  }
  const items = refs.map((r, i) => ({
    media_asset_id: r.media_asset_id,
    role: i === 0 ? role : 'last_frame',
  }));
  const quote = z
    .object({
      capability: z.literal(capability),
      mode: z.literal(mode),
      output_count: z.literal(1).optional(),
      source: z.never().optional(),
      result_reference: z.never().optional(),
      result_references: z.never().optional(),
      media_inputs: z
        .array(z.strictObject({media_asset_id: z.uuid(), role: z.string()}))
        .length(items.length)
        .refine(xs =>
          xs.every(
            (x, i) =>
              x.media_asset_id === items[i]?.media_asset_id &&
              x.role === items[i]?.role,
          ),
        ),
    })
    .passthrough();
  const operation = z.object({operation_id: z.uuid()});
  const quoted = new Set<string>();
  const scoped: Record<string, unknown> = {};
  for (const [key, tool] of Object.entries(tools)) {
    if (!executable(tool)) continue;
    const name = key.replace(/^glowloom_/, '');
    if (name === 'catalog_models') scoped[key] = tool;
    else if (name === 'media_reference_inspect' && canReview) {
      scoped[key] = {
        ...tool,
        execute: (input: unknown, ctx?: unknown) =>
          tool.execute(inspect.parse(input), ctx),
      };
    } else if (name === 'operation_quote') {
      scoped[key] = {
        ...tool,
        execute: async (input: unknown, ctx?: unknown) => {
          if (reviewBeforeEdit && !reviewed)
            throw new Error('请先核对原图，再准备单项改图报价。');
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
            {
              ...parsed.data,
              ...(refs.length === 1
                ? {result_reference: ref}
                : {result_references: refs}),
            },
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
    ...(review ? {review} : {}),
    context: [
      ...(reviewBeforeEdit
        ? ['仅根据本轮附上的原图核对。只能为指定修改另报一张图，不覆盖原图。']
        : []),
      lastPosition !== undefined
        ? `已核实第${choice.position}张为首帧，第${lastPosition}张为尾帧。不要交换两端。`
        : `已核实本轮选择了第${choice.position}张图片。不得替换素材或自行猜测图片内容。`,
      ...(durationMs !== undefined
        ? [
            `请在模型支持的 params 时长字段中准确填写 ${durationMs / 1000} 秒，不支持时说明限制。`,
          ]
        : []),
      '读取画面时只使用以下版本 ' +
        JSON.stringify(lastPosition === undefined ? assets[0] : assets),
      '仅按作者要求准备单项报价，保留时长等要求并等待重新确认。使用 ' +
        JSON.stringify({capability, mode, media_inputs: items}) +
        '，不填 result_reference 或 result_references，由系统复核来源。',
    ].join('\n'),
  };
}
