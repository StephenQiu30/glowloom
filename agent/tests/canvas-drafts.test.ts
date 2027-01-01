import {BusinessHttpError} from '@/infrastructure/go-business/business-http.client.js';
import {UpstreamHttpError} from '@/infrastructure/http/http.errors.js';
import {readDuringAssetDelivery} from '@/modules/delivery/asset-read.helper.js';
import {randomUUID} from 'node:crypto';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {RunEvidence} from '@/modules/context/run-evidence.store.js';
import {prepareRunInput} from '@/modules/session/run-input.helper.js';
import {DeliveryRegistryService} from '@/modules/delivery/delivery-registry.service.js';
import {
  deliverEpisode,
  deliverReply,
  prepareDelivery,
} from '@/modules/delivery/run-delivery.service.js';
import type {DomainSnapshot} from '@/modules/skill/skill-domains.loader.js';
import {
  orderedShotChanges,
  parseDraftResult,
  runEpisodeStoryboards,
  writeCanvasDrafts,
} from '@/modules/delivery/canvas-drafts.helper.js';

import {expect, it} from '@jest/globals';

import {mockFn} from '@tests/test-mocks.js';

const card = {
  kind: 'script' as const,
  title: '第一场',
  text: '阿渡把铜铃留在书房。',
};

it('accepts the selected card type and keeps requests for further input in the conversation', () => {
  const allowed = new Set(['script'] as const);
  expect(
    parseDraftResult(JSON.stringify({reply: '已拆解', cards: [card]}), allowed)
      ?.cards,
  ).toEqual([card]);
  expect(
    parseDraftResult(JSON.stringify({reply: '请补充剧本', cards: []}), allowed)
      ?.cards,
  ).toEqual([]);
  expect(
    parseDraftResult(
      JSON.stringify({reply: '未经选择', cards: [{...card, kind: 'shot'}]}),
      allowed,
    ),
  ).toBeUndefined();
});

it('keeps the original operation and payload through a canvas contention retry', async () => {
  const run = randomUUID();
  const original = randomUUID();
  const canvas = randomUUID();
  const execute = mockFn()
    .mockResolvedValueOnce({
      isError: true,
      content: [{type: 'text', text: 'collaboration baseline changed'}],
    })
    .mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {status: 'reused', canvas_id: canvas},
          }),
        },
      ],
    });
  await expect(
    writeCanvasDrafts(
      {glowloom_canvas_append_drafts: {execute}},
      run,
      original,
      [card],
      new AbortController().signal,
    ),
  ).resolves.toEqual({status: 'reused', canvas_id: canvas});
  expect(execute).toHaveBeenCalledTimes(2);
  expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1]);
  expect(execute.mock.calls[0]?.[0]).toMatchObject({
    source_run_id: original,
    cards: [card],
  });
});

it('reads the exact accepted draft after a timeout without sending another write', async () => {
  const run = randomUUID();
  const canvas = randomUUID();
  const source = {
    version_id: randomUUID(),
    source_id: randomUUID(),
    lineage_id: randomUUID(),
    start: 5,
    end: 30,
  };
  const result = {
    status: 'written',
    canvas_id: canvas,
    content_revision: '3',
    source,
    nodes: [
      {node_id: randomUUID(), position: 0, kind: card.kind, title: card.title},
    ],
  };
  const read = mockFn().mockResolvedValue({status: 'completed', result});
  const execute = mockFn().mockResolvedValue({
    isError: true,
    structuredContent: {code: 'agent_deadline_exceeded'},
    content: [{type: 'text', text: 'timeout'}],
  });
  const signal = new AbortController().signal;
  const saved = await writeCanvasDrafts(
    {canvas_append_drafts: {execute}},
    run,
    run,
    [card],
    signal,
    canvas,
    source,
    undefined,
    undefined,
    read,
  );
  expect(saved).toEqual(result);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({
      name: 'canvas_append_drafts',
      callId: execute.mock.calls[0]?.[0].operation_id,
      inputHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
    signal,
  );
});

it('recovers with the same command only after a missing receipt, respecting a later denial', async () => {
  const run = randomUUID();
  const read = mockFn().mockResolvedValue(undefined);
  const execute = mockFn()
    .mockRejectedValueOnce(new Error('transport'))
    .mockResolvedValue({
      isError: true,
      structuredContent: {code: 'agent_access_denied'},
      content: [{type: 'text', text: 'agent_unavailable'}],
    });
  await expect(
    writeCanvasDrafts(
      {canvas_append_drafts: {execute}},
      run,
      run,
      [card],
      new AbortController().signal,
      randomUUID(),
      undefined,
      undefined,
      undefined,
      read,
    ),
  ).rejects.toMatchObject({problem: 'denied'});
  expect(read).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1]);
});

it.each(['unknown', 'different', 'cancelled', 'invalid'])(
  'never blindly resends a draft when the receipt check is %s',
  async scenario => {
    const run = randomUUID();
    const abort = new AbortController();
    const read = mockFn(async () => {
      if (scenario === 'unknown') throw new Error('receipt unavailable');
      if (scenario === 'cancelled') abort.abort();
      return {
        status: 'completed',
        result: {status: 'written', canvas_id: randomUUID()},
      };
    });
    const execute = mockFn().mockResolvedValue({
      isError: true,
      structuredContent: {
        code:
          scenario === 'invalid'
            ? 'invalid_agent_request'
            : 'agent_unavailable',
      },
      content: [{type: 'text', text: 'agent_revision_conflict'}],
    });
    const pending = writeCanvasDrafts(
      {canvas_append_drafts: {execute}},
      run,
      run,
      [card],
      abort.signal,
      randomUUID(),
      undefined,
      undefined,
      undefined,
      read,
    );
    if (scenario === 'cancelled')
      await expect(pending).rejects.toMatchObject({name: 'AbortError'});
    else await expect(pending).resolves.toEqual({status: 'pending'});
    expect(execute).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(scenario === 'invalid' ? 0 : 1);
  },
);

it.each(['written', 'reused', 'pending'])(
  'only confirms verified scene writes (%s)',
  async status => {
    const pin = {episode_id: randomUUID(), continuity: 'a'.repeat(64)};
    const source = {
      ...pin,
      version_id: randomUUID(),
      lineage_id: randomUUID(),
      source_id: randomUUID(),
      start: 0,
      end: 6,
    };
    const canvas_id = randomUUID();
    const tool = (result: unknown) => ({
      execute: async () => ({
        content: [
          {type: 'text', text: JSON.stringify({status: 'completed', result})},
        ],
      }),
    });
    let draft = '';
    const events: unknown[][] = [];
    const work = runEpisodeStoryboards(
      {
        script_episode_storyboard_read: tool({
          ...pin,
          canvas_id,
          scenes: [{source, title: '码头'}],
        }),
        script_excerpt_read: tool({source, text: '码头亮起灯光'}),
        canvas_append_drafts:
          status !== 'pending'
            ? tool({
                status,
                canvas_id,
                source,
                content_revision: '1',
                nodes: [0, 1, 2].map(position => ({
                  node_id: randomUUID(),
                  shot_id: randomUUID(),
                  kind: 'shot',
                  title: '镜头' + (position + 1),
                  position,
                })),
              })
            : {
                execute: async () => ({
                  isError: true,
                  content: [{type: 'text', text: 'no receipt'}],
                }),
              },
      },
      randomUUID(),
      randomUUID(),
      canvas_id,
      pin,
      new AbortController().signal,
      async () =>
        JSON.stringify({
          reply: '已成功',
          cards: [1, 2, 3].map(i => ({
            kind: 'shot',
            title: '镜头' + i,
            text: '码头',
          })),
        }),
      async (...args) => {
        events.push(args);
      },
      text => {
        draft = text;
      },
    );
    if (status !== 'pending') {
      await expect(work).resolves.toEqual({
        episode_id: pin.episode_id,
        scenes: 1,
        written: status === 'written' ? 1 : 0,
      });
      expect(events).toEqual([[pin.episode_id, 1, 1, '码头', 3]]);
      return;
    }
    await expect(work).rejects.toThrow('画布写入待核对');
    expect(events).toEqual([]);
    expect(draft).toContain('画布写入待确认');
    expect(draft).toContain('### 镜头3');
    expect(draft).not.toContain('已成功');
  },
);

const toolSchema = {
  inputSchema: {type: 'object', properties: {}},
  mcp: {},
};

async function assetExcerptFixture(cues?: unknown[], studio = false) {
  const runId = randomUUID();
  const signal = new AbortController().signal;
  const target = {canvas_id: randomUUID(), source_run_id: randomUUID()};
  const source = {
    version_id: randomUUID(),
    lineage_id: randomUUID(),
    source_id: randomUUID(),
    start: 0,
    end: 53,
  };
  const domain: DomainSnapshot = {
    digest: 'a'.repeat(64),
    allowPartial: false,
    contract: {
      id: 'drama-scene-assets',
      title: 'assets',
      version: '1.0.0',
      source: 'test',
      appliesTo: 'test',
      excludes: 'none',
      scope: 'current-project',
      input: {type: 'text', description: 'text'},
      output: {
        type: 'canvas-cards',
        kinds: ['character', 'prop', 'scene'],
        description: 'assets',
      },
      skills: ['drama-scene-assets'],
      experts: [],
      tools: [],
    },
  };
  const ack = (result: unknown) => ({
    content: [
      {type: 'text', text: JSON.stringify({status: 'completed', result})},
    ],
  });
  const text = '## EPISODE 23\nINT. TOWER – NIGHT\nIRIS opens the door.';
  const read = mockFn(async () =>
    ack({
      source,
      text,
      continuity_text: 'ELENA waits for a train.',
      asset_cues: cues,
    }),
  );
  const execute = mockFn(async ({cards}) =>
    ack({
      status: 'written',
      source,
      canvas_id: target.canvas_id,
      content_revision: '1',
      nodes: cards.map(({title, kind}: typeof card, position: number) => ({
        title,
        kind,
        position,
        node_id: randomUUID(),
      })),
    }),
  );
  const tools = {
    modelTools: {},
    internalTools: {},
    discoveredTools: {
      script_excerpt_read: {...toolSchema, execute: read},
      canvas_append_drafts: {...toolSchema, execute},
    },
    authorize: async () => domain.contract,
    missing: [],
    scene: undefined,
    evidence: new RunEvidence(),
  };
  const manifest = {
    script_excerpt: source,
    ...(studio ? {studio_context: {episode_id: randomUUID()}} : {}),
  };
  const input = await prepareRunInput(
    {goal: 'ELENA', manifest},
    runId,
    domain,
    tools,
    signal,
  );
  expect(input.userGoal).toContain('ELENA waits for a train.');
  const delivery = await prepareDelivery(
    manifest,
    [],
    domain,
    async () => target,
  );
  const send = (
    cards: unknown[],
    assetExcerpt: string | undefined,
    reply = 'IRIS opens the door.',
  ) =>
    deliverReply(
      JSON.stringify({reply, cards}),
      {...delivery, assetExcerpt, assetCues: input.assetCues},
      {
        runId,
        signal,
        tools,
        source,
        logger: createAgentLogger('error'),
        registry: new DeliveryRegistryService(),
        shotChange: undefined,
        loadCanvasId: async () => undefined,
      },
    );
  return {
    send,
    input,
    text,
    read,
    execute,
    manifest,
    runId,
    domain,
    tools,
    signal,
    ack,
    source,
    target,
  };
}

it('reports only receipted excerpt assets on write and reuse, retaining production guidance', async () => {
  const {send, input, execute, ack, source, target} =
    await assetExcerptFixture();
  const cards = [
    {kind: 'character', title: 'IRIS', text: '打开入口'},
    {kind: 'scene', title: 'TOWER', text: '塔楼'},
    {kind: 'prop', title: 'DOOR', text: '入口'},
  ];
  const claim = '按选文抽出九张卡。所有物品已分卡并入库，场景出现了无关角色。';
  const result = await send(cards, input.assetExcerpt, claim);
  expect(result.assistantText).not.toContain('九张');
  expect(result.assistantText).not.toContain('已分卡');
  expect(result.assistantText).toContain('共 3 张候选卡');
  for (const label of [
    '角色 1 张',
    '场景 1 张',
    '道具 1 张',
    'IRIS',
    'TOWER',
    'DOOR',
    '参考图',
    '草稿已写入画布',
  ])
    expect(result.assistantText).toContain(label);
  execute.mockResolvedValueOnce(
    ack({
      status: 'reused',
      canvas_id: target.canvas_id,
      content_revision: '1',
      source,
      nodes: cards.map(({kind, title}, position) => ({
        kind,
        title: position === 1 ? 'CLOCK TOWER' : title,
        position,
        node_id: randomUUID(),
      })),
    }),
  );
  const replay = await send(cards, input.assetExcerpt, claim);
  expect(replay.assistantText).toContain('CLOCK TOWER');
  expect(replay.assistantText).toContain('已保留这轮原有的画布草稿');
  expect(replay.assistantText).not.toMatch(/九张|已分卡|已写入/);
});

it('blocks a foreign asset batch before the first write, ignoring the goal, reply, continuity and episode labels', async () => {
  const {
    send,
    input,
    text,
    read,
    execute,
    manifest,
    runId,
    domain,
    tools,
    signal,
  } = await assetExcerptFixture();
  const unrelated = [
    {
      kind: 'character',
      title: 'ELENA',
      text: '原文“Já pegaram o homem?” 第23集选文',
    },
    {
      kind: 'scene',
      title: 'INT. POSTO – NIGHT',
      text: 'EPISODE 23. The night.',
    },
  ];
  await expect(send(unrelated, input.assetExcerpt)).rejects.toMatchObject({
    code: 'domain_contract_mismatch',
  });
  expect(execute).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(1);
  for (const [title, description, excerpt] of [
    ['Iris', '走进房间', text],
    ['Tower', '内景', text],
    ['入口', '原文“opens the door”', text],
    ['阿渡', '走进房间', '阿渡把铜铃留在书房。'],
    ['人物', '原文“铜铃留在书房”', '阿渡把铜铃留在书房。'],
  ] as const)
    await send([{kind: 'character', title, text: description}], excerpt);
  const other = await prepareRunInput(
    {goal: '写作', manifest},
    runId,
    {...domain, contract: {...domain.contract, id: 'other-skill'}},
    tools,
    signal,
  );
  // Renaming an asset Skill cannot bypass its declared output policy.
  await expect(send(unrelated, other.assetExcerpt)).rejects.toMatchObject({
    code: 'domain_contract_mismatch',
  });
  expect(execute).toHaveBeenCalledTimes(5);
  const shots = await prepareRunInput(
    {goal: '拆镜', manifest},
    runId,
    {
      ...domain,
      contract: {
        ...domain.contract,
        output: {type: 'canvas-cards', kinds: ['shot'], description: 'shots'},
      },
    },
    tools,
    signal,
  );
  expect(shots.assetExcerpt).toBeUndefined();
  expect(shots.userGoal).toContain(JSON.stringify(text).slice(1, -1));
});

it('rechecks the grant after generation before writing a storyboard scene', async () => {
  const episode = {episode_id: randomUUID(), continuity: 'a'.repeat(64)};
  const draftTarget = {canvas_id: randomUUID(), source_run_id: randomUUID()};
  const source = {
    ...episode,
    version_id: randomUUID(),
    lineage_id: randomUUID(),
    source_id: randomUUID(),
    start: 0,
    end: 6,
  };
  const execute = mockFn();
  const calls: string[] = [];
  const read = (result: unknown) => ({
    ...toolSchema,
    execute: async () => ({
      content: [
        {type: 'text', text: JSON.stringify({status: 'completed', result})},
      ],
    }),
  });
  await expect(
    deliverEpisode(
      {episode, draftTarget},
      {
        runId: randomUUID(),
        logger: createAgentLogger('error'),
        signal: new AbortController().signal,
        tools: {
          discoveredTools: {
            script_episode_storyboard_read: read({
              ...episode,
              canvas_id: draftTarget.canvas_id,
              scenes: [{source, title: '码头'}],
            }),
            script_excerpt_read: read({source, text: '码头亮起灯光'}),
            canvas_append_drafts: {...toolSchema, execute},
          },
          authorize: async () => {
            calls.push('authorize');
            throw new Error('revoked');
          },
        },
        generate: async () => {
          calls.push('generate');
          return JSON.stringify({
            reply: 'done',
            cards: [1, 2, 3].map(i => ({
              ...card,
              kind: 'shot',
              title: '镜头' + i,
            })),
          });
        },
        emit: async () => {
          calls.push('event');
        },
        onUnconfirmed: () => {
          calls.push('draft');
        },
      },
    ),
  ).rejects.toThrow('revoked');
  expect(calls).toEqual(['generate', 'authorize']);
  expect(execute).not.toHaveBeenCalled();
});

it('validates required card counts before writing and only reports completed Canvas receipts', async () => {
  const domain: DomainSnapshot = {
    digest: 'a'.repeat(64),
    allowPartial: false,
    contract: {
      id: 'draft',
      title: 'draft',
      version: '1.0.0',
      source: 'test',
      appliesTo: 'test',
      excludes: 'none',
      scope: 'current-project',
      input: {type: 'text', description: 'text'},
      output: {
        type: 'canvas-cards',
        kinds: ['script'],
        count: 1,
        description: 'cards',
      },
      skills: ['draft'],
      experts: [],
      tools: [],
    },
  };
  const target = {canvas_id: randomUUID(), source_run_id: randomUUID()};
  const delivery = await prepareDelivery({}, [], domain, async () => target);
  const shots: DomainSnapshot = {
    ...domain,
    contract: {
      ...domain.contract,
      output: {
        type: 'canvas-cards',
        shape: 'shot-list',
        kinds: ['shot'],
        description: '自选镜数',
      },
    },
  };
  const script = {script_excerpt: {version_id: randomUUID()}};
  for (const bad of [undefined, 0, 101, 2.5, '3'])
    await expect(
      prepareDelivery(
        {...script, card_count: bad},
        [],
        shots,
        async () => target,
      ),
    ).rejects.toMatchObject({code: 'domain_contract_mismatch'});
  await expect(
    prepareDelivery({...script, card_count: 2}, [], domain, async () => target),
  ).rejects.toMatchObject({code: 'domain_contract_mismatch'});
  const two = await prepareDelivery(
    {...script, card_count: 2},
    [],
    shots,
    async () => target,
  );
  const execute = mockFn();
  const options = {
    runId: randomUUID(),
    logger: createAgentLogger('error'),
    signal: new AbortController().signal,
    tools: {
      discoveredTools: {canvas_append_drafts: {...toolSchema, execute}},
      authorize: async () => domain.contract,
      missing: [],
      scene: undefined,
      evidence: new RunEvidence(),
    },
    registry: new DeliveryRegistryService(),
    source: undefined,
    shotChange: undefined,
    loadCanvasId: async () => undefined,
  };
  const scene = await prepareDelivery(
    {},
    [],
    {
      ...domain,
      contract: {
        ...domain.contract,
        output: {type: 'canvas-scene', description: 'scene'},
      },
    },
    async () => undefined,
  );
  await expect(
    deliverReply('已新增两张卡片', scene, options),
  ).rejects.toMatchObject({code: 'domain_dependency_unavailable'});
  const restricted = await prepareDelivery(
    {},
    [],
    domain,
    async () => {
      throw new Error('must not acquire a write target');
    },
    'draft',
  );
  expect(restricted.instructions).toBeUndefined();
  expect(restricted.draftTarget).toBeUndefined();
  expect(restricted.storyboard).toBeUndefined();
  expect(restricted.output).toBeUndefined();
  const advice = await deliverReply('以下是建议', restricted, options);
  expect(advice.assistantText).toBe('以下是建议');
  expect(execute).not.toHaveBeenCalled();
  const framing = await prepareDelivery(
    {canvas_selection: {}, shot_field: 'framing'},
    [],
    {
      ...domain,
      contract: {
        ...domain.contract,
        scope: 'canvas-selection',
        output: {type: 'shot-field', description: '景别'},
      },
    },
    async () => target,
    undefined,
    undefined,
    '只改第二镜的景别为近景，返回单行新值。',
  );
  const change = {
    field: 'framing' as const,
    before: '全景',
    node_id: randomUUID(),
    shot_id: randomUUID(),
  };
  const proposal = {
    status: 'pending',
    id: randomUUID(),
    change: {...change, canvas_id: target.canvas_id, after: '近景'},
  };
  const propose = mockFn().mockResolvedValue({
    content: [
      {
        type: 'text',
        text: JSON.stringify({status: 'completed', result: proposal}),
      },
    ],
  });
  const edit = {
    ...options,
    tools: {
      ...options.tools,
      discoveredTools: {
        canvas_shot_field_propose: {...toolSchema, execute: propose},
      },
    },
    shotChange: change,
    loadCanvasId: async () => target.canvas_id,
  };
  for (const after of ['近景，我留下。', '特写', '景别：近景'])
    await expect(deliverReply(after, framing, edit)).rejects.toMatchObject({
      code: 'domain_contract_mismatch',
    });
  expect(propose).not.toHaveBeenCalled();
  await expect(deliverReply('近景', framing, edit)).resolves.toMatchObject({
    details: {shot_field_proposal: proposal},
  });
  expect(propose).toHaveBeenCalledTimes(1);
  const dialogue = await prepareDelivery(
    {canvas_selection: {}, shot_field: 'dialogue'},
    [],
    {
      ...domain,
      contract: {
        ...domain.contract,
        scope: 'canvas-selection',
        output: {type: 'shot-field', description: '对白'},
      },
    },
    async () => target,
    undefined,
    undefined,
    '用四个字重写这句对白，更克制。仅返回新对白。',
  );
  const editWords = {
    ...edit,
    shotChange: {
      ...change,
      field: 'dialogue' as const,
      before: '阿青：等你回来。',
    },
  };
  for (const invalid of ['阿青：待你归。', '待你归。', '明天等你归。'])
    await expect(
      deliverReply(invalid, dialogue, editWords),
    ).rejects.toMatchObject({code: 'domain_contract_mismatch'});
  expect(propose).toHaveBeenCalledTimes(1);
  const exact = {
    ...proposal,
    change: {
      ...editWords.shotChange,
      canvas_id: target.canvas_id,
      after: '阿青：等你归来。',
    },
  };
  propose.mockResolvedValueOnce({
    content: [
      {
        type: 'text',
        text: JSON.stringify({status: 'completed', result: exact}),
      },
    ],
  });
  await expect(
    deliverReply(exact.change.after, dialogue, editWords),
  ).resolves.toMatchObject({details: {shot_field_proposal: exact}});
  expect(propose).toHaveBeenCalledTimes(2);
  const body =
    '画面描述：月台\n景别：中景\n对白：再见\n首帧提示词：车站\n视频提示词：递出车票';
  const item = {kind: 'shot', title: '镜一', text: body};
  const named = {name: 'short-drama-storyboard', digest: 'd'.repeat(64)};
  const namedPkg = {
    ...named,
    runtime: {
      deliveryKinds: ['shot'],
      tools: [],
      mcpServers: [],
      studioPhrases: [],
    },
  } as unknown as import('@/modules/skill/skill-definition.loader.js').PinnedSkill;
  const selected = await prepareDelivery(
    {builtin_skills: [named]},
    [namedPkg],
    undefined,
    async () => target,
    undefined,
    undefined,
    '拆成两镜。第二镜她说“该走了。”',
  );
  const shot = {
    kind: 'shot',
    title: '雾中',
    framing: '远景',
    movement: '推近',
    duration_seconds: 3,
    description: '雾散。',
    dialogue: '无',
  };
  for (const cards of [
    [shot],
    [item, item],
    [shot, item],
    [shot, {...shot, title: '车站', description: '小夏拉起箱子。'}],
    [
      {...shot, dialogue: '该走了。'},
      {...shot, title: '远方', dialogue: '该走了吧。'},
    ],
  ]) {
    await expect(
      deliverReply(JSON.stringify({reply: '已生成', cards}), selected, options),
    ).rejects.toMatchObject({code: 'domain_contract_mismatch'});
  }
  expect(execute).not.toHaveBeenCalled();
  for (const cards of [
    [item],
    [item, {...item, text: '只有文字'}],
    [item, {...item, text: body + '\n景别：近景'}],
  ]) {
    await expect(
      deliverReply(JSON.stringify({reply: 'done', cards}), two, options),
    ).rejects.toMatchObject({code: 'domain_contract_mismatch'});
  }
  const reply = (cards: (typeof card)[]) =>
    deliverReply(JSON.stringify({reply: 'done', cards}), delivery, options);
  await expect(reply([card, card])).rejects.toMatchObject({
    code: 'domain_contract_mismatch',
  });
  expect(execute).not.toHaveBeenCalled();
  const receipt = (extra: Record<string, unknown>) => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'completed',
          result: {status: 'written', canvas_id: target.canvas_id, ...extra},
        }),
      },
    ],
  });
  const pending: string[] = [];
  execute.mockResolvedValueOnce(
    receipt({
      content_revision: '1',
      nodes: [
        {
          node_id: randomUUID(),
          kind: card.kind,
          title: '无关的另一张卡片',
          position: 0,
        },
      ],
    }),
  );
  await expect(
    deliverReply(JSON.stringify({reply: '成功', cards: [card]}), delivery, {
      ...options,
      onUnconfirmed: (draft: string) => pending.push(draft),
    }),
  ).rejects.toMatchObject({code: 'domain_dependency_unavailable'});
  expect(pending[0]).toContain(card.text);
  expect(pending[0]).not.toContain('成功');
  execute.mockClear();
  execute.mockResolvedValueOnce(receipt({}));
  await expect(reply([card])).rejects.toMatchObject({
    code: 'domain_dependency_unavailable',
  });
  execute.mockResolvedValueOnce(
    receipt({
      content_revision: '2',
      nodes: [
        {
          node_id: randomUUID(),
          kind: card.kind,
          title: card.title,
          position: 0,
        },
      ],
    }),
  );
  const result = await reply([card]);
  expect(result.details).toMatchObject({
    canvas_draft: {status: 'written', canvas_id: target.canvas_id},
  });
  expect(result.assistantText).toContain('草稿已写入画布');
  expect(execute).toHaveBeenCalledTimes(2);
  expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1]);
  for (const [request, first] of [
    ['拆成两镜。第二镜她说“该走了。”', '无'],
    ['拆成两镜，两镜说同一句。第二镜她说“该走了。”', '该走了。'],
    ['拆成两镜。第一镜她说“该走了。”第二镜她说“该走了。”', '该走了。'],
  ] as const) {
    const binding = await prepareDelivery(
      {builtin_skills: [named]},
      [namedPkg],
      undefined,
      async () => target,
      undefined,
      undefined,
      request,
    );
    const cards = [
      {...shot, dialogue: '该走了。'},
      {...shot, title: '车站', description: '拉起箱子。', dialogue: '该走了。'},
    ];
    execute.mockResolvedValueOnce(
      receipt({
        content_revision: '3',
        nodes: cards.map((value, position) => ({
          node_id: randomUUID(),
          shot_id: randomUUID(),
          kind: value.kind,
          title: value.title,
          position,
        })),
      }),
    );
    await deliverReply(
      JSON.stringify({reply: '两镜', cards}),
      binding,
      options,
    );
    expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({
      cards: [
        {text: expect.stringContaining('对白：' + first)},
        {text: expect.stringContaining('对白：该走了。')},
      ],
    });
  }
});

it('orders field suggestions by the original selection and rejects the entire invalid response', () => {
  const changes = ['全景', '远景', '近景', '特写'].map(before => ({
    node_id: randomUUID(),
    shot_id: randomUUID(),
    field: 'framing' as const,
    before,
  }));
  const values = changes.map(({node_id}, index) => ({
    node_id,
    after: '中景' + index,
  }));
  const read = (rows: unknown[]) =>
    orderedShotChanges(changes, JSON.stringify({changes: rows}));
  expect(read([...values].reverse())).toEqual(
    changes.map((change, index) => ({...change, after: '中景' + index})),
  );
  const first = values[0];
  for (const value of [
    {...first, node_id: randomUUID()},
    values[1],
    {...first, field: 'dialogue'},
    ...['  ', ' 全景 ', '前景\n对白', '😀'.repeat(501), '前\0后'].map(
      after => ({...first, after}),
    ),
  ]) {
    expect(() => read([value, ...values.slice(1)])).toThrow();
  }
  expect(() => read(values.slice(1))).toThrow();
});

it('surfaces a rejected grant before any retry, ignoring untrusted tool text', async () => {
  const execute = mockFn().mockResolvedValue({
    isError: true,
    structuredContent: {code: 'agent_access_denied'},
    content: [{type: 'text', text: 'baseline changed'}],
  });
  await expect(
    writeCanvasDrafts(
      {glowloom_canvas_append_drafts: {execute}},
      randomUUID(),
      randomUUID(),
      [card],
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({kind: 'destination', problem: 'denied'});
  expect(execute).toHaveBeenCalledTimes(1);
});

it('retries a transient MCP outage with the original write id but never a denied grant', async () => {
  const canvas_id = randomUUID();
  const execute = mockFn()
    .mockResolvedValueOnce({
      isError: true,
      structuredContent: {code: 'agent_unavailable'},
      content: [{type: 'text', text: '暂不可用'}],
    })
    .mockResolvedValueOnce({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'completed',
            result: {status: 'reused', canvas_id},
          }),
        },
      ],
    });
  const result = await writeCanvasDrafts(
    {canvas_append_drafts: {execute}},
    randomUUID(),
    randomUUID(),
    [card],
    new AbortController().signal,
  );
  expect(result.status).toBe('reused');
  expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1]);
});

it('repairs a malformed scene once before writing and allows time for the actual spoken words', async () => {
  const pin = {episode_id: randomUUID(), continuity: 'a'.repeat(64)};
  const source = {
    ...pin,
    version_id: randomUUID(),
    lineage_id: randomUUID(),
    source_id: randomUUID(),
    start: 0,
    end: 500,
  };
  const canvas_id = randomUUID();
  const receipt = (result: unknown) => ({
    content: [
      {type: 'text', text: JSON.stringify({status: 'completed', result})},
    ],
  });
  const cards = [0, 1, 2].map(position => ({
    kind: 'shot',
    title: '镜头' + position,
    framing: '全景',
    movement: '固定',
    description: '向前走',
    dialogue: position ? '无' : 'word '.repeat(41),
    duration_seconds: 6,
  }));
  const write = mockFn().mockResolvedValue(
    receipt({
      status: 'written',
      source,
      canvas_id,
      content_revision: '4',
      nodes: cards.map(({kind, title}, position) => ({
        kind,
        title,
        node_id: randomUUID(),
        shot_id: randomUUID(),
        position,
      })),
    }),
  );
  const turns: string[] = [];
  const exercise = (first: string) =>
    runEpisodeStoryboards(
      {
        script_episode_storyboard_read: {
          execute: async () =>
            receipt({...pin, canvas_id, scenes: [{source, title: '大堂'}]}),
        },
        script_excerpt_read: {
          execute: async () => receipt({source, text: '向前走'}),
        },
        canvas_append_drafts: {execute: write},
      },
      randomUUID(),
      randomUUID(),
      canvas_id,
      pin,
      new AbortController().signal,
      async prompt => {
        turns.push(prompt);
        return turns.length === 1
          ? first
          : JSON.stringify({reply: '动作', cards});
      },
      async () => {},
    );
  for (const empty of [null, []]) {
    await expect(
      exercise(JSON.stringify({reply: '请补充本场', cards: empty})),
    ).rejects.toThrow('分镜不完整');
    expect(turns).toHaveLength(1);
    expect(write).not.toHaveBeenCalled();
    turns.length = 0;
  }
  await exercise(JSON.stringify({reply: '缺一镜', cards: cards.slice(0, 2)}));
  expect(turns).toHaveLength(2);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0]![0]).toMatchObject({
    cards: [
      expect.objectContaining({text: expect.stringContaining('时长：14 秒')}),
      expect.anything(),
      expect.anything(),
    ],
  });
});

it('normalizes only the location of asset drafts and retains each scene source and description', () => {
  const scene = (title: string, text = '旁白') => ({
    kind: 'scene' as const,
    title,
    text,
  });
  const prop = {
    kind: 'prop' as const,
    title: 'INT. CLOCK – DAY',
    text: '原文时钟',
  };
  const person = {kind: 'character' as const, title: 'NIGHT', text: '名字'};
  const candidates = [
    scene(
      '### INT. INTERSTELLAR MEDICAL CENTER – CORRIDOR – DAY',
      '第1集第16行，病房外',
    ),
    prop,
    person,
    scene('Interstellar Medical Center - Corridor', '第1集第133行，车床'),
    scene(
      'EXT. INTERSTELLAR MEDICAL CENTER — CORRIDOR — NIGHT',
      '第1集第155行，夜景',
    ),
    scene('INTERSTELLAR MEDICAL CENTER – LANDING PAD – DAY'),
    scene("STERLING ESTATE – CHILDREN'S CABIN – DAY"),
    scene('EXT. STERLING ESTATE – ATMOSPHERIC WATER-RECYCLING SHAFT – DAY'),
    scene('INT./EXT. INTERSTELLAR CLUB - ZERO-G BILLIARDS ROOM - DAY'),
    scene('外景：医院—走廊—深夜'),
    scene('INT. NIGHT MARKET – DAY STREET'),
    scene('NIGHT'),
    scene('DAY'),
    scene('SATURDAY NIGHT'),
    scene('夜市'),
  ];
  const raw = JSON.stringify({reply: '分场', cards: candidates});
  const result = parseDraftResult(
    raw,
    new Set(['character', 'scene', 'prop']),
  )!;
  expect(result.cards.map(c => c.title)).toEqual([
    'INTERSTELLAR MEDICAL CENTER – CORRIDOR',
    prop.title,
    person.title,
    'INTERSTELLAR MEDICAL CENTER – LANDING PAD',
    "STERLING ESTATE – CHILDREN'S CABIN",
    'STERLING ESTATE – ATMOSPHERIC WATER-RECYCLING SHAFT',
    'INTERSTELLAR CLUB – ZERO-G BILLIARDS ROOM',
    '医院 – 走廊',
    'NIGHT MARKET – DAY STREET',
    'NIGHT',
    'DAY',
    'SATURDAY NIGHT',
    '夜市',
  ]);
  for (const evidence of ['第16行', '第133行', '第155行', 'DAY', 'NIGHT'])
    expect(result.cards[0]?.text).toContain(evidence);
  expect(result.cards.slice(1, 3)).toEqual([prop, person]);
  expect(
    parseDraftResult(
      JSON.stringify({reply: '普通场景', cards: [candidates[0]]}),
      new Set(['scene']),
    )?.cards,
  ).toEqual([candidates[0]]);
});

it('distinguishes empty asset cards, malformed JSON and invalid card fields without leaking model text', () => {
  const registry = new DeliveryRegistryService();
  const check = (value: string) =>
    registry.validate(value, {
      deliveryKind: 'canvas-cards',
      deliveryKinds: ['character', 'scene', 'prop'],
    });
  const value = {
    reply: 'private reply',
    cards: [{kind: 'prop', title: 'Silver seal', text: 'One seal'}],
  };
  const errors = [
    '{',
    JSON.stringify({...value, cards: []}),
    JSON.stringify({...value, cards: [{...value.cards[0], text: ''}]}),
  ].map(v => check(v).reason);
  expect(new Set(errors).size).toBe(3);
  expect(errors.join('')).not.toContain('private');
  for (const [input, reason] of [
    [{cards: value.cards}, '缺少有效的制作说明，未写入画布。'],
    [{reply: 'private'}, '卡片列表缺失或格式不符，未写入画布。'],
    [{...value, private: 'private'}, '返回了多余字段，未写入画布。'],
    [
      {
        ...value,
        cards: [value.cards[0], {...value.cards[0], private: 'private'}],
      },
      '第 2 张卡包含多余字段，未写入画布。',
    ],
  ] as const) {
    expect(check(JSON.stringify(input))).toMatchObject({valid: false, reason});
  }
  expect(check('本集候选如下。\n' + JSON.stringify(value)).valid).toBe(true);
  expect(
    check(JSON.stringify(value) + '\n' + JSON.stringify(value)).valid,
  ).toBe(false);
  expect(check('invalid {\n' + JSON.stringify(value)).valid).toBe(false);
});

it('uses only pinned cues in an episode asset batch after checking the original draft', async () => {
  const cues = [
    {
      kind: 'scene',
      basis: 'heading',
      name: 'TOWER',
      quote: 'INT. TOWER – NIGHT',
    },
    {
      kind: 'scene',
      basis: 'heading',
      name: 'TOWER',
      quote: 'INT. TOWER – NIGHT',
    },
    {
      kind: 'scene',
      basis: 'heading',
      name: 'HARBOR',
      quote: 'INT. TOWER – NIGHT',
    },
    {
      kind: 'character',
      basis: 'voice',
      name: 'ELENA',
      quote: 'ELENA waits for a train.',
    },
    {kind: 'script', basis: 'owner', name: 'TOWER', quote: 'TOWER'},
  ];
  const body = [
    {kind: 'character', title: 'Iris', text: 'IRIS opens the door.'},
  ];
  const {send, execute, input} = await assetExcerptFixture(cues, true);
  expect(input.userGoal).toContain('<asset_names>');
  expect(input.userGoal).not.toContain('HARBOR');
  expect(input.assetExcerpt).not.toContain('<asset_names>');
  await expect(
    send(
      [{kind: 'character', title: 'ELENA', text: 'A train.'}],
      input.assetExcerpt,
    ),
  ).rejects.toMatchObject({code: 'domain_contract_mismatch'});
  expect(execute).not.toHaveBeenCalled();
  await send(body, input.assetExcerpt);
  expect(execute.mock.calls[0]?.[0].cards).toEqual([
    ...body,
    {
      kind: 'scene',
      title: 'TOWER',
      text: expect.stringContaining('INT. TOWER – NIGHT'),
    },
  ]);
  const partial = await assetExcerptFixture(cues);
  expect(partial.input.userGoal).not.toContain('<asset_names>');
  await partial.send(body, partial.input.assetExcerpt);
  expect(partial.execute.mock.calls[0]?.[0].cards).toEqual(body);
});

it('keeps suggested imagery out of the script evidence check before delivery', async () => {
  const {send, execute, input} = await assetExcerptFixture();
  const seen = {
    kind: 'character',
    title: 'IRIS',
    text: 'IRIS opens the door.【生图建议】浅色雨衣，侧光。',
  };
  for (const cards of [
    [
      {
        kind: 'character',
        title: 'ELENA',
        text: 'A train.【生图建议】IRIS opens the door.',
      },
    ],
    [{...seen, text: '【生图建议】IRIS opens the door.'}],
    [
      seen,
      {kind: 'prop', title: 'Bag', text: '  【生图建议】IRIS opens the door.'},
    ],
  ]) {
    await expect(send(cards, input.assetExcerpt)).rejects.toMatchObject({
      code: 'domain_contract_mismatch',
    });
  }
  expect(execute).not.toHaveBeenCalled();
  await send([seen], input.assetExcerpt);
  expect(execute.mock.calls[0]?.[0].cards).toEqual([seen]);
});

it('keeps a silent actor as a separate asset only for a matching action cue', async () => {
  const {readAssetCues, supplementAssetCards} =
    await import('@/modules/delivery/screenplay-assets.helper.js');
  const quote = 'MARA LEWIS stands before a mirror.';
  const cue = {kind: 'character', basis: 'action', name: 'MARA LEWIS', quote};
  const cues = readAssetCues([cue, {...cue, name: 'MIRA'}], quote);
  expect(cues).toEqual([cue]);
  const scene = {kind: 'scene' as const, title: 'Room', text: 'Interior'};
  expect(supplementAssetCards([scene], cues)[1]?.title).toBe(cue.name);
  const role = {
    kind: 'character' as const,
    title: cue.name,
    text: '动作【生图建议】四视图',
  };
  expect(supplementAssetCards([scene, role], cues)).toEqual([scene, role]);
});

it('splits a combined place only when both locations share a verified heading', async () => {
  const {readAssetCues, supplementAssetCards} =
    await import('@/modules/delivery/screenplay-assets.helper.js');
  const quote = 'I/E. STREET / SHUTTLE – DAY';
  const cues = readAssetCues(
    ['STREET', 'SHUTTLE'].map(name => ({
      kind: 'scene',
      basis: 'heading',
      name,
      quote,
    })),
    quote,
  );
  const original = [
    {kind: 'scene' as const, title: 'STREET / SHUTTLE', text: 'A wide shot.'},
  ];
  expect(supplementAssetCards(original, cues).map(c => c.title)).toEqual([
    'STREET',
    'SHUTTLE',
  ]);
  expect(supplementAssetCards(original, cues.slice(0, 1))[0]).toEqual(
    original[0],
  );
  expect(original[0]?.title).toBe('STREET / SHUTTLE');
});

it('limits the three-asset prompt to supported kinds and a valid shape', async () => {
  const {draftInstructions} =
    await import('@/modules/delivery/canvas-drafts.helper.js');
  const prompt = draftInstructions(
    new Set(['character', 'scene', 'prop'] as const),
  );
  expect(prompt).not.toMatch(/\b(?:script|shot)\b|卡片类型"/u);
  expect(prompt).toContain('"kind":"character"');
  expect(prompt).toContain('"kind":"scene"');
  expect(prompt).toContain('"kind":"prop"');
  expect(prompt).toContain('有一项依据就应写入 cards');
  expect(prompt).toContain('不混用中文所有格');
  expect(prompt).toContain('确实没有制作依据');
  for (const angle of [
    '第一栏头肩正面特写',
    '第二栏正面全身',
    '第三栏严格九十度侧面',
    '第四栏正背面全身',
  ])
    expect(prompt).toContain(angle);
  expect(prompt).toContain('透视消失点');
  expect(prompt).toContain('逐部位描写');
  expect(draftInstructions(new Set(['script'] as const))).toContain('script');
});

it('keeps a verified voice marker as context without creating a second character', async () => {
  const {readAssetCues, supplementAssetCards} =
    await import('@/modules/delivery/screenplay-assets.helper.js');
  const line = 'MAYA (V.O.)';
  const cues = readAssetCues(
    [{kind: 'character', basis: 'voice', name: 'MAYA', quote: line}],
    line,
  );
  const speaker = {
    kind: 'character' as const,
    title: 'Maya（V.O.）',
    text: '“Hello.”',
  };
  const cards = supplementAssetCards(
    [speaker, {...speaker, title: 'Maya (age 9)'}],
    cues,
  );
  expect(cards.map(c => c.title)).toEqual(['Maya', 'Maya (age 9)']);
  expect(cards[0]?.text).toContain('V.O.');
  const visual = supplementAssetCards(
    [{...speaker, text: speaker.text + '【生图建议】白底三视图'}],
    cues,
  );
  expect(visual[0]?.text.split('【生图建议】')[1]).toBe('白底三视图');
  expect(supplementAssetCards([speaker], [])).toEqual([speaker]);
  const unrelated = readAssetCues(
    [{kind: 'character', basis: 'voice', name: 'LUKE', quote: 'LUKE (V.O.)'}],
    'LUKE (V.O.)',
  );
  expect(supplementAssetCards([speaker], unrelated)[0]).toEqual(speaker);
});

it('keeps the visual object distinct from an unverified owner and rejects unsupported evidence', async () => {
  const {readAssetCues, supplementAssetCards} =
    await import('@/modules/delivery/screenplay-assets.helper.js');
  const body = "CLOSE ON: an antique gold watch. Leo's pendant.";
  const sample = {
    kind: 'prop',
    basis: 'object',
    name: 'antique gold watch',
    quote: 'antique gold watch',
  };
  const cues = readAssetCues(
    [
      sample,
      {...sample, name: 'lit watch'},
      {...sample, quote: 'lost watch', name: 'lost watch'},
      {...sample, quote: "Leo's pendant", name: "Leo's pendant"},
      {...sample, kind: 'character'},
    ],
    body,
  );
  expect(cues).toEqual([sample]);
  const card = {
    kind: 'prop' as const,
    title: "Leo's antique gold watch",
    text: 'Unverified owner.',
  };
  expect(supplementAssetCards([card], cues).map(x => x.title)).toEqual([
    card.title,
    sample.name,
  ]);
  const direct = {...card, title: 'Antique gold watch'};
  expect(supplementAssetCards([direct], cues)).toEqual([direct]);
});

it('never lets an unsupported title suffix suppress a verbatim object', async () => {
  const {readAssetCues, supplementAssetCards} =
    await import('@/modules/delivery/screenplay-assets.helper.js');
  const name = 'antique gold watch';
  const cue = readAssetCues(
    [{kind: 'prop', basis: 'object', name, quote: name}],
    'She checks her antique gold watch.',
  );
  for (const title of [
    'Nora 的 antique gold watch',
    'unconfirmed antique gold watch',
    'Nora’s antique gold watch',
  ]) {
    const card = {kind: 'prop' as const, title, text: '待确认'};
    const result = supplementAssetCards([card], cue);
    expect(result.map(c => c.title)).toEqual([title, name]);
    expect(result[0]).toEqual(card);
    expect(result[1]?.text).toContain('物主待核对');
  }
});

it('locates invalid asset fields without returning any model content or accepting a partial batch', async () => {
  const {validateDeliveryOutput} =
    await import('@/modules/skill/skill-draft-result.parser.js');
  const valid = {kind: 'prop', title: 'watch', text: 'private text'};
  const invalid = [
    [{...valid, title: ''}, '标题'],
    [{...valid, text: []}, '说明'],
    [{...valid, kind: 'private kind'}, '类型'],
    [{...valid, privateField: 'private'}, '多余字段'],
    [{...valid, title: 'private'.repeat(15)}, '标题'],
  ] as const;
  for (const [item, field] of invalid) {
    const result = validateDeliveryOutput(
      JSON.stringify({reply: 'ok', cards: [valid, item]}),
      {type: 'canvas-cards', kinds: ['character', 'scene', 'prop']},
    );
    expect(result).toEqual({
      valid: false,
      reason:
        field === '多余字段'
          ? '第 2 张卡包含多余字段，未写入画布。'
          : '第 2 张卡的' + field + '格式不符，未写入画布。',
    });
  }
});

it('stages only verified episode candidates and never falls back to a Canvas command', async () => {
  const {runId, domain, tools, signal, ack, source, target, execute, input} =
    await assetExcerptFixture();
  const episode_id = randomUUID();
  const pin = {name: domain.contract.skills[0]!, digest: 'b'.repeat(64)};
  const pkg = {
    ...pin,
    runtime: {
      deliveryKinds: ['character', 'scene', 'prop'],
      requiredInput: 'script_excerpt',
      tools: [],
      mcpServers: [],
      studioPhrases: [],
    },
  } as unknown as import('@/modules/skill/skill-definition.loader.js').PinnedSkill;
  const manifest = {
    builtin_skills: [pin],
    turn_mode: 'canvas-draft',
    asset_delivery: 'library',
    studio_context: {episode_id},
    script_excerpt: source,
  };
  const prepare = (overrides: Record<string, unknown>) =>
    prepareDelivery(
      {...manifest, ...overrides},
      [pkg],
      domain,
      async () => target,
      'canvas-draft',
    );
  for (const bad of [
    {asset_delivery: 'other'},
    {builtin_skills: []},
    {builtin_skills: [{...pin, digest: 'c'.repeat(64)}]},
    {studio_context: {}},
    {script_excerpt: undefined},
    {turn_mode: 'draft'},
  ]) {
    await expect(prepare(bad)).rejects.toMatchObject({
      code: 'domain_contract_mismatch',
    });
  }
  const delivery = await prepare({});
  const one = {kind: 'character', title: 'IRIS', text: 'IRIS opens the door.'};
  const staged = {
    status: 'staged',
    source,
    episode_id,
    canvas_id: target.canvas_id,
    command_id: randomUUID(),
    candidates: [{...one, candidate_id: randomUUID(), position: 0}],
  };
  const stage = mockFn(async () => ack(staged));
  const authorize = mockFn(tools.authorize);
  const send = (
    readReceipt?: () => Promise<unknown>,
    text = JSON.stringify({reply: '已经写入画布并入库', cards: [one]}),
  ) =>
    deliverReply(
      text,
      {...delivery, assetExcerpt: input.assetExcerpt},
      {
        runId,
        signal,
        tools: {
          ...tools,
          authorize,
          discoveredTools: {
            ...tools.discoveredTools,
            script_stage_assets: {execute: stage},
          },
        },
        source,
        logger: createAgentLogger('error'),
        registry: new DeliveryRegistryService(),
        shotChange: undefined,
        loadCanvasId: async () => undefined,
        ...(readReceipt ? {readReceipt} : {}),
      },
    );
  for (const text of [
    '{"cards":[',
    JSON.stringify({reply: 'private', cards: [one], private: true}),
  ]) {
    await expect(send(undefined, text)).rejects.toMatchObject({
      code: 'domain_contract_mismatch',
      message: expect.stringMatching(/本集未入库。$/),
    });
  }
  expect(stage).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  const result = await send();
  expect(result.assistantText).not.toMatch(/已.*写入画布|已.*入库/);
  expect(result.details).not.toHaveProperty('canvas_draft');
  expect(result.details).toMatchObject({
    script_assets: {
      status: 'staged',
      episode_id,
      candidates: [
        {title: 'IRIS', candidate_id: staged.candidates[0]!.candidate_id},
      ],
    },
  });
  expect(JSON.stringify(result.details)).not.toContain('IRIS opens the door.');
  for (const change of [
    {source: {...source, end: 51}},
    {episode_id: randomUUID()},
    {canvas_id: randomUUID()},
    {nodes: []},
    {candidates: [{...staged.candidates[0], text: 'changed'}]},
  ]) {
    stage.mockResolvedValueOnce(ack({...staged, ...change}));
    await expect(send()).rejects.toMatchObject({
      code: 'domain_dependency_unavailable',
    });
  }
  // A business restart between a paid model response and staging may
  // interrupt the grant GET or the receipt GET. The write stays single-shot.
  const disconnect = new TypeError('fetch failed', {
    cause: Object.assign(new Error('socket'), {code: 'ECONNREFUSED'}),
  });
  stage.mockClear();
  authorize.mockClear();
  authorize.mockRejectedValueOnce(disconnect);
  stage.mockRejectedValueOnce(new Error('response lost'));
  const receipt = mockFn(async () => ({
    status: 'completed',
    result: staged,
  })).mockRejectedValueOnce(disconnect);
  expect((await send(receipt)).details).toHaveProperty('script_assets');
  expect(authorize).toHaveBeenCalledTimes(2);
  expect(receipt).toHaveBeenCalledTimes(2);
  expect(receipt.mock.calls[1]).toEqual(receipt.mock.calls[0]);
  expect(stage).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();

  stage.mockClear();
  authorize.mockClear();
  const denied = new Error('forbidden');
  authorize.mockRejectedValueOnce(disconnect).mockRejectedValueOnce(denied);
  await expect(send()).rejects.toBe(denied);
  expect(authorize).toHaveBeenCalledTimes(2);
  authorize.mockRejectedValueOnce(new Error('ECONNREFUSED'));
  await expect(send()).rejects.toThrow('ECONNREFUSED');
  expect(authorize).toHaveBeenCalledTimes(3);
  expect(stage).not.toHaveBeenCalled();
});

it('rechecks transient transport failures only while the original delivery is active', async () => {
  const flow = new AbortController();
  const read = mockFn(async () => 'ok')
    .mockRejectedValueOnce(new UpstreamHttpError(503, '/test', '', true))
    .mockRejectedValueOnce(new BusinessHttpError(502, 'http_502', 'offline'));
  await expect(readDuringAssetDelivery(flow.signal, read)).resolves.toBe('ok');
  expect(read).toHaveBeenCalledTimes(3);
  for (const error of [
    new BusinessHttpError(503, 'no_access', 'revoked'),
    new BusinessHttpError(404, 'http_404', 'missing'),
    new UpstreamHttpError(504, '/test', '', false),
    new Error('invalid receipt'),
  ]) {
    read.mockClear();
    read.mockRejectedValueOnce(error);
    await expect(readDuringAssetDelivery(flow.signal, read)).rejects.toBe(
      error,
    );
    expect(read).toHaveBeenCalledTimes(1);
  }
  read.mockClear();
  read.mockRejectedValueOnce(new BusinessHttpError(502, 'http_502', 'offline'));
  const waiting = readDuringAssetDelivery(flow.signal, read);
  await Promise.resolve();
  flow.abort();
  await expect(waiting).rejects.toMatchObject({name: 'AbortError'});
  await expect(
    readDuringAssetDelivery(flow.signal, read),
  ).rejects.toMatchObject({name: 'AbortError'});
  expect(read).toHaveBeenCalledTimes(1);
});
