import type {JsonObject} from '@earendil-works/pi-ai';
import {it, expect, jest} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {createAgentTeam} from '../src/modules/pi/pi-team.service.js';
import type {GatewayOrchestratorService} from '../src/modules/gateway/gateway-orchestrator.service.js';
import {
  assistantMessage,
  piModelFromKey,
} from '../src/modules/pi/pi-gateway.adapter.js';
import type {
  GatewayTextInput,
  GatewayTextResult,
} from '../src/modules/gateway/gateway.types.js';
import {ToolOrchestratorService} from '../src/modules/tool-calling/tool-orchestrator.service.js';
import {
  skillWorkspace,
  pinnedSkillSchema,
  skillToolScope,
} from '../src/modules/skill/skill-definition.loader.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';
import {
  ReasoningProgress,
  InlineThinkingFilter,
} from '../src/modules/reasoning/reasoning-sanitizer.service.js';
import {SkillParserService} from '../src/modules/skill/skill-parser.service.js';
import {dynamicSkillToDomainSnapshot} from '../src/modules/skill/skill-contract.adapter.js';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import {PromptRegistry} from '../src/infrastructure/observability/prompt-registry.service.js';
import {PipelineRegistry} from '../src/modules/orchestration/pipelines/pipeline-engine.service.js';
import {SkillRegistry} from '../src/modules/skill/skill-definition.loader.js';
const identity = {
  runId: randomUUID(),
  actorId: randomUUID(),
  projectId: randomUUID(),
  orgId: randomUUID(),
  scopeId: randomUUID(),
};
const prompts = new PromptRegistry(undefined, createAgentLogger('error'));
const usage = {
  inputTokens: 1,
  outputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  totalTokens: 2,
};
const done = {
  text: 'ok',
  reasoning: '',
  toolCalls: [],
  usage,
  finishReason: 'stop',
};
const call = {toolName: 'fixture', toolCallId: 'tc', input: {key: 'a'}};
const opts = {maxSteps: 6, abortSignal: new AbortController().signal};
function fixture(effect: string, execute: () => Promise<unknown>) {
  return {
    fixture: {
      inputSchema: z.object({key: z.string()}),
      mcp: {_meta: {effect, roles: ['producer']}},
      execute,
    },
  };
}
async function producer(
  generateText: (input: GatewayTextInput) => Promise<unknown>,
  workspace?: Awaited<ReturnType<typeof skillWorkspace>>,
  supportsPiTools?: boolean,
) {
  const team = createAgentTeam({
    prompts,
    skills: new SkillRegistry(),
    pipelines: new PipelineRegistry([]),
    defaultModel: 'local',
  });
  const gateway = {
    async *streamText(req: GatewayTextInput) {
      const result = await this.generateText(req);
      yield {frameType: 'finish', finishReason: result.finishReason};
    },
    async generateText(req: GatewayTextInput) {
      let emitted = false;
      const result = (await generateText({
        ...req,
        onAssistantMessage: message => {
          emitted = true;
          req.onAssistantMessage?.(message);
        },
      })) as GatewayTextResult;
      if (!emitted) {
        const message = assistantMessage(piModelFromKey('local'));
        message.stopReason =
          result.finishReason === 'tool-calls'
            ? 'toolUse'
            : result.finishReason === 'length'
              ? 'length'
              : 'stop';
        if (result.text)
          message.content.push({type: 'text', text: result.text});
        for (const call of result.toolCalls)
          message.content.push({
            type: 'toolCall',
            id: call.toolCallId,
            name: call.toolName,
            arguments: call.input as JsonObject,
          });
        req.onAssistantMessage?.(message);
      }
      return result;
    },
  };
  team.attachGatewayOrchestrator!(
    gateway as unknown as GatewayOrchestratorService,
  );
  return team.createScopedProducer(
    identity,
    await prompts.snapshot(),
    supportsPiTools === undefined ? undefined : {supportsPiTools},
    workspace,
    false,
    [],
  );
}
it.each([true, false])(
  'uses published Pi tool support (%s) for studio turns',
  async enabled => {
    const seen: GatewayTextInput[] = [];
    const worker = await producer(
      async req => {
        seen.push(req);
        return done;
      },
      undefined,
      enabled,
    );
    const write = jest.fn(async () => ({}));
    const result = await worker.generate('帮我选择开场的视角', {
      ...opts,
      tools: fixture('write', write),
      streaming: true,
    });
    expect(result.text).toBe('ok');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.tools?.map(t => t.name) ?? []).toEqual(
      enabled ? ['fixture'] : [],
    );
    expect(write).not.toHaveBeenCalled();
  },
);
it('separates delegated request identities while keeping the same step stable', async () => {
  const seen: GatewayTextInput[] = [];
  const worker = await producer(async req => {
    seen.push(req);
    return done;
  });
  for (const stepId of ['S1', 'S2', 'S1'])
    await worker.generate(stepId, {
      ...opts,
      delegation: {
        stepId,
        id: 'tool_operator',
        role: 'tool_operator',
        delegationId: 'plan-v1-' + stepId,
      },
    });
  for (const field of ['requestId', 'idempotencyKey'] as const) {
    expect(seen[0]![field]).not.toEqual(seen[1]![field]);
    expect(seen[0]![field]).toEqual(seen[2]![field]);
  }
});
it('does not execute a valid-looking write from a truncated response', async () => {
  let first = true;
  const worker = await producer(async () => {
    if (!first) return done;
    first = false;
    return {...done, finishReason: 'length', toolCalls: [call]};
  });
  const write = jest.fn(async () => ({}));
  await worker.generate('probe', {...opts, tools: fixture('write', write)});
  expect(write).not.toHaveBeenCalled();
});
it('stops repeated identical observations before exhausting turns', async () => {
  const worker = await producer(async () => ({
    ...done,
    finishReason: 'tool-calls',
    toolCalls: [{...call, toolCallId: randomUUID()}],
  }));
  const read = jest.fn(async () => ({value: 'unchanged'}));
  await expect(
    worker.generate('probe', {...opts, tools: fixture('read', read)}),
  ).rejects.toThrow(/no_progress/);
  expect(read.mock.calls.length).toBeLessThan(opts.maxSteps);
});
it('does not resubmit a rejected read, but allows one with corrected arguments', async () => {
  for (const fix of [false, true]) {
    let turn = 0;
    const worker = await producer(async () => {
      turn++;
      if (turn > 2) return done;
      return {
        ...done,
        finishReason: 'tool-calls',
        toolCalls: [
          {
            ...call,
            toolCallId: randomUUID(),
            input: {key: fix && turn === 2 ? 'b' : 'a'},
          },
        ],
      };
    });
    const read = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({
        isError: true,
        content: [{type: 'text', text: 'wrong key'}],
      })
      .mockResolvedValue({value: 'b'});
    const result = worker.generate('请核对依据', {
      ...opts,
      tools: fixture('read', read),
    });
    if (fix) await expect(result).resolves.toMatchObject({text: 'ok'});
    else await expect(result).rejects.toThrow(/no_progress/);
    expect(read).toHaveBeenCalledTimes(fix ? 2 : 1);
  }
});

it('records MCP error results as failed', async () => {
  const onTelemetry = jest.fn();
  const tools = new ToolOrchestratorService().superviseToolset(
    fixture('read', async () => ({isError: true})),
    {onTelemetry},
  );
  await tools.fixture.execute();
  expect(onTelemetry).toHaveBeenCalledWith(
    expect.objectContaining({ok: false}),
  );
});
it('binds external skill tools to their server and rejects ambiguous ownership', () => {
  const parse = (servers: string) =>
    dynamicSkillToDomainSnapshot(
      new SkillParserService().parsePackage(
        'fixture-film',
        new Map([
          [
            'SKILL.md',
            Buffer.from(`---
name: fixture-film
description: Test lookup
metadata:
  glowloom.scope: "current-project"
  glowloom.tools: "lookup"
  glowloom.mcp_servers: "${servers}"
---
Lookup.`),
          ],
        ]),
        'mounted',
      ),
    );
  expect(parse('film').contract.tools[0]).toMatchObject({
    server: 'film',
    name: 'lookup',
    effect: 'read',
  });
  expect(() => parse('film,story')).toThrow();
});

it('stops on an uncertain write even if the model would propose it again', async () => {
  const worker = await producer(async () => ({
    ...done,
    finishReason: 'tool-calls',
    toolCalls: [call],
  }));
  const write = jest.fn(async () => {
    throw new Error('timeout');
  });
  await expect(
    worker.generate('write', {...opts, tools: fixture('write', write)}),
  ).rejects.toThrow('write_receipt_unconfirmed');
  expect(write).toHaveBeenCalledTimes(1);
});
it('keeps native assistant metadata only in the same tool conversation', async () => {
  const requests: GatewayTextInput[] = [];
  const worker = await producer(async req => {
    requests.push(req);
    if (requests.length > 1) return done;
    req.onAssistantMessage?.({
      role: 'assistant',
      api: 'glowloom-gateway',
      provider: 'test',
      model: 'test-model',
      stopReason: 'toolUse',
      timestamp: Date.now(),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
      },
      content: [
        {
          type: 'thinking',
          thinking: 'fixture',
          thinkingSignature: 'fixtureSig',
        },
        {
          type: 'toolCall',
          id: call.toolCallId,
          name: call.toolName,
          arguments: {...call.input},
        },
      ],
    });
    return {
      ...done,
      reasoning: 'fixture',
      toolCalls: [call],
      finishReason: 'tool-calls',
    };
  });
  await worker.generate('test', {
    ...opts,
    tools: fixture('read', async () => ({})),
  });
  expect(JSON.stringify(requests[1]?.messages)).toContain('fixtureSig');
  await worker.generate('new', opts);
  expect(JSON.stringify(requests[2]?.messages)).not.toContain('fixtureSig');
});

it('narrows active Skill grants and preserves explicit empty scopes across persistence', async () => {
  const review = pinnedSkillSchema.parse(
    new SkillParserService().parsePackage(
      'review-test',
      new Map([
        [
          'SKILL.md',
          Buffer.from(
            '---\nname: review-test\ndescription: Test review\nmetadata:\n  glowloom.role: continuity_reviewer\n  glowloom.tools: lookup,fixture\n---\nReview.\n',
          ),
        ],
      ]),
      'builtin',
    ),
  );
  const seen: GatewayTextInput[] = [];
  const worker = await producer(
    async req => {
      seen.push(req);
      if (seen.length === 1)
        return {
          ...done,
          finishReason: 'tool-calls',
          toolCalls: [
            {
              toolName: 'skill_activate',
              toolCallId: 'activation',
              input: {name: review.name},
            },
          ],
        };
      return done;
    },
    await skillWorkspace([review]),
  );
  const tools = {
    ...fixture('write', async () => ({})),
    lookup: {
      ...fixture('read', async () => ({})).fixture,
      mcp: {_meta: {effect: 'read', roles: ['producer', 'qa']}},
    },
  };
  await worker.generate('probe', {...opts, tools: tools});
  expect(seen[0]!.tools?.map(t => t.name)).toContain('fixture');
  expect(seen[1]!.tools?.map(t => t.name)).not.toContain('fixture');
  expect(seen[1]!.tools?.map(t => t.name)).toContain('lookup');
  const policy = new ToolPolicyService();
  expect(
    Object.keys(
      policy.restrictSkill(
        tools,
        skillToolScope(review),
        'continuity_reviewer',
      ),
    ),
  ).toEqual(['lookup']);
  expect(
    policy.restrictSkill(
      tools,
      skillToolScope({...review, explicitToolList: true}),
      'producer',
    ),
  ).toEqual({});
});
it('bounds public progress by role without accepting provider text', () => {
  const progress = new ReasoningProgress();
  expect(progress.next('producer')).toBeTruthy();
  expect(progress.next('producer')).toBeUndefined();
  progress.next('sk-fixture-unknown');
  expect(progress.summary()).not.toContain('sk-');
});

it('keeps split inline reasoning and unfinished private text out of public output', () => {
  const filter = new InlineThinkingFilter();
  expect(
    ['A<thi', 'nk>hidden</th', 'ink>B<THINK>unfinished']
      .map(chunk => filter.push(chunk))
      .join(''),
  ).toBe('AB');
});
