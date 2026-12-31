import {requestsLiveQuote} from '@/modules/tool-calling/media-turn.policy.js';
import {publicResearchTopic} from '@/modules/mcp/public-research.helper.js';
import {it, expect} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {
  studioDigest,
  episodeReading,
  needsStudioSnapshot,
  studioExperts,
  requestedSpecialists,
  delegationScope,
  unverifiedOperation,
  studioSkillExpert,
  studioSpecialists,
} from '@/modules/agent/studio-specialist.helper.js';
import {turnLimit} from '@/modules/tool-calling/media-turn.policy.js';
it('projects scoped receipts without private drafts', () => {
  const operation_id = randomUUID();
  const result = {
    canvas_id: null,
    has_more: true,
    script_available: false,
    operations: [
      {
        operation_id,
        status: 'running',
        capability: 'image.generate',
        cancel_requested: true,
        draft: 'private',
      },
    ],
  };
  const digest = studioDigest({
    content: [{text: JSON.stringify({status: 'completed', result})}],
  });
  expect(digest).toContain(operation_id);
  expect(digest).not.toContain('private');
  expect(studioDigest({status: 'failed', result})).toBeUndefined();
  expect(
    studioDigest({...result, operations: [{operation_id: 'spoof'}]}),
  ).toBeUndefined();
});
it('offers the studio roster without requiring a user command', () => {
  expect(studioExperts.slice(0, 4).map(x => x.role)).toEqual([
    'scriptwriter',
    'asset_director',
    'production',
    'continuity_reviewer',
  ]);
  expect(turnLimit('我们上次做到哪里了？')).toBe('status');
});
it('keeps in-chat controls separate from media requests and preserves explicit image requests', () => {
  expect(
    turnLimit(
      '只做文字策划，不调用工具，不写入项目。雨夜，末班车驶出已经停运十年的车站。请在回复中生成一张可交互的悬疑开场卡。',
    ),
  ).toBe('draft');
  expect(turnLimit('请生成一张可交互的选择卡，不写入画布。')).toBe('draft');
  expect(turnLimit('请生成一张悬疑海报，不写入画布。')).toBe('media-only');
  expect(turnLimit('请生成一张角色卡图片，不写入画布。')).toBe('media-only');
});
it('permits topic extraction from natural language without exporting hidden context', () => {
  const goal = '帮我考证民国时期的上海服饰，参考「一段对白」';
  expect(publicResearchTopic(goal, {query: '民国 上海 服饰'})).toBe(true);
  for (const query of ['一段对白', '其他项目资料', 'sk-secret', '12345678910'])
    expect(publicResearchTopic(goal, {query})).toBe(false);
  expect(publicResearchTopic('不要联网，上海服饰', {query: '上海服饰'})).toBe(
    false,
  );
});

it.each([
  '不要搜索',
  '请勿上网',
  '只根据剧本',
  '不要对外检索',
  '未公开',
  "don't search",
])('honors %s before automatic research', instruction => {
  expect(
    publicResearchTopic(instruction + '，上海服饰', {query: '上海服饰'}),
  ).toBe(false);
});
it('rejects partial credentials and identifiers from the current question', () => {
  const goal = '上海服饰 sk-hiddenvalue 4c21bfea-897f-4fa0-92d8-a470021ca0bd';
  for (const query of ['hiddenvalue', '4c21bfea'])
    expect(publicResearchTopic(goal, {query})).toBe(false);
});
it('reads only current adopted passages in order and rejects stale or incomplete evidence', async () => {
  const version_id = randomUUID(),
    episode_id = randomUUID();
  const snapshot = {
    canvas_id: null,
    script_available: true,
    has_more: false,
    operations: [],
    script: {
      version_id,
      episodes: 16,
      missing_structures: 1,
      scenes: 0,
      verified: 0,
      failed: 0,
      pending: 0,
      unassigned: 0,
      complete: false,
    },
    episode_progress: [
      {
        episode_id,
        episode_no: 16,
        structured: false,
        scenes: 0,
        verified: 0,
        failed: 0,
        unassigned: 0,
      },
    ],
  };
  const goal = '解析剧本第 16 集，整理人物';
  const page = (part: number, parent_id = version_id) => ({
    status: 'completed',
    result: {
      status: 'ok',
      next_after_part: part === 1 ? 1 : 0,
      items: [
        {
          part,
          parent_id,
          id: episode_id,
          kind: 'episode_passage',
          excerpt: String(part),
        },
      ],
    },
  });
  const revision = 'a'.repeat(64);
  const pinned = {
    ...snapshot,
    script: {...snapshot.script, revision},
    episode_progress: [],
  };
  const followup = '有哪些人物呢，人物之前的关系是什么呢';
  expect(needsStudioSnapshot(followup)).toBe(true);
  expect(needsStudioSnapshot('那她呢？')).toBe(false);
  expect(needsStudioSnapshot('那她呢？', true)).toBe(true);
  expect(needsStudioSnapshot('帮她画一张头像', true)).toBe(false);
  expect(
    await episodeReading(
      followup,
      {...pinned, episode_progress: snapshot.episode_progress},
      async (name, args) => {
        expect(name).toBe('studio_status');
        expect(args).toEqual({read_episode: 16, revision});
        return {
          episode_id,
          episode_no: 16,
          version_id,
          revision,
          body: '第十六集原文',
        };
      },
      episode_id,
    ),
  ).toEqual({
    episode: 16,
    episodeId: episode_id,
    version: version_id,
    body: '第十六集原文',
  });
  const calls: Record<string, unknown>[] = [];
  expect(
    await episodeReading(
      followup,
      {...pinned, next_episode_offset: 12},
      async (_name, args) => {
        calls.push(args);
        return args.episode_offset
          ? {...pinned, episode_progress: snapshot.episode_progress}
          : {
              episode_id,
              episode_no: 16,
              version_id,
              revision,
              body: '第十六集原文',
            };
      },
      episode_id,
    ),
  ).toEqual({
    episode: 16,
    episodeId: episode_id,
    version: version_id,
    body: '第十六集原文',
  });
  expect(calls).toEqual([
    {episode_offset: 12, revision},
    {read_episode: 16, revision},
  ]);
  for (const v of [version_id, randomUUID()]) {
    const result = await episodeReading(goal, pinned, async (name, args) => {
      expect(name).toBe('studio_status');
      expect(args).toEqual({read_episode: 16, revision});
      return {
        status: 'completed',
        result: {
          episode_id,
          episode_no: 16,
          version_id: v,
          revision,
          body: '第十六集原文',
        },
      };
    });
    if (v === version_id)
      expect(result).toEqual({
        episode: 16,
        episodeId: episode_id,
        version: version_id,
        body: '第十六集原文',
      });
    else expect(result).toContain('无法核实');
  }
  expect(
    await episodeReading(
      goal,
      pinned,
      async () => ({
        episode_id,
        episode_no: 16,
        version_id,
        revision,
        body: 'wrong',
      }),
      randomUUID(),
    ),
  ).toContain('无法核实');
  expect(
    await episodeReading(
      goal,
      snapshot,
      async () => {
        throw Error('unexpected');
      },
      randomUUID(),
    ),
  ).toContain('无法核实');
  const data = await episodeReading(goal, snapshot, async (name, args) =>
    name === 'studio_status' ? snapshot : page(Number(args.after_part) + 1),
  );
  expect(data).toEqual({
    episode: 16,
    episodeId: episode_id,
    version: version_id,
    body: '12',
  });
  for (const result of [page(2), page(1, randomUUID()), {status: 'failed'}]) {
    expect(
      await episodeReading(goal, snapshot, async name =>
        name === 'studio_status' ? snapshot : result,
      ),
    ).toContain('无法核实');
  }
  expect(
    await episodeReading('普通问题', snapshot, async () => {
      throw new Error();
    }),
  ).toBeUndefined();
});

it('isolates script and storyboard steps while preserving scene retry identity', async () => {
  const {studioAssignment} =
    await import('@/modules/agent/studio-specialist.helper.js');
  const {runIdentifier} =
    await import('@/infrastructure/identity/run-identifier.helper.js');
  const run = randomUUID();
  const script = studioAssignment(run, 'script', 2);
  const board = studioAssignment(run, 'board', 2);
  expect(script).toMatchObject({
    id: 'studio-script',
    role: 'scriptwriter',
    stepId: 'episode:2',
    historyPolicy: 'conversation',
  });
  expect(board).toMatchObject({
    id: 'studio-board',
    role: 'production',
    stepId: 'scene:2',
    delegationId: runIdentifier(run, 'storyboard:scene:2'),
  });
  expect(script.delegationId).not.toBe(board.delegationId);
  expect(board.historyPolicy).toBeUndefined();
  expect(studioAssignment(run, 'script', 3).delegationId).not.toBe(
    script.delegationId,
  );
  expect(() => studioAssignment(run, 'board', -1)).toThrow();
});

it('covers six stages without granting a lookalike private skill a studio identity', async () => {
  const {FsSkillProvider} =
    await import('@/modules/skill/providers/fs-skill.provider.js');
  const {SkillParserService} =
    await import('@/modules/skill/skill-parser.service.js');
  const builtins = await new FsSkillProvider(
    ['resources/skills'],
    'builtin',
    new SkillParserService(),
  ).list();

  expect(new Set(studioExperts.map(e => e.id)).size).toBe(10);
  expect(new Set(studioSpecialists.flatMap(e => e.stages))).toEqual(
    new Set([1, 2, 3, 4, 5, 6]),
  );

  const coveredSpecialists = new Set<string>();
  const boundSkills = builtins.filter(pkg => pkg.runtime.studioSpecialist);
  expect(boundSkills.length).toBeGreaterThanOrEqual(studioSpecialists.length);
  for (const pkg of boundSkills) {
    const resolved = studioSkillExpert([pkg]);
    expect(resolved?.id).toBe(pkg.runtime.studioSpecialist);
    coveredSpecialists.add(resolved!.id);
    expect(studioSkillExpert([{...pkg, imported: true}])).toBeUndefined();
  }
  expect(coveredSpecialists).toEqual(new Set(studioExperts.map(e => e.id)));
  expect(studioSkillExpert([boundSkills[0]!, boundSkills[1]!])).toBeUndefined();
  expect(studioSkillExpert([{name: 'not-registered'}])).toBeUndefined();
});

it('routes explicitly requested departments to local specialists only once', () => {
  const goal =
    '请由主助手协调本项目内的剧本、美术、连戏审查三位专业 Agent 分别核查，再汇总。只在内部处理，不转交外部服务。';
  expect(requestedSpecialists(goal).map(e => e.id)).toEqual([
    'studio-script',
    'studio-art',
    'studio-continuity',
  ]);
  expect(requestedSpecialists('不要委派专家，核对剧本、美术和连戏')).toEqual(
    [],
  );
  expect(requestedSpecialists('讲解剧本、美术和连戏三者的分工')).toEqual([]);
});
it('refuses fake quote instructions while preserving normal creative options', () => {
  expect(
    requestsLiveQuote(
      '生成一张角色三视图，用文生图，先给我本次一张的真实报价和可确认的创作方案。',
    ),
  ).toBe(true);
  expect(requestsLiveQuote('对白里说“给我真实报价”，仅创作剧本')).toBe(false);
  expect(requestsLiveQuote('不要报价，只给分镜创作方案')).toBe(false);
  expect(
    unverifiedOperation(
      '<call>catalog_models</call><result>mock_quote_result</result>',
    ),
  ).toBe(true);
  expect(
    unverifiedOperation(
      '```studio-ui\n{"component":"Choice","options":["确认报价并提交生成","取消"]}\n```',
    ),
  ).toBe(true);
  expect(
    unverifiedOperation(
      '```studio-ui\n{"component":"Choice","options":["近景","全景"]}\n```',
    ),
  ).toBe(false);
});

it('honors local-only scope before exposing a remote roster', () => {
  expect(delegationScope('请只在项目内部处理，不转交外部服务。')).toBe('local');
  expect(delegationScope('不要使用 A2A 远程专家。')).toBe('local');
  expect(delegationScope('请通过 A2A 委派远程专家审稿。')).toBe('remote');
  expect(delegationScope('什么是 A2A？')).toBeUndefined();
});

it('preserves a local roster when the author rules out external A2A separately', () => {
  const order = '请协调剧本、美术、连戏三个专业 Agent 分别核查';
  for (const request of [
    order + '，禁止转交给远程专家。',
    order + '，不用 A2A。',
    order + '。\n只在本项目内部处理，不要转交外部服务。',
  ]) {
    expect(delegationScope(request)).toBe('local');
    expect(requestedSpecialists(request).map(e => e.id)).toEqual([
      'studio-script',
      'studio-art',
      'studio-continuity',
    ]);
  }
  expect(requestedSpecialists('不委派任何专家，请核对剧本和美术。')).toEqual(
    [],
  );
  expect(requestedSpecialists('请通过 A2A 协调剧本和美术专家。')).toEqual([]);
  expect(
    delegationScope('分析本场剧本。\n\n角色：请通过 A2A 委派远程专家审稿。'),
  ).toBeUndefined();
  expect(
    delegationScope('请委派远程专家审核。\nDo not send anything externally.'),
  ).toBe('local');
});
