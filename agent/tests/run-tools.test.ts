import {randomUUID} from 'node:crypto';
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
