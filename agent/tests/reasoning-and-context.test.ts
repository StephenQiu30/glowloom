import {historyAssistant} from '../src/modules/pi/pi-history.helper.js';
import {describe, expect, it, jest} from '@jest/globals';
import {FsSkillProvider} from '../src/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '../src/modules/skill/skill-parser.service.js';
import type {DynamicSkillPackage} from '../src/modules/skill/skill.types.js';
import {createAgentLogger} from '../src/infrastructure/observability/agent-logger.factory.js';
import {
  createContextServices,
  RunContext,
} from '../src/modules/context/run-context.service.js';
import {ContextAssemblerService} from '../src/modules/context/context-assembler.service.js';
import {TokenBudgetService} from '../src/modules/context/token-budget.service.js';
import {ReasoningPolicyService} from '../src/modules/reasoning/reasoning-policy.service.js';
import {ReasoningSanitizerService} from '../src/modules/reasoning/reasoning-sanitizer.service.js';
import {ToolPolicyService} from '../src/modules/tool-calling/tool-policy.service.js';

function createContext(
  discover: () => Promise<DynamicSkillPackage[]>,
  packages: DynamicSkillPackage[],
  explicitlySelected: boolean,
) {
  const services = createContextServices({});
  return new RunContext({
    ...services,
    identity: {
      actorId: 'actor',
      orgId: 'org',
      scopeId: 'scope',
      projectId: 'project',
      runId: 'run',
    },
    sessionId: 'session',
    signal: new AbortController().signal,
    modelKey: undefined,
    modelWindow: 16384,
    outputLimit: 512,
    promptDigest: 'a'.repeat(64),
    domain: undefined,
    packages,
    explicitlySelected,
    draftInstructions: 'ONLY_PRODUCER_DELIVERY',
    memory: undefined,
    dynamicSkills: {discover},
    loadHistory: async () => [],
    summarizer: undefined,
    trace: undefined,
    logger: createAgentLogger('error'),
    project: {
      constraints: ['SHARED_PROJECT_RULE'],
      invalidationRequested: false,
    },
  });
}

describe('ReasoningModule, ContextModule & ToolCallingModule', () => {
  it('keeps the draft contract after the selected method and before project rules', async () => {
    const skill = (
      await new FsSkillProvider(
        ['resources/skills'],
        'builtin',
        new SkillParserService(),
      ).list()
    ).find(pkg => pkg.name === 'short-drama-storyboard');
    expect(skill).toBeDefined();
    const context = createContext(async () => [skill!], [skill!], true);
    const turn = await context.assemble(
      '拆成两镜',
      '拆成两镜',
      await context.load(),
      [],
    );
    const system = turn.context.systemPrompt;
    expect(system).toContain(skill!.instructions.trim());
    expect(system.indexOf('ONLY_PRODUCER_DELIVERY')).toBeGreaterThan(
      system.indexOf(skill!.instructions.trim()),
    );
    expect(system.indexOf('SHARED_PROJECT_RULE')).toBeGreaterThan(
      system.indexOf('ONLY_PRODUCER_DELIVERY'),
    );
    expect(turn.sharedInstructions).not.toContain('ONLY_PRODUCER_DELIVERY');
  });
  it('keeps the router and executable inventory on the same authorized digest', async () => {
    const [pin] = await new FsSkillProvider(
      ['resources/skills'],
      'builtin',
      new SkillParserService(),
    ).list();
    expect(pin).toBeDefined();
    const discover = jest.fn(async () => [pin!]);
    const context = createContext(discover, [pin!], false);
    expect((await context.load()).packages).toEqual([pin]);
    discover
      .mockResolvedValueOnce([{...pin!, digest: '0'.repeat(64)}])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 3; i++) {
      expect(await context.load()).toMatchObject({
        packages: [],
        availableSkills: [],
      });
    }
  });
  it('keeps the producer delivery contract out of the shared expert context', async () => {
    const discover = jest.fn(async () => []);
    const context = createContext(discover, [], true);
    const snapshot = await context.load();
    const turn = await context.assemble('goal', 'goal', snapshot, []);
    expect(discover).not.toHaveBeenCalled();
    expect(turn.context.systemPrompt).toContain('ONLY_PRODUCER_DELIVERY');
    expect(turn.sharedInstructions).not.toContain('ONLY_PRODUCER_DELIVERY');
    expect(turn.sharedInstructions).toContain('SHARED_PROJECT_RULE');
    expect(turn.context.manifest.budget).toMatchObject({
      contextWindow: 16384,
      reservedOutputTokens: 512,
    });
    expect(turn.context.systemPrompt).toContain('SHARED_PROJECT_RULE');
  });

  it('reserves a Pi thinking budget without synthetic provider fields', () => {
    const policy = new ReasoningPolicyService();
    expect(policy.resolve({effort: 'high'})).toEqual({
      effort: 'high',
      budgetTokens: 10240,
    });
    expect(policy.resolve({effort: 'low', budgetTokens: 2048})).toEqual({
      effort: 'low',
      budgetTokens: 2048,
    });
    expect(
      policy.resolve({effort: 'none', budgetTokens: 2048}).budgetTokens,
    ).toBe(0);
  });

  it('redacts secrets for collapsible UI reasoning and strips reasoning blocks across turns', () => {
    const sanitizer = new ReasoningSanitizerService();
    const redacted = sanitizer.redactForUi(
      'Check header Bearer super_secret_token_1234567890 and GLOWLOOM_AGENT_DB_DSN=postgres://x',
    );
    expect(redacted).not.toContain('super_secret_token_1234567890');
    expect(redacted).not.toContain('postgres://x');
    expect(redacted).toContain('[REDACTED]');

    const stripped = sanitizer.stripReasoningFromCrossTurnHistory([
      {role: 'user', content: '第一集戒指在哪？'},
      {role: 'assistant', kind: 'reasoning', content: '长思考过程...'},
      {role: 'assistant', kind: 'text', content: '戒指在书房抽屉里 [E1]'},
    ]);
    expect(stripped).toEqual([
      {role: 'user', content: '第一集戒指在哪？'},
      {role: 'assistant', content: '戒指在书房抽屉里 [E1]'},
    ]);

    const extracted = sanitizer.extractInlineThinkBlocks(
      '<think>先查第一集</think>\n最终回答：符合设定。',
    );
    expect(extracted.reasoning).toEqual(['先查第一集']);
    expect(extracted.visibleText).toBe('最终回答：符合设定。');
  });

  it('assembles 8-layer context within token budget and produces an auditable ContextManifest', () => {
    const budget = new TokenBudgetService();
    const sanitizer = new ReasoningSanitizerService();
    const assembler = new ContextAssemblerService(budget, sanitizer);

    const result = assembler.assemble({
      runId: '11111111-1111-4111-8111-111111111111',
      modelKey: 'claude-sonnet-4',
      budget: {
        contextWindow: 4096,
        reservedOutputTokens: 1024,
        reasoningBudgetTokens: 1024,
        safetyMarginTokens: 512,
      },
      systemInstructions: '你是 Glowloom 短剧审稿助手。',
      confirmedConstraints: ['保留结尾停顿', '严禁剧透第六集'],
      preferences: ['偏好简洁表格输出'],
      evidence: [
        {
          citation: 'E1',
          title: '第1集·书房',
          version: 'a'.repeat(64),
          excerpt: '阿渡把铜铃锁进抽屉。',
        },
      ],
      summaries: [
        {
          id: 'duplicate',
          fromSeq: 1,
          throughSeq: 2,
          summaryText: '- 用户需求：检查铜铃连续性',
        },
        {
          id: 'sum-1',
          fromSeq: 1,
          throughSeq: 6,
          summaryText: '前6轮已确认主角造型与色调。',
        },
      ],
      recentHistory: [
        {
          role: 'user',
          content: '检查铜铃连续性',
          messages: [{role: 'user', content: '检查铜铃连续性', timestamp: 1}],
        },
        {role: 'assistant', kind: 'reasoning', content: '不应进入下轮历史'},
        {
          role: 'assistant',
          kind: 'text',
          content: '已检查第1集。',
          messages: [historyAssistant('已检查第1集。', 2, 'fixture')],
        },
      ],
      currentGoal: '核对第2集第3镜是否矛盾',
    });

    expect(result.systemPrompt).toContain('保留结尾停顿');
    expect(result.systemPrompt).toContain('[E1]');
    expect(result.systemPrompt).toContain('[#1-6]');
    expect(result.systemPrompt).not.toContain('检查铜铃连续性');
    expect(result.history).toHaveLength(2);
    expect(JSON.stringify(result.history).includes('不应进入下轮历史')).toBe(
      false,
    );
    expect(result.manifest.includedEvidenceCitations).toEqual(['E1']);
    expect(result.manifest.includedSummaryIds).toEqual(['sum-1']);
  });

  it('resolves model-aware context windows from @earendil-works/pi-ai catalog and gracefully truncates oversized evidence excerpts', () => {
    const budget = new TokenBudgetService();
    expect(
      budget.resolveContextWindow('claude-sonnet-4'),
    ).toBeGreaterThanOrEqual(200_000);
    expect(
      budget.resolveContextWindow('gemini-2.5-pro'),
    ).toBeGreaterThanOrEqual(1_000_000);
    expect(budget.resolveContextWindow('gpt-5')).toBeGreaterThanOrEqual(
      256_000,
    );
    expect(budget.resolveContextWindow('unknown-model')).toBe(128_000);
    expect(budget.resolveContextWindow('unknown-model', 64_000)).toBe(64_000);

    const assembler = new ContextAssemblerService(
      budget,
      new ReasoningSanitizerService(),
    );
    const oversizedExcerpt = '林晚将银戒藏进袖口并遮住刻字。'.repeat(250);
    const result = assembler.assemble({
      runId: '22222222-2222-4222-8222-222222222222',
      modelKey: 'claude-sonnet-4',
      budget: {
        contextWindow: 1500,
        reservedOutputTokens: 200,
        reasoningBudgetTokens: 0,
        safetyMarginTokens: 100,
      },
      systemInstructions: '你是连戏审稿专家。',
      currentGoal: '核查第4集戒指刻字。',
      evidence: [
        {
          citation: 'E1',
          title: '第4集·书房',
          version: 'b'.repeat(64),
          excerpt: oversizedExcerpt,
        },
      ],
    });

    expect(result.manifest.includedEvidenceCitations).toEqual(['E1']);
    expect(result.manifest.droppedEvidenceCount).toBe(0);
    expect(result.systemPrompt).toContain('…[已截断]');
    expect(result.manifest.estimatedInputTokens).toBeLessThanOrEqual(
      result.manifest.budget.availableInputTokens,
    );
  });

  it('enforces 4-way tool intersection and blocks billable/confirmation tools from direct model calling', () => {
    const policy = new ToolPolicyService();
    const tools = {
      glowloom_search_project_evidence: {
        mcp: {_meta: {roles: ['continuity_reviewer'], effect: 'read'}},
      },
      glowloom_canvas_node_update: {
        mcp: {_meta: {roles: ['production'], effect: 'write'}},
      },
      glowloom_operation_confirm: {
        mcp: {_meta: {roles: ['producer'], effect: 'billable'}},
      },
    };

    const allowed = policy.filterTools(tools, {
      role: 'continuity_reviewer',
      declaredTools: ['search_project_evidence', 'operation_confirm'],
    });
    expect(Object.keys(allowed)).toEqual(['glowloom_search_project_evidence']);
  });
});

it('keeps a goal summary when the original pair is missing or exceeds budget', () => {
  const assembler = new ContextAssemblerService(
    new TokenBudgetService(),
    new ReasoningSanitizerService(),
  );
  const goal = '检查钟声';
  const input = {
    runId: 'run',
    modelKey: 'fixture',
    systemInstructions: '创作',
    currentGoal: '继续',
    budget: {
      contextWindow: 4096,
      reservedOutputTokens: 1024,
      reasoningBudgetTokens: 1024,
      safetyMarginTokens: 512,
    },
    summaries: [
      {
        id: 'old',
        fromSeq: 1,
        throughSeq: 2,
        summaryText: '- 用户需求：' + goal,
      },
    ],
  };
  const full = assembler.assemble(input);
  const dropped = assembler.assemble({
    ...input,
    recentHistory: [
      {
        role: 'user',
        content: goal,
        messages: [{role: 'user', content: goal, timestamp: 1}],
      },
      {
        role: 'assistant',
        content: '回声',
        messages: [historyAssistant('回声'.repeat(10000), 2, 'fixture')],
      },
    ],
  });
  expect(dropped.manifest.droppedHistoryCount).toBe(2);
  expect(dropped.systemPrompt).toContain(goal);
  expect(dropped.systemPrompt).toBe(full.systemPrompt);
});
