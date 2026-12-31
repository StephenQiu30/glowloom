import {expect, it, jest} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {canvasImagePlanner} from '@/modules/mcp/canvas-image-planner.helper.js';
import {requestedImageFrame} from '@/modules/tool-calling/media-turn.policy.js';
import {
  bindSingleImage,
  executable,
} from '@/modules/mcp/media-result-reference.helper.js';

const model = {
  Key: 'portrait',
  Capability: 'image.generate',
  available: true,
  ReleaseID: 'not-for-the-producer',
  ProviderID: 'private',
  mode_availability: [{mode: 'text2image', available: true}],
  CurrentVersion: {
    ParamSchema: [
      {field: 'aspect_ratio', type: 'string', enum: ['9:16', '1:1']},
      {field: 'seed', type: 'integer'},
    ],
  },
};
const request = {
  model_key: model.Key,
  prompt: '  雨中的末班车  ',
  params: {aspect_ratio: '9:16', seed: 5},
};
const selection = {mode: 'text2image', capability: 'image.generate'};
const linked = {linkCanvasImage: true};
const response = (Models: unknown) => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({status: 'completed', result: {Models}}),
    },
  ],
});
function setup(
  originalText?: string,
  ratio?: string,
  goal?: string,
  preference?: {
    model_key?: string;
    release_id?: string;
    params?: Record<string, string>;
  },
) {
  const controller = new AbortController();
  const execute = jest
    .fn<(input: unknown, context?: unknown) => Promise<unknown>>()
    .mockResolvedValue(
      response([
        model,
        {...model, Key: 'other', available: false},
        {...model, Key: 'incompatible', mode_availability: []},
        {...model, Key: 'video', Capability: 'video.generate'},
        {...model, Key: 'unreleased', CurrentVersion: null},
      ]),
    );
  const propose = jest
    .fn<(input: unknown, context?: unknown) => Promise<unknown>>()
    .mockResolvedValue('quoted');
  const tools = canvasImagePlanner(
    {
      glowloom_catalog_models: {execute},
      glowloom_operation_quote: {execute: propose},
      glowloom_canvas_commands: {execute: propose},
      glowloom_operation_batch_quote: {execute: propose},
      glowloom_operation_propose: {execute: propose},
      canvas_create_scene: {execute: propose},
      glowloom_subject_get: {execute, mcp: {_meta: {effect: 'read'}}},
      glowloom_search_project_evidence: {
        execute: propose,
        mcp: {_meta: {effect: 'write'}},
      },
    },
    randomUUID(),
    controller.signal,
    {
      originalText,
      preference,
      frame: goal
        ? requestedImageFrame(goal, undefined, true)
        : ratio
          ? {ratio}
          : {},
    },
  );
  const read = tools.glowloom_catalog_models,
    quote = tools.glowloom_operation_quote;
  if (!executable(read) || !executable(quote)) throw new Error('missing tools');
  return {controller, execute, propose, read, quote, tools};
}
const sizes = {
  ...model,
  CurrentVersion: {
    ParamSchema: [
      {
        field: 'size',
        type: 'string',
        enum: ['1024x1024', '1536x1024', '1024x1536'],
      },
      {field: 'quality', type: 'string', enum: ['low', 'medium']},
    ],
  },
};
const layered = {
  ...model,
  ReleaseID: randomUUID(),
  CurrentVersion: {
    ParamSchema: [
      {
        field: 'layer_size',
        type: 'string',
        enum: ['1K', '2K'],
        for_modes: ['image_layers'],
      },
      {
        field: 'size',
        type: 'string',
        enum: ['1K', '2K'],
        for_modes: ['text2image', 'image2image'],
      },
      {field: 'style', type: 'string', enum: ['plain', 'film'], for_modes: []},
    ],
  },
};

it('never exposes or stages layer-only options when planning text to image', async () => {
  const {execute, read, quote, propose} = setup();
  execute.mockResolvedValue(response([layered]));
  expect(await read.execute({}, {})).toEqual({
    models: [
      {
        model_key: model.Key,
        params: {size: ['1K', '2K'], style: ['plain', 'film']},
      },
    ],
  });
  await expect(
    quote.execute({...request, params: {size: '2K', layer_size: '2K'}}, linked),
  ).rejects.toThrow('canvas_image_model_mismatch');
  expect(propose).not.toHaveBeenCalled();
});

it('binds the published release and its fixed values before staging a scene without sharing the release ID', async () => {
  const pin = {
    model_key: model.Key,
    release_id: layered.ReleaseID,
    params: {size: '2K'},
  };
  const {execute, read, quote, propose} = setup(
    undefined,
    undefined,
    undefined,
    pin,
  );
  execute.mockResolvedValue(response([layered, {...layered, Key: 'other'}]));
  expect(await read.execute({}, {})).toEqual({
    models: [
      {model_key: model.Key, params: {size: '2K', style: ['plain', 'film']}},
    ],
  });
  expect(execute).toHaveBeenCalledWith(
    {...selection, model_key: model.Key},
    {},
  );
  for (const patch of [
    {params: {size: '1K'}},
    {model_key: 'other', params: {}},
    {params: {layer_size: '2K'}},
  ]) {
    await expect(quote.execute({...request, ...patch}, linked)).rejects.toThrow(
      'canvas_image_model_mismatch',
    );
  }
  expect(propose).not.toHaveBeenCalled();
  await quote.execute({...request, params: {style: 'film'}}, linked);
  expect(propose).toHaveBeenCalledWith(
    expect.objectContaining({params: {size: '2K', style: 'film'}}),
    linked,
  );
});

it.each([
  {release_id: randomUUID()},
  {params: {layer_size: '2K'}},
  {params: {size: '3K'}},
])(
  'withholds a release that cannot honor the current settings %j',
  async patch => {
    const {execute, read, quote, propose} = setup(
      undefined,
      undefined,
      undefined,
      {model_key: model.Key, ...patch},
    );
    execute.mockResolvedValue(response([layered]));
    expect(await read.execute({}, {})).toEqual({models: []});
    await expect(
      quote.execute({...request, params: {}}, linked),
    ).rejects.toThrow();
    expect(propose).not.toHaveBeenCalled();
  },
);
it.each([
  ['生成一张竖版定妆照', '1024x1536'],
  ['拍一张横版照片', '1536x1024'],
])(
  'keeps an orientation separate from an exact ratio for %s',
  async (goal, size) => {
    const {execute, read, quote, propose} = setup(undefined, undefined, goal);
    execute.mockResolvedValue(response([sizes]));
    expect(await read.execute({}, {})).toMatchObject({
      models: [{params: {size}}],
    });
    await quote.execute({...request, params: {}}, linked);
    expect(propose).toHaveBeenCalledWith(
      expect.objectContaining({params: {size}}),
      linked,
    );
  },
);
it('still constrains an explicit frame or a pinned ratio', () => {
  expect(
    requestedImageFrame('请给她拍一张竖版9:16定妆照', undefined, true),
  ).toEqual({ratio: '9:16'});
  expect(
    requestedImageFrame(
      '请给她生成一张竖图',
      {image: {params: {ratio: '2:3'}}},
      true,
    ),
  ).toEqual({ratio: '2:3'});
  expect(
    requestedImageFrame(
      '请给她生成一张横图',
      {image: {params: {ratio: '2:3'}}},
      true,
    ),
  ).toEqual({conflict: true});
});
it('binds an exact portrait size from the live catalog and keeps the author text private', async () => {
  const {execute, read, quote, propose} = setup('上轮正文', '2:3');
  execute.mockResolvedValue(response([sizes]));
  expect(await read.execute({}, {})).toEqual({
    models: [
      {
        model_key: model.Key,
        params: {size: '1024x1536', quality: ['low', 'medium']},
      },
    ],
  });
  for (const params of [
    {size: '1536x1024'},
    {ratio: '2:3'},
    {size: '2048x3072'},
    {size: '1024x1536', aspect_ratio: '2:3'},
  ]) {
    await expect(
      quote.execute({model_key: model.Key, params}, linked),
    ).rejects.toThrow();
  }
  expect(propose).not.toHaveBeenCalled();
  await quote.execute(
    {model_key: model.Key, params: {quality: 'medium'}},
    linked,
  );
  expect(propose).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: '上轮正文',
      output_count: 1,
      params: {size: '1024x1536', quality: 'medium'},
    }),
    linked,
  );
});
it('never substitutes a nearby size for an explicit ratio or trusts conflicting dimensions', async () => {
  const {execute, read} = setup(undefined, '9:16');
  execute.mockResolvedValue(response([sizes]));
  expect(await read.execute({}, {})).toEqual({models: []});
  const charge = jest.fn(async () => ({}));
  const {operation_quote} = bindSingleImage(
    {operation_quote: {execute: charge}},
    {ratio: '2:3'},
  );
  if (!executable(operation_quote)) throw new Error('missing quote');
  for (const params of [
    {size: '1536x1024'},
    {ratio: '2:3', size: '1536x1024'},
    {size: '2x3garbage'},
  ]) {
    await expect(
      operation_quote.execute({...selection, params}, {}),
    ).rejects.toThrow();
  }
  expect(charge).not.toHaveBeenCalled();
  await operation_quote.execute(
    {...selection, params: {size: '1024x1536'}},
    {},
  );
  expect(charge).toHaveBeenCalledTimes(1);
});
it('exposes only the compact quote tools and authorized context reads, keeping scene writes and approval private', () => {
  expect(Object.keys(setup().tools).sort()).toEqual([
    'glowloom_catalog_models',
    'glowloom_operation_quote',
    'glowloom_subject_get',
  ]);
});
it('shows the fixed frame as one value, fills an omitted frame, and never sends arrays or overrides to the canvas', async () => {
  const {read, quote, propose} = setup(undefined, '9:16');
  const catalog = await read.execute({}, {});
  expect(catalog).toEqual({
    models: [
      {model_key: model.Key, params: {aspect_ratio: '9:16', seed: 'integer'}},
    ],
  });
  for (const aspect_ratio of [['9:16', '1:1'], '1:1']) {
    await expect(
      quote.execute({...request, params: {aspect_ratio}}, linked),
    ).rejects.toThrow();
  }
  expect(propose).not.toHaveBeenCalled();
  await quote.execute({...request, params: {seed: 5}}, linked);
  expect(propose).toHaveBeenCalledWith(
    expect.objectContaining({params: request.params}),
    linked,
  );
});
it('does not offer or stage a model with no matching frame', async () => {
  const {read, quote, propose} = setup(undefined, '16:9');
  expect(await read.execute({}, {})).toEqual({models: []});
  await expect(quote.execute(request, linked)).rejects.toThrow();
  expect(propose).not.toHaveBeenCalled();
});
it('binds an original prompt on the host without exposing it as an editable model argument', async () => {
  const text = '站台上有一张过期的车票。'.repeat(20);
  const {quote, propose, tools} = setup(text);
  expect(tools.glowloom_operation_quote).toMatchObject({
    inputSchema: {required: ['model_key', 'params']},
  });
  expect(JSON.stringify(tools)).not.toContain(text);
  await expect(quote.execute(request, linked)).rejects.toThrow();
  expect(propose).not.toHaveBeenCalled();
  const fields = {model_key: model.Key, params: request.params};
  await quote.execute(fields, linked);
  expect(propose).toHaveBeenCalledWith(
    {...fields, ...selection, output_count: 1, prompt: text},
    linked,
  );
});
it('projects only executable image options, retaining the same author context and hidden single-image contract', async () => {
  const {read, quote, execute, propose} = setup();
  const context = {toolCallId: 'selected', linkCanvasImage: true};
  expect(await read.execute({}, context)).toEqual({
    models: [
      {
        model_key: 'portrait',
        params: {aspect_ratio: ['9:16', '1:1'], seed: 'integer'},
      },
    ],
  });
  expect(execute).toHaveBeenCalledWith(selection, context);
  expect(await quote.execute(request, context)).toBe('quoted');
  expect(propose).toHaveBeenCalledWith(
    {...request, ...selection, prompt: request.prompt.trim(), output_count: 1},
    context,
  );
  expect(execute).toHaveBeenCalledTimes(1);
});
it.each([
  {model_key: 'unknown'},
  {model_key: 'unreleased'},
  {source: {node_id: randomUUID()}},
  {params: {seed: 1.5}},
  {params: {aspect_ratio: '16:9'}},
  {params: {private: true}},
  {output_count: 2},
  {mode: 'image2image'},
  {result_reference: {}},
  {capability: 'video.generate'},
  {prompt: '   '},
])(
  'rejects ineligible requests before a draft can be staged: %j',
  async patch => {
    const {quote, propose} = setup();
    await expect(
      quote.execute({...request, ...patch}, linked),
    ).rejects.toThrow();
    expect(propose).not.toHaveBeenCalled();
  },
);
it('can verify a key when the model went straight to quoting and drops it if a later catalog no longer lists it', async () => {
  const {read, quote, execute, propose} = setup();
  await expect(quote.execute(request, {})).rejects.toThrow(
    'canvas_image_handoff_required',
  );
  expect(propose).not.toHaveBeenCalled();
  await quote.execute(request, linked);
  expect(execute).toHaveBeenCalledWith(
    {...selection, model_key: 'portrait'},
    expect.objectContaining({toolCallId: expect.any(String)}),
  );
  execute.mockResolvedValue(response(null));
  expect(await read.execute({}, {})).toEqual({models: []});
  await expect(quote.execute(request, linked)).rejects.toThrow(
    'canvas_image_model_mismatch',
  );
  expect(propose).toHaveBeenCalledTimes(1);
});
it('does not stage a draft if lookup is interrupted', async () => {
  const {quote, execute, controller, propose} = setup();
  execute.mockImplementationOnce(async () => {
    controller.abort();
    return response([model]);
  });
  await expect(quote.execute(request, linked)).rejects.toThrow();
  expect(propose).not.toHaveBeenCalled();
});
