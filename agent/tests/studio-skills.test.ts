import {resolveAdmissionSkills} from '../src/modules/skill/skill-admission.service.js';
import {describe, expect, it} from '@jest/globals';
import {randomUUID} from 'node:crypto';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '../src/config/agent.config.js';
import {FsSkillProvider} from '../src/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '../src/modules/skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from '../src/modules/skill/skill-registry.service.js';

describe('short-drama studio dynamic Skill discovery', () => {
  const parser = new SkillParserService();

  it('selects the registered cross-episode reviewer only for a matching request', async () => {
    const registry = new DynamicSkillRegistryService({
      localProvider: new FsSkillProvider(
        [resourceDirectory(BUILTIN_SKILL_DIRECTORY)],
        'builtin',
        parser,
      ),
      localOverride: false,
    });
    const pid = randomUUID();
    const audio = (await registry.discover(pid)).find(
      item => item.name === 'short-drama-audio',
    );
    expect(audio?.runtime).toMatchObject({
      deliveryKind: 'text',
      role: 'production',
    });
    const result = await registry.matchStudioPhrase(
      '请帮我跨集审稿，红伞还在吗？',
      pid,
    );
    expect(result.matched?.skill.name).toBe('episode-continuity-review');
    expect(result.matched?.skill.runtime.deliveryKind).toBe('evidence-review');
    expect(result.matched?.skill.runtime.deliveryMinEpisodes).toBe(2);
    expect(await registry.matchStudioPhrase('你好', pid)).toEqual({});
  });

  it('reports ambiguity when two read-only Skills have equally specific matching phrases', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'studio-phrases-'));
    const project = randomUUID();
    try {
      for (const id of ['episode-hook-review', 'episode-continuity-review']) {
        const folder = path.join(dir, id);
        await cp(
          path.join(resourceDirectory(BUILTIN_SKILL_DIRECTORY), id),
          folder,
          {
            recursive: true,
          },
        );
        const file = path.join(folder, 'SKILL.md');
        const raw = await readFile(file, 'utf8');
        await writeFile(
          file,
          raw.replace(
            /glowloom\.studio_phrases:.*/,
            'glowloom.studio_phrases: "审查两集"',
          ),
        );
      }
      const registry = new DynamicSkillRegistryService({
        localProvider: new FsSkillProvider([dir], 'mounted', parser),
        localOverride: false,
      });
      const result = await registry.matchStudioPhrase('审查两集', project);
      expect(result.matched).toBeUndefined();
      expect(result.ambiguous?.map(m => m.skill.name).sort()).toEqual([
        'episode-continuity-review',
        'episode-hook-review',
      ]);
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  });
});

it('discovers once for a studio miss, without sharing the catalog with another admission', async () => {
  const projects: string[] = [];
  const registry = new DynamicSkillRegistryService({
    localOverride: false,
    dbProvider: {
      providerName: 'test',
      async list(project) {
        projects.push(project!);
        return [];
      },
    },
  });
  for (const projectId of ['first', 'second']) {
    const result = await resolveAdmissionSkills({
      registry,
      projectId,
      goal: '你好',
      manifest: {studio_context: {}},
      loadPrivate: async () => [],
    });
    expect(result.skills).toEqual([]);
  }
  expect(projects).toEqual(['first', 'second']);
});
