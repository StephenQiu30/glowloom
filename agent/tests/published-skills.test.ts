import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from '@jest/globals';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '../src/config/agent.config.js';
import {
  builtinSkillCatalog,
  resolveBuiltinSkills,
} from '../src/modules/skill/skill-catalog.service.js';
import { SkillRegistry } from '../src/modules/skill/skill-definition.loader.js';

it('publishes a standard mounted method and pins changes to its companion files', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'glowloom-methods-'));
  try {
    const root = path.join(temp, '.agents', 'skills');
    const registry = new SkillRegistry([root]);
    await mkdir(root, { recursive: true });
    expect(await registry.discover()).toHaveLength(0);
    const dir = path.join(root, 'new-camera');
    await mkdir(path.join(dir, 'agents'), { recursive: true });
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: new-camera\ndescription: Choose a lens.\nallowed-tools: Bash\nmetadata:\n  glowloom-output: image\n---\n# 镜头方法\n使用参考表。',
    );
    await writeFile(path.join(dir, 'agents/openai.yaml'), '[invalid');
    await writeFile(path.join(dir, 'lens.md'), '35 mm');
    const [method] = await registry.discover();
    if (!method) throw new Error('New method not discovered');
    expect(method.allowedTools).toEqual([]);
    expect(builtinSkillCatalog([method])[0]).toMatchObject({
      title: '镜头方法',
      generation_kind: 'image',
    });
    const selection = [{ name: method.name, digest: method.digest }];
    expect(resolveBuiltinSkills([method], selection)).toEqual({
      skills: [method],
    });
    await writeFile(path.join(dir, 'lens.md'), '50 mm');
    expect(
      resolveBuiltinSkills(await registry.discover(), selection),
    ).toHaveProperty('error');
    expect(method.tree.entries['lens.md']).toBeDefined();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('includes both complete published suites with their notices, resources and node applicability', async () => {
  const root = resourceDirectory(BUILTIN_SKILL_DIRECTORY);
  const entries = await new SkillRegistry([root]).discover();
  const suites = new Map<string, number>();
  for (const method of entries) {
    if (!method.tree.entries['SOURCE.md']) continue;
    const source = await readFile(
      path.join(root, method.name, 'SOURCE.md'),
      'utf8',
    );
    for (const repo of [
      'zenstory-ai/drama-skills',
      'eternityspring/shuohao-skills',
    ]) {
      if (!source.includes(repo)) continue;
      suites.set(repo, (suites.get(repo) ?? 0) + 1);
      expect(method.tree.entries.LICENSE).toBeDefined();
      if (repo.startsWith('eternityspring'))
        expect(method.tree.entries.NOTICE).toBeDefined();
      expect(method.allowedTools).toEqual([]);
    }
  }
  expect(Object.fromEntries(suites)).toEqual({
    'zenstory-ai/drama-skills': 12,
    'eternityspring/shuohao-skills': 7,
  });
  for (const kind of ['image', 'video']) {
    const pkg = entries.find(
      (entry) => entry.name === 'short-drama-' + kind + '-prompts',
    )!;
    expect(pkg.tree.entries['references/format-spec.md']).toBeDefined();
    expect(builtinSkillCatalog([pkg])[0]).toMatchObject({
      generation_kind: kind,
      preview_image: expect.stringMatching(/^data:image\/webp;base64,/),
    });
  }
});
