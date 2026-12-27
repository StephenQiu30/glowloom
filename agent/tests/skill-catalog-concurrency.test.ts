import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {expect, it, jest} from '@jest/globals';
import {DbSkillProvider} from '../src/modules/skill/providers/db-skill.provider.js';
import {FsSkillProvider} from '../src/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '../src/modules/skill/skill-parser.service.js';
import {DynamicSkillRegistryService} from '../src/modules/skill/skill-registry.service.js';

const body = (name: string, description = 'A test skill') =>
  `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  glowloom.entries: canvas\n---\n# Review\nCheck the shot.\n`;

it('shares only simultaneous catalog reads for one project and filters each caller independently', async () => {
  const calls: Array<string | undefined> = [];
  let enabled = true;
  const dbProvider = new DbSkillProvider(async projectId => {
    calls.push(projectId);
    const name = projectId ?? 'public-skill';
    return [
      {
        name,
        sourceKind: projectId ? 'project' : 'builtin',
        enabled,
        body: body(name),
      },
    ];
  }, new SkillParserService());
  const registry = new DynamicSkillRegistryService({
    dbProvider,
    localOverride: false,
  });
  const canvas = {projectId: 'project-one', entry: 'canvas'};
  const [results, chat, other, published] = await Promise.all([
    Promise.all(Array.from({length: 12}, () => registry.catalog(canvas))),
    registry.catalog({...canvas, entry: 'chat'}),
    registry.catalog({projectId: 'project-two'}),
    registry.catalog(),
  ]);
  expect(calls).toEqual(['project-one', 'project-two', undefined]);
  expect(
    results.every(
      list => list.length === 1 && list[0]?.name === canvas.projectId,
    ),
  ).toBe(true);
  expect(chat).toEqual([]);
  expect(other.map(s => s.name)).toEqual(['project-two']);
  expect(published.map(s => s.name)).toEqual(['public-skill']);
  results[0]![0]!.entries.push('changed');
  expect(results[1]![0]!.entries).toEqual(['canvas']);
  enabled = false;
  expect(await registry.catalog(canvas)).toEqual([]);
  expect(calls).toHaveLength(4);
});

it('does not reuse a failed read or make admission and reauthorization wait for a display read', async () => {
  const pending = Promise.withResolvers<never[]>();
  let calls = 0;
  const registry = new DynamicSkillRegistryService({
    dbProvider: {
      providerName: 'db',
      list: async () => (++calls === 1 ? pending.promise : []),
    },
    localOverride: false,
  });
  const read = () => registry.catalog({projectId: 'project-one'});
  const reads = Promise.allSettled([read(), read()]);
  expect(await registry.discover('project-one')).toEqual([]);
  pending.reject(new Error('catalog offline'));
  expect((await reads).map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(await read()).toEqual([]);
  expect(calls).toBe(3);
});

it('preserves ordered directory precedence, exclusions and fault isolation across parallel reads', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'glowloom-read-order-'));
  const fallback = path.join(root, '.second');
  const names = Array.from(
    {length: 17},
    (_, i) => 'draft-' + String(i + 1).padStart(2, '0'),
  );
  try {
    await mkdir(fallback);
    for (const name of [...names].reverse()) {
      const dir = path.join(root, name);
      await mkdir(dir);
      await writeFile(
        path.join(dir, 'SKILL.md'),
        name === 'draft-09' ? 'invalid' : body(name),
      );
    }
    await mkdir(path.join(fallback, 'draft-07'));
    await writeFile(
      path.join(fallback, 'draft-07', 'SKILL.md'),
      body('draft-07', 'Last directory wins'),
    );
    const provider = new FsSkillProvider(
      [root, fallback],
      'builtin',
      new SkillParserService(),
    );
    const packages = await provider.list('project', new Set(['draft-03']));
    expect(packages.map(p => p.name)).toEqual(
      names.filter(name => !['draft-03', 'draft-09'].includes(name)),
    );
    expect(packages.find(p => p.name === 'draft-07')?.description).toBe(
      'Last directory wins',
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

it('reads only unshadowed files and picks up fallback edits without caching package contents', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'glowloom-catalog-'));
  try {
    for (const name of ['published', 'blocked', 'fallback']) {
      await mkdir(path.join(root, name));
      await writeFile(path.join(root, name, 'SKILL.md'), body(name));
    }
    const parser = new SkillParserService();
    const parse = jest.spyOn(parser, 'parsePackage');
    const provider = new FsSkillProvider([root], 'builtin', parser);
    const registry = new DynamicSkillRegistryService({
      localProvider: provider,
      dbProvider: new DbSkillProvider(
        async project =>
          project === 'a'
            ? [
                {
                  name: 'published',
                  sourceKind: 'project',
                  body: body('published', 'From database'),
                },
                {
                  name: 'blocked',
                  sourceKind: 'project',
                  enabled: false,
                  body: '',
                },
              ]
            : [],
        new SkillParserService(),
      ),
      localOverride: false,
    });
    const first = await registry.catalog({projectId: 'a'});
    expect(first.map(s => s.name)).toEqual(['fallback', 'published']);
    expect(first[1]?.description).toBe('From database');
    expect(parse.mock.calls.map(call => call[0])).toEqual(['fallback']);
    await writeFile(
      path.join(root, 'fallback', 'SKILL.md'),
      body('fallback', 'Updated fallback'),
    );
    const [a, b] = await Promise.all(
      ['a', 'b'].map(projectId => registry.catalog({projectId})),
    );
    expect(a?.[0]?.description).toBe('Updated fallback');
    expect(a?.map(s => s.name)).toEqual(['fallback', 'published']);
    expect(b?.map(s => s.name)).toEqual(['blocked', 'fallback', 'published']);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

it('reuses only identical built-in bytes without sharing mutable results or trusting a stale digest', async () => {
  const parser = new SkillParserService();
  const name = 'scene-preview';
  const bodyFile = Buffer.from(body(name));
  const makeFiles = (text: Buffer) =>
    new Map([
      ['SKILL.md', text],
      ['assets/frame.webp', Buffer.from([255, 0, 23])],
    ]);
  const first = parser.parsePackage(name, makeFiles(bodyFile), 'builtin');
  first.runtime.entries.length = 0;
  first.blobs.length = 0;
  const freshBody = Buffer.from(bodyFile);
  const decode = jest.spyOn(freshBody, 'toString');
  const files = makeFiles(freshBody);
  const same = parser.parsePackage(name, files, 'builtin');
  expect(same.digest).toBe(first.digest);
  expect(same.runtime.entries).toEqual(['canvas']);
  expect(same.blobs.length).toBe(2);
  expect(decode).not.toHaveBeenCalled();
  files.get('assets/frame.webp')![0] = 33;
  expect(parser.parsePackage(name, files, 'builtin').digest).not.toBe(
    first.digest,
  );
  files.delete('assets/frame.webp');
  expect(parser.parsePackage(name, files, 'builtin').blobs).toHaveLength(1);
  files.set('SKILL.md', Buffer.from('malformed'));
  expect(() => parser.parsePackage(name, files, 'builtin')).toThrow();
  const privateFiles = makeFiles(Buffer.from(bodyFile));
  expect(parser.parsePackage(name, privateFiles, 'project').sourceKind).toBe(
    'project',
  );

  const record = {
    name,
    sourceKind: 'builtin' as const,
    body: body(name),
    resourceHash: first.digest,
    resources: {'assets/frame.webp': Buffer.from([255, 0, 23])},
    enabled: true,
  };
  const db = new DbSkillProvider(async () => [record], parser);
  expect(await db.list()).toHaveLength(1);
  record.resources['assets/frame.webp'][0] = 2;
  expect((await db.catalog()).blocked.has(name)).toBe(true);
  record.resources['assets/frame.webp'][0] = 255;
  record.enabled = false;
  expect(await db.list()).toEqual([]);
});
