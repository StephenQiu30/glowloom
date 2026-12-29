import {fixtureProvider} from '@tests/pi-provider-fixture.js';
import {historyAssistant} from '@/modules/pi/pi-history.helper.js';
import {resourceDirectory} from '@/config/agent.config.js';
import {z} from 'zod';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
import type {StreamFn} from '@/modules/pi/pi-runtime.types.js';
import {assistantMessage} from '@/modules/pi/pi-gateway.adapter.js';
import {PromptRegistry} from '@/infrastructure/observability/prompt-registry.service.js';
import {createAgentLogger} from '@/infrastructure/observability/agent-logger.factory.js';
import {
  createScopedPiProducer,
  type PiDelegationEvent,
} from '@/modules/pi/pi-producer.service.js';
import {RunLoopBudget} from '@/modules/pi/run-loop-budget.service.js';
import {createCanvasMcpClient} from '@/infrastructure/go-business/business-mcp.client.js';
import {wrapMcpToolsetWithHarness} from '@/modules/tool-calling/canvas-tool-guard.adapter.js';
import {
  filterToolsByAllowlist,
  pinnedSkillSchema,
  SkillRegistry,
  skillWorkspace,
} from '@/modules/skill/skill-definition.loader.js';

import {afterEach, describe, expect, it} from '@jest/globals';

import {mockFn, restoreGlobals, stubGlobal} from '@tests/test-mocks.js';

const identity = {
  actorId: 'actor',
  orgId: 'org',
  scopeId: 'scope',
  projectId: 'project',
  sessionId: 'session',
  runId: 'run',
};
const prompts = await new PromptRegistry(
  undefined,
  createAgentLogger('error'),
).snapshot();
const reserve = () => Promise.resolve({allowed: true, used: 1, max: 8});
function makeStreamFactory(reserveModelRequest = reserve) {
  return ({stepMs}: {stepMs: number}) => {
    const direct = fixtureProvider({
      businessOrigin: 'http://gateway.test',
      businessToken: 'test-token',
      defaultModel: 'test-model',
    })(identity, undefined, {stepMs});
    const streamFn: StreamFn = async (descriptor, transcript, opts) => {
      const budget = await reserveModelRequest();
      if (!budget.allowed) {
        const errStream = createAssistantMessageEventStream();
        const msg = assistantMessage(descriptor);
        msg.stopReason = 'error';
        msg.errorMessage = `Model request budget exhausted (${budget.used}/${budget.max})`;
        errStream.push({type: 'error', reason: 'error', error: msg});
        return errStream;
      }
      return direct.streamFn(descriptor, transcript, opts);
    };
    return {
      descriptor: direct.descriptor,
      streamFn,
    };
  };
}

interface RequestBody {
  tools?: Array<{function: {name: string; parameters: unknown}}>;
  messages: Array<{
    role: string;
    content: string | null;
    tool_calls?: unknown[];
    tool_call_id?: string;
  }>;
}
function gateway(
  reply: (
    body: RequestBody,
    turn: number,
  ) =>
    | string
    | {
        name: string;
        args: Record<string, unknown>;
        finishReason?: string;
        also?: {name: string; args: Record<string, unknown>};
      },
  passThrough = false,
) {
  const requests: RequestBody[] = [];
  const fetch = globalThis.fetch;
  stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (
      passThrough &&
      String(url) !== 'http://gateway.test/api/ai/chat/completions'
    ) {
      return fetch(url, init);
    }
    expect(String(url)).toBe('http://gateway.test/api/ai/chat/completions');
    expect(new Headers(init.headers).get('X-Glowloom-Run-Id')).toBe(
      identity.runId,
    );
    const body = JSON.parse(String(init.body)) as RequestBody;
    requests.push(body);
    const answer = reply(body, requests.length);
    const delta =
      typeof answer === 'string'
        ? {role: 'assistant', content: answer}
        : {
            role: 'assistant',
            content: null,
            tool_calls: [answer, ...(answer.also ? [answer.also] : [])].map(
              (call, index) => ({
                index,
                id: 'call-' + requests.length + (index ? '-' + index : ''),
                type: 'function',
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              }),
            ),
          };
    const sse = [
      `data: ${JSON.stringify({
        model: 'test-model',
        id: 'res-' + requests.length,
        object: 'chat.completion.chunk',
        created: 1700000000,
        choices: [{index: 0, delta, finish_reason: null}],
      })}\n\n`,
      `data: ${JSON.stringify({
        model: 'test-model',
        id: 'res-' + requests.length,
        object: 'chat.completion.chunk',
        created: 1700000000,
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason:
              typeof answer === 'string'
                ? 'stop'
                : (answer.finishReason ?? 'tool_calls'),
          },
        ],
        usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
      })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');
    return new Response(sse, {
      status: 200,
      headers: {'content-type': 'text/event-stream'},
    });
  });
  return requests;
}
const defaultOptions = {
  maxSteps: 8,
  abortSignal: new AbortController().signal,
};
afterEach(() => {
  restoreGlobals();
});

describe('Pi creative runtime with a local HTTP provider', () => {
  it('reports the verified in-place edit without requesting a summary or reserving another turn', async () => {
    const canvasId = '02104d0f-a3e2-4a52-9024-106aece108ee';
    const id = '0c707756-d541-4267-9891-2100cf308811';
    const projection = {
      canvas_id: canvasId,
      writable: true,
      revision: '8',
      commit_seq: '7',
      nodes: [
        {
          id,
          node_type: 'text',
          title: '回信',
          text_preview: '<信>来自明天</信>',
          private_field: 'not-for-model',
        },
      ],
    };
    const inspect = mockFn(async (args: Record<string, unknown>) => ({
      structuredContent: args.node_ids
        ? {
            ...projection,
            revision: '9',
            commit_seq: '8',
            details: [{id, title: '回信', text: '童年的声音'}],
          }
        : projection,
    }));
    const patch = mockFn(async () => ({
      structuredContent: {
        canvas_id: canvasId,
        status: 'updated',
        revision: '9',
        commit_seq: '8',
        operation_count: 1,
      },
    }));
    const tools = wrapMcpToolsetWithHarness(
      {
        canvas_inspect: {
          inputSchema: z.object({}),
          execute: inspect,
          mcp: {_meta: {effect: 'read', roles: ['producer']}},
        },
        canvas_patch_nodes: {
          inputSchema: z.object({
            updates: z.array(z.object({node_id: z.string(), text: z.string()})),
            expected_revision: z.number(),
          }),
          execute: patch,
          mcp: {_meta: {effect: 'write', roles: ['producer']}},
        },
      },
      {runId: identity.runId, verifyScene: true},
    );
    const runtime = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: false,
      workspace: undefined,
    });
    const reqs = gateway((_req, turn) =>
      turn === 1
        ? {
            name: 'canvas_patch_nodes',
            args: {
              expected_revision: 8,
              updates: [{node_id: id, text: '童年的声音'}],
            },
          }
        : '原卡已更新',
    );
    const result = await runtime.generate('请原地续写回信', {
      ...defaultOptions,
      currentCanvasId: canvasId,
      requireCanvasScene: true,
      maxSteps: 1,
      runBudget: new RunLoopBudget(1, 2),
      tools: tools,
    });
    expect(result.text).toBe('已在画布更新原稿。');
    expect(reqs).toHaveLength(1);
    const first = reqs[0]!.messages;
    const user = first.find(m => m.role === 'user')?.content;
    expect(user).toContain('来自明天');
    expect(user).not.toContain('<信>');
    expect(first.find(m => m.role === 'system')?.content).not.toContain(
      '来自明天',
    );
    expect(JSON.stringify(first)).not.toContain('not-for-model');
    expect(patch).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  function sceneRun(
    mode:
      | 'create'
      | 'rejected'
      | 'stale'
      | 'cancel'
      | 'batch'
      | 'delegated'
      | 'unverified',
    withQueue = false,
  ) {
    const canvas_id = '02104d0f-a3e2-4a52-9024-106aece108ee';
    const id = '0c707756-d541-4267-9891-2100cf308811';
    const node = {kind: 'text', ref: 'shot', title: '投递', text: '童年的声音'};
    const source = {
      canvas_id,
      revision: 8,
      commit_seq: 7,
      writable: true,
      nodes: [],
    };
    const committed = {canvas_id, revision: 9, commit_seq: 8};
    const controller = new AbortController();
    const publish = mockFn(() => {
      if (mode === 'cancel') controller.abort(new Error('creator cancelled'));
    });
    const write = mockFn(async () => ({
      isError: mode === 'rejected',
      structuredContent: {
        ...committed,
        status: 'written',
        created_count: 1,
        created_nodes: [{ref: node.ref, kind: node.kind, node_id: id}],
      },
    }));
    const tools = {
      canvas_inspect: {
        inputSchema: z.object({}),
        execute: async (args: Record<string, unknown>) => ({
          structuredContent: args.node_ids
            ? {
                ...committed,
                details: [
                  {
                    id,
                    title: node.title,
                    text: mode === 'stale' ? '旧文' : node.text,
                  },
                ],
              }
            : source,
        }),
        mcp: {_meta: {effect: 'read', roles: ['producer']}},
      },
      canvas_create_scene: {
        inputSchema: z.object({
          nodes: z.array(
            z.object({
              ref: z.string(),
              kind: z.string(),
              title: z.string(),
              text: z.string(),
            }),
          ),
        }),
        execute: write,
        mcp: {_meta: {effect: 'write', roles: ['producer']}},
      },
    };
    const runtime = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: false,
      workspace: undefined,
    });
    const inspect = {name: 'canvas_inspect', args: {}};
    const requests = gateway((_req, turn) => {
      if (turn === 1 && (mode === 'create' || mode === 'delegated'))
        return inspect;
      if (turn === (mode === 'create' || mode === 'delegated' ? 2 : 1))
        return {
          name: 'canvas_create_scene',
          args: {nodes: [node]},
          ...(mode === 'batch' ? {also: inspect} : {}),
        };
      return '后续步骤已完成';
    });
    const result = runtime.generate('画到当前画布', {
      ...defaultOptions,
      abortSignal: controller.signal,
      currentCanvasId: canvas_id,
      requireCanvasScene: true,
      ...(withQueue
        ? {
            liveInputs: {
              open: async () => {},
              claim: async () => true,
              read: async (_attempt: string, after: number) => {
                const queued = [
                  {
                    seq: 1,
                    requestId: 'later',
                    mode: 'follow_up',
                    content: '另补旁白',
                  },
                  {
                    seq: 2,
                    requestId: 'now',
                    mode: 'steer',
                    content: '先画两镜',
                  },
                  {
                    seq: 3,
                    requestId: 'during',
                    mode: 'steer',
                    content: '先说明两镜',
                  },
                ] as const;
                const available = publish.mock.calls.length
                  ? 3
                  : requests.length
                    ? 2
                    : 0;
                return queued
                  .filter(item => after < item.seq && item.seq <= available)
                  .map(item => ({...item, timestamp: item.seq}));
              },
              included: async () => {},
              close: async () => {},
            },
          }
        : {}),
      ...(mode === 'delegated'
        ? {
            delegation: {
              id: 'scene',
              role: 'workflow_worker' as const,
              delegationId: 'step-1',
              stepId: 'step-1',
            },
          }
        : {}),
      tools:
        mode === 'unverified'
          ? tools
          : wrapMcpToolsetWithHarness(tools, {
              runId: identity.runId,
              onCanvasSceneApplied: publish,
            }),
    });
    return {requests, write, publish, result};
  }

  it('ends after the verified create even when the model needed a prior read', async () => {
    const f = sceneRun('create');
    expect((await f.result).text).toBe('已写入画布。');
    expect(f.requests).toHaveLength(2);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.publish).toHaveBeenCalledTimes(1);
  });

  it('applies steering during a verified write before a queued follow-up without repeating the write', async () => {
    const f = sceneRun('create', true);
    const result = await f.result;
    const turns = f.requests.map(request =>
      request.messages
        .filter(item => item.role === 'user')
        .slice(1)
        .map(item => item.content),
    );
    expect(turns).toEqual([
      [],
      ['先画两镜'],
      ['先画两镜', '先说明两镜'],
      ['先画两镜', '先说明两镜', '另补旁白'],
    ]);
    expect(result.turns?.map(item => item.inputIds)).toEqual([
      [],
      ['now'],
      ['during'],
      ['later'],
    ]);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.publish).toHaveBeenCalledTimes(1);
  });

  it.each(['stale', 'unverified', 'rejected'] as const)(
    'never reports a %s scene as applied',
    async mode => {
      const f = sceneRun(mode);
      await expect(f.result).rejects.toThrow(
        mode === 'stale'
          ? 'plan_step_write_receipt_unconfirmed'
          : 'canvas_scene_unconfirmed',
      );
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(f.publish).not.toHaveBeenCalled();
    },
  );

  it('preserves cancellation during publication of the owner receipt', async () => {
    const f = sceneRun('cancel');
    await expect(f.result).rejects.toThrow('creator cancelled');
    expect(f.publish).toHaveBeenCalledTimes(1);
    expect(f.requests).toHaveLength(1);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it.each(['batch', 'delegated'] as const)(
    'keeps the remaining %s work after an applied scene',
    async mode => {
      const f = sceneRun(mode);
      expect((await f.result).text).toBe('后续步骤已完成');
      expect(f.requests).toHaveLength(mode === 'batch' ? 2 : 3);
      expect(f.publish).toHaveBeenCalledTimes(1);
      expect(f.write).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses a mismatched or read-only scene before inference and leaves ordinary chat alone', async () => {
    const canvas_id = '02104d0f-a3e2-4a52-9024-106aece108ee';
    const before = {
      canvas_id,
      writable: true,
      revision: '1',
      commit_seq: '0',
      nodes: [],
    };
    let data: object = before;
    const inspect = mockFn(async () => ({structuredContent: data}));
    const tools = {
      canvas_inspect: {
        inputSchema: z.object({}),
        execute: inspect,
        mcp: {_meta: {effect: 'read', roles: ['producer']}},
      },
    };
    const runtime = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: false,
      workspace: undefined,
    });
    const calls = gateway(() => '已收到');
    const config = {
      ...defaultOptions,
      currentCanvasId: canvas_id,
      requireCanvasScene: true,
      tools,
    };
    for (const invalid of [
      {writable: false},
      {canvas_id: '11111111-1111-4111-8111-111111111111'},
      {commit_seq: undefined},
      {nodes: undefined},
    ]) {
      data = {...before, ...invalid};
      await expect(runtime.generate('修改画布', config)).rejects.toThrow(
        'canvas_inspect_required',
      );
    }
    expect(calls).toHaveLength(0);
    expect(inspect).toHaveBeenCalledTimes(4);
    await expect(
      runtime.generate('修改画布', {
        ...config,
        runBudget: new RunLoopBudget(1, 0),
      }),
    ).rejects.toThrow('tool limit');
    const answer = await runtime.generate('仅对话', {
      ...config,
      requireCanvasScene: false,
    });
    expect(answer.text).toBe('已收到');
    expect(inspect).toHaveBeenCalledTimes(4);
  });

  const canvasEnv = process.env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_ORIGIN;
  (canvasEnv ? it : it.skip)(
    'calls the isolated Canvas MCP through the Pi tool loop',
    async () => {
      const runId = z
        .string()
        .uuid()
        .parse(process.env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_RUN);
      const client = createCanvasMcpClient(
        {
          businessOrigin: z
            .string()
            .url()
            .parse(process.env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_BUSINESS),
          businessToken: z
            .string()
            .min(32)
            .parse(process.env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_TOKEN),
          canvasMcpOrigin: z.string().url().parse(canvasEnv),
        },
        {...identity, runId},
      );
      try {
        const tools = await client.listTools();
        const events: string[] = [];
        let revision: number | undefined;
        let canvasId: string | undefined;
        const edits: string[] = [];
        const requests = gateway((_body, turn) => {
          if (turn === 1)
            return {
              name: 'canvas_create_scene',
              args: {
                nodes: [
                  {
                    ref: 'pi-card',
                    kind: 'text',
                    title:
                      process.env.GLOWLOOM_TEST_INDEPENDENT_CANVAS_TITLE ??
                      'Pi 环路节点',
                    text: '通过独立 Canvas MCP',
                  },
                ],
              },
            };
          if (turn === 2) return '已在画布创建卡片';
          if (turn === 3)
            return {
              name: 'canvas_patch_nodes',
              args: {
                expected_revision: revision,
                updates: [
                  {
                    node_id: events[0],
                    text: '在原卡续写第二镜\n\n远处响起汽笛声。',
                  },
                ],
              },
            };
          return '原卡已更新';
        }, true);
        const producer = createScopedPiProducer({
          streamFactory: makeStreamFactory(),
          prompts,
          stageOnly: false,
          workspace: undefined,
        });
        const result = await producer.generate('请把这个想法放到画布上', {
          ...defaultOptions,
          tools: wrapMcpToolsetWithHarness(tools, {
            runId,
            onCanvasSceneApplied: event => {
              events.push(...event.createdNodeIds);
              revision = event.revision;
              canvasId = event.canvasId;
            },
          }),
        });
        expect(
          requests[0]?.tools?.map(({function: tool}) => tool.name),
        ).toContain('canvas_create_scene');
        expect(requests[1]?.messages).toContainEqual(
          expect.objectContaining({
            role: 'tool',
            content: expect.stringContaining('created_nodes'),
          }),
        );
        expect(events).toHaveLength(1);
        expect(result.text).toBe('已在画布创建卡片');
        expect(revision).toBeDefined();
        const next = await producer.generate('在原画布上直接修改第二镜的文字', {
          ...defaultOptions,
          currentCanvasId: canvasId!,
          maxSteps: 2,
          requireCanvasScene: true,
          tools: wrapMcpToolsetWithHarness(tools, {
            runId,
            verifyScene: true,
            onCanvasSceneApplied: event => {
              expect(event.createdNodeIds).toEqual([]);
              expect(event.createdCount).toBe(0);
              expect(event.revision).toBe(revision! + 1);
              edits.push(event.focusNodeId!);
            },
          }),
        });
        expect(
          requests[2]?.messages.findLast(m => m.role === 'user')?.content,
        ).toContain(events[0]);
        expect(requests).toHaveLength(3);
        expect(edits).toEqual(events);
        expect(next.text).toBe('已在画布更新原稿。');
      } finally {
        await client.disconnect();
      }
    },
  );

  it('delegates to the pinned reviewer, dispatches only the scoped tool and carries its receipt back to the producer', async () => {
    const reserveModel = mockFn(reserve);
    const producer = createScopedPiProducer({
      streamFactory: makeStreamFactory(reserveModel),
      prompts,
      stageOnly: false,
      sharedInstructions: '本集限定',
      experts: [
        {id: 'reviewer', role: 'continuity_reviewer', instructions: '核对道具'},
      ],
      workspace: undefined,
    });
    const read = mockFn(async () => ({evidence: 'EP01:SHOT03'}));
    const write = mockFn();
    const unsafeTool = {inputSchema: z.object({}), execute: write};
    const requests = gateway((_body, turn) => {
      if (turn === 1)
        return {
          name: 'delegate',
          args: {expert: 'reviewer', task: '核对道具'},
        };
      if (turn === 2) return {name: 'canvas_change', args: {}};
      if (turn === 3) return {name: 'project_read', args: {episode: 1}};
      return turn === 4 ? '道具证据 EP01:SHOT03' : '应沿用首集道具';
    });
    const result = await producer.generate('复核第二集', {
      ...defaultOptions,
      history: [
        {role: 'user', content: '首集设定', timestamp: 1},
        historyAssistant('道具为旧镜', 2, 'fixture'),
      ],
      tools: {
        canvas_change: {
          ...unsafeTool,
          mcp: {_meta: {effect: 'write', roles: ['producer', 'qa']}},
        },
        project_publish: {
          ...unsafeTool,
          mcp: {_meta: {effect: 'billable', roles: ['production']}},
        },
        unclassified_tool: unsafeTool,
        project_read: {
          mcp: {_meta: {effect: 'read', roles: ['producer', 'qa']}},
          description: '项目证据',
          inputSchema: z.object({episode: z.number()}),
          execute: read,
        },
      },
    });
    expect(result.text).toBe('应沿用首集道具');
    expect(reserveModel).toHaveBeenCalledTimes(5);
    expect(write).not.toHaveBeenCalled();
    expect(requests[0]?.tools?.map(t => t.function.name)).toContain(
      'canvas_change',
    );
    expect(requests[0]?.tools?.map(t => t.function.name)).not.toContain(
      'project_publish',
    );
    expect(requests[0]?.tools?.map(t => t.function.name)).not.toContain(
      'unclassified_tool',
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      {episode: 1},
      expect.objectContaining({toolCallId: 'call-3'}),
    );
    expect(requests[0]?.messages.slice(-3).map(m => m.content)).toEqual([
      '首集设定',
      '道具为旧镜',
      '复核第二集',
    ]);
    expect(requests[1]?.messages[0]?.content).toContain(
      prompts['continuity-reviewer'].text,
    );
    expect(requests[1]?.tools?.map(t => t.function.name)).toEqual([
      'project_read',
    ]);
    expect(requests[3]?.messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-3',
        content: expect.stringContaining('EP01:SHOT03'),
      }),
    );
    expect(requests[4]?.messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call-1',
        content: '道具证据 EP01:SHOT03',
      }),
    );
  });

  it.each([false, true])(
    'keeps direct media dispatch out of Pi tools (canvas stage = %s)',
    async stageOnly => {
      const requests = gateway(() => '角色主形象和场景参考待采用');
      const runtime = createScopedPiProducer({
        streamFactory: makeStreamFactory(),
        prompts,
        stageOnly,
        workspace: undefined,
      });
      const tool = (effect: 'read' | 'write' | 'billable') => ({
        mcp: {_meta: {roles: ['producer'], effect}},
        inputSchema: z.object({}),
        execute: mockFn(),
      });
      await runtime.generate('整理设定资产', {
        ...defaultOptions,
        tools: {
          glowloom_subject_list: tool('read'),
          glowloom_media_submit_image: tool('billable'),
          glowloom_operation_quote: tool('write'),
          glowloom_operation_propose: tool('write'),
          glowloom_operation_batch_quote: tool('write'),
          glowloom_operation_batch_propose: tool('write'),
          glowloom_operation_confirm: tool('write'),
          glowloom_operation_batch_confirm: tool('write'),
        },
      });
      const visible = requests[0]?.tools?.map(t => t.function.name) ?? [];
      expect(visible).toContain('glowloom_subject_list');
      expect(visible).not.toContain('glowloom_media_submit_image');
      expect(visible).not.toContain('glowloom_operation_confirm');
      expect(visible).not.toContain('glowloom_operation_batch_confirm');
      for (const name of [
        'operation_quote',
        'operation_propose',
        'operation_batch_quote',
        'operation_batch_propose',
      ]) {
        expect(visible).toContain('glowloom_' + name);
      }
    },
  );

  it.each(['length', 'stop'])(
    'discards unconfirmed tool arguments on a %s response',
    async finishReason => {
      const execute = mockFn();
      const requests = gateway(() => ({
        name: 'canvas_update',
        args: {},
        finishReason,
      }));
      const runtime = createScopedPiProducer({
        streamFactory: makeStreamFactory(),
        prompts,
        stageOnly: true,
        workspace: undefined,
      });
      const result = runtime.generate('更新分镜', {
        ...defaultOptions,
        tools: {
          canvas_update: {
            mcp: {_meta: {roles: ['producer'], effect: 'write'}},
            inputSchema: z.object({}),
            execute,
          },
        },
      });
      if (finishReason === 'length')
        await expect(result).rejects.toThrow('agent_output_truncated');
      else await expect(result).rejects.toThrow('incomplete or ambiguous');
      expect(requests).toHaveLength(1);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('uses the pinned stage Skill to open its references while keeping expert delegation out of a canvas node', async () => {
    const skill = (
      await new SkillRegistry([
        resourceDirectory('tests/fixtures/skills'),
      ]).discover()
    ).find(s => s.name === 'fixture-review')!;
    const workspace = await skillWorkspace([skill]);
    const stage = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: true,
      sharedInstructions: skill.instructions,
      workspace,
    });
    const requests = gateway((_body, turn) =>
      turn === 1
        ? {
            name: 'skill_read',
            args: {
              skillName: skill.name,
              path: 'references/check.md',
            },
          }
        : '完成',
    );
    expect(await stage.generate('跨集评估', defaultOptions)).toMatchObject({
      text: '完成',
    });
    expect(requests[0]?.tools?.some(t => t.function.name === 'delegate')).toBe(
      false,
    );
    expect(requests[1]?.messages.at(-1)?.content).toContain('FIXTURE-CHECK');
  });

  it('offers pinned reference paths without asking to activate a method already in the producer instructions', async () => {
    const skill = (
      await new SkillRegistry([
        resourceDirectory('tests/fixtures/skills'),
      ]).discover()
    ).find(({name}) => name === 'fixture-review')!;
    const stage = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: true,
      producerInstructions: skill.instructions,
      workspace: await skillWorkspace([skill]),
    });
    const requests = gateway((_body, turn) =>
      turn === 1
        ? {
            name: 'skill_read',
            args: {skillName: skill.name, path: 'references/check.md'},
          }
        : '完成',
    );
    const onSkillReferenceRead = mockFn(async () => {});
    const result = await stage.generate('核查', {
      ...defaultOptions,
      preloadedSkills: true,
      onSkillReferenceRead,
    });
    expect(result.text).toBe('完成');
    const offered = requests[0]?.tools?.map(item => item.function);
    expect(offered?.map(item => item.name)).toEqual(['skill_read']);
    expect(offered?.[0]?.parameters).toMatchObject({
      properties: {
        skillName: {enum: [skill.name]},
        path: {enum: expect.arrayContaining(['references/check.md'])},
      },
    });
    expect(onSkillReferenceRead.mock.calls).toEqual([
      [skill.name, 'references/check.md'],
    ]);
    expect(requests[1]?.messages.at(-1)?.content).toContain('FIXTURE-CHECK');
  });

  it.each(['skill_activate', 'skill_read'])(
    'bounds repeated identical %s calls',
    async name => {
      const skill = (
        await new SkillRegistry([
          resourceDirectory('tests/fixtures/skills'),
        ]).discover()
      ).find(({name}) => name === 'fixture-review')!;
      const stage = createScopedPiProducer({
        streamFactory: makeStreamFactory(),
        prompts,
        stageOnly: true,
        workspace: await skillWorkspace([skill]),
      });
      const requests = gateway(() => ({
        name,
        args:
          name === 'skill_activate'
            ? {name: skill.name}
            : {skillName: skill.name, path: 'references/check.md'},
      }));
      await expect(stage.generate('核查', defaultOptions)).rejects.toThrow(
        /no_progress/,
      );
      expect(requests.length).toBeLessThan(defaultOptions.maxSteps);
    },
  );

  it('emits a receipt only after the runtime activates a Skill from its pinned workspace', async () => {
    const skill = (
      await new SkillRegistry([
        resourceDirectory('tests/fixtures/skills'),
      ]).discover()
    ).find(({name}) => name === 'fixture-review')!;
    const stage = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: true,
      workspace: await skillWorkspace([skill]),
    });
    const onSkillActivated = mockFn(async () => {});
    gateway((_body, turn) => {
      if (turn === 1)
        return {name: 'skill_activate', args: {name: 'not-pinned'}};
      if (turn === 2) return {name: 'skill_activate', args: {name: skill.name}};
      return '完成';
    });
    await expect(
      stage.generate('核查', {...defaultOptions, onSkillActivated}),
    ).resolves.toMatchObject({text: '完成'});
    expect(onSkillActivated.mock.calls).toEqual([[skill.name]]);
  });

  it.each([
    ['completed', 'ready', '已归档，待审片'],
    ['unknown', 'pending', '原任务待核对'],
  ])(
    'carries a %s shot task receipt through the pinned read-only Skill',
    async (status, delivery, result) => {
      const skill = (
        await new SkillRegistry([
          resourceDirectory('tests/fixtures/skills'),
        ]).discover()
      ).find(({name}) => name === 'fixture-review')!;
      const stage = createScopedPiProducer({
        streamFactory: makeStreamFactory(),
        prompts,
        stageOnly: true,
        sharedInstructions: skill.instructions,
        workspace: await skillWorkspace([skill]),
      });
      const operationId = '16ef3f37-871d-4fa3-8906-d33c9bc7b0be';
      const assetId = '32aa4ffc-1acf-4f9b-8d52-d505677b29c4';
      const task = {
        id: operationId,
        status,
        billing_outcome: {delivery_state: delivery},
        outputs: delivery === 'ready' ? [{media_asset_id: assetId}] : [],
      };
      const read = mockFn(async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({status: 'completed', result: task}),
          },
        ],
      }));
      const quote = mockFn();
      gateway((body, turn) => {
        const names = body.tools?.map(({function: tool}) => tool.name);
        expect(names).toContain('glowloom_operation_task');
        expect(names).not.toContain('glowloom_operation_quote');
        if (turn === 1) {
          expect(body.messages[0]?.content).toContain('任务待核对');
          return {
            name: 'glowloom_operation_task',
            args: {operation_id: operationId},
          };
        }
        const message = body.messages.at(-1);
        expect(message?.role).toBe('tool');
        const receipt = JSON.parse(message!.content!) as Awaited<
          ReturnType<typeof read>
        >;
        expect(JSON.parse(receipt.content[0]!.text).result).toEqual(task);
        return result;
      });

      expect(
        await stage.generate(`核对第三镜的原任务 ${operationId}`, {
          ...defaultOptions,
          tools: filterToolsByAllowlist(
            {
              glowloom_operation_task: {
                inputSchema: z.object({operation_id: z.uuid()}),
                mcp: {_meta: {effect: 'read', roles: ['producer', 'qa']}},
                execute: read,
              },
              glowloom_operation_quote: {
                inputSchema: z.object({}),
                mcp: {_meta: {effect: 'write', roles: ['producer']}},
                execute: quote,
              },
            },
            skill.allowedTools,
          ),
        }),
      ).toMatchObject({text: result});
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(
        {operation_id: operationId},
        expect.anything(),
      );
      expect(quote).not.toHaveBeenCalled();
    },
  );

  it('stops tool loops at the requested turn limit and blocks denied model requests before transport', async () => {
    const denied = mockFn(async () => ({allowed: false, used: 8, max: 8}));
    const requests = gateway(() => ({name: 'unavailable_tool', args: {}}));
    const runtime = {
      prompts,
      stageOnly: true,
      sharedInstructions: '只读',
      workspace: undefined,
    };
    await expect(
      createScopedPiProducer({
        ...runtime,
        streamFactory: makeStreamFactory(),
      }).generate('核查', {
        ...defaultOptions,
        maxSteps: 1,
      }),
    ).rejects.toThrow('turn limit');
    expect(requests).toHaveLength(1);
    await expect(
      createScopedPiProducer({
        ...runtime,
        streamFactory: makeStreamFactory(denied),
      }).generate('核查', defaultOptions),
    ).rejects.toThrow('budget exhausted');
    expect(denied).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
  });
});

describe('assigned Pi sub-agents', () => {
  it('never constructs delegate tools from default prompts, and rejects unlisted experts', async () => {
    const events: PiDelegationEvent[] = [];
    const requests = gateway((_body, turn) =>
      turn === 1
        ? {name: 'delegate', args: {expert: 'unknown', task: '核对画布内容'}}
        : '未委派',
    );
    const scoped = {
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: false,
      workspace: undefined,
    };
    await createScopedPiProducer({
      ...scoped,
      experts: [
        {id: 'writer', role: 'scriptwriter', instructions: '只读核对角色。'},
      ],
    }).generate('核对画布', {
      ...defaultOptions,
      recordDelegation: async event => {
        events.push(event);
      },
    });
    expect(requests[0]?.tools?.map(t => t.function.name)).toEqual(['delegate']);
    expect(requests).toHaveLength(2);
    expect(events).toHaveLength(0);
    await createScopedPiProducer(scoped).generate('继续', defaultOptions);
    expect(requests[2]?.tools ?? []).toHaveLength(0);
  });
  it.each(['skill_activate', 'canvas_create_scene'])(
    'requires a verified scene after %s without replaying a write',
    async entry => {
      const skill = (
        await new SkillRegistry([
          resourceDirectory('tests/fixtures/skills'),
        ]).discover()
      ).find(s => s.name === 'fixture-review')!;
      const pinned = pinnedSkillSchema.parse({
        ...skill,
        allowedTools: ['canvas_inspect', 'canvas_create_scene'],
        runtime: {
          deliveryKind: 'canvas-scene',
          tools: ['canvas_inspect', 'canvas_create_scene'],
          mcpServers: [],
          studioPhrases: [],
        },
      });
      const runtime = createScopedPiProducer({
        streamFactory: makeStreamFactory(),
        prompts,
        stageOnly: false,
        experts: [],
        workspace: await skillWorkspace([pinned]),
      });
      const requests = gateway((_body, turn) =>
        turn === 1
          ? {
              name: entry,
              args: entry === 'skill_activate' ? {name: skill.name} : {},
            }
          : '画布已创建',
      );
      const tool = (effect: string) => ({
        inputSchema: z.object({}),
        execute: async () => ({}),
        mcp: {_meta: {effect, roles: ['producer']}},
      });
      const activated = mockFn(async () => {});
      const dispatch = mockFn(async () => ({}));
      await expect(
        runtime.generate('创建画布', {
          ...defaultOptions,
          onSkillActivated: activated,
          tools: {
            canvas_inspect: tool('read'),
            canvas_create_scene: {...tool('write'), execute: dispatch},
            project_read: tool('read'),
          },
        }),
      ).rejects.toThrow('canvas_scene_unconfirmed');
      const visible = requests.map(request =>
        request.tools?.map(tool => tool.function.name),
      );
      expect(dispatch).toHaveBeenCalledTimes(
        entry === 'skill_activate' ? 0 : 1,
      );
      expect(activated.mock.calls).toEqual([[skill.name]]);
      expect(visible[0]).toContain('canvas_inspect');
      expect(visible[0]).toContain('canvas_create_scene');
      expect(visible[1]).toContain('canvas_create_scene');
      expect(visible[1]).not.toContain('project_read');
    },
  );

  it('records a failed delegation when a specialist claims completion without evidence', async () => {
    gateway(() => '核对完成');
    const runtime = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: false,
      workspace: undefined,
    });
    const events: PiDelegationEvent[] = [];
    await expect(
      runtime.generate('核对证据', {
        ...defaultOptions,
        delegation: {
          id: 'reviewer',
          role: 'continuity_reviewer',
          delegationId: 'verify',
          stepId: 'S1',
        },
        validateAssignedResult() {
          throw new Error('plan_step_evidence_unconfirmed');
        },
        recordDelegation: async event => {
          events.push(event);
        },
      }),
    ).rejects.toThrow('plan_step_evidence_unconfirmed');
    expect(events.filter(e => e.type === 'delegation.end')).toEqual([
      expect.objectContaining({status: 'failed', isError: true, stepId: 'S1'}),
    ]);
  });

  it('uses the assigned specialist role and shares the root budget with later steps', async () => {
    const requests = gateway(() => '核对完成');
    const runtime = createScopedPiProducer({
      streamFactory: makeStreamFactory(),
      prompts,
      stageOnly: false,
      workspace: undefined,
      producerInstructions: '主 Agent 独有的交付要求',
      sharedInstructions: '授权的分集引用',
    });
    const events: PiDelegationEvent[] = [];
    const runBudget = new RunLoopBudget(2, 3);
    const options = {
      ...defaultOptions,
      runBudget,
      delegation: {
        id: 'reviewer',
        role: 'continuity_reviewer' as const,
        delegationId: 'subtask-review',
        stepId: 'step-review',
      },
      recordDelegation: async (event: PiDelegationEvent) => {
        events.push(event);
      },
    };
    expect((await runtime.generate('核对角色出场', options)).text).toBe(
      '核对完成',
    );
    expect(requests[0]?.messages[0]?.content).toContain(
      prompts['continuity-reviewer'].text,
    );
    expect(requests[0]?.messages[0]?.content).not.toContain(
      '主 Agent 独有的交付要求',
    );
    expect(
      requests[0]?.tools?.some(
        ({function: tool}) => tool.name === 'delegate',
      ) ?? false,
    ).toBe(false);
    expect(events).toContainEqual({
      type: 'delegation.start',
      remainingBudget: {turns: 2, toolCalls: 3},
      configurationDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      toolNames: [],
      expertId: 'reviewer',
      role: 'continuity_reviewer',
      delegationId: 'subtask-review',
      stepId: 'step-review',
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'delegation.end',
        remainingBudget: {turns: 1, toolCalls: 3},
        status: 'completed',
      }),
    );
    await runtime.generate('汇总', {...defaultOptions, runBudget});
    await expect(
      runtime.generate('重复汇总', {...defaultOptions, runBudget}),
    ).rejects.toThrow('shared turn limit');
    expect(requests).toHaveLength(2);
  });
});

it('sends only bounded public pairs to a direct local script reader and meters its private final step', async () => {
  const requests = gateway(() => '已按要求回答');
  const runner = createScopedPiProducer({
    streamFactory: makeStreamFactory(),
    prompts,
    stageOnly: false,
    workspace: undefined,
    sharedInstructions: '授权的本集资料',
    producerInstructions: '仅主助手可见',
  });
  const history = Array.from({length: 5}, (_, n) => [
    {role: 'user' as const, content: '上一问' + n, timestamp: n * 3 + 1},
    historyAssistant('中间过程' + n, n * 3 + 2, 'fixture'),
    historyAssistant('上一答' + n, n * 3 + 3, 'fixture'),
  ]).flat();
  const options = {
    ...defaultOptions,
    history,
    historyTurnSizes: [3, 3, 3, 3, 3],
    delegation: {
      id: 'studio-script',
      role: 'scriptwriter' as const,
      delegationId: 'direct',
      stepId: 'episode:60',
    },
  };
  const visibility: boolean[] = [];
  const answer = await runner.generate('他们的关系呢', {
    ...options,
    delegation: {...options.delegation, historyPolicy: 'conversation'},
    onEvent: (event, source) => {
      if (event.type === 'message_end') visibility.push(source.visible);
    },
  });
  const encoded = JSON.stringify(requests[0]?.messages);
  expect(encoded).toContain('上一问1');
  expect(encoded).toContain('上一答4');
  expect(encoded).not.toMatch(/上一问0|上一答0|中间过程|仅主助手可见/);
  expect(requests[0]?.messages.map(m => m.role)).toEqual([
    'system',
    ...Array(4).fill(['user', 'assistant']).flat(),
    'user',
  ]);
  expect(visibility).toEqual([false]);
  expect(answer.contextUsage).toMatchObject({
    historyTurns: 4,
    historyTrimmed: true,
    inputTokens: 10,
    outputTokens: 5,
  });
  const review = await runner.generate('独立复核', options);
  expect(JSON.stringify(requests[1]?.messages)).not.toMatch(/上一问|上一答/);
  expect(review.contextUsage?.historyTurns).toBe(0);
});

it('trims complete seeded turns at the durable request boundary and keeps a repeated current prompt', async () => {
  const requests = gateway(() => '已答');
  const runtime = createScopedPiProducer({
    streamFactory: makeStreamFactory(),
    prompts,
    stageOnly: false,
    workspace: undefined,
  });
  const answer = await runtime.generate('同一问题', {
    ...defaultOptions,
    history: [
      {role: 'user', content: '同一问题', timestamp: 1},
      historyAssistant('长段落'.repeat(1000), 2, 'fixture'),
      {role: 'user', content: '最近问题', timestamp: 3},
      historyAssistant('最近答复', 4, 'fixture'),
    ],
    historyTurnSizes: [2, 2],
    maxInputTokens: 350,
  });
  expect(requests[0]?.messages.slice(-3).map(m => m.content)).toEqual([
    '最近问题',
    '最近答复',
    '同一问题',
  ]);
  expect(JSON.stringify(requests[0]?.messages)).not.toContain('长段落');
  expect(answer.contextUsage).toMatchObject({
    historyTurns: 1,
    historyTrimmed: true,
  });
});
