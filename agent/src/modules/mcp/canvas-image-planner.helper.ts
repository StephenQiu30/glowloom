import {z} from 'zod';
import {
  executable,
  receipt,
} from '@/modules/mcp/media-result-reference.helper.js';
import {
  frameField,
  imageFrame,
  matchesFrame,
  pixelRatio,
} from '@/modules/mcp/image-aspect-ratio.helper.js';
import {
  canonicalToolName,
  findToolByCanonicalName,
} from '@/modules/tool-calling/tool-capability.policy.js';
import {resolveToolEffect} from '@/modules/tool-calling/tool-policy.service.js';
import type {
  SingleImageLimit,
  mediaPreferences,
} from '@/modules/tool-calling/media-turn.policy.js';
import {runIdentifier} from '@/infrastructure/identity/run-identifier.helper.js';

const value = z.union([z.string().max(300), z.number(), z.boolean()]);
const parameter = z.object({
  field: z
    .string()
    .min(1)
    .max(100)
    .refine(k => !['__proto__', 'prototype', 'constructor'].includes(k)),
  type: z.string().optional(),
  for_modes: z.array(z.string()).nullish(),
  enum: z.array(value).nullish(),
});
const catalog = z.object({
  Models: z
    .array(
      z.object({
        Key: z.string().min(1),
        ReleaseID: z.string().optional(),
        Capability: z.string(),
        available: z.boolean(),
        mode_availability: z
          .array(z.object({mode: z.string(), available: z.boolean()}))
          .nullish(),
        CurrentVersion: z
          .object({ParamSchema: z.array(parameter).nullish()})
          .nullish(),
      }),
    )
    .max(50)
    .nullable(),
});

const args = z.strictObject({
  model_key: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(10000),
  params: z.record(z.string(), value),
  // Full MCP clients may still send these constants. This adapter cannot
  // widen the single-turn contract or accept any reference selected by AI.
  capability: z.literal('image.generate').optional(),
  mode: z.literal('text2image').optional(),
  output_count: z.literal(1).optional(),
});
const selection = {capability: 'image.generate', mode: 'text2image'} as const;
type ImageChoice = z.infer<typeof mediaPreferences>['image'];

// Project the same mode and fixed choices that Go rechecks at quote time.
// The producer never receives authorization IDs or fields for other modes.
export function availableImageModels(
  result: unknown,
  preference?: ImageChoice,
) {
  const directory = catalog.parse(receipt(result));
  return (directory.Models ?? []).flatMap(model => {
    if (
      !model.available ||
      model.Capability !== selection.capability ||
      !model.CurrentVersion ||
      (preference?.model_key && model.Key !== preference.model_key) ||
      (preference?.release_id && model.ReleaseID !== preference.release_id) ||
      !model.mode_availability?.some(
        v => v.mode === selection.mode && v.available,
      )
    )
      return [];
    const fields = (model.CurrentVersion.ParamSchema ?? []).filter(
      p => !p.for_modes?.length || p.for_modes.includes(selection.mode),
    );
    if (
      Object.entries(preference?.params ?? {}).some(
        ([key, fixed]) =>
          !fields.some(
            p =>
              p.field === key && p.type === 'string' && p.enum?.includes(fixed),
          ),
      )
    )
      return [];
    return [{Key: model.Key, fields}];
  });
}

export const canvasImageDraft = args.pick({
  model_key: true,
  prompt: true,
  params: true,
});

// Only adapt the root planner's view after the original lookup was recorded.
// Never put release/credential IDs or source/approval fields in this form.
export function canvasImagePlanner(
  tools: Record<string, unknown>,
  runId: string,
  signal: AbortSignal,
  {
    originalText,
    frame,
    preference,
  }: {
    originalText?: string | undefined;
    preference?: ImageChoice;
    frame?: Pick<SingleImageLimit, 'ratio' | 'orientation' | 'conflict'>;
  } = {},
) {
  const catalogEntry = findToolByCanonicalName(tools, 'catalog_models');
  const quoteEntry = findToolByCanonicalName(tools, 'operation_quote');
  const catalogName = catalogEntry?.key ?? 'catalog_models';
  const quoteName = quoteEntry?.key ?? 'operation_quote';
  const read = catalogEntry?.tool,
    quote = quoteEntry?.tool;
  const linkedReadTools = new Set([
    'canvas_inspect',
    'studio_status',
    'subject_get',
    'subject_list',
    'search_project_evidence',
    'read_project_evidence',
  ]);
  // In a linked turn the host exclusively owns scene writes and hand-off.
  // Keep existing authorized project reads, without sending the full canvas
  // command schema or giving the planner an independent way to write or buy.
  const reads = Object.fromEntries(
    Object.entries(tools).filter(
      ([key, tool]) =>
        linkedReadTools.has(canonicalToolName(key)) &&
        resolveToolEffect(tool) === 'read',
    ),
  );
  if (
    !executable(read) ||
    !executable(quote) ||
    !executable(findToolByCanonicalName(tools, 'operation_propose')?.tool)
  )
    return reads;
  const known = new Map<
    string,
    Record<string, string | (string | number | boolean)[]>
  >();
  const lookup = async (input: unknown, context: unknown) => {
    signal.throwIfAborted();
    const result = await read.execute(input, context);
    const modelsInScope = availableImageModels(result, preference);
    signal.throwIfAborted();
    known.clear();
    const models = modelsInScope.flatMap<{
      model_key: string;
      params: Record<string, unknown>;
    }>(m => {
      const params = Object.fromEntries(
        m.fields.map(p => [
          p.field,
          p.enum?.length ? p.enum : (p.type ?? 'string'),
        ]),
      );
      const fixed = preference?.params ?? {};
      for (const [key, choice] of Object.entries(fixed)) params[key] = [choice];
      if (frame?.conflict) return [];
      if (frame?.ratio || frame?.orientation) {
        const field = frameField(params);
        const allowed = params[field];
        const choices = Array.isArray(allowed)
          ? allowed.filter(v =>
              matchesFrame(frame, field === 'size' ? pixelRatio(v) : v),
            )
          : allowed === 'string' && field !== 'size'
            ? [
                frame.ratio ??
                  (frame.orientation === 'portrait' ? '9:16' : '16:9'),
              ]
            : [];
        if (!choices.length) return [];
        known.set(m.Key, {...params, [field]: choices});
        return [
          {
            model_key: m.Key,
            params: {
              ...params,
              ...fixed,
              [field]: choices.length === 1 ? choices[0]! : choices,
            },
          },
        ];
      }
      known.set(m.Key, params);
      return [{model_key: m.Key, params: {...params, ...fixed}}];
    });
    return {models};
  };
  return {
    ...reads,
    [catalogName]: {
      ...read,
      description: '查询项目当前可用的文生图模型和参数。只查目录，不预填模型。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: (_input: unknown, context?: unknown) =>
        lookup(
          preference?.model_key
            ? {...selection, model_key: preference.model_key}
            : selection,
          context,
        ),
    },
    [quoteName]: {
      ...quote,
      description: '为一张图片建立报价，系统自动写入画布并请用户确认。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          model_key: {type: 'string', description: '目录中的 model_key'},
          ...(originalText
            ? {}
            : {prompt: {type: 'string', description: '完整画面描述'}}),
          params: {
            type: 'object',
            additionalProperties: {
              anyOf: [{type: 'string'}, {type: 'number'}, {type: 'boolean'}],
            },
            description:
              '每项只填一个值，不传数组。画幅使用作者指定的单个比例。',
          },
        },
        required: originalText
          ? ['model_key', 'params']
          : ['model_key', 'prompt', 'params'],
      },
      async execute(input: unknown, context?: unknown) {
        if (
          !z.object({linkCanvasImage: z.literal(true)}).safeParse(context)
            .success
        )
          throw new Error('canvas_image_handoff_required');
        const request = originalText
          ? args.parse({
              ...args.omit({prompt: true}).parse(input),
              prompt: originalText,
            })
          : args.parse(input);
        if (preference?.model_key && request.model_key !== preference.model_key)
          throw new Error('canvas_image_model_mismatch');
        if (!known.has(request.model_key))
          await lookup(
            {...selection, model_key: request.model_key},
            {
              abortSignal: signal,
              toolCallId: runIdentifier(runId, 'canvas:image:model'),
            },
          );
        const params = known.get(request.model_key);
        for (const [key, choice] of Object.entries(preference?.params ?? {}))
          request.params[key] ??= choice;
        if (params && (frame?.ratio || frame?.orientation)) {
          const field = frameField(params);
          const allowed = params[field];
          if (Array.isArray(allowed) && allowed.length === 1)
            request.params[field] ??= allowed[0]!;
          if (!matchesFrame(frame, imageFrame(request.params)))
            throw new Error('canvas_image_model_mismatch');
        }
        if (
          !params ||
          ('aspect_ratio' in request.params && 'ratio' in request.params) ||
          Object.entries(request.params).some(([k, v]) => {
            const allowed = params[k];
            return (
              !Object.hasOwn(params, k) ||
              (Array.isArray(allowed) &&
                !allowed.some(choice => choice === v)) ||
              (allowed === 'integer' && !Number.isSafeInteger(v)) ||
              (allowed === 'number' && typeof v !== 'number') ||
              (allowed === 'boolean' && typeof v !== 'boolean') ||
              (allowed === 'string' && typeof v !== 'string')
            );
          })
        )
          throw new Error('canvas_image_model_mismatch');
        signal.throwIfAborted();
        return quote.execute(
          {...request, ...selection, output_count: 1},
          context,
        );
      },
    },
  };
}
