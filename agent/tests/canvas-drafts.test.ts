import {randomUUID} from 'node:crypto';
import {jsonSchema} from 'ai';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import {RunEvidence} from '../src/modules/context/run-evidence.store.js';
import {DeliveryRegistryService} from '../src/modules/delivery/delivery-registry.service.js';
import {
  deliverEpisode,
  deliverReply,
  prepareDelivery,
} from '../src/modules/delivery/run-delivery.service.js';
import type {DomainSnapshot} from '../src/modules/skill/skill-domains.loader.js';
import {
  parseDraftResult,
  runEpisodeStoryboards,
  writeCanvasDrafts,
} from '../src/modules/delivery/canvas-drafts.helper.js';

import {expect, it} from '@jest/globals';

import {mockFn} from './test-mocks.js';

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

it('keeps the three shots readable without reporting an unconfirmed canvas write as success', async () => {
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
  await expect(
    runEpisodeStoryboards(
      {
        script_episode_storyboard_read: tool({
          ...pin,
          canvas_id,
          scenes: [{source, title: '码头'}],
        }),
        script_excerpt_read: tool({source, text: '码头亮起灯光'}),
        canvas_append_drafts: {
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
      async () => {},
      text => {
        draft = text;
      },
    ),
  ).rejects.toThrow('画布写入待核对');
  expect(draft).toContain('画布写入待确认');
  expect(draft).toContain('### 镜头3');
  expect(draft).not.toContain('已成功');
});

const toolSchema = {
  inputSchema: jsonSchema({type: 'object', properties: {}}),
  mcp: {},
};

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
});
