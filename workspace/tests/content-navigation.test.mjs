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
  const numbers = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || !pageExtension.test(entry.name)) continue;
    const name = entry.name.replace(pageExtension, '');
    assert.ok(!pages.has(name), `${directory}: duplicate page ${name}`);
    pages.add(name);
    if (!numbered || name === 'index') continue;

    const number = /^(\d{2})-.+$/.exec(name)?.[1];
    assert.ok(
      number,
      `${directory}: missing document number for ${entry.name}`,
    );
    assert.ok(
      !numbers.has(number),
      `${directory}: ${entry.name} and ${numbers.get(number)} share number ${number}`,
    );
    numbers.set(number, entry.name);
  }

  if (entries.some((entry) => entry.name === 'meta.json')) {
    const metadata = JSON.parse(
      await readFile(join(directory, 'meta.json'), 'utf8'),
    );
    if (metadata.pages) {
      const explicitPages = metadata.pages.filter((name) => name !== '...');
      assert.equal(
        new Set(explicitPages).size,
        explicitPages.length,
        directory,
      );
      for (const name of explicitPages) {
        assert.ok(
          pages.has(name),
          `${directory}: unknown navigation entry ${name}`,
        );
      }
      if (!metadata.pages.includes('...')) {
        assert.deepEqual(new Set(explicitPages), pages, directory);
      }
    }
  }

  for (const folder of folders) {
    await checkDirectory(join(directory, folder.name), true);
  }
}

test('Workspace document numbers are unique and explicit navigation resolves', async () => {
  await checkDirectory(root, false);
});
