import {prepareTurnaroundQuote} from '@/modules/agent/studio-turnaround.helper.js';
import {prepareRunInput} from '@/modules/session/run-input.helper.js';
import {randomUUID} from 'node:crypto';
import {prepareStudioCanvas} from '@/modules/agent/studio-canvas-delivery.helper.js';
import {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import {
  pinSkill,
  pinnedToolScope,
  restorePinnedSkill,
} from '@/modules/skill/skill-definition.loader.js';
import {expect, it, jest} from '@jest/globals';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {openRunTools, pinRunTools} from '@/modules/mcp/run-tools.service.js';
import type {DomainSnapshot} from '@/modules/skill/skill-domains.loader.js';
import {ToolOrchestratorService} from '@/modules/tool-calling/tool-orchestrator.service.js';
import {ToolPolicyService} from '@/modules/tool-calling/tool-policy.service.js';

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
    inputSchema: schema,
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
it('links only the single text reference verified for this canvas, never another asset or method', async () => {
  const {options} = setup();
  const canvasId = randomUUID(),
    id = randomUUID();
  const input = {
    ...options,
    canvasId,
    goal: '把这段文字做成一张海报',
    hasCanvasReferences: true,
    config: {...options.config, canvasMcpOrigin: 'http://127.0.0.1:5002'},
  };
  const pin = {
    canvas_id: canvasId,
    revision: '3',
    commit_seq: '14',
    node_ids: [id],
  };
  const text = {node_id: id, kind: 'text', text: '列车正经过一座石桥'};
  const run = await openRunTools(input);
  try {
    expect(run.linkCanvasImage).toBe(false);
    for (const nodes of [
      [{...text, kind: 'image'}],
      [{...text, shot_id: randomUUID()}],
      [{...text, files: [{}]}],
      [text, text],
      [{...text, node_id: randomUUID()}],
    ]) {
      run.bindCanvasPrompt(pin, nodes);
      expect(run.linkCanvasImage).toBe(false);
    }
    run.bindCanvasPrompt({...pin, canvas_id: randomUUID()}, [text]);
    expect(run.linkCanvasImage).toBe(false);
    run.bindCanvasPrompt(pin, [text]);
    expect(run.linkCanvasImage).toBe(true);
  } finally {
    await run.close();
  }
  for (const patch of [
    {explicitlySelected: true},
    {goal: '不要修改画布，只生成一张图'},
    {workflow: true},
    {handOff: undefined},
    {input: {media_pins: [{}]}},
    {goal: '帮我写一段生图提示词'},
    {goal: '只生成一张横图，9:16，16:9'},
  ]) {
    const other = await openRunTools({...input, ...patch});
    try {
      other.bindCanvasPrompt(pin, [text]);
      expect(other.linkCanvasImage).toBe(false);
    } finally {
      await other.close();
    }
  }
});
it.each([
  '先别生图，只帮我写一条雨夜车站的提示词',
  '先做两版雨夜构图，不生成',
  '只改一下生图提示词，保留人物',
  '先讨论画面，不要做视频',
  '不要生成任何内容，先解释流程',
  '跨集审稿，核查第2集和第3集。不要写入项目，不生成媒体。',
  '核查角色关系，不生成任何新媒体素材。',
  '比较两集场景，禁止生成图片、视频或音频，也不要写入画布。',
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
    inputSchema: schema,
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
    for (const set of [run.modelTools, run.forProducer('p')]) {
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
  '生成一张写着「不生成媒体」的海报',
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
      expect(run.modelTools).toHaveProperty('operation_propose');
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
it('refreshes a timed out skill grant once before reserving a tool step', async () => {
  const {options, execute, reserve} = setup();
  const reauthorize = jest
    .fn(async () => domain.contract)
    .mockResolvedValueOnce(domain.contract)
    .mockRejectedValueOnce(
      new DOMException('request interrupted', 'TimeoutError'),
    );
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    await expect(invoke(run.modelTools.lookup)).resolves.toMatchObject({
      status: 'ok',
    });
    expect(reauthorize).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
  } finally {
    await run.close();
  }
});

it.each(['timeout', 'revoked', 'cancelled', 'forbidden'])(
  'keeps a %s skill lookup closed without executing or reserving',
  async reason => {
    const {options, controller, execute, reserve} = setup();
    const reauthorize = jest
      .fn(async () => domain.contract)
      .mockResolvedValueOnce(domain.contract)
      .mockImplementationOnce(async () => {
        if (reason === 'cancelled') controller.abort();
        if (reason === 'forbidden') throw new Error('forbidden');
        throw new DOMException('request interrupted', 'TimeoutError');
      });
    if (reason === 'revoked')
      reauthorize.mockResolvedValueOnce({...domain.contract, tools: []});
    else
      reauthorize.mockRejectedValueOnce(
        new DOMException('second timeout', 'TimeoutError'),
      );
    const run = await openRunTools({...options, domain, reauthorize});
    try {
      const result = invoke(run.modelTools.lookup);
      if (reason === 'revoked')
        await expect(result).rejects.toMatchObject({
          code: 'domain_access_revoked',
        });
      else if (reason === 'forbidden')
        await expect(result).rejects.toThrow('forbidden');
      else
        await expect(result).rejects.toMatchObject({
          name: reason === 'cancelled' ? 'AbortError' : 'TimeoutError',
        });
      expect(reauthorize).toHaveBeenCalledTimes(
        reason === 'forbidden' || reason === 'cancelled' ? 2 : 3,
      );
      expect(execute).not.toHaveBeenCalled();
      expect(reserve).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

it('revalidates reads before a retry and reports domain failure only after exhaustion', async () => {
  const {options, reserve, execute} = setup();
  const reauthorize = jest.fn(async () => domain.contract);
  execute.mockRejectedValueOnce(new Error('timeout'));
  const run = await openRunTools({...options, domain, reauthorize});
  try {
    const tools = run.forProducer('p');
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
    await expect(invoke(run.modelTools.lookup)).rejects.toMatchObject({
      code: 'domain_access_revoked',
    });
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
    canvas_patch_nodes: 'write',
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
          inputSchema: schema,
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
        for (const set of [
          run.modelTools,
          run.forProducer('expert'),
          run.modelTools,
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

it.each([
  '帮女主写一份定妆稿，突出手里的老船票。先不出图。',
  '年代：九十年代\n物件：铜钥匙\n就按这个方向，给她写一份人物小传。',
  '定妆稿选项：气质如何？\n她的年代？：九十年代\n这一幕的物件：车票\n就按这些选择，帮她写一份定妆稿，先不出图。',
  '她会怎样选择？\n年代：九十年代\n物件：车票\n请写一份定妆稿。',
  '把这些选择整理成一份场景设定稿，暂时不要生图。',
  '女主随身藏的旧案物件\n藏物：一把旧铜钥匙\n她的穿着气质\n穿着气质：袖口磨白\n就按这些选择，给她写一份约 120 字的定妆稿。先不出图。',
  '按这个方案写好女主角的定妆设计稿，约120字。',
])(
  'offers only the authorized text planner for a single finished studio brief: %s',
  async goal => {
    const {options} = canvasFixture();
    const run = await openRunTools({
      ...options,
      goal,
      studio: true,
      canvasId: randomUUID(),
    });
    try {
      expect(run.linkCanvasText).toBe(true);
      expect(run.studioDraftTitle).toBe(
        goal.match(/定妆(?:设计)?稿|人物小传|场景设定稿/u)?.[0],
      );
      expect(run.limit).toBe('canvas-draft');
      expect(Object.keys(run.forProducer('producer')).sort()).toEqual([
        'canvas_create_scene',
        'canvas_inspect',
      ]);
    } finally {
      await run.close();
    }
  },
);
it.each([
  '先给我几个方向挑一挑，选完再写一份定妆稿。',
  '如果要写一份人物小传，该怎么做？',
  '给我写一份定妆稿，但只在聊天里回复',
  '只给建议，先别写一份定妆稿',
  '帮我写一份定妆稿，不要同步到画布。',
  '选项：写一份定妆稿\n风格：复古',
  '写一份人物小传\n年代：九十年代\n物件：铜钥匙',
  '年代：九十年代\n物件：铜钥匙\n不要写定妆稿。',
  '先不写定妆稿。\n年代：九十年代\n物件：铜钥匙\n写一份定妆稿。',
  '角色说“帮我写一份人物小传”。',
  '请分别写两份定妆稿',
  '帮我写一份定妆稿，然后生成一张定妆照',
  '先不写人物小传，只聊聊她的本领',
  '教我写一份角色设定稿',
  '不要帮我写一份角色设定稿',
])('does not infer a text write for %s', async goal => {
  const {options} = canvasFixture();
  for (const studio of [true, false]) {
    const run = await openRunTools({
      ...options,
      goal: studio ? goal : '请写一份人物小传',
      studio,
      canvasId: randomUUID(),
    });
    try {
      expect(run.linkCanvasText).toBe(false);
    } finally {
      await run.close();
    }
  }
});
it.each([
  '给她生成一张竖版定妆照。',
  '只生成一张竖版照片。',
  '按照刚才写的这段剧情，生成一张竖版剧照。',
  '请只生成一张竖版剧照。',
])(
  'keeps the studio host on the scoped portrait catalog and out of payment for %s',
  async goal => {
    const {options, handOff} = canvasFixture();
    const canvasId = randomUUID();
    const catalog = jest.fn(async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {
              Models: [
                {
                  Key: 'portrait',
                  Capability: 'image.generate',
                  available: true,
                  mode_availability: [{mode: 'text2image', available: true}],
                  CurrentVersion: {
                    ParamSchema: [
                      {
                        field: 'size',
                        enum: ['1024x1024', '1024x1536', '1536x1024'],
                      },
                    ],
                  },
                },
              ],
            },
          }),
        },
      ],
    }));
    const open = options.manager.openGoSession;
    const run = await openRunTools({
      ...options,
      studio: true,
      canvasId,
      goal,
      config: {...options.config, canvasMcpOrigin: 'http://canvas'},
      manager: {
        openGoSession: async (...args) => {
          const session = await open(...args);
          return {
            ...session,
            tools: {
              ...session.tools,
              glowloom_catalog_models: {
                inputSchema: schema,
                execute: catalog,
                mcp: {_meta: {effect: 'read', roles: ['producer']}},
              },
            },
          };
        },
      },
    });
    try {
      expect(run.linkCanvasImage).toBe(true);
      expect(run.hasCanvasMcpTools).toBe(true);
      const tools = options.policy.filterTools(run.forProducer('producer'), {
        role: 'producer',
      });
      expect(tools).not.toHaveProperty('canvas_create_scene');
      expect(tools).not.toHaveProperty('glowloom_operation_confirm');
      expect(tools).not.toHaveProperty('glowloom_operation_propose');
      const plan = await prepareStudioCanvas({
        runId: options.identity.runId,
        canvasId,
        kind: 'image',
        signal: options.signal,
        budget: new RunLoopBudget(1, 2),
        tools,
        publish: jest.fn(),
      });
      expect(plan).toMatchObject({
        instructions: expect.stringContaining('1024x1536'),
      });
      expect(JSON.stringify(plan)).not.toContain('1536x1024');
      expect(catalog).toHaveBeenCalledTimes(1);
      expect(handOff).not.toHaveBeenCalled();
    } finally {
      await run.close();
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

it('restricts a past-result question to reads for both producer and planner', async () => {
  const {options} = canvasFixture();
  const run = await openRunTools({...options, goal: '上次那个呢'});
  try {
    for (const t of [run.forProducer('worker'), run.modelTools]) {
      expect(t).toHaveProperty('canvas_inspect');
      expect(
        Object.keys(t).some(x => /create_scene|quote|propose|commands/.test(x)),
      ).toBe(false);
    }
  } finally {
    await run.close();
  }
});

function imageReceipt(result: unknown) {
  return {
    content: [
      {type: 'text', text: JSON.stringify({status: 'completed', result})},
    ],
  };
}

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
  const receipt = imageReceipt;
  type Call = (input: unknown) => Promise<ReturnType<typeof receipt>>;
  const lookup = jest
    .fn<Call>()
    .mockResolvedValue(
      receipt(state === 'matched' ? {state, reference: ref} : {state}),
    );
  const submit = jest.fn<Call>().mockResolvedValue(receipt({operation_id}));
  const {options} = fixture;
  options.goal = goal;
  options.canReviewImage = true;
  const read = {
    inputSchema: schema,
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

it.each([
  'approved-target',
  'unavailable',
  'stale-release',
  'other-mode',
  'invalid-receipt',
  'unselected',
  'cancelled',
  'budget',
] as const)(
  'hands only the quoted, pinned character sheet to the existing approval workflow: %s',
  async scenario => {
    const {options, lookup, submit, handOff, operation_id, controller} =
      imageFollowup(
        '为「林舟 · 日常」生成一张正面、侧面、背面并排的角色三视图。',
      );
    const model_key = 'one-image';
    const params = {size: '2K'};
    const release_id = randomUUID();
    lookup.mockResolvedValue(
      imageReceipt({
        Models: [
          {
            Key: scenario === 'unavailable' ? 'another' : model_key,
            ReleaseID: scenario === 'stale-release' ? randomUUID() : release_id,
            Capability: 'image.generate',
            available: true,
            mode_availability: [{mode: 'text2image', available: true}],
            CurrentVersion: {
              ParamSchema: [
                {
                  field: 'size',
                  type: 'string',
                  enum: ['1K', '2K'],
                  for_modes: [
                    scenario === 'other-mode' ? 'image_layers' : 'text2image',
                  ],
                },
              ],
            },
          },
        ],
      }),
    );
    if (scenario === 'invalid-receipt')
      submit.mockResolvedValue(imageReceipt({operation_id: 'not-an-id'}));
    const run = await openRunTools({
      ...options,
      characterSheet: true,
      mediaPreferences:
        scenario === 'unselected'
          ? {}
          : {image: {model_key, params, release_id}},
    });
    try {
      expect(run.limit).toBe('media-only');
      expect(run.linkCanvasImage).toBe(false);
      expect(run.turnaround).toBeDefined();
      const tools = options.policy.filterTools(run.forProducer('producer'), {
        role: 'producer',
      });
      expect(
        Object.keys(tools)
          .map(k => k.replace('glowloom_', ''))
          .sort(),
      ).toEqual(['catalog_models', 'operation_propose', 'operation_quote']);
      const publish = jest.fn();
      if (scenario === 'cancelled') controller.abort();
      const job = prepareTurnaroundQuote(
        {
          runId: options.identity.runId,
          signal: options.signal,
          budget: new RunLoopBudget(1, scenario === 'budget' ? 2 : 3),
          tools,
          publish,
        },
        run.turnaround!,
      );
      if (scenario === 'cancelled' || scenario === 'invalid-receipt')
        await expect(job).rejects.toThrow();
      else await job;
      if (scenario === 'approved-target') {
        expect(lookup.mock.calls[0]?.[0]).toEqual({
          capability: 'image.generate',
          mode: 'text2image',
          model_key,
        });
        expect(submit).toHaveBeenCalledTimes(1);
        expect(submit.mock.calls[0]?.[0]).toEqual({
          model_key,
          params,
          capability: 'image.generate',
          mode: 'text2image',
          output_count: 1,
          prompt: expect.stringContaining('全身'),
        });
        expect(handOff).toHaveBeenCalledTimes(1);
        expect(handOff.mock.calls[0]?.[0]).toEqual({operation_id});
        expect(publish.mock.calls.map(x => x[0])).toEqual(
          Array(3).fill(['tool.started', 'tool.completed']).flat(),
        );
      } else {
        expect(handOff).not.toHaveBeenCalled();
        if (scenario !== 'invalid-receipt')
          expect(submit).not.toHaveBeenCalled();
      }
    } finally {
      await run.close();
    }
  },
);
it.each([
  {goal: '生成一张角色三视图。不要生成媒体。'},
  {goal: '请别生成角色三视图。'},
  {goal: '为角色生成三视图，只讨论。'},
  {goal: '为角色生成三视图。', characterBatch: true},
  {goal: '为角色生成三视图。', characterSheet: false},
  {goal: '为角色生成三视图。', explicitlySelected: true},
])(
  'never infers a single character quote from an incompatible turn: %j',
  async example => {
    const {options, handOff, submit} = imageFollowup();
    const run = await openRunTools({
      ...options,
      characterSheet: true,
      ...example,
    });
    try {
      expect(run.turnaround).toBeUndefined();
      expect(submit).not.toHaveBeenCalled();
      expect(handOff).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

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
    const producer = run.forProducer('make-video');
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
  '第一张做尾帧，第二张做首帧，做五秒视频',
  '用第 2 张作首帧、第 1 张作尾帧，生成 5 秒视频',
  '用第二张和第一张分别作为首尾帧，做5秒视频',
])(
  'binds two previously approved outputs by their explicit frame roles for %s',
  async goal => {
    const {options, lookup, submit, ref} = imageFollowup(goal);
    const end = {
      ...ref,
      position: 1,
      media_asset_id: randomUUID(),
      output_id: randomUUID(),
      revision: 6,
    };
    lookup
      .mockResolvedValueOnce(imageReceipt({state: 'matched', reference: ref}))
      .mockResolvedValueOnce(imageReceipt({state: 'matched', reference: end}));
    const run = await openRunTools(options);
    try {
      expect(run.imageReference?.clarification).toBeUndefined();
      expect(lookup.mock.calls.map(([c]) => c)).toEqual([
        {position: 2},
        {position: 1, source_run_id: ref.source_run_id},
      ]);
      const media_inputs = [
        {media_asset_id: ref.media_asset_id, role: 'first_frame'},
        {media_asset_id: end.media_asset_id, role: 'last_frame'},
      ];
      const quote = run.modelTools.glowloom_operation_quote;
      const input = {
        capability: 'video.generate',
        mode: 'image2video',
        params: {duration: 5},
        media_inputs,
      };
      for (const overrides of [
        {media_inputs: media_inputs.slice(0, 1)},
        {media_inputs: media_inputs.slice().reverse()},
        {
          media_inputs: media_inputs.map((x, i) => ({
            ...x,
            role: media_inputs[1 - i]!.role,
          })),
        },
        {result_reference: ref},
        {result_references: [ref, end]},
        {mode: 'omni_reference'},
        {params: {duration: 4}},
      ])
        await expect(invoke(quote, {...input, ...overrides})).rejects.toThrow();
      expect(submit).not.toHaveBeenCalled();
      await invoke(quote, input);
      expect(submit.mock.calls[0]?.[0]).toEqual({
        ...input,
        result_references: [ref, end],
      });
      expect(run.imageReference?.context).toContain(end.media_asset_id);
      expect(run.imageReference?.context).not.toContain(end.operation_id);
      await invoke(run.modelTools.glowloom_media_reference_inspect, {
        asset_id: end.media_asset_id,
        revision: 6,
        media_kind: 'image',
      });
      await expect(
        invoke(run.modelTools.glowloom_media_reference_inspect, {
          asset_id: end.media_asset_id,
          revision: 3,
          media_kind: 'image',
        }),
      ).rejects.toThrow();
    } finally {
      await run.close();
    }
  },
);

it.each(['different-run', 'same-output', 'unavailable', 'same-asset'])(
  'does not mix incomplete frame receipts for %s',
  async issue => {
    const {options, lookup, ref, submit} =
      imageFollowup('第二张做首帧，第一张做尾帧');
    const end = {
      ...ref,
      position: 1,
      source_run_id:
        issue === 'different-run' ? randomUUID() : ref.source_run_id,
      media_asset_id:
        issue === 'same-asset' ? ref.media_asset_id : randomUUID(),
      output_id: issue === 'same-output' ? ref.output_id : randomUUID(),
    };
    lookup
      .mockResolvedValueOnce(imageReceipt({state: 'matched', reference: ref}))
      .mockResolvedValueOnce(
        imageReceipt(
          issue === 'unavailable'
            ? {state: 'unavailable'}
            : {state: 'matched', reference: end},
        ),
      );
    const run = await openRunTools(options);
    try {
      expect(run.imageReference?.clarification).toBeTruthy();
      expect(run.imageReference?.context).toBeUndefined();
      expect(run.availableNames).toHaveLength(0);
      expect(submit).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

it.each([
  '第一张做尾帧，第二张做尾帧',
  '第一张做首帧，第一张做尾帧',
  '第0张做首帧，第二张做尾帧',
  '第一张做首帧，第二张做尾帧还是做首帧',
  '第一张做首帧，第二张不要用作尾帧',
  '第一张做首帧，第二张做尾帧，第三张做参考',
  '第二张做尾帧',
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

it.each([
  [
    '请为选中分镜制作视频',
    [
      'catalog_models',
      'operation_batch_quote',
      'operation_batch_propose',
      'operation_task',
    ],
  ],
  ['只讨论构图，不生成', ['catalog_models', 'operation_task']],
  ['先停一下', []],
  ['只问要多少积分', ['catalog_models']],
])(
  'narrows a pinned shot selection through all tool views for %s',
  async (goal, expected) => {
    const {options, close, execute} = setup();
    options.manager.openGoSession = async () => ({
      close,
      tools: Object.fromEntries(
        [
          'canvas_selection_read',
          'canvas_create_scene',
          'operation_quote',
          'operation_propose',
          'catalog_models',
          'operation_batch_quote',
          'operation_batch_propose',
          'operation_task',
          'operation_batch_confirm',
          'media_list',
        ].map(key => [
          'glowloom_' + key,
          {
            inputSchema: schema,
            mcp: {
              _meta: {
                effect: /quote|propose|confirm|create/.test(key)
                  ? 'write'
                  : 'read',
                roles: ['producer'],
              },
            },
            execute,
          },
        ]),
      ),
    });
    const run = await openRunTools({
      ...options,
      shotProduction: true,
      hasCanvasReferences: true,
      goal,
    });
    try {
      const names = expected.map(key => 'glowloom_' + key).sort();
      for (const tools of [
        run.modelTools,
        run.discoveredTools,
        run.modelTools,
        run.forProducer('pinned-shots'),
      ])
        expect(Object.keys(tools).sort()).toEqual(names);
      expect('glowloom_canvas_selection_read' in run.internalTools).toBe(
        expected.includes('operation_task'),
      );
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

it('binds inspection to the chosen asset, revision and kind before dispatch', async () => {
  const {options, execute, close} = setup();
  const id = randomUUID();
  const read = {
    inputSchema: schema,
    mcp: {_meta: {effect: 'read', roles: ['producer']}},
    execute,
  };
  options.manager.openGoSession = async () => ({
    close,
    tools: {glowloom_media_reference_inspect: read},
  });
  const run = await openRunTools({
    ...options,
    goal: '只检查静音区间',
    input: {
      media_pins: [{sourceId: id, sourceVersion: '7', mediaKind: 'video'}],
    },
  });
  try {
    const arg = {
      asset_id: id,
      revision: 7,
      media_kind: 'video',
      inspect_audio: true,
    };
    const selected = run.modelTools.glowloom_media_reference_inspect;
    for (const bad of [
      {...arg, asset_id: randomUUID()},
      {...arg, media_kind: 'image'},
      {...arg, revision: 8},
    ])
      await expect(invoke(selected, bad)).rejects.toThrow('本轮');
    expect(execute).not.toHaveBeenCalled();
    await invoke(selected, arg);
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    await run.close();
  }
});

it.each(['复核刚才生成的那张图片', '请复查上一轮出的那张图'])(
  'asks the owner for proof of a unique original before %s',
  async goal => {
    const {options, ref, lookup, submit} = imageFollowup(goal);
    lookup.mockResolvedValueOnce(
      imageReceipt({state: 'matched', reference: {...ref, position: 1}}),
    );
    const run = await openRunTools(options);
    try {
      expect(lookup.mock.calls[0]?.[0]).toEqual({
        position: 1,
        require_unique: true,
      });
      expect(run.imageReference?.review).toBeDefined();
      expect(run.availableNames).toEqual([]);
      expect(submit).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);
it('does not quote an edit without actual pixel evidence, even with an approved original', async () => {
  const {options, ref, submit} = imageFollowup(
    '复查第二张原图，把雨天改成晴天，再生成一张图',
  );
  const run = await openRunTools(options);
  try {
    expect(run.imageReference?.review).toBeDefined();
    const edit = {
      capability: 'image.generate',
      mode: 'image2image',
      output_count: 1,
      media_inputs: [
        {media_asset_id: ref.media_asset_id, role: 'reference_image'},
      ],
    };
    const quote = run.modelTools.glowloom_operation_quote;
    await expect(invoke(quote, edit)).rejects.toThrow('原图');
    expect(await run.imageReference?.review?.()).toBeUndefined();
    await expect(invoke(quote, edit)).rejects.toThrow('原图');
    expect(submit).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});
it.each([true, false])(
  'allows a read-only ordinal image review only with visual capability (%s)',
  async supported => {
    const {options, lookup, submit, handOff} =
      imageFollowup('请复查第二张原图，先不要重新生成');
    const run = await openRunTools({...options, canReviewImage: supported});
    try {
      expect(run.availableNames).toEqual([]);
      expect(run.limit).toEqual('draft');
      if (supported) {
        expect(run.imageReference?.review).toBeDefined();
        // The second call deliberately returns an order identifier instead of pixels.
        expect(await run.imageReference?.review?.()).toBeUndefined();
        expect(lookup).toHaveBeenCalledTimes(2);
      } else {
        expect(run.imageReference?.clarification).toContain('模型');
        expect(lookup).not.toHaveBeenCalled();
      }
      expect(submit).not.toHaveBeenCalled();
      expect(handOff).not.toHaveBeenCalled();
    } finally {
      await run.close();
    }
  },
);

it.each([
  '沿用八镜方法，只要一张竖图。',
  '保留多镜方法，只生成 1 张 9:16 海报，别动我的画布。',
  '仅出一张竖版封面，不要生成视频。',
])(
  'narrows %s across all paths, keeping the method and one successful quote',
  async goal => {
    const {options, submit, operation_id, handOff} = imageFollowup(goal);
    const skill = {
      ...canvasFixture().skill,
      allowedTools: [
        'operation_quote',
        'operation_propose',
        'operation_batch_quote',
        'operation_batch_propose',
        'canvas_create_scene',
        'catalog_models',
      ],
    };
    const run = await openRunTools({
      ...options,
      packages: [skill],
      explicitlySelected: true,
    });
    try {
      const names = [
        'glowloom_operation_batch_quote',
        'glowloom_operation_batch_propose',
        'glowloom_canvas_create_scene',
      ];
      for (const scoped of [
        run.modelTools,
        run.internalTools,
        run.discoveredTools,
        run.modelTools,
        run.forProducer('main'),
        run.forSkill(skill, 'draft'),
      ]) {
        for (const name of names) expect(scoped).not.toHaveProperty(name);
      }
      expect(run.limit).toBe('media-only');
      expect(run.single).toEqual({ratio: '9:16'});
      const q = run.modelTools.glowloom_operation_quote;
      const propose = run.modelTools.glowloom_operation_propose;
      const request = {
        capability: 'image.generate',
        mode: 'text2image',
        params: {aspect_ratio: '9:16'},
      };
      await expect(invoke(propose, {operation_id})).rejects.toThrow();
      for (const bad of [
        {...request, output_count: 2},
        {...request, mode: 'text2video', capability: 'video.generate'},
        {...request, params: {}},
        {...request, params: {ratio: '16:9'}},
        {...request, params: {ratio: '9:16', aspect_ratio: '9:16'}},
      ]) {
        await expect(invoke(q, bad)).rejects.toThrow();
      }
      expect(submit).not.toHaveBeenCalled();
      await invoke(q, request);
      await expect(
        invoke(run.forSkill(skill, 'draft').glowloom_operation_quote, request),
      ).rejects.toThrow();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0]).toEqual({...request, output_count: 1});
      await expect(
        invoke(propose, {operation_id: randomUUID()}),
      ).rejects.toThrow();
      await invoke(propose, {operation_id});
      expect(handOff).toHaveBeenCalledTimes(1);
    } finally {
      await run.close();
    }
  },
);
it('does not authorize a conflicting preference or a negated single image or mistake quoted text for a restriction', async () => {
  for (const [goal, prefs, limit] of [
    ['只要一张9:16竖图', {image: {params: {ratio: '1:1'}}}, 'draft'],
    ['只要一张竖图，但暂时不要生成', {}, 'draft'],
    ['只要一张竖图的提示词，不执行', {}, 'draft'],
    ['只要一张竖图，先估算费用', {}, 'estimate'],
    ['海报文案“只要一张竖图”，生成四张横图', {}, undefined],
    ['这三个人每人只生成一张图', {}, undefined],
  ] as const) {
    const {options} = imageFollowup(goal);
    const run = await openRunTools({...options, mediaPreferences: prefs});
    try {
      expect(run.limit).toBe(limit);
      if (limit)
        expect(
          Object.keys(run.modelTools).filter(x => /quote|propose/.test(x)),
        ).toEqual([]);
      else expect(run.single).toBeUndefined();
    } finally {
      await run.close();
    }
  }
});

it('offers research alongside local tools without a command and enforces the outbound boundary', async () => {
  const {options, execute} = setup();
  const open = options.manager.openGoSession.bind(options.manager);
  options.manager.openGoSession = async (...args) => {
    const session = await open(...args);
    const tool = session.tools.lookup!;
    return {
      ...session,
      tools: {
        ...session.tools,
        glowloom_web_search: tool,
        glowloom_web_fetch: tool,
        glowloom_studio_status: tool,
      },
    };
  };
  const run = await openRunTools({
    ...options,
    goal: '民国服饰应该怎么设计才符合史实？',
  });
  expect(run.availableNames).toEqual(
    expect.arrayContaining([
      'lookup',
      'glowloom_web_fetch',
      'glowloom_web_search',
      'glowloom_studio_status',
    ]),
  );
  await expect(
    invoke(run.modelTools.glowloom_web_search, {query: '未公开对白'}),
  ).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  await invoke(run.modelTools.glowloom_web_search, {query: '民国服饰'});
  expect(execute).toHaveBeenCalledTimes(1);
  await run.close();
  const offline = await openRunTools({
    ...options,
    goal: '不要联网，请根据本地剧本分析服饰',
  });
  expect(offline.availableNames).not.toContain('glowloom_web_search');
  expect(offline.availableNames).not.toContain('glowloom_web_fetch');
  expect(execute).toHaveBeenCalledTimes(1);
  await offline.close();
  const other = await openRunTools({...options, goal: '我们上次做到哪里了？'});
  expect(other.availableNames).toEqual(['glowloom_studio_status']);
  await other.close();
});

it.each([
  '开场方向：雨夜回信\n就按这个方向写第一场戏，约120字，有动作和对白。',
  '请帮我写一段开场戏，主角在车站醒来。',
])(
  'links one finished dramatic scene in a studio conversation: %s',
  async goal => {
    const {options} = canvasFixture();
    const run = await openRunTools({
      ...options,
      studio: true,
      canvasId: randomUUID(),
      goal,
    });
    try {
      expect(run.linkCanvasText).toBe(true);
      expect(run.limit).toBe('canvas-draft');
      expect(Object.keys(run.forProducer('producer')).sort()).toEqual([
        'canvas_create_scene',
        'canvas_inspect',
      ]);
    } finally {
      await run.close();
    }
  },
);

it.each([
  '接着往下写，失踪的站长推门进来。',
  '再续写一段。门外响起她自己的声音。',
  '请继续写刚才那场戏，补一句对白。',
])('restricts a studio continuation to its previous text: %s', async goal => {
  const {options, handOff, execute} = canvasFixture();
  const canvasId = randomUUID(),
    node = randomUUID();
  const run = await openRunTools({
    ...options,
    canvasId,
    studio: true,
    goal,
    loadParentScene: async () => ({
      scene: {
        canvas_id: canvasId,
        focus_node_id: node,
        created_node_ids: [node],
        created_count: 1,
        revision: 3,
        change: {version: 1, kind: 'create', revision: 3, commit_seq: 7},
      },
      requote: undefined,
    }),
  });
  try {
    expect(run.limit).toBe('canvas-patch');
    expect(run.linkCanvasText).toBe(true);
    expect(run.linkCanvasImage).toBe(false);
    expect(await run.previousCanvasReference()).toEqual({
      canvas_id: canvasId,
      node_ids: [node],
      revision: '3',
      commit_seq: '7',
    });
    expect(run.availableNames).not.toContain('canvas_create_scene');
    const pin = await run.previousCanvasReference();
    expect(
      run.bindCanvasPrompt(pin, [
        {node_id: node, kind: 'image', text: '非正文'},
      ]),
    ).toBe(false);
    expect(
      run.bindCanvasPrompt({...pin, revision: '4'}, [
        {node_id: node, kind: 'text', text: '不同版本'},
      ]),
    ).toBe(false);
    expect(
      run.bindCanvasPrompt(pin, [{node_id: node, kind: 'text', text: '正文'}]),
    ).toBe(true);
    expect(Object.keys(run.forProducer('producer')).sort()).toEqual([
      'canvas_inspect',
      'canvas_patch_nodes',
    ]);
    expect(handOff).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await run.close();
  }
});

it.each([
  '你觉得开场戏该怎么写？',
  '写第一场戏，但只在聊天里回复。',
  '先别写第一场戏。',
  '如果要续写一段，我应该怎么安排？',
  '她对他说“接着往下写”。',
  '先给三个开场方向让我选，选完再写第一场戏。',
  '不要续写，先聊聊剧情。',
  '先不要生成一张竖版剧照。',
  '别给我生成任何剧照。',
  '不要再生成新的剧照。',
  '仅讨论，不生成剧照。',
  '如果我让你生成一张剧照，需要多少积分？',
  '请不要继续写。',
  '请续写两版。',
  '剧情：接着往下写。',
  '只给我建议，先不生成剧照。',
  '教我怎么生成一张竖版剧照？',
  '剧照的提示词怎么写？',
  '只写一张剧照的提示词。',
  '帮我写两场戏并分别生成剧照。',
])(
  'does not bind a manuscript or image for advice, refusal or multiple outputs: %s',
  async goal => {
    const {options} = canvasFixture();
    const run = await openRunTools({
      ...options,
      canvasId: randomUUID(),
      studio: true,
      goal,
      config: {...options.config, canvasMcpOrigin: 'http://canvas'},
      loadParentScene: async () => undefined,
    });
    try {
      expect(run.linkCanvasText).toBe(false);
      expect(run.linkCanvasImage).toBe(false);
    } finally {
      await run.close();
    }
  },
);
it('does not guess a manuscript on a first turn or a different branch', async () => {
  const {options} = canvasFixture();
  const run = await openRunTools({
    ...options,
    studio: true,
    canvasId: randomUUID(),
    goal: '接着往下写。',
    loadParentScene: async () => undefined,
  });
  try {
    expect(run.linkCanvasText).toBe(false);
    expect(run.limit).toBe('draft');
    expect(run.availableNames).not.toContain('canvas_patch_nodes');
    expect(run.availableNames).not.toContain('canvas_create_scene');
  } finally {
    await run.close();
  }
});
it('reads, appends and verifies two studio turns, then binds only this version for the still', async () => {
  const {options, handOff} = canvasFixture();
  const canvasId = randomUUID(),
    id = randomUUID();
  const start = '雨点敲打着玻璃。';
  let text = start,
    rev = 4;
  let parent: unknown = {
    canvas_id: canvasId,
    focus_node_id: id,
    created_node_ids: [id],
    created_count: 1,
    revision: rev,
    change: {version: 1, kind: 'create', revision: rev, commit_seq: rev + 2},
  };
  const applied: unknown[] = [];
  const open = options.manager.openGoSession;
  const inspect = jest.fn(async () =>
    imageReceipt({
      canvas_id: canvasId,
      writable: true,
      revision: String(rev),
      commit_seq: String(rev + 2),
      nodes: [],
      details: [{id, text, title: '开场戏', node_type: 'text'}],
    }),
  );
  let expectedBody = start;
  const patch = jest.fn(async (input: unknown) => {
    expect(input).toMatchObject({
      canvas_id: canvasId,
      expected_revision: rev,
      updates: [{node_id: id, text: expectedBody}],
    });
    text = expectedBody;
    rev++;
    return imageReceipt({
      status: 'updated',
      operation_count: 1,
      canvas_id: canvasId,
      revision: rev,
      commit_seq: rev + 2,
    });
  });
  const selection = jest.fn(async (pin: unknown) =>
    imageReceipt({
      selection: pin,
      nodes: [
        {
          node_id: id,
          kind: 'text',
          text,
          content_version: String(rev),
          title: '开场戏',
        },
      ],
    }),
  );
  for (const [goal, reply] of [
    ['接着往下写，门外有人。', '门外响起脚步声。'],
    ['再续写一段。', '她锁上了门。'],
    ['按刚才写的这段剧情，只生成一张竖版剧照。', ''],
  ] as const) {
    expectedBody = text + '\n\n' + reply;
    const runId = randomUUID();
    const run = await openRunTools({
      ...options,
      goal,
      canvasId,
      studio: true,
      identity: {...options.identity, runId},
      config: {...options.config, canvasMcpOrigin: 'http://canvas'},
      loadParentScene: async () => ({scene: parent, requote: undefined}),
      emit: async (name, payload) => {
        if (name === 'canvas.scene.applied') applied.push(payload);
      },
      manager: {
        openGoSession: async (...args) => {
          const sess = await open(...args);
          const tool = (
            effect: string,
            execute: (input: unknown) => Promise<unknown>,
          ) => ({
            inputSchema: schema,
            mcp: {_meta: {effect, roles: ['producer']}},
            execute,
          });
          return {
            ...sess,
            tools: {
              ...sess.tools,
              canvas_inspect: tool('read', inspect),
              canvas_patch_nodes: tool('write', patch),
              glowloom_canvas_selection_read: tool('read', selection),
            },
          };
        },
      },
    });
    try {
      const input = await prepareRunInput(
        {goal, manifest: {studio_context: {}, supports_pi_tools: false}},
        runId,
        undefined,
        run,
        options.signal,
      );
      expect(input.userGoal).toContain(text.split('\n').at(-1));
      expect(input.userGoal).not.toContain('```studio-ui');
      if (!reply) {
        expect(run.linkCanvasImage).toBe(true);
        expect(run.linkCanvasText).toBe(false);
        expect(await run.previousCanvasReference()).toMatchObject({
          canvas_id: canvasId,
          node_ids: [id],
          revision: '6',
          commit_seq: '8',
        });
        break;
      }
      const plan = await prepareStudioCanvas({
        runId,
        canvasId,
        kind: 'continuation',
        tools: run.forProducer('producer'),
        signal: options.signal,
        publish: jest.fn(),
        budget: new RunLoopBudget(1, 2),
      });
      if ('reply' in plan) throw new Error(plan.reply);
      await plan.finish({text: reply});
      expect(run.scene).toMatchObject({
        created_count: 0,
        focus_node_id: id,
        revision: rev,
        change: {kind: 'update', targets: [{node_id: id}]},
        surface: {type: 'canvas.nodes', items: [{node_id: id}]},
      });
      parent = run.scene;
    } finally {
      await run.close();
    }
  }
  expect(text).toBe(start + '\n\n门外响起脚步声。\n\n她锁上了门。');
  expect(applied).toHaveLength(2);
  expect(patch).toHaveBeenCalledTimes(2);
  expect(selection).toHaveBeenCalledTimes(3);
  expect(handOff).not.toHaveBeenCalled();
});
