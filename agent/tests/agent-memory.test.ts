import pino from 'pino';
import {ContextMemorySnapshotService} from '../src/modules/context/context-memory-snapshot.service.js';
import {describe, expect, it} from '@jest/globals';
import {ContextAssemblerService} from '../src/modules/context/context-assembler.service.js';
import {
  ContextCompactorService,
  ensureSha256Hex,
} from '../src/modules/context/context-compactor.service.js';
import {
  resolveEffectivePreferences,
  type ActiveSummaryRecord,
  type ContextMemoryRepository,
  type UserPreferenceRecord,
} from '../src/modules/context/context-memory.repository.js';
import {TokenBudgetService} from '../src/modules/context/token-budget.service.js';
import {rankMemories} from '../src/modules/context/lexical-ranking.helper.js';
import {ReasoningSanitizerService} from '../src/modules/reasoning/reasoning-sanitizer.service.js';

describe('Agent Short-Term & Long-Term Memory (Design 55)', () => {
  it('enforces 64-char SHA-256 hex digests and runs incremental L1 compaction + Roll-up > 4 summaries', async () => {
    expect(ensureSha256Hex('short-digest-16ch')).toMatch(/^[a-f0-9]{64}$/);
    const existingSha = 'a'.repeat(64);
    expect(ensureSha256Hex(existingSha)).toBe(existingSha);

    const savedRows: Array<{
      id: string;
      fromSeq: number;
      throughSeq: number;
      inputDigest: string;
      promptDigest: string;
      summaryJson: Record<string, unknown>;
      invalidated: boolean;
    }> = [];

    // Pre-seed 4 active interval summaries so the next compaction triggers Roll-up.
    for (let i = 0; i < 4; i += 1) {
      savedRows.push({
        id: `old-sum-${i + 1}`,
        fromSeq: i * 4 + 1,
        throughSeq: (i + 1) * 4,
        inputDigest: ensureSha256Hex(`old-${i}`),
        promptDigest: ensureSha256Hex(`prompt-${i}`),
        summaryJson: {schemaVersion: 1, text: `旧阶段摘要 ${i + 1}`},
        invalidated: false,
      });
    }

    const fakeRepo = {
      async listActiveSummaries(): Promise<ActiveSummaryRecord[]> {
        return savedRows
          .filter(r => !r.invalidated)
          .map(r => ({
            id: r.id,
            sessionId: 'sess-1',
            fromSeq: r.fromSeq,
            throughSeq: r.throughSeq,
            summaryText: String(r.summaryJson.text ?? ''),
            hasDecisions: true,
            shortSessionSnapshot: false,
            createdAt: new Date(),
            evidenceRefs: [],
          }));
      },
      async saveContextSummary(input: {
        fromSeq: number;
        throughSeq: number;
        inputDigest: string;
        promptDigest: string;
        summaryJson: Record<string, unknown>;
      }): Promise<string> {
        const id = `new-sum-${savedRows.length + 1}`;
        savedRows.push({
          id,
          fromSeq: input.fromSeq,
          throughSeq: input.throughSeq,
          inputDigest: input.inputDigest,
          promptDigest: input.promptDigest,
          summaryJson: input.summaryJson,
          invalidated: false,
        });
        return id;
      },
      async invalidateSummaryIds(ids: readonly string[]): Promise<string[]> {
        for (const row of savedRows) {
          if (ids.includes(row.id)) row.invalidated = true;
        }
        return [...ids];
      },
    } as unknown as ContextMemoryRepository;

    // 22 turns total (previous compacted through 16; last 4 protected => compresses 17..18)
    const history = Array.from({length: 22}, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content:
        idx % 2 === 0
          ? `第 ${idx + 1} 轮需求：延续雨夜怀表开场`
          : `第 ${idx + 1} 轮助手回复：已确定采用冷色调与前三秒怀表特写`,
    }));

    const compactor = new ContextCompactorService(new TokenBudgetService());
    const result = await compactor.compactSessionIfNeeded({
      sessionId: 'sess-1',
      actorId: 'actor-1',
      projectId: 'proj-1',
      modelKey: 'gpt-6.2',
      promptDigest: 'not-64-chars',
      history,
      evidenceRefs: ['E1'],
      repository: fakeRepo,
    });

    expect(result.compacted).toBe(true);
    expect(result.summaryId).toBeDefined();
    expect(result.rolledUpSummaryId).toBeDefined();
    expect(result.invalidatedSummaryIds).toEqual([
      'old-sum-1',
      'old-sum-2',
      'old-sum-3',
    ]);
    // Every written row satisfies strict 64-char SHA-256 hex DB CHECK constraints.
    for (const row of savedRows) {
      expect(row.inputDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(row.promptDigest).toMatch(/^[a-f0-9]{64}$/);
    }
    const newlyWritten = savedRows.find(r => r.id === result.summaryId)!;
    expect(newlyWritten.fromSeq).toBe(17);
    expect(newlyWritten.throughSeq).toBe(18);
    expect(newlyWritten.summaryJson.schemaVersion).toBe(1);
    const rolledUp = savedRows.find(r => r.id === result.rolledUpSummaryId)!;
    expect(rolledUp.fromSeq).toBe(1);
    expect(rolledUp.throughSeq).toBe(12);
    expect(rolledUp.summaryJson.rolledUp).toBe(true);
  });

  it('resolves project > actor preference precedence and enforces 6-level conflict rule + L2-B budget cap', () => {
    const now = new Date();
    const prefs: UserPreferenceRecord[] = [
      {
        id: 'p1',
        actorId: 'a1',
        orgId: 'o1',
        scope: 'actor',
        key: '分镜比例',
        value: '默认 9:16 竖屏',
        updatedAt: now,
      },
      {
        id: 'p2',
        actorId: 'a1',
        orgId: 'o1',
        projectId: 'proj-1',
        scope: 'project',
        key: '分镜比例',
        value: '本项目用 2.39:1 宽银幕',
        updatedAt: now,
      },
      {
        id: 'p3',
        actorId: 'a1',
        orgId: 'o1',
        scope: 'actor',
        key: '输出风格',
        value: '先给结论',
        updatedAt: now,
      },
    ];
    const effective = resolveEffectivePreferences(prefs);
    expect(effective).toHaveLength(2);
    expect(effective.find(p => p.key === '分镜比例')?.value).toBe(
      '本项目用 2.39:1 宽银幕',
    );

    const assembler = new ContextAssemblerService(
      new TokenBudgetService(),
      new ReasoningSanitizerService(),
    );
    const assembled = assembler.assemble({
      runId: '11111111-1111-4111-8111-111111111111',
      modelKey: 'claude-sonnet-4',
      budget: {
        contextWindow: 12_000,
        reservedOutputTokens: 2_000,
        reasoningBudgetTokens: 0,
        safetyMarginTokens: 1_000,
      },
      systemInstructions: '你是创作助手。',
      confirmedConstraints: ['项目约定 [画面比例]：全剧统一 16:9 横屏'],
      projectMemoryVersion: 'ver-abc-123',
      preferences: effective.map(p => `${p.key}: ${p.value}`),
      preferenceKeys: effective.map(p => `${p.scope}:${p.key}`),
      crossSessionMemories: [
        {
          id: 'cross-1',
          sessionId: 'sess-old-1',
          summaryText: '上次会话确定男主隐忍复仇主线与雨夜怀表意象。',
          score: 0.88,
          createdAt: '2026-12-06T00:00:00.000Z',
        },
        {
          id: 'cross-oversized',
          sessionId: 'sess-old-2',
          summaryText: '超长历史记忆内容。'.repeat(500),
          score: 0.72,
          createdAt: '2026-12-05T00:00:00.000Z',
        },
      ],
      currentGoal: '起草第二集开场分场',
    });

    expect(assembled.systemPrompt).toContain('记忆与约束裁决优先级');
    expect(assembled.systemPrompt).toContain('全剧统一 16:9 横屏');
    expect(assembled.systemPrompt).toContain('同项目近期会话参考记忆');
    expect(assembled.manifest.projectMemoryVersion).toBe('ver-abc-123');
    expect(assembled.manifest.includedPreferenceKeys).toEqual([
      'project:分镜比例',
      'actor:输出风格',
    ]);
    expect(assembled.manifest.includedCrossSessionMemoryIds).toEqual([
      'cross-1',
    ]);
    expect(assembled.manifest.droppedCrossSessionCount).toBe(1);
  });

  it('ranks cross-session episodic memories by similarity + recency decay + decision weight and isolates tenants', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');

    const hits = rankMemories({
      identity: {
        actorId: 'actor-1',
        orgId: 'org-1',
        scopeId: 'scope-1',
        projectId: 'proj-1',
      },
      query: '雨夜怀表开场冲突',
      rankWithDecay: true,
      now,
      limit: 3,
      documents: [
        {
          id: 'sum:recent-decision',
          orgId: 'org-1',
          actorId: 'actor-1',
          projectId: 'proj-1',
          kind: 'summary',
          text: '确定采用雨夜怀表开场冲突方案',
          createdAt: new Date('2026-12-06T12:00:00.000Z'),
          hasDecisions: true,
        },
        {
          id: 'sum:stale-old',
          orgId: 'org-1',
          actorId: 'actor-1',
          projectId: 'proj-1',
          kind: 'summary',
          text: '确定采用雨夜怀表开场冲突方案',
          createdAt: new Date('2026-08-01T12:00:00.000Z'),
          hasDecisions: false,
        },
        {
          id: 'sum:other-actor-leak',
          orgId: 'org-1',
          actorId: 'actor-2',
          projectId: 'proj-1',
          kind: 'summary',
          text: '雨夜怀表开场冲突秘密草稿',
          createdAt: now,
          hasDecisions: true,
        },
      ],
    });

    // Strict actor isolation: actor-2 never returned.
    expect(hits.map(h => h.id)).toEqual([
      'sum:recent-decision',
      'sum:stale-old',
    ]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  });
});

describe('项目创作续接', () => {
  const identity = {actorId: 'a', orgId: 'o', projectId: 'p', scopeId: 's'};
  const rows = [
    {
      id: 'draft',
      sessionId: 'draft',
      summaryText: '上次的方案是草稿',
      hasDecisions: false,
    },
    {
      id: 'rollup',
      sessionId: 'previous',
      throughSeq: 3,
      summaryText: '确定采用旧构图',
      hasDecisions: true,
    },
    {
      id: 'recent',
      throughSeq: 9,
      sessionId: 'previous',
      summaryText: '确定采用冷色调',
      hasDecisions: true,
    },
    {
      id: 'old',
      sessionId: 'older',
      summaryText: '确定采用暖色调',
      hasDecisions: true,
    },
  ].map(row => ({...row, createdAt: new Date()}));
  const read = async (
    query: string,
    invalidationRequested = false,
    previous?: string,
  ) => {
    const repository = {
      listActivePreferences: async () => [],
      listActiveSummaries: async () => [],
      invalidateSessionSummaries: async () => [],
      getLatestContextManifest: async () => ({
        projectEvidenceVersion: previous,
      }),
      listProjectCrossSessionSummaries: async () => rows,
    } as unknown as ContextMemoryRepository;
    return (
      await new ContextMemorySnapshotService(
        repository,
        pino({enabled: false}),
      ).read('current', identity, query, new AbortController().signal, {
        constraints: [],
        invalidationRequested,
      })
    ).crossSessionMemories.map(item => item.id);
  };
  it('明确续接时只取最近的已确认内容，排除词面更接近的草稿', async () => {
    expect(await read('继续上次的方案')).toEqual(['recent']);
    expect(await read('接着上次的工作')).toEqual(['recent']);
    expect(await read('接着上次的工作', false, 'withdrawn')).toEqual([]);
    expect(await read('我们上次做到哪里了？')).toEqual(['recent']);
  });
  it('不将草稿、失效记忆或无关决定带入新问题', async () => {
    expect(await read('上次的方案是草稿')).toEqual([]);
    expect(await read('继续上次的方案', true)).toEqual([]);
    expect(await read('不要继续上次的方案')).toEqual([]);
    expect(await read('继续上次的暖色调')).toEqual(['old']);
  });
});
