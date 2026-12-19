import {randomUUID} from 'node:crypto';
import {
  pinSkill,
  pinnedToolScope,
  restorePinnedSkill,
} from '../src/modules/skill/skill-definition.loader.js';
import {expect, it, jest} from '@jest/globals';
import {jsonSchema} from 'ai';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import {
  openRunTools,
  pinRunTools,
} from '../src/modules/mcp/run-tools.service.js';
import type {DomainSnapshot} from '../src/modules/skill/skill-domains.loader.js';
import {ToolOrchestratorService} from '../src/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';

const schema = {type: 'object' as const, properties: {}};
const domain: DomainSnapshot = {
  digest: 'a'.repeat(64),
  allowPartial: false,
  contract: {
    id: 'read',
    version: '1.0.0',
    title: 'read',
    source: 'test',
    appliesTo: 'test',
    excludes: 'none',
    input: {type: 'text', description: 'test'},
    output: {type: 'text', description: 'test'},
    scope: 'current-project',
    skills: ['read'],
    experts: [],
    tools: [
      {name: 'lookup', effect: 'read', optional: false, inputSchema: schema},
    ],
  },
};
function setup() {
  const execute = jest.fn(async () => ({status: 'ok'}));
  const close = jest.fn(async () => {});
  const reserve = jest.fn(async () => ({allowed: true, used: 1, max: 3}));
  const handOff = jest
    .fn<NonNullable<Parameters<typeof openRunTools>[0]['handOff']>>()
    .mockResolvedValue(undefined);
  const tool = {
    inputSchema: jsonSchema(schema),
    mcp: {_meta: {effect: 'read', roles: ['producer']}},
    execute,
  };
  const controller = new AbortController();
  const options: Parameters<typeof openRunTools>[0] = {
    identity: {
      actorId: randomUUID(),
      orgId: randomUUID(),
      scopeId: randomUUID(),
      projectId: randomUUID(),
      runId: randomUUID(),
    },
    signal: controller.signal,
    config: {businessOrigin: 'http://localhost', businessToken: 'test'},
    manager: {
      openGoSession: async () => ({
        close,
        tools: {
          lookup: tool,
          operation_propose: tool,
          glowloom_operation_confirm: tool,
          shot_delivery_create: tool,
        },
      }),
    },
    registry: {authorize: async () => [], discover: async () => ({})},
    logger: createAgentLogger('error'),
    policy: new ToolPolicyService(),
    supervisor: new ToolOrchestratorService(),
    domain: undefined,
    packages: [],
    explicitlySelected: false,
    hasCanvasReferences: false,
    reauthorize: async pin => pin.contract,
    reserve,
    handOff,
    journal: async () => {},
    emit: async () => {},
  };
  return {options, close, execute, reserve, handOff, controller};
}
async function invoke(tool: unknown, params: Record<string, unknown> = {}) {
  if (
    !tool ||
    typeof tool !== 'object' ||
    !('execute' in tool) ||
    typeof tool.execute !== 'function'
  )
    throw new Error('missing fixture tool');
  return tool.execute(params);
}
it.each([
  '先别生图，只帮我写一条雨夜车站的提示词',
  '先做两版雨夜构图，不生成',
  '只改一下生图提示词，保留人物',
  '先讨论画面，不要做视频',
  '不要生成任何内容，先解释流程',
  '用第二张做五秒视频，先不要直接下单',
  '生成两张图，但是别实际提交',
  '不要自动生成这段视频',
  '用第二张做视频，不要发单',
  '用第二张做5秒视频，我只想听建议',
  '只想问用第二张能不能做五秒视频',
  '先不用生成这张图片',
  '不要生成任何新视频，先看结果',
  '请帮我查一下刚才生成的视频进度',
  '之前生成的图片还没好？',
  '只估算费用，暂时不要生成',
  '我只想讨论，不要生成视频',
  '用这张图片生成一段 5 秒视频，只报价格',
  '别再生成了，查一下上一单',
  '我的视频怎么还没好？',
  '只写一段用来生成视频的提示词',
  '查询一下刚才图片的生成进度',
  '这个镜头能不能做成5秒，先问问价格',
  '解释一下图生视频和文生视频的区别',
  '不要生成任何图片，给我一个构图方案',
  '先停一下',
  '刚才的图没出现，再试一下',
])('keeps %s read-only in both the producer and the plan', async goal => {
  const {options, execute} = setup();
  const read = {
    inputSchema: jsonSchema(schema),
    mcp: {_meta: {effect: 'read', roles: ['producer']}},
    execute,
  };
  const write = {...read, mcp: {_meta: {effect: 'write', roles: ['producer']}}};
  options.manager.openGoSession = async () => ({
    close: async () => {},
    tools: {
      glowloom_operation_task: read,
      glowloom_catalog_models: read,
      glowloom_media_reference_inspect: read,
      glowloom_operation_quote: write,
      operation_propose: read,
      canvas_commands: write,
      operation_batch_quote: write,
      glowloom_operation_batch_propose: write,
    },
  });
  const run = await openRunTools({...options, goal});
  try {
    const turn = run.forTurn({
      primaryDomain: 'knowledge_research',
      secondaryDomains: [],
      complexity: 'tool_loop',
      source: 'rule',
      needsClarification: false,
      confidence: 0.88,
      missingSlots: [],
      recommendedSkills: [],
      rationale: 'test',
    });
    for (const set of [turn.forPlan(), turn.forProducer('p')]) {
      expect(Object.keys(set)).not.toEqual(
        expect.arrayContaining(['glowloom_operation_quote']),
      );
      expect(
        Object.keys(set).some(name => /propose|quote|commands/.test(name)),
      ).toBe(false);
      if (/上一单|还没好|生成进度|视频进度|没出现/.test(goal))
        expect(Object.keys(set)).toEqual(['glowloom_operation_task']);
      if (/价格|只估算费用/.test(goal))
        expect(Object.keys(set)).toEqual(['glowloom_catalog_models']);
      if (goal === '先停一下') expect(Object.keys(set)).toEqual([]);
    }
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});

it.each([
  '生成两张雨夜车站海报，再用第二张生成 5 秒视频',
  '做一段视频，不要生成水印',
  '先查上一单，再生成一张',
  '不要生成视频，只生成两张图片',
  '只改提示词，再用它生成一张图',
  '不生成视频，改为生成三张分镜图',
  '用刚才生成的图片做视频',
  '生成一张写着「不生成」的海报',
  '上次生成的视频没问题，再来一版',
  '先解释文生图和图生图的区别，然后帮我生成图片',
  '帮我生成一张显示“先停一下”的提示牌',
  '按画面上的“不要生成视频”这行字做一张海报',
])(
  'does not remove proposal tools for an affirmative creative instruction: %s',
  async goal => {
    const {options} = setup();
    const run = await openRunTools({...options, goal});
    try {
      expect(run.mediaRead).toBeUndefined();
      expect(run.forTurn(undefined).forPlan()).toHaveProperty(
        'operation_propose',
      );
      expect(run.availableNames).not.toContain('glowloom_operation_confirm');
    } finally {
      await run.close();
    }
  },
);
it('closes admission discovery before pinning external tool schemas', async () => {
  const {options, close} = setup();
  const pin = structuredClone(domain);
  const bindings = {external: 'a'.repeat(64)};
  let pinned = false;
  const result = await pinRunTools(
    pin,
    options.identity,
    options.config,
    options.manager,
    {
      pin: async () => bindings,
      pinExternalSchemas: async (snapshot, projectId, timeout) => {
        expect(close).toHaveBeenCalledTimes(1);
        expect(snapshot.mcpBindings).toEqual(bindings);
        expect(projectId).toBe(options.identity.projectId);
        expect(timeout).toBe(15000);
        pinned = true;
      },
    },
  );
  expect(pinned).toBe(true);
  expect(result).toEqual(bindings);
});

it('keeps confirmation tools hidden and hands proposals to the session exactly once', async () => {
  const {options, execute, handOff, close, reserve} = setup();
  const run = await openRunTools(options);
  try {
    expect(run.availableNames.sort()).toEqual(['lookup', 'operation_propose']);
    const target = {operation_id: randomUUID()};
    await invoke(run.modelTools.operation_propose, {
      ...target,
      expected_canvas_revision: 5,
    });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(handOff).toHaveBeenCalledTimes(1);
    expect(handOff).toHaveBeenCalledWith(target, 5);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
  expect(close).toHaveBeenCalledTimes(1);
});
it('rechecks the domain grant at execution even after tool selection', async () => {
  const {options, reserve, execute} = setup();
  const reauthorize = jest
    .fn(async () => domain.contract)
    .mockResolvedValueOnce(domain.contract)
    .mockResolvedValueOnce({...domain.contract, tools: []});
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    expect(run.availableNames).toEqual(['lookup']);
    await expect(invoke(run.modelTools.lookup)).rejects.toMatchObject({
      code: 'domain_access_revoked',
    });
    expect(reserve).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});
it('revalidates reads before a retry and reports domain failure only after exhaustion', async () => {
  const {options, reserve, execute} = setup();
  const reauthorize = jest.fn(async () => domain.contract);
  execute.mockRejectedValueOnce(new Error('timeout'));
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    const tools = run.forTurn(undefined).forProducer('p');
    await expect(invoke(tools.lookup)).resolves.toMatchObject({status: 'ok'});
    expect(run.failure).toBeUndefined();
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(reauthorize).toHaveBeenCalledTimes(3);
    execute.mockRejectedValueOnce(new Error('forbidden'));
    await expect(invoke(tools.lookup)).rejects.toMatchObject({
      code: 'domain_dependency_unavailable',
    });
    expect(run.failure?.code).toBe('domain_dependency_unavailable');
  } finally {
    await run.close();
  }
});
it('does not retry after revocation during backoff', async () => {
  const {options, execute, reserve} = setup();
  const reauthorize = jest
    .fn(async () => ({...domain.contract, tools: []}) as typeof domain.contract)
    .mockResolvedValueOnce(domain.contract)
    .mockResolvedValueOnce(domain.contract);
  execute.mockRejectedValueOnce(new Error('timeout'));
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    await expect(
      invoke(run.forTurn(undefined).forPlan().lookup),
    ).rejects.toMatchObject({code: 'domain_access_revoked'});
    expect(execute).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
  } finally {
    await run.close();
  }
});
it('closes an acquired Go session when external discovery fails', async () => {
  const {options, close} = setup();
  options.registry.discover = async () => {
    throw new Error('unavailable');
  };
  await expect(
    openRunTools({
      ...options,
      domain: {...domain, mcpBindings: {test: 'b'.repeat(64)}},
    }),
  ).rejects.toThrow('unavailable');
  expect(close).toHaveBeenCalledTimes(1);
});
it('aborts before calling a tool when the run is cancelled during reservation', async () => {
  const {options, controller, execute} = setup();
  const run = await openRunTools({
    ...options,
    reserve: async () => {
      controller.abort();
      return {allowed: true, max: 1, used: 1};
    },
  });
  try {
    await expect(invoke(run.modelTools.lookup)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});

function canvasFixture() {
  const fixture = setup();
  const effects = {
    canvas_inspect: 'read',
    canvas_create_scene: 'write',
    canvas_commands: 'write',
    canvas_append_drafts: 'write',
    canvas_shot_field_propose: 'write',
    glowloom_catalog_models: 'read',
    glowloom_operation_task: 'read',
    glowloom_operation_quote: 'write',
    glowloom_operation_propose: 'write',
    glowloom_operation_confirm: 'write',
    media_submit_image: 'billable',
  } as const;
  fixture.options.manager.openGoSession = async () => ({
    close: fixture.close,
    tools: Object.fromEntries(
      Object.entries(effects).map(([key, effect]) => [
        key,
        {
          inputSchema: jsonSchema(schema),
          mcp: {_meta: {effect, roles: ['producer']}},
          execute: fixture.execute,
        },
      ]),
    ),
  });
  const pin = structuredClone(domain);
  pin.contract.output = {type: 'canvas-scene', description: 'canvas'};
  pin.contract.tools = [
    {
      name: 'canvas_inspect',
      effect: 'read',
      inputSchema: schema,
      optional: false,
    },
    {
      name: 'canvas_create_scene',
      effect: 'write',
      inputSchema: schema,
      optional: false,
    },
  ];
  const skill = {
    name: 'builder',
    instructions: 'write',
    digest: 'a'.repeat(64),
    description: 'builder',
    tree: {entries: {}},
    blobs: [],
    allowedTools: ['canvas_create_scene', 'canvas_inspect'],
  };
  return {...fixture, pin, skill};
}

it.each([
  '先停一下',
  '暂停。先不要执行后续步骤',
  '只给我建议，不要写入画布',
  '仅做分析，先别动我的画布',
  '只讨论构图，暂时不落板',
  '怎么生成一段视频？',
  '先帮我看看要多少积分',
  '请解释如何生图',
  '只改文案，不要动节点',
  '只在聊天中回答',
  '我只想看看方案',
  '只读，禁止任何修改',
  'Only give suggestions, do not change the canvas.',
])(
  'applies %s before ordinary, explicit, workflow, delegated and automatic writes',
  async goal => {
    for (const explicit of [false, true]) {
      const {options, pin, skill, execute, handOff} = canvasFixture();
      const run = await openRunTools({
        ...options,
        goal,
        ...(explicit
          ? {domain: pin, packages: [skill], explicitlySelected: true}
          : {}),
      });
      try {
        const turn = run.forTurn(undefined);
        for (const set of [
          run.modelTools,
          turn.forProducer('expert'),
          turn.forPlan(),
          run.forSkill(skill, 'a'),
          run.discoveredTools,
          run.internalTools,
        ]) {
          expect(
            Object.keys(set).filter(
              name => !/inspect|catalog_models|operation_task/.test(name),
            ),
          ).toEqual([]);
          if (goal.startsWith('先停') || goal.startsWith('暂停'))
            expect(Object.keys(set)).toEqual([]);
        }
        expect(execute).not.toHaveBeenCalled();
        expect(handOff).not.toHaveBeenCalled();
      } finally {
        await run.close();
      }
    }
  },
);

it('keeps explicitly requested text drafts without exposing purchases', async () => {
  const {options} = canvasFixture();
  const run = await openRunTools({
    ...options,
    goal: '把六镜文字写入这张画布，先别生图',
  });
  try {
    expect(run.discoveredTools).toHaveProperty('canvas_append_drafts');
    expect(run.modelTools).toHaveProperty('canvas_create_scene');
    expect(
      Object.keys(run.modelTools).filter(s =>
        /operation_|submit|commands|append_drafts/.test(s),
      ),
    ).toEqual([]);
  } finally {
    await run.close();
  }
});

it('keeps a ban on canvas writes in mixed media requests', async () => {
  const {options} = canvasFixture();
  const run = await openRunTools({
    ...options,
    goal: '生成两张图，不要写入画布',
  });
  try {
    expect(run.modelTools).toHaveProperty('glowloom_operation_quote');
    expect(run.modelTools).toHaveProperty('canvas_inspect');
    expect(run.discoveredTools).not.toHaveProperty('canvas_append_drafts');
    expect(run.modelTools).not.toHaveProperty('canvas_commands');
    expect(run.modelTools).not.toHaveProperty('canvas_create_scene');
  } finally {
    await run.close();
  }
});

it('separates an instruction-only skill from explicitly empty or conflicting permissions', async () => {
  const {options, skill} = canvasFixture();
  const method = {...skill, explicitToolList: false, allowedTools: []};
  const empty = {...method, explicitToolList: true};
  const selected = {
    ...options,
    explicitlySelected: true,
    goal: '请生成一段五秒视频',
  };
  const allowed = await openRunTools({...selected, packages: [method]});
  try {
    expect(allowed.modelTools).toHaveProperty('glowloom_catalog_models');
    expect(allowed.modelTools).toHaveProperty('glowloom_operation_quote');
    expect(allowed.modelTools).toHaveProperty('glowloom_operation_propose');
    expect(allowed.modelTools).not.toHaveProperty('glowloom_operation_confirm');
    expect(allowed.modelTools).not.toHaveProperty('canvas_commands');
    expect(allowed.modelTools).not.toHaveProperty('media_submit_image');
    expect(allowed.forSkill(empty, 'node')).toEqual({});
  } finally {
    await allowed.close();
  }
  for (const packages of [
    [empty],
    [method, empty],
    [empty, skill],
    [{...skill, allowedTools: []}],
  ]) {
    const restricted = await openRunTools({...selected, packages});
    try {
      expect(restricted.availableNames).toEqual([]);
    } finally {
      await restricted.close();
    }
  }
});

it('revalidates the pinned method and budget before hand-off, including after discovery', async () => {
  const {options, skill, handOff, reserve, execute} = canvasFixture();
  let revoked = false;
  const run = await openRunTools({
    ...options,
    explicitlySelected: true,
    packages: [{...skill, allowedTools: [], explicitToolList: false}],
    goal: '制作一段视频',
    reauthorizeSkills: async () => {
      if (revoked) throw new Error('skill_revoked');
    },
  });
  try {
    revoked = true;
    await expect(
      invoke(run.modelTools.glowloom_operation_propose, {
        operation_id: randomUUID(),
      }),
    ).rejects.toThrow('skill_revoked');
    await expect(
      invoke(run.modelTools.glowloom_operation_quote),
    ).rejects.toThrow('skill_revoked');
    expect(execute).not.toHaveBeenCalled();
    expect(handOff).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});

it('does not issue a scene with hidden media bindings under a text-only request', async () => {
  const {options, execute, reserve} = canvasFixture();
  const run = await openRunTools({
    ...options,
    goal: '把六镜文字写入这张画布，先别生图',
  });
  try {
    for (const node of [
      {kind: 'image'},
      {kind: 'text', media_asset_id: randomUUID()},
    ]) {
      await expect(
        invoke(run.modelTools.canvas_create_scene, {nodes: [node]}),
      ).rejects.toMatchObject({code: 'domain_access_revoked'});
    }
    expect(reserve).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});

it('uses read-only tools on an uncertain route, even if the planner asks for writes', async () => {
  const {options} = canvasFixture();
  const run = await openRunTools({...options, goal: '上次那个呢'});
  try {
    const turn = run.forTurn({
      primaryDomain: 'qa_chat',
      secondaryDomains: [],
      complexity: 'tool_loop',
      confidence: 0.65,
      source: 'rule',
      needsClarification: false,
      recommendedSkills: [],
      missingSlots: [],
      rationale: 'rule_default_qa_candidate',
    });
    for (const t of [turn.forProducer('worker'), turn.forPlan()]) {
      expect(t).toHaveProperty('canvas_inspect');
      expect(
        Object.keys(t).some(x => /create_scene|quote|propose|commands/.test(x)),
      ).toBe(false);
    }
  } finally {
    await run.close();
  }
});

function imageFollowup(goal = '用第二张做五秒视频', state = 'matched') {
  const fixture = setup();
  const sourceRun = randomUUID();
  const ref = {
    source_run_id: sourceRun,
    position: 2,
    operation_id: randomUUID(),
    output_id: randomUUID(),
    sequence: 0,
    media_asset_id: randomUUID(),
    revision: 3,
  };
  const operation_id = randomUUID();
  const receipt = (result: unknown) => ({
    content: [
      {type: 'text', text: JSON.stringify({status: 'completed', result})},
    ],
  });
  type Call = (input: unknown) => Promise<ReturnType<typeof receipt>>;
  const lookup = jest
    .fn<Call>()
    .mockResolvedValue(
      receipt(state === 'matched' ? {state, reference: ref} : {state}),
    );
  const submit = jest.fn<Call>().mockResolvedValue(receipt({operation_id}));
  const {options} = fixture;
  options.goal = goal;
  const read = {
    inputSchema: jsonSchema(schema),
    mcp: {_meta: {effect: 'read', roles: ['producer']}},
    execute: lookup,
  };
  const write = {
    ...read,
    mcp: {_meta: {effect: 'write', roles: ['producer']}},
    execute: submit,
  };
  options.manager.openGoSession = async () => ({
    close: fixture.close,
    tools: {
      glowloom_operation_result_reference: read,
      glowloom_media_list: read,
      glowloom_media_reference_inspect: read,
      glowloom_catalog_models: read,
      glowloom_operation_quote: write,
      glowloom_operation_propose: write,
      glowloom_operation_batch_quote: write,
      glowloom_operation_batch_propose: write,
      glowloom_canvas_create_scene: write,
    },
  });
  return {...fixture, lookup, submit, ref, operation_id};
}

it('pins the approved second image through single quoting and handoff, never from model supplied ids', async () => {
  const {options, lookup, submit, handOff, ref, operation_id} = imageFollowup();
  const run = await openRunTools(options);
  try {
    expect(lookup.mock.calls.map(args => args[0])).toEqual([{position: 2}]);
    expect(run.limit).toBe('media-only');
    expect(run.imageReference?.context).toContain(ref.media_asset_id);
    expect(run.imageReference?.context).not.toContain(ref.operation_id);
    expect(run.availableNames.sort()).toEqual([
      'glowloom_catalog_models',
      'glowloom_media_reference_inspect',
      'glowloom_operation_propose',
      'glowloom_operation_quote',
    ]);
    const tools = run.modelTools;
    const target = tools.glowloom_operation_propose;
    await expect(invoke(target, {operation_id})).rejects.toThrow();
    const input = {
      capability: 'video.generate',
      mode: 'image2video',
      params: {duration: 5},
      media_inputs: [{media_asset_id: ref.media_asset_id, role: 'first_frame'}],
    };
    for (const wrong of [
      {},
      {...input, output_count: 2},
      {...input, params: {}},
      {...input, params: {duration_seconds: 6}},
      {...input, params: {duration_ms: 500}},
      {...input, params: {duration_seconds: 5, duration_ms: 5000}},
      {...input, mode: 'text2video'},
      {...input, capability: 'image.generate'},
      {
        ...input,
        media_inputs: [{media_asset_id: randomUUID(), role: 'first_frame'}],
      },
      {
        ...input,
        media_inputs: [
          {media_asset_id: ref.media_asset_id, role: 'last_frame'},
        ],
      },
      {...input, result_reference: {...ref, revision: 4}},
    ])
      await expect(
        invoke(tools.glowloom_operation_quote, wrong),
      ).rejects.toThrow();
    await expect(
      invoke(tools.glowloom_media_reference_inspect, {
        asset_id: ref.media_asset_id,
        revision: 4,
        media_kind: 'image',
      }),
    ).rejects.toThrow();
    expect(submit).not.toHaveBeenCalled();
    expect(handOff).not.toHaveBeenCalled();
    const producer = run.forTurn(undefined).forProducer('make-video');
    await invoke(producer.glowloom_operation_quote, input);
    expect(submit.mock.calls[0]?.[0]).toEqual({
      ...input,
      result_reference: ref,
    });
    await expect(
      invoke(target, {operation_id: randomUUID()}),
    ).rejects.toThrow();
    await invoke(producer.glowloom_operation_propose, {operation_id});
    expect(handOff).toHaveBeenCalledTimes(1);
    expect(handOff.mock.calls[0]?.[0]).toEqual({operation_id});
  } finally {
    await run.close();
  }
});

it.each([
  ['用第2张做5秒视频', {duration_ms: 5000}],
  ['用第二张做十五秒短片', {duration_seconds: 15}],
  ['用第二张做5s视频', {duration: 5}],
  ['用第二张做短片', {}],
])('honors the original duration in %s', async (goal, params) => {
  const {options, ref, submit, lookup} = imageFollowup(goal);
  const run = await openRunTools(options);
  try {
    expect(lookup.mock.calls.map(args => args[0])).toEqual([{position: 2}]);
    await invoke(run.modelTools.glowloom_operation_quote, {
      capability: 'video.generate',
      mode: 'image2video',
      params,
      media_inputs: [{media_asset_id: ref.media_asset_id, role: 'first_frame'}],
    });
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    await run.close();
  }
});

it.each([
  '用第二张做5秒还是10秒的视频',
  '用第二张和第三张做视频',
  '用第二张做首尾帧',
  '用第二张做0秒短片',
])(
  'asks before choosing among incompatible references or durations for %s',
  async goal => {
    const {options, lookup} = imageFollowup(goal);
    const run = await openRunTools(options);
    try {
      expect(run.imageReference?.clarification).toBeTruthy();
      expect(run.availableNames).toEqual([]);
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

it.each(['ambiguous', 'unavailable', 'invalid'])(
  'requests an explicit selection without any write tools on %s results',
  async state => {
    const {options, submit, handOff} = imageFollowup('用第2张做5秒视频', state);
    const run = await openRunTools(options);
    try {
      expect(run.imageReference?.clarification).toContain('选择');
      expect(run.availableNames).toEqual([]);
      expect(submit).not.toHaveBeenCalled();
      expect(handOff).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

it.each([
  '画第二张海报',
  '给第二镜生成一张图',
  '用第二版生成视频',
  '先写提示词，不要生成视频',
  '“用第二张做视频”是什么意思',
  '用第二张做五秒视频，只估算费用',
])('keeps %s outside ordinal image lookup', async goal => {
  const {options, lookup} = imageFollowup(goal);
  const run = await openRunTools(options);
  try {
    expect(lookup).not.toHaveBeenCalled();
    expect(run.availableNames).not.toContain(
      'glowloom_operation_result_reference',
    );
    expect(run.internalTools).not.toHaveProperty(
      'glowloom_operation_result_reference',
    );
  } finally {
    await run.close();
  }
});

it('recovers omission only from an intact archived method, never an explicit empty list', () => {
  const runtime = {tools: [], studioPhrases: [], mcpServers: []};
  for (const declaration of ['', 'allowed-tools: []\n']) {
    const files = new Map([
      [
        'SKILL.md',
        Buffer.from(
          '---\nname: legacy\ndescription: method\n' +
            declaration +
            '---\nPrepare a draft.',
        ),
      ],
    ]);
    const archived = {
      ...pinSkill('legacy', files),
      runtime,
      explicitToolList: undefined,
    };
    const restored = restorePinnedSkill(archived);
    expect(pinnedToolScope(restored)?.tools).toEqual(
      declaration ? [] : undefined,
    );
    expect(
      pinnedToolScope(restorePinnedSkill({...archived, digest: '0'.repeat(64)}))
        ?.tools,
    ).toEqual([]);
    expect(
      pinnedToolScope(restorePinnedSkill({...archived, blobs: []}))?.tools,
    ).toEqual([]);
  }
});

it('keeps an undeclared text method private unless a combined selection grants a specific read', async () => {
  const {options, skill} = canvasFixture();
  const method = {...skill, explicitToolList: false, allowedTools: []};
  for (const packages of [
    [method],
    [method, {...skill, allowedTools: ['catalog_models']}],
  ]) {
    const run = await openRunTools({
      ...options,
      packages,
      explicitlySelected: true,
      goal: '从本轮提案总结待确认问题',
    });
    try {
      expect(run.modelTools).toMatchObject({});
      expect(run.availableNames).toEqual(
        packages.length > 1 ? ['glowloom_catalog_models'] : [],
      );
      expect(run.forSkill(method, 'method')).toEqual({});
      expect(run.hasCanvasMcpTools).toBe(false);
    } finally {
      await run.close();
    }
  }
});
