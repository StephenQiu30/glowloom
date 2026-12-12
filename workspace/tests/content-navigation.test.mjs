import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../content/', import.meta.url));
const pageExtension = /\.mdx?$/;

async function checkDirectory(directory, numbered) {
  const entries = await readdir(directory, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory());
  const pages = new Set(folders.map((entry) => entry.name));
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
      if (/^---\narchived: true\n---/.test(content)) continue;
      const target = folder === 'requirement' ? name : `../${folder}/${name}`;
      assert.ok(index.includes(`](${target}`), target);
    }
  }
});
