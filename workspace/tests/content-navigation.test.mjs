import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, relative, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../content/', import.meta.url));
const pageExtension = /\.mdx?$/;

async function checkDirectory(directory, numbered) {
  const entries = await readdir(directory, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory());
  const pages = new Set(folders.map((entry) => entry.name));
  const ids = new Set();
  for (const entry of entries.filter((e) => pageExtension.test(e.name))) {
    pages.add(entry.name.replace(pageExtension, ''));
    if (!numbered) continue;
    const id = entry.name.match(/^(\d{2})-/)?.[1];
    assert.ok(id && !ids.has(id), entry.name);
    ids.add(id);
  }
  const meta = JSON.parse(await readFile(join(directory, 'meta.json'), 'utf8'));
  for (const page of meta.pages ?? [])
    assert.ok(page === '...' || pages.has(page), page);
  for (const folder of folders) {
    await checkDirectory(join(directory, folder.name), true);
  }
}

test('Workspace document numbers are unique and explicit navigation resolves', async () => {
  await checkDirectory(root, false);
});

test('domain index covers all current specifications, designs and plans', async () => {
  const index = await readFile(
    join(root, 'requirement/00-需求导航.md'),
    'utf8',
  );
  const home = await readFile(join(root, 'index.mdx'), 'utf8');
  const modules = [
    ...home.matchAll(/\[([^\]]+)\]\(requirement\/00-需求导航\.md#([a-z-]+)\)/g),
  ];
  assert.ok(modules.length);
  assert.equal(new Set(modules.map((m) => m[1])).size, modules.length);
  for (const [, name, id] of modules) {
    assert.ok(index.includes(`id="${id}"`), id);
    assert.ok(index.includes('## ' + name), name);
  }
  const numbers = new Map();
  for (const [, number, path] of index.matchAll(
    /\[(\d{2}\.\d{2}) [^\]]+\]\(\.\.\/((?:design|prd)\/[^)#]+\.md)/g,
  )) {
    assert.equal(numbers.get(path) ?? number, number, path);
    numbers.set(path, number);
  }
  assert.equal(new Set(numbers.values()).size, numbers.size);
  for (const folder of ['requirement', 'design', 'prd', 'plan']) {
    for (const name of await readdir(join(root, folder))) {
      if (!pageExtension.test(name) || name.startsWith('00-')) continue;
      const content = await readFile(join(root, folder, name), 'utf8');
      if (
        /^---\n([\s\S]*?)\n---/
          .exec(content)?.[1]
          .split('\n')
          .includes('archived: true')
      )
        continue;
      const target = folder === 'requirement' ? name : `../${folder}/${name}`;
      assert.ok(index.includes(`](${target}`), target);
    }
  }
});

const workspace = resolve(root, '..');
const repository = dirname(workspace);
const read = (file) => readFileSync(file, 'utf8');
const designs = readdirSync(join(root, 'design')).filter(
  (name) => pageExtension.test(name) && !name.startsWith('00-'),
);
const design = (id) =>
  read(
    join(
      root,
      'design',
      designs.find((name) => name.startsWith(id + '-')),
    ),
  );

test('design ownership, review status and live collaboration protocol', () => {
  for (const file of designs) {
    const body = read(join(root, 'design', file));
    const header = body.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
    assert.match(header, /^owner: [a-z][a-z-]*$/m, file);
    assert.match(
      header,
      /^status: (baseline|draft|accepted|migrating|active|archived)$/m,
      file,
    );
    assert.equal(
      /^status: archived$/m.test(header),
      /^archived: true$/m.test(header),
      file,
    );
    if (!/^archived: true$/m.test(header))
      assert.doesNotMatch(body, /设计32(?!\d)/, file);
  }
  const version = read(
    join(repository, 'backend/internal/creation/canvas/application/dto.go'),
  ).match(/\bProtocolVersion\s*=\s*(\d+)/)?.[1];
  assert.ok(version);
  if (designs.some((name) => name.startsWith('17-'))) {
    assert.equal(design('17').match(/当前协议版本为 `(\d+)`/)?.[1], version);
    for (const id of ['15', '27']) {
      if (designs.some((name) => name.startsWith(id + '-'))) {
        assert.match(design(id), /17-[^)]+\.md#canvas-wire\)/);
      }
    }
  }
});

function anchors(body) {
  const ids = new Set(
    [...body.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]),
  );
  for (const [, heading] of body.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const slug = heading
      .toLowerCase()
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-');
    ids.add(slug);
  }
  return ids;
}

test('local Markdown destinations and design anchors resolve', () => {
  const files = [
    'README.md',
    'BACKLOG.md',
    'AGENTS.md',
    'DESIGN.md',
    ...['frontend', 'backend', 'agent', 'canvas', 'workspace'].map(
      (dir) => dir + '/AGENTS.md',
    ),
    'workspace/PROJECT.md',
    'workspace/ARCHITECTURE.md',
    ...readdirSync(root, { recursive: true })
      .filter((name) => pageExtension.test(name))
      .map((name) => 'workspace/content/' + name),
  ];
  const cache = new Map();
  const errors = [];
  for (const name of files) {
    const file = join(repository, name);
    const body = read(file);

    for (const [, url] of body
      .replace(/^```[^\n]*\n[\s\S]*?^```/gm, '')
      .matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z]+:|\/)/i.test(url)) continue;
      const [path, fragment] = decodeURIComponent(url).split('#');
      const target = path ? resolve(dirname(file), path) : file;
      if (!existsSync(target)) {
        errors.push(name + ' -> ' + url);
        continue;
      }
      if (!fragment || !pageExtension.test(target)) continue;
      if (!cache.has(target)) cache.set(target, anchors(read(target)));
      if (!cache.get(target).has(fragment))
        errors.push(
          name + ' -> ' + relative(repository, target) + '#' + fragment,
        );
    }
  }
  assert.equal(errors.length, 0, errors.join('\n'));
});
