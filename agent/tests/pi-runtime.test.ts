import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createGatewayModel } from '../src/business/gateway-provider.js';
import { PromptRegistry } from '../src/observability/langfuse.js';
import { createAgentLogger } from '../src/observability/logger.js';
import { createScopedPiProducer } from '../src/pi/producer.js';
import { SkillRegistry, skillWorkspace } from '../src/skills/loader.js';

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
const reserve = () => Promise.resolve({ allowed: true, used: 1, max: 8 });
function model(reserveModelRequest = reserve) {
  return createGatewayModel(
    {
      businessOrigin: 'http://gateway.test',
      businessToken: 'test-token',
      defaultModel: 'test-model',
    },
    identity,
    { reserveModelRequest },
  );
}

interface RequestBody {
  tools?: Array<{ function: { name: string; parameters: unknown } }>;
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
    | { name: string; args: Record<string, unknown>; finishReason?: string },
) {
  const requests: RequestBody[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(String(url)).toBe(
      'http://gateway.test/internal/agent-gateway/chat/completions',
    );
    expect(new Headers(init.headers).get('X-Glowloom-Run-Id')).toBe(
      identity.runId,
    );
    const body = JSON.parse(String(init.body)) as RequestBody;
    requests.push(body);
    const answer = reply(body, requests.length);
    const message =
      typeof answer === 'string'
        ? { role: 'assistant', content: answer }
        : {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call-' + requests.length,
                type: 'function',
                function: {
                  name: answer.name,
                  arguments: JSON.stringify(answer.args),
                },
              },
            ],
          };
    return Response.json({
      model: 'test-model',
      id: 'res-' + requests.length,
      choices: [
        {
          index: 0,
          message,
          finish_reason:
            typeof answer === 'string'
              ? 'stop'
              : (answer.finishReason ?? 'tool_calls'),
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  return requests;
}
const defaultOptions = {
  maxSteps: 8,
  abortSignal: new AbortController().signal,
};
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Pi creative runtime with the Vercel gateway', () => {
  it('delegates to the pinned reviewer, dispatches only the scoped tool and carries its receipt back to the producer', async () => {
    const reserveModel = vi.fn(reserve);
    const producer = createScopedPiProducer({
      model: model(reserveModel),
      prompts,
      stageOnly: false,
      extraInstructions: '本集限定',
      workspace: undefined,
    });
    const read = vi.fn(async () => ({ evidence: 'EP01:SHOT03' }));
    const write = vi.fn();
    const unsafeTool = { inputSchema: z.object({}), execute: write };
    const requests = gateway((_body, turn) => {
      if (turn === 1)
        return {
          name: 'delegate_continuity_reviewer',
          args: { task: '核对道具' },
        };
      if (turn === 2) return { name: 'canvas_change', args: {} };
      if (turn === 3) return { name: 'project_read', args: { episode: 1 } };
      return turn === 4 ? '道具证据 EP01:SHOT03' : '应沿用首集道具';
    });
    const result = await producer.generate('复核第二集', {
      ...defaultOptions,
      history: [
        { role: 'user', content: '首集设定' },
        { role: 'assistant', content: '道具为旧镜' },
      ],
      toolsets: {
        glowloom: {
          canvas_change: {
            ...unsafeTool,
            mcp: { _meta: { effect: 'write', roles: ['producer', 'qa'] } },
          },
          project_publish: {
            ...unsafeTool,
            mcp: { _meta: { effect: 'billable', roles: ['production'] } },
          },
          unclassified_tool: unsafeTool,
          project_read: {
            mcp: { _meta: { effect: 'read', roles: ['producer', 'qa'] } },
            description: '项目证据',
            inputSchema: z.object({ episode: z.number() }),
            execute: read,
          },
        },
      },
    });
    expect(result.text).toBe('应沿用首集道具');
    expect(reserveModel).toHaveBeenCalledTimes(5);
    expect(write).not.toHaveBeenCalled();
    expect(requests[0]?.tools?.map((t) => t.function.name)).toContain(
      'canvas_change',
    );
    expect(requests[0]?.tools?.map((t) => t.function.name)).not.toContain(
      'project_publish',
    );
    expect(requests[0]?.tools?.map((t) => t.function.name)).not.toContain(
      'unclassified_tool',
    );
    expect(read).toHaveBeenCalledExactlyOnceWith(
      { episode: 1 },
      expect.objectContaining({ toolCallId: 'call-3' }),
    );
    expect(requests[0]?.messages.slice(-3).map((m) => m.content)).toEqual([
      '首集设定',
      '道具为旧镜',
      '复核第二集',
    ]);
    expect(requests[1]?.messages[0]?.content).toContain(
      prompts['continuity-reviewer'].text,
    );
    expect(requests[1]?.tools?.map((t) => t.function.name)).toEqual([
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

  it.each(['length', 'stop'])(
    'discards unconfirmed tool arguments on a %s response',
    async (finishReason) => {
      const execute = vi.fn();
      const requests = gateway(() => ({
        name: 'canvas_update',
        args: {},
        finishReason,
      }));
      const runtime = createScopedPiProducer({
        model: model(),
        prompts,
        stageOnly: true,
        workspace: undefined,
        extraInstructions: undefined,
      });
      await expect(
        runtime.generate('更新分镜', {
          ...defaultOptions,
          toolsets: {
            glowloom: {
              canvas_update: {
                mcp: { _meta: { roles: ['producer'], effect: 'write' } },
                inputSchema: z.object({}),
                execute,
              },
            },
          },
        }),
      ).rejects.toThrow('incomplete or ambiguous');
      expect(requests).toHaveLength(1);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it('uses the pinned stage Skill to open its references while keeping expert delegation out of a canvas node', async () => {
    const skill = (await new SkillRegistry().discover()).find(
      (s) => s.name === 'short-drama-review',
    )!;
    const workspace = await skillWorkspace([skill]);
    const stage = createScopedPiProducer({
      model: model(),
      prompts,
      stageOnly: true,
      extraInstructions: skill.instructions,
      workspace,
    });
    const requests = gateway((_body, turn) =>
      turn === 1
        ? {
            name: 'skill_read',
            args: {
              skillName: skill.name,
              path: 'references/stage-contract.md',
            },
          }
        : '完成',
    );
    expect(await stage.generate('跨集评估', defaultOptions)).toEqual({
      text: '完成',
    });
    expect(
      requests[0]?.tools?.some((t) => t.function.name.startsWith('delegate_')),
    ).toBe(false);
    expect(requests[1]?.messages.at(-1)?.content).toContain('REV-01');
  });

  it('stops tool loops at the requested turn limit and blocks denied model requests before transport', async () => {
    const denied = vi.fn(async () => ({ allowed: false, used: 8, max: 8 }));
    const requests = gateway(() => ({ name: 'unavailable_tool', args: {} }));
    const runtime = {
      prompts,
      stageOnly: true,
      extraInstructions: '只读',
      workspace: undefined,
    };
    await expect(
      createScopedPiProducer({ ...runtime, model: model() }).generate('核查', {
        ...defaultOptions,
        maxSteps: 1,
      }),
    ).rejects.toThrow('turn limit');
    expect(requests).toHaveLength(1);
    await expect(
      createScopedPiProducer({ ...runtime, model: model(denied) }).generate(
        '核查',
        defaultOptions,
      ),
    ).rejects.toThrow('budget exhausted');
    expect(denied).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(1);
  });
});
