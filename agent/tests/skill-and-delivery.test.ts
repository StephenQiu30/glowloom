import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describe, expect, it} from '@jest/globals';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '@/config/agent.config.js';
import {DeliveryRegistryService} from '@/modules/delivery/delivery-registry.service.js';
import {DbSkillProvider} from '@/modules/skill/providers/db-skill.provider.js';
import {FsSkillProvider} from '@/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '@/modules/skill/skill-parser.service.js';
import {resolveAdmissionSkills} from '@/modules/skill/skill-admission.service.js';
import {DynamicSkillRegistryService} from '@/modules/skill/skill-registry.service.js';
import {buildBuiltinSkillSyncRecords} from '@/modules/skill/skill-sync.cli.js';
import type {
  DynamicSkillPackage,
  SkillProvider,
} from '@/modules/skill/skill.types.js';

describe('Zero-hardcoding Dynamic SkillModule & DeliveryModule', () => {
  const parser = new SkillParserService();
  const builtinDir = resourceDirectory(BUILTIN_SKILL_DIRECTORY);

  it('skips only implicit discovery for direct writing and still validates explicit pins', async () => {
    let reads = 0;
    const request = {
      registry: {
        discover: async () => {
          reads++;
          return [];
        },
      },
      projectId: 'project',
      goal: '为灯塔写两句开场旁白，只给正文。',
      manifest: {},
      omitDefaultSkills: true,
      loadPrivate: async () => [],
    };
    await expect(resolveAdmissionSkills(request)).resolves.toEqual({
      skills: [],
    });
    expect(reads).toBe(0);
    await expect(
      resolveAdmissionSkills({...request, manifest: {skill_names: ['gone']}}),
    ).rejects.toThrow('Unknown Skill');
    await expect(
      resolveAdmissionSkills({...request, manifest: {builtin_skills: [{}]}}),
    ).rejects.toThrow('Invalid Skill selection');
    await expect(
      resolveAdmissionSkills({...request, workflowSkills: ['missing']}),
    ).rejects.toThrow('Unknown Skill');
    expect(reads).toBe(3);
  });

  it('orders the five canvas modes from the catalog and admits exactly the pinned resources', async () => {
    const registry = new DynamicSkillRegistryService({
      localProvider: new FsSkillProvider([builtinDir], 'builtin', parser),
      localOverride: true,
    });
    const shortcuts = (await registry.catalog({entry: 'canvas'})).slice(0, 5);
    expect(shortcuts.map(s => s.title)).toEqual([
      '视频反解',
      '剧本资产一站成片',
      '电影广告全能导演',
      '角色四视图',
      '微表情导演',
    ]);
    const chat = await registry.catalog({entry: 'chat'});
    const admit = (name: string, digest: string) =>
      resolveAdmissionSkills({
        registry,
        projectId: 'project',
        goal: '请根据我提供的素材提出方案。',
        manifest: {skills: [], builtin_skills: [{name, digest}]},
        loadPrivate: async () => [],
      });
    for (const {name, digest} of shortcuts) {
      expect(chat.some(item => item.name === name)).toBe(false);
      const result = await admit(name, digest);
      expect(result.skills.map(skill => skill.name)).toEqual([name]);
      expect(result.skills[0]?.digest).toBe(digest);
    }
    await expect(
      admit(shortcuts[0]!.name, shortcuts[1]!.digest),
    ).rejects.toThrow();
  });

  it('loads all builtin resources/skills packages including migrated capability skills without capabilities/', async () => {
    const provider = new FsSkillProvider([builtinDir], 'builtin', parser);
    const skills = await provider.list();
    const names = new Set(skills.map(s => s.name));

    for (const migrated of [
      'canvas-selection-review',
      'canvas-shot-field',
      'drama-scene-assets',
      'drama-scene-shots',
      'episode-continuity-review',
      'episode-hook-review',
      'material-check',
      'project-evidence-review',
      'proposal-questions',
    ]) {
      expect(names.has(migrated)).toBe(true);
    }

    expect(
      skills.find(s => s.name === 'drama-scene-assets')?.runtime,
    ).toMatchObject({
      requiredInput: 'script_excerpt',
      role: 'asset_director',
    });
    const shots = skills.find(s => s.name === 'drama-scene-shots')!;
    expect(shots.runtime.deliveryKind).toBe('canvas-cards');
    expect(shots.runtime.deliveryCount).toBe(3);
    expect(shots.runtime.deliveryKinds).toEqual(['shot']);

    const continuity = skills.find(
      s => s.name === 'episode-continuity-review',
    )!;
    expect(continuity.runtime.version).toBe('1.0.3');
    expect(continuity.runtime.deliveryKind).toBe('evidence-review');
    expect(continuity.runtime.deliveryMinEpisodes).toBe(2);
    expect(continuity.runtime.role).toBe('continuity_reviewer');
    expect(continuity.runtime.reasoningEffort).toBe('high');
  });

  it('isolates malformed Skill packages without breaking valid Skills in the same directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'glowloom-skill-fault-'));
    try {
      await mkdir(path.join(root, 'good-skill'), {recursive: true});
      await writeFile(
        path.join(root, 'good-skill/SKILL.md'),
        '---\nname: good-skill\ndescription: Valid skill\n---\nDo good work.\n',
      );
      await mkdir(path.join(root, 'broken-skill'), {recursive: true});
      await writeFile(
        path.join(root, 'broken-skill/SKILL.md'),
        'not valid frontmatter at all',
      );

      const warnings: string[] = [];
      const provider = new FsSkillProvider([root], 'mounted', parser, {
        warn: (_obj: unknown, msg?: string) => {
          warnings.push(String(msg ?? ''));
        },
      } as never);
      const loaded = await provider.list();
      expect(loaded.map(s => s.name)).toEqual(['good-skill']);
      expect(warnings.length).toBe(1);
    } finally {
      await rm(root, {recursive: true, force: true});
    }
  });

  it('applies Git -> DB Runtime Registry -> Dev Local Override precedence and matches studioPhrases', async () => {
    const localProvider = new FsSkillProvider([builtinDir], 'builtin', parser);
    const localPackages = await localProvider.list();
    const baseContinuity = localPackages.find(
      s => s.name === 'episode-continuity-review',
    )!;

    const dbOverridePkg: DynamicSkillPackage = {
      ...baseContinuity,
      sourceKind: 'marketplace',
      runtime: {
        ...baseContinuity.runtime,
        version: '2.0.0',
        title: 'DB 发布版跨集审稿',
      },
    };
    const dbProvider: SkillProvider = {
      providerName: 'db',
      list: async () => [dbOverridePkg],
    };

    const prodRegistry = new DynamicSkillRegistryService({
      dbProvider,
      localProvider,
      localOverride: false,
    });
    const prodMatch = await prodRegistry.matchStudioPhrase(
      '请帮我做跨集连戏检查',
      '435dce0c-b3f3-4af8-a668-72c2cd56fc47',
    );
    expect(prodMatch.matched?.skill.runtime.version).toBe('2.0.0');

    const devRegistry = new DynamicSkillRegistryService({
      dbProvider,
      localProvider,
      localOverride: true,
    });
    const devMatch = await devRegistry.matchStudioPhrase(
      '请帮我做跨集连戏检查',
      '435dce0c-b3f3-4af8-a668-72c2cd56fc47',
    );
    expect(devMatch.matched?.skill.runtime.version).toBe(
      baseContinuity.runtime.version,
    );
  });

  it.each([false, true])(
    'respects disabled or invalid published names even with local override %s',
    async localOverride => {
      const localProvider = new FsSkillProvider(
        [builtinDir],
        'builtin',
        parser,
      );
      const hidden = 'short-drama-produce';
      const other = 'canvas-scene-builder';
      let calls = 0;
      const dbProvider = new DbSkillProvider(async id => {
        calls++;
        return id === 'blocked'
          ? [
              {name: hidden, sourceKind: 'project', enabled: false, body: ''},
              {
                name: other,
                sourceKind: 'project',
                enabled: true,
                body: 'invalid',
              },
            ]
          : [];
      }, parser);
      const registry = new DynamicSkillRegistryService({
        localProvider,
        dbProvider,
        localOverride,
      });
      const [blocked, ordinary] = await Promise.all([
        registry.discover('blocked'),
        registry.discover('other'),
      ]);
      expect(calls).toBe(2);
      for (const name of [hidden, other]) {
        expect(blocked.map(pkg => pkg.name)).not.toContain(name);
        expect(ordinary.map(pkg => pkg.name)).toContain(name);
      }
      expect(blocked.length).toBe(ordinary.length - 2);
    },
  );

  it('generates deterministic offline DB sync records from resources/skills/', async () => {
    const first = await buildBuiltinSkillSyncRecords(builtinDir);
    const second = await buildBuiltinSkillSyncRecords(builtinDir);
    expect(first.length).toBeGreaterThanOrEqual(30);
    expect(first[0]?.skillId).toBe(second[0]?.skillId);
    expect(first[0]?.resourceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first[0]?.sourceKind).toBe('builtin');
    const reloaded = await new DbSkillProvider(
      async () => first,
      parser,
    ).list();
    expect(new Map(reloaded.map(skill => [skill.name, skill.digest]))).toEqual(
      new Map(first.map(record => [record.name, record.resourceHash])),
    );
  });

  it('loads valid remote Skill records via DbSkillProvider and isolates malformed ones', async () => {
    const warnings: string[] = [];
    const provider = new DbSkillProvider(
      async projectId => [
        {
          name: 'project-custom-review',
          sourceKind: projectId ? 'project' : 'marketplace',
          body: [
            '---',
            'name: project-custom-review',
            'description: Remote project custom skill',
            'metadata:',
            '  glowloom.version: "1.2.0"',
            '  glowloom.scope: current-project',
            '  glowloom.delivery: text',
            '  glowloom.reasoning_effort: medium',
            '---',
            'Review the project scene.',
          ].join('\n'),
          resources: {
            'references/checklist.md':
              Buffer.from('- check lighting').toString('base64'),
          },
        },
        {
          name: 'corrupt-remote-skill',
          sourceKind: 'marketplace',
          body: 'no frontmatter',
        },
      ],
      parser,
      {
        warn: (_obj: unknown, msg?: string) => {
          warnings.push(String(msg ?? ''));
        },
      } as never,
    );

    const loaded = await provider.list('proj-123');
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.name).toBe('project-custom-review');
    expect(loaded[0]?.sourceKind).toBe('project');
    expect(loaded[0]?.runtime.version).toBe('1.2.0');
    expect(loaded[0]?.runtime.reasoningEffort).toBe('medium');
    expect(loaded[0]?.tree.entries['references/checklist.md']).toBeDefined();
    expect(warnings).toHaveLength(1);
  });

  it('validates outputs purely by deliveryKind strategy without skill-name hardcoding', () => {
    const delivery = new DeliveryRegistryService();
    const baseMeta = {
      version: '1.0.0',
      scope: 'current-project' as const,
      entries: [],
      deliveryKind: 'text' as const,
      deliveryKinds: [],
      tools: [],
      optionalTools: [],
      mcpServers: [],
      studioPhrases: [],
      reasoningEffort: 'low' as const,
    };

    expect(delivery.validate('有效回复', baseMeta).valid).toBe(true);
    expect(delivery.validate('   ', baseMeta).valid).toBe(false);
    expect(
      delivery.validate('单行新景别：特写', {
        ...baseMeta,
        deliveryKind: 'shot-field',
      }).valid,
    ).toBe(true);
    expect(
      delivery.validate('多行\n非法', {
        ...baseMeta,
        deliveryKind: 'shot-field',
      }).valid,
    ).toBe(false);
    expect(
      delivery.validate(
        JSON.stringify({
          findings: [
            {
              judgment: 'supported',
              statement: '第一集与第二集道具一致',
              citations: ['E1'],
            },
          ],
        }),
        {...baseMeta, deliveryKind: 'evidence-review'},
      ).valid,
    ).toBe(true);
  });
});
