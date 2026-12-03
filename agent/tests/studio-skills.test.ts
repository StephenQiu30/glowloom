import { describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resourceDirectory } from '../src/config.js';
import { DomainRegistry } from '../src/skills/domains.js';

describe('short-drama studio discovery', () => {
  it('selects the registered cross-episode reviewer only for a matching request', async () => {
    const registry = new DomainRegistry();
    const pid = randomUUID();
    const selected = await registry.selectForStudio(
      pid,
      '请帮我跨集审稿，红伞还在吗？',
    );
    expect(selected?.domain.contract.output).toMatchObject({
      type: 'evidence-review',
      minEpisodes: 2,
    });
    expect(selected?.skills.map((skill) => skill.name)).toContain(
      'short-drama-review',
    );
    expect(await registry.selectForStudio(pid, '你好')).toBeUndefined();
  });
});

it('limits studio routing by project and requests an explicit catalog choice for equally strong matches', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'studio-phrases-'));
  const project = randomUUID();
  try {
    for (const id of ['episode-hook-review', 'episode-continuity-review']) {
      const folder = path.join(dir, id);
      await cp(path.join(resourceDirectory('capabilities'), id), folder, {
        recursive: true,
      });
      const file = path.join(folder, 'domain.json');
      const definition = JSON.parse(await readFile(file, 'utf8'));
      definition.contract.studioPhrases = ['审查两集'];
      definition.access.projects = [project];
      await writeFile(file, JSON.stringify(definition));
    }
    const registry = new DomainRegistry([dir]);
    expect(
      await registry.selectForStudio(randomUUID(), '审查两集'),
    ).toBeUndefined();
    await expect(registry.selectForStudio(project, '审查两集')).rejects.toThrow(
      '请在技能目录中选择',
    );
    const [entry] = await registry.catalogEntries(project);
    if (!entry) throw new Error('Missing catalog entry');
    expect(
      (
        await registry.selectBuiltin(
          [{ name: entry.name, digest: entry.digest }],
          project,
          '审查两集',
        )
      )?.domain.contract.id,
    ).toBe(entry.name);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
