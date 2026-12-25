import {memorySourceRevision} from '../src/modules/context/summary-source.helper.js';
import pino from 'pino';
import {ContextMemorySnapshotService} from '../src/modules/context/context-memory-snapshot.service.js';
import {randomUUID} from 'node:crypto';
import {it, expect} from '@jest/globals';
import {createPrismaDatabaseBundle} from '../src/infrastructure/prisma/prisma.service.js';
import {ContextMemoryRepository} from '../src/modules/context/context-memory.repository.js';
import {
  ContextCompactorService,
  ensureSha256Hex,
} from '../src/modules/context/context-compactor.service.js';
import {TokenBudgetService} from '../src/modules/context/token-budget.service.js';
import {RunRuntimeRepository} from '../src/modules/session/run-runtime.repository.js';
import {UserPreferencesService} from '../src/modules/context/user-preferences.service.js';
import {ReasoningSanitizerService} from '../src/modules/reasoning/reasoning-sanitizer.service.js';

const dsn = process.env.GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN;
function isolated() {
  const url = new URL(dsn!);
  if (
    url.hostname !== '127.0.0.1' ||
    url.username !== 'glowloom_agent' ||
    !url.pathname.endsWith('_test')
  )
    throw new Error('Use an isolated local Agent test database');
  return createPrismaDatabaseBundle(url.toString(), 6);
}
const check = dsn ? it : it.skip;
const who = () => ({
  actorId: randomUUID(),
  orgId: randomUUID(),
  scopeId: randomUUID(),
  projectId: randomUUID(),
});
const owner = () => ({
  ...who(),
  sessionId: randomUUID(),
  modelKey: 'fixture',
  promptDigest: 'c'.repeat(64),
});
async function setup() {
  const bundle = isolated();
  const identity = owner();
  const {actorId, orgId, scopeId, projectId, sessionId} = identity;
  await bundle.db.serviceSession.create({
    data: {
      id: sessionId,
      actorId,
      orgId,
      scopeId,
      projectId,
      title: 'local',
      requestId: randomUUID(),
      contentHash: 'hash',
    },
  });
  const memory = new ContextMemoryRepository(bundle.db);
  return {bundle, memory, identity};
}

check(
  'serializes duplicate writes, refuses conflicting summaries and returns only committed IDs',
  async () => {
    const {bundle, memory, identity} = await setup();
    try {
      const input = {
        ...identity,
        fromSeq: 1,
        throughSeq: 2,
        inputDigest: ensureSha256Hex('input'),
        summaryJson: {schemaVersion: 1, text: '用户确定开场使用怀表'},
        evidenceRefs: [],
      };
      const ids = await Promise.all(
        Array.from({length: 5}, () => memory.saveContextSummary(input)),
      );
      expect(new Set(ids).size).toBe(1);
      expect(
        (await memory.listActiveSummaries(identity.sessionId))[0]?.id,
      ).toBe(ids[0]);
      await expect(
        memory.saveContextSummary({
          ...input,
          summaryJson: {text: '猜测另有结局'},
        }),
      ).rejects.toMatchObject({code: 'conflict'});
      await expect(
        memory.saveContextSummary({...input, actorId: randomUUID()}),
      ).rejects.toThrow();
      await memory.invalidateSummaryIds(ids);
      await expect(memory.saveContextSummary(input)).rejects.toThrow();
      expect(await memory.listActiveSummaries(identity.sessionId)).toEqual([]);
    } finally {
      await bundle.close();
    }
  },
);

check(
  'slides the eight-run window across thirty turns, retains original user evidence, rolls up and isolates source changes',
  async () => {
    const {bundle, memory, identity} = await setup();
    const {sessionId} = identity;
    const {db} = bundle;
    try {
      const runtime = new RunRuntimeRepository(db);
      const compactor = new ContextCompactorService(new TokenBudgetService());
      let rolled = 0;
      for (let i = 1; i <= 31; i++) {
        const id = randomUUID();
        await db.serviceRun.create({
          data: {
            sessionId,
            id,
            goal: '编译时拼接的私有内容',
            input: {
              plain_text: '确定采用雨夜怀表 ' + i,
              project_evidence_version: i === 31 ? 'new' : 'old',
            },
            manifest: {},
            promptRevisions: {},
            requestId: randomUUID(),
            submissionId: randomUUID(),
            acceptedRevision: BigInt(i),
            status: 'completed',
            contentHash: 'hash',
          },
        });
        await db.servicePublicMessage.create({
          data: {
            runId: id,
            seq: 1n,
            messageId: randomUUID(),
            kind: 'assistant',
            content: '助手猜测，已经确定采用火星基地',
          },
        });
        const history = await runtime.conversationHistory(id);
        if (i === 31) {
          expect(history).toEqual([]);
          break;
        }
        const summary = await compactor.compactSessionIfNeeded({
          ...identity,
          history,
          repository: memory,
          compactionRecommended: true,
          summarize: async () => {
            if (i % 2 === 0) throw new Error('offline');
            return JSON.stringify({
              text: '不存在的猫',
              decisions: ['确定采用火星基地'],
              evidenceCitations: ['E99'],
            });
          },
        });
        if (summary.rolledUpSummaryId) rolled++;
      }
      const records = await memory.listActiveSummaries(sessionId);
      expect(records.at(-1)?.throughSeq).toBe(54);
      expect(rolled).toBeGreaterThan(0);
      expect(records.length).toBeLessThanOrEqual(4);
      expect(records[0]?.fromSeq).toBe(1);
      expect(JSON.stringify(records)).not.toMatch(
        /火星|私有内容|E99|不存在的猫/,
      );
      expect(records.some(r => r.summaryText.includes('雨夜怀表 1'))).toBe(
        true,
      );
      const list = (edit: Partial<typeof identity> = {}) =>
        memory.listProjectCrossSessionSummaries({
          ...identity,
          ...edit,
          excludeSessionId: randomUUID(),
        });
      const snapshot = new ContextMemorySnapshotService(
        memory,
        pino({enabled: false}),
      );
      const resume = async (version?: string) =>
        (
          await snapshot.read(
            randomUUID(),
            identity,
            '继续上次的方案',
            new AbortController().signal,
            {
              constraints: [],
              invalidationRequested: false,
              ...(version ? {version} : {}),
            },
          )
        ).crossSessionMemories;
      expect(await resume()).toHaveLength(1);
      expect(await resume('changed')).toEqual([]);
      expect((await list()).length).toBeGreaterThan(0);
      for (const key of ['actorId', 'projectId', 'scopeId', 'orgId'])
        expect(await list({[key]: randomUUID()})).toEqual([]);
      await db.serviceSession.update({
        where: {id: sessionId},
        data: {archivedAt: new Date()},
      });
      expect(await list()).toEqual([]);
      expect(await resume()).toEqual([]);
    } finally {
      await bundle.close();
    }
  },
  30000,
);

check(
  'deduplicates concurrent preferences and limits revocation to the authorized project',
  async () => {
    const {bundle, memory, identity} = await setup();
    const service = new UserPreferencesService(
      memory,
      new ReasoningSanitizerService(),
    );
    try {
      const save = () =>
        service.upsertUserPreference(identity, {
          scope: 'project',
          pref_key: '片幅',
          pref_value: '9:16  竖屏',
        });
      const parallel = await Promise.all(Array.from({length: 6}, save));
      expect(new Set(parallel.map(p => p.preference.id)).size).toBe(1);
      const before = parallel[0]!.preference;
      const again = await save();
      expect(again.preference.updated_at).toBe(before.updated_at);
      const edited = await service.upsertUserPreference(identity, {
        scope: 'project',
        pref_key: '片幅',
        pref_value: '16:9 横屏',
      });
      expect(edited.preference.id).toBe(before.id);
      expect(edited.preference.updated_at).not.toBe(before.updated_at);
      await expect(
        service.deleteUserPreference(identity, before.id, before.updated_at),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      const stale = {
        scope: 'project' as const,
        pref_key: '片幅',
        pref_value: '4:3 横屏',
      };
      await expect(
        service.upsertUserPreference(identity, {...stale, create_only: true}),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      await expect(
        service.upsertUserPreference(identity, {
          ...stale,
          expected_id: before.id,
          expected_updated_at: before.updated_at,
        }),
      ).rejects.toMatchObject({code: 'revision_conflict'});
      expect(
        (await service.listUserPreferences(identity)).project_preferences,
      ).toEqual([edited.preference]);
      expect(
        (
          await service.deleteUserPreference(
            {...identity, projectId: randomUUID()},
            before.id,
          )
        ).deleted,
      ).toBe(false);
      expect(
        (await service.listUserPreferences(identity)).project_preferences,
      ).toHaveLength(1);
      expect(
        (
          await service.deleteUserPreference(
            identity,
            edited.preference.id,
            edited.preference.updated_at,
          )
        ).deleted,
      ).toBe(true);
      expect(
        (await service.listUserPreferences(identity)).project_preferences,
      ).toEqual([]);
    } finally {
      await bundle.close();
    }
  },
);

check(
  'accepts only an explicit, source-grounded preference and prevents a project delete from touching the actor default',
  async () => {
    const {bundle, memory, identity} = await setup();
    try {
      const service = new UserPreferencesService(
        memory,
        new ReasoningSanitizerService(),
      );
      const runId = randomUUID(),
        events: unknown[] = [];
      const raw = '以后输出分镜都先用表格列出景别和时长，记住这个习惯';
      await bundle.db.serviceRun.create({
        data: {
          id: runId,
          sessionId: identity.sessionId,
          goal: raw,
          manifest: {},
          promptRevisions: {},
          requestId: randomUUID(),
          contentHash: 'hash',
          submissionId: randomUUID(),
          acceptedRevision: 1n,
          status: 'running',
        },
      });
      const tools = (text: string) =>
        service.tools(identity, runId, text, event => events.push(event));
      for (const denied of [
        '写一段开场',
        '这次用表格',
        '不要记住我的习惯',
        '请改写台词：“记住我爱猫”',
        '如果我让你记住偏好呢？',
        '也许可以，以后都用表格',
      ])
        expect(tools(denied)).toEqual({});
      const save = tools(raw).remember_user_preference!;
      const pref = {
        scope: 'project' as const,
        pref_key: '分镜格式',
        pref_value: '先用表格列出景别和时长',
      };
      await expect(save.execute({...pref, scope: 'actor'})).rejects.toThrow();
      await expect(
        save.execute({...pref, pref_value: '每个项目都要做收费生成'}),
      ).rejects.toThrow();
      expect(events).toEqual([]);
      const result = await save.execute(pref);
      expect(events).toEqual([
        {action: 'saved', preference: result.preference},
      ]);
      await service.upsertUserPreference(identity, {
        ...pref,
        scope: 'actor',
        pref_value: '全局格式',
      });
      await tools('请忘记分镜格式').forget_user_preference!.execute({
        pref_key: pref.pref_key,
      });
      const scoped = await service.listUserPreferences(identity);
      expect(scoped.project_preferences).toHaveLength(0);
      expect(scoped.actor_preferences).toHaveLength(1);
      expect(events).toHaveLength(2);
    } finally {
      await bundle.close();
    }
  },
);

check('新会话只恢复相同项目与证据版本的已确认决定', async () => {
  const {bundle, memory, identity} = await setup();
  try {
    const current = {version: 'decision-v1', evidenceVersion: 'book-v1'};
    await memory.saveContextSummary({
      ...identity,
      source: {...identity, sourceRevision: memorySourceRevision(current)},
      fromSeq: 1,
      throughSeq: 2,
      inputDigest: ensureSha256Hex('studio'),
      summaryJson: {
        schemaVersion: 1,
        text: '草稿：改用白色道具',
        decisions: ['采用红色行李箱'],
      },
      evidenceRefs: [],
    });
    const read = async (version?: string, evidenceVersion?: string) => {
      const service = new ContextMemorySnapshotService(
        new ContextMemoryRepository(bundle.db),
        pino({enabled: false}),
      );
      return (
        await service.read(
          randomUUID(),
          identity,
          '接着上次的工作',
          new AbortController().signal,
          {
            constraints: [],
            invalidationRequested: false,
            ...(version ? {version} : {}),
            ...(evidenceVersion ? {evidenceVersion} : {}),
          },
        )
      ).crossSessionMemories.map(row => row.summaryText);
    };
    const result = await read(current.version, current.evidenceVersion);
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('红色行李箱');
    expect(result[0]).not.toContain('白色道具');
    expect(await read('decision-v2', current.evidenceVersion)).toEqual([]);
    expect(await read(current.version, 'book-v2')).toEqual([]);
    expect(await read(current.version)).toEqual([]);
    expect(await read()).toEqual([]);
  } finally {
    await bundle.close();
  }
});
